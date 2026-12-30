// 从目标那一侧往外搜，证明目标被封死、走不进去。
// 从 bot 这一侧搜不行：户外几乎无限大，搜不完。只有确定时才返回 true，false 表示“能到，或者不确定”。
const { Vec3 } = require('vec3');
const Move = require('mineflayer-pathfinder/lib/move');

const MAX_REGION = 600; // 目标周围的区域大到这个程度就放弃证明
const JUMP_REACH = 4;
const DROP_REACH = 4;
const WATER_DROP_REACH = 20;

module.exports = async function sealedOff(bot, movements, goal, isAborted = () => false) {
  if (![goal.x, goal.y, goal.z, goal.rangeSq].every(Number.isFinite) || goal.rangeSq > 36) return false;
  const loaded = (x, y, z) => Boolean(bot.blockAt(new Vec3(x, y, z), false));
  const standable = (x, y, z) => {
    const cell = { x, y, z };
    const feet = movements.getBlock(cell, 0, 0, 0);
    if (!feet.safe && !feet.liquid) return false;
    if (!movements.getBlock(cell, 0, 1, 0).safe) return false;
    return feet.liquid || feet.climbable || movements.getBlock(cell, 0, -1, 0).physical;
  };
  let sliceStart = Date.now();
  const breathe = async () => { // 别占着事件循环不放
    if (Date.now() - sliceStart < 8) return;
    await new Promise((r) => setImmediate(r));
    sliceStart = Date.now();
  };

  const key = (x, y, z) => `${x},${y},${z}`;
  const region = new Map();
  const r = Math.ceil(Math.sqrt(goal.rangeSq));
  for (let x = goal.x - r; x <= goal.x + r; x++) {
    for (let y = goal.y - r; y <= goal.y + r; y++) {
      for (let z = goal.z - r; z <= goal.z + r; z++) {
        if (!goal.isEnd(new Vec3(x, y, z))) continue;
        if (!loaded(x, y, z)) return false;
        if (standable(x, y, z)) region.set(key(x, y, z), new Move(x, y, z, 0, 0));
      }
    }
  }

  // 1) 从目标出发能走到的所有地方。走到了 bot 身边，就不是封死的
  const here = bot.entity.position.floored();
  const queue = [...region.values()];
  while (queue.length) {
    if (isAborted()) return false;
    await breathe();
    const cell = queue.pop();
    if (Math.abs(cell.x - here.x) <= 1 && Math.abs(cell.z - here.z) <= 1 && Math.abs(cell.y - here.y) <= 1) return false;
    for (const n of movements.getNeighbors(cell)) {
      const k = key(n.x, n.y, n.z);
      if (region.has(k)) continue;
      if (region.size >= MAX_REGION) return false;
      region.set(k, n);
      queue.push(n);
    }
  }

  // 2) 能进不能出的入口：外面某处一步、一跳或一落就能进来（比如坑）
  const checked = new Set();
  for (const cell of region.values()) {
    const inWater = movements.getBlock(cell, 0, 0, 0).liquid;
    for (let dx = -JUMP_REACH; dx <= JUMP_REACH; dx++) {
      for (let dz = -JUMP_REACH; dz <= JUMP_REACH; dz++) {
        const top = inWater && Math.abs(dx) <= 1 && Math.abs(dz) <= 1 ? WATER_DROP_REACH : DROP_REACH;
        for (let dy = -1; dy <= top; dy++) {
          const [x, y, z] = [cell.x + dx, cell.y + dy, cell.z + dz];
          const k = key(x, y, z);
          if (region.has(k) || checked.has(k)) continue;
          checked.add(k);
          if (isAborted()) return false;
          await breathe();
          if (!loaded(x, y, z)) return false;
          if (standable(x, y, z) && movements.getNeighbors(new Move(x, y, z, 0, 0)).some((n) => region.has(key(n.x, n.y, n.z)))) return false;
        }
      }
    }
  }
  return true;
};
