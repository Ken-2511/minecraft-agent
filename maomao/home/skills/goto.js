// 走到目标附近。会打开路上关着的木门和栅栏门，过去后随手关上（只关自己开的）；不踩坏耕地。
//
//   await goto(bot, {x, y, z}, {range: 1, timeoutSec: 30})
//   第二个参数也可以是带 isEnd/heuristic 的 mineflayer-pathfinder goal
//   → {ok: true, at: {x, y, z}}
//   → {ok: false, reason: 'no_path' | 'timeout', at: {x, y, z}}
const { Vec3 } = require('vec3');
const { Movements, goals } = require('mineflayer-pathfinder');
const sealedOff = require('./lib/sealed_off');

const isDoor = (b) => Boolean(b) && /(_door|_fence_gate)$/.test(b.name) && !b.name.endsWith('trapdoor');
const isOpen = (b) => isDoor(b) && String(b.getProperties().open) === 'true';
const isClosedByHand = (b) => isDoor(b) && b.name !== 'iron_door' && !isOpen(b);
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;

function makeMovements(bot, stuckDoors) {
  const m = new Movements(bot);
  m.canDig = false;
  m.allow1by1towers = false;
  m.scafoldingBlocks = [];
  m.blocksToAvoid.add(bot.registry.blocksByName.lily_pad.id); // 站在荷叶上会卡住
  const passable = (b) => isOpen(b) || (isClosedByHand(b) && !stuckDoors.some((d) => d.x === b.position.x && d.z === b.position.z));
  const nameAt = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false)?.name;

  // 关着的门也当成能走的路，走到跟前再开
  const getBlock = m.getBlock.bind(m);
  m.getBlock = (pos, dx, dy, dz) => {
    const b = getBlock(pos, dx, dy, dz);
    if (isDoor(b) && passable(b)) {
      b.safe = true;
      b.physical = false;
      b.height = pos.y + dy;
    }
    return b;
  };
  m.exclusionAreasStep.push((b) => (isClosedByHand(b) ? 2 : 0)); // 绕一点点路好过开门

  // 跳到耕地上会把它踩回泥土：不往耕地上跳，也不从耕地起跳；田里的水坑进去了只能跳出来，所以也躲开
  const parkour = m.getMoveParkourForward.bind(m);
  m.getMoveParkourForward = (node, dir, neighbors) => {
    if (nameAt(node.x, node.y - 1, node.z) === 'farmland') return;
    const found = [];
    parkour(node, dir, found);
    neighbors.push(...found.filter((n) => nameAt(n.x, n.y - 1, n.z) !== 'farmland'));
  };
  m.exclusionAreasStep.push((b) => (b.name === 'water'
    && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => nameAt(b.position.x + dx, b.position.y, b.position.z + dz) === 'farmland') ? 30 : 0));
  m.passable = passable;
  return m;
}

// pathfinder 会把经过门的路径点抬高一格，这里放回门洞正中（开着的门板占着一边，就取剩下那边的中间）
function fixDoorWaypoints(bot, path, passable) {
  for (const node of path) {
    for (const y of [Math.floor(node.y) - 1, Math.floor(node.y)]) {
      const door = bot.blockAt(new Vec3(Math.floor(node.x), y, Math.floor(node.z)));
      if (!isDoor(door) || !passable(door)) continue;
      let [ox, oz] = [0.5, 0.5];
      const s = isOpen(door) ? door.shapes[0] : null;
      if (s && s[3] - s[0] < 0.5) ox = s[0] < 0.5 ? (s[3] + 1) / 2 : s[0] / 2;
      else if (s && s[5] - s[2] < 0.5) oz = s[2] < 0.5 ? (s[5] + 1) / 2 : s[2] / 2;
      node.x = door.position.x + ox;
      node.y = y;
      node.z = door.position.z + oz;
      break;
    }
  }
}

// 人在门的哪一侧：门洞朝着 facing 的方向通行，正负号就是两侧
function sideOf(bot, door, pos) {
  const p = bot.entity.position;
  return /north|south/.test(door.getProperties().facing) ? p.z - pos.z - 0.5 : p.x - pos.x - 0.5;
}

// 走一段。结果是 'reached'、'no_path'、'timeout'、'passed'（开过的门已经在身后，或者不走它了），或 {door}（前面有关着的门）
// opened: {pos, side}，刚打开的门和开门时人在哪一侧
function walkLeg(bot, movements, goal, msLeft, opened) {
  const flat = (p) => Math.hypot(bot.entity.position.x - p.x - 0.5, bot.entity.position.z - p.z - 0.5);
  return new Promise((resolve) => {
    let path = []; // 和 pathfinder 用的是同一个数组，path[0] 就是下一步
    let complete = false; // 还没算完时 pathfinder 会先拿着半截路线走，那种路线说明不了要不要过门
    let probing = false;
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const [event, fn] of Object.entries(handlers)) bot.removeListener(event, fn);
      bot.pathfinder.setGoal(null);
      resolve(result);
    };
    const timer = setTimeout(() => finish('timeout'), msLeft);
    const handlers = {
      goal_reached: () => finish('reached'),
      path_reset: () => { path = []; complete = false; },
      path_update: (r) => {
        path = r.path;
        complete = r.status !== 'partial';
        fixDoorWaypoints(bot, path, movements.passable);
        // 站在耕地这种不满一格高的方块上时，pathfinder 算出不用走，却不会发 goal_reached
        if (r.status === 'success' && path.length === 0) finish('reached');
        else if (r.status === 'noPath') finish('no_path');
        else if (r.status !== 'success' && !probing) {
          probing = true;
          sealedOff(bot, movements, goal, () => done).then((sealed) => { if (sealed) finish('no_path'); });
        }
      },
      physicsTick: () => {
        if (opened) {
          const side = sideOf(bot, bot.blockAt(opened.pos), opened.pos);
          if (Math.sign(side) !== Math.sign(opened.side) && Math.abs(side) > 0.9) return finish('passed');
        }
        if (!complete || !path.length) return;
        const throughDoor = (n) => Math.floor(n.x) === opened.pos.x && Math.floor(n.z) === opened.pos.z;
        if (opened && flat(opened.pos) > 1.2 && !path.some(throughDoor)) return finish('passed');
        for (const n of path.slice(0, 2)) {
          const cell = new Vec3(Math.floor(n.x), Math.floor(n.y), Math.floor(n.z));
          if (isClosedByHand(bot.blockAt(cell)) && flat(cell) <= 2.2) return finish({ door: cell });
        }
      },
    };
    for (const [event, fn] of Object.entries(handlers)) bot.on(event, fn);
    bot.pathfinder.setMovements(movements);
    bot.pathfinder.setGoal(goal);
  });
}

async function setDoor(bot, pos, open) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const block = bot.blockAt(pos);
    if (!isDoor(block)) return false;
    if (isOpen(block) === open) return true;
    await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true);
    await bot.activateBlock(block);
    for (let i = 0; i < 12 && isOpen(bot.blockAt(pos)) !== open; i++) await bot.waitForTicks(1);
  }
  return isOpen(bot.blockAt(pos)) === open;
}

module.exports = async function goto(bot, target, { range = 1, timeoutSec = 30 } = {}) {
  const goal = typeof target.isEnd === 'function'
    ? target
    : new goals.GoalNear(Math.floor(target.x), Math.floor(target.y), Math.floor(target.z), range);
  const deadline = Date.now() + timeoutSec * 1000;
  const stuckDoors = [];
  const movements = makeMovements(bot, stuckDoors);

  let opened = null; // {pos, side}
  const closeBehind = async () => {
    const door = opened.pos;
    opened = null;
    const p = bot.entity.position;
    const dist = Math.hypot(p.x - door.x - 0.5, p.z - door.z - 0.5);
    if (dist > 0.85 && dist < 4) await setDoor(bot, door, false); // 站在门洞里时关不了
  };

  let result;
  while (true) {
    result = Date.now() < deadline ? await walkLeg(bot, movements, goal, deadline - Date.now(), opened) : 'timeout';
    if (typeof result === 'string' && result !== 'passed') break;
    if (opened && (result === 'passed' || !same(opened.pos, result.door))) await closeBehind();
    if (result === 'passed') continue;
    if (await setDoor(bot, result.door, true)) opened = { pos: result.door, side: sideOf(bot, bot.blockAt(result.door), result.door) };
    else stuckDoors.push(result.door); // 打不开，当成墙，重新找路
  }
  if (opened) await closeBehind();

  const p = bot.entity.position.floored();
  const at = { x: p.x, y: p.y, z: p.z };
  return result === 'reached' ? { ok: true, at } : { ok: false, reason: result, at };
};
