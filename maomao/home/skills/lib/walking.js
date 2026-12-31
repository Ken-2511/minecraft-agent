// 什么算能走：route 找路和 goto 走路用同一套规则。
// 平时只走“走得回来”的路：不开门、不挖、不垫方块、一次最多往下一格；不踩坏耕地。
const { Vec3 } = require('vec3');
const { Movements } = require('mineflayer-pathfinder');
const Move = require('mineflayer-pathfinder/lib/move');

const isDoor = (b) => Boolean(b) && /(_door|_fence_gate)$/.test(b.name);
const isOpen = (b) => isDoor(b) && String(b.getProperties().open) === 'true';
const isShut = (b) => isDoor(b) && !isOpen(b);
const byHand = (b) => isDoor(b) && b.name !== 'iron_door';

// 门板贴着这一格的哪条边：从这一格往 (dx, dz) 走，会不会撞上它
const panelBlocks = (b, dx, dz) => isDoor(b) && b.shapes.some(([x1, , z1, x2, , z2]) => (dx > 0 && x1 > 0.5) || (dx < 0 && x2 < 0.5) || (dz > 0 && z1 > 0.5) || (dz < 0 && z2 < 0.5));

// door、dig、drop：允许开门、挖方块、跳下爬不上来的坎    only(cell)：只许走进这些格子
function walking(bot, { door = false, dig = false, drop = false, only = () => true } = {}) {
  const m = new Movements(bot);
  m.canDig = dig;
  m.canOpenDoors = false;
  m.allow1by1towers = false;
  m.scafoldingBlocks = [];
  m.maxDropDown = drop ? 4 : 2; // 库里数到脚下那块的底，所以 2 就是往下一格
  m.infiniteLiquidDropdownDistance = drop;
  m.blocksToAvoid.add(bot.registry.blocksByName.lily_pad.id); // 站在荷叶上会卡住
  const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
  const nameAt = (x, y, z) => at(x, y, z)?.name;

  // 开着的门能走；关着的，允许开门时也算能走，走到跟前再开
  const getBlock = m.getBlock.bind(m);
  m.getBlock = (pos, dx, dy, dz) => {
    const b = getBlock(pos, dx, dy, dz);
    if (isOpen(b) || (door && isShut(b) && byHand(b))) {
      b.safe = true;
      b.physical = false;
      b.height = pos.y + dy;
    }
    return b;
  };
  m.exclusionAreasStep.push((b) => (isShut(b) ? 2 : 0)); // 绕一点点路好过开门

  // 跳到耕地上会把它踩回泥土：不往耕地上跳，也不从耕地起跳；田里的水坑进去了只能跳出来，所以也躲开
  const parkour = m.getMoveParkourForward.bind(m);
  m.getMoveParkourForward = (node, dir, neighbors) => {
    if (nameAt(node.x, node.y - 1, node.z) === 'farmland') return;
    const found = [];
    parkour(node, dir, found);
    neighbors.push(...found.filter((n) => nameAt(n.x, n.y - 1, n.z) !== 'farmland'
      && (drop || n.y >= node.y || Math.abs(n.x - node.x) + Math.abs(n.z - node.z) < 4))); // 往下跳过三格宽的沟，跳不回来
  };
  m.exclusionAreasStep.push((b) => (b.name === 'water'
    && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => nameAt(b.position.x + dx, b.position.y, b.position.z + dz) === 'farmland') ? 30 : 0));

  const throughPanel = (node, n) => {
    const [dx, dz] = [n.x - node.x, n.z - node.z];
    if (!dx && !dz) return false;
    const doors = [[at(node.x, node.y, node.z), dx, dz], [at(n.x, n.y, n.z), -dx, -dz]].filter(([b]) => isDoor(b));
    if (!doors.length) return false;
    if (dx && dz) return true; // 门洞不能斜着穿
    return doors.some(([b, x, z]) => !(isShut(b) && door && byHand(b)) && panelBlocks(b, x, z));
  };
  const all = m.getNeighbors.bind(m);
  m.getNeighbors = (node) => {
    const found = all(node);
    // 库里下梯子是一口气到底，按“往下一格”的规矩走不了，这里一格一格下
    const below = m.getBlock(node, 0, -1, 0);
    if (below.climbable) found.push(new Move(node.x, node.y - 1, node.z, 0, 1));
    // 身体在水里会自己浮上来，走不了水底，只能在水面游；已经在水下就先往上
    const wet = (x, y, z) => nameAt(x, y, z) === 'water';
    if (wet(node.x, node.y, node.z) && wet(node.x, node.y + 1, node.z)) found.push(new Move(node.x, node.y + 1, node.z, 0, 1));
    const underWater = (n) => wet(n.x, n.y + 1, n.z) && !(n.x === node.x && n.z === node.z && n.y > node.y);
    const headInDoor = (n) => isShut(at(n.x, n.y + 1, n.z)) && !isDoor(at(n.x, n.y, n.z)); // 从关着的门底下钻，头会撞上
    // 库里只要一边空着就许斜走，身体会蹭在墙角上；两边都空着才斜
    const cutsCorner = (n) => {
      if (n.x === node.x || n.z === node.z) return false;
      const y = Math.max(node.y, n.y);
      return [[n.x, node.z], [node.x, n.z]].some(([x, z]) => [y, y + 1].some((h) => !m.getBlock({ x, y: h, z }, 0, 0, 0).safe));
    };
    return found.filter((n) => only(n) && !cutsCorner(n) && !underWater(n) && !throughPanel(node, n) && !headInDoor(n));
  };
  return m;
}

module.exports = { walking, isDoor, isOpen, isShut, byHand, panelBlocks };
