// 让某一格变成某样东西：放方块、播种、倒水。会自己走近、拿到手上，放完读回来核对。
//
//   await place(bot, {x, y, z}, 'chest', {facing: 'south'})
//   第四个参数写想要的方块状态，可省略：facing / axis / half(top|bottom)，名字和 Minecraft 的方块状态一致
//   → {ok: true, block: {name, facing, ...}}
//   → {ok: false, reason, ...事实}
//       missing_item 背包里没有      occupied   那一格已经有东西      unsupported 这种方块没有这个状态
//       no_support   可以依附的方块不在（need 是哪几边需要有方块）     no_path / timeout 走不到够得着的地方
//       rejected     点了，服务器没接受                               wrong_state 放上了，但状态和要求的不一样
//
// 服务器收到的只是“右键点了某个方块的某一面”，新方块出现在那一面外侧。朝向由服务器推算：
//   箱子、楼梯这类看头朝哪边；火把、原木这类看点的是哪一面；台阶、楼梯的上下看点在面的上半还是下半。
// 服务器不检查头是否对着点的地方，所以想要什么朝向，点之前把头转过去就行。
const { Vec3 } = require('vec3');
const goto = require('./goto');

const DIRS = {
  down: new Vec3(0, -1, 0), north: new Vec3(0, 0, -1), south: new Vec3(0, 0, 1),
  west: new Vec3(-1, 0, 0), east: new Vec3(1, 0, 0), up: new Vec3(0, 1, 0),
};
const OPPOSITE = { down: 'up', up: 'down', north: 'south', south: 'north', west: 'east', east: 'west' };
const FACE_BY_NUMBER = ['down', 'up', 'north', 'south', 'west', 'east'];
const YAW = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 }; // mineflayer 的 yaw：0 朝北，逆时针增加

const CROPS = { wheat_seeds: 'wheat', beetroot_seeds: 'beetroots', carrot: 'carrots', potato: 'potatoes', melon_seeds: 'melon_stem', pumpkin_seeds: 'pumpkin_stem' };
const OTHER_NAMES = { redstone: ['redstone_wire'], string: ['tripwire'] };
const REPLACEABLE = /^(air|cave_air|void_air|water|lava|short_grass|tall_grass|fern|large_fern|dead_bush|snow|vine|fire)$/;
const OPENS_ON_CLICK = /(chest|barrel|furnace|smoker|crafting_table|_table|loom|stonecutter|grindstone|anvil|hopper|dispenser|dropper|crafter|lectern|jukebox|note_block|lever|beacon|bell|composter|repeater|comparator|_door|_trapdoor|_fence_gate|_button|_bed|shulker_box|_sign|brewing_stand|cake)$/;
// 正面朝着放的人（其余的顺着放的人看的方向，如楼梯、门、栅栏门、床）
const FACES_ME = /(chest|furnace|smoker|barrel|dispenser|dropper|piston|lectern|stonecutter|loom|carved_pumpkin|jack_o_lantern|_glazed_terracotta|repeater|comparator|beehive|bee_nest|chiseled_bookshelf|_trapdoor)$/;
// 朝向由点的那一面决定，贴在 facing 的反方向那个方块上
const STICKS_TO_FACE = /(ladder|end_rod|lightning_rod|shulker_box|tripwire_hook)$/;

const eyeOf = (p) => p.offset(0, 1.62, 0);
const facts = (b) => {
  const { waterlogged, ...props } = b.getProperties();
  return { name: b.name, ...props, ...(String(waterlogged) === 'true' ? { waterlogged: true } : {}) };
};

// 站在哪儿都行，只要满足 good(眼睛位置, 脚的位置)
function standWhere(cell, good) {
  return {
    x: cell.x, y: cell.y, z: cell.z, rangeSq: 25,
    heuristic: (n) => Math.hypot(n.x - cell.x, n.y - cell.y, n.z - cell.z),
    isEnd: (n) => good(new Vec3(n.x + 0.5, n.y + 1.62, n.z + 0.5), new Vec3(n.x + 0.5, n.y, n.z + 0.5)),
    hasChanged: () => false,
    isValid: () => true,
  };
}
const bodyInside = (feet, cell) => Math.abs(feet.x - cell.x - 0.5) < 0.8 && Math.abs(feet.z - cell.z - 0.5) < 0.8
  && feet.y < cell.y + 1 && feet.y + 1.8 > cell.y;

async function approach(bot, cell, good) {
  const feet = bot.entity.position;
  if (good(eyeOf(feet), feet)) return null;
  const walked = await goto(bot, standWhere(cell, good), { timeoutSec: 15 });
  return walked.ok ? null : walked;
}

// 倒水、倒岩浆：包里不写目标，服务器顺着视线找，所以必须真的看得见一个朝着这一格的面
async function pour(bot, cell, item) {
  const fluid = item.name.replace('_bucket', '');
  const isSource = (b) => b?.name === fluid && Number(b.getProperties().level) === 0;
  const visibleFace = (eye) => {
    for (const [side, d] of Object.entries(DIRS)) {
      const ref = bot.blockAt(cell.plus(d));
      if (ref?.boundingBox !== 'block' || OPENS_ON_CLICK.test(ref.name)) continue;
      const point = cell.offset(0.5, 0.5, 0.5).plus(d.scaled(0.51));
      if (eye.distanceTo(point) > 4.3) continue;
      const hit = bot.world.raycast(eye, point.minus(eye).normalize(), 5);
      if (hit?.position.equals(ref.position) && FACE_BY_NUMBER[hit.face] === OPPOSITE[side]) return point;
    }
    return null;
  };
  const stuck = await approach(bot, cell, (eye, feet) => !bodyInside(feet, cell) && Boolean(visibleFace(eye)));
  if (stuck) return stuck;
  await bot.equip(item, 'hand');
  await bot.lookAt(visibleFace(eyeOf(bot.entity.position)), true);
  await bot.waitForTicks(3);
  bot.activateItem();
  await bot.waitForTicks(6);
  const now = bot.blockAt(cell);
  return isSource(now) ? { ok: true, block: facts(now) } : { ok: false, reason: 'rejected', block: facts(now) };
}

module.exports = async function place(bot, pos, itemName, want = {}) {
  const cell = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
  const item = bot.inventory.items().find((i) => i.name === itemName);
  if (!item) return { ok: false, reason: 'missing_item', item: itemName };
  const existing = bot.blockAt(cell);
  if (!existing) return { ok: false, reason: 'not_loaded' };
  if (!REPLACEABLE.test(existing.name)) return { ok: false, reason: 'occupied', block: facts(existing) };
  if (/^(water|lava)_bucket$/.test(itemName)) return pour(bot, cell, item);

  // 这件物品放下去可能叫什么：torch 贴墙就成了 wall_torch
  const wallName = itemName.replace(/([a-z]+)$/, 'wall_$1');
  const names = CROPS[itemName] ? [CROPS[itemName]] : [itemName, wallName, ...(OTHER_NAMES[itemName] || [])].filter((n) => bot.registry.blocksByName[n]);
  const supported = new Set(names.flatMap((n) => bot.registry.blocksByName[n].states.map((s) => s.name)));
  if (/_slab$/.test(itemName) && want.half) want = { ...want, type: want.half, half: undefined };
  const wanted = Object.entries(want).filter(([, v]) => v !== undefined);
  for (const [k] of wanted) if (!supported.has(k)) return { ok: false, reason: 'unsupported', state: k, supported: [...supported] };
  const vertical = want.half || (['top', 'bottom'].includes(want.type) ? want.type : undefined);

  // 点哪个邻居，才能得到想要的结果
  const { facing, axis } = want;
  const sideWorks = (side) => {
    if (CROPS[itemName]) return side === 'down';
    if (axis && !{ x: ['east', 'west'], y: ['up', 'down'], z: ['north', 'south'] }[axis].includes(side)) return false;
    if (vertical === 'top' && side === 'down') return false;
    if (vertical === 'bottom' && side === 'up') return false;
    if (facing && (STICKS_TO_FACE.test(itemName) || names.includes(wallName))) return side === OPPOSITE[facing];
    if (facing && itemName === 'hopper') return side === facing;
    if (facing && /_trapdoor$/.test(itemName)) return ['up', 'down', OPPOSITE[facing]].includes(side);
    return true;
  };
  const sides = Object.keys(DIRS).filter(sideWorks);
  const options = sides.map((side) => ({ side, ref: bot.blockAt(cell.plus(DIRS[side])) }))
    .filter(({ ref }) => ref && !REPLACEABLE.test(ref.name) && ref.boundingBox === 'block')
    .filter(({ ref }) => !CROPS[itemName] || ref.name === 'farmland');
  if (!options.length) return { ok: false, reason: 'no_support', need: CROPS[itemName] ? ['farmland below'] : sides };
  const { side, ref } = options.find((o) => !OPENS_ON_CLICK.test(o.ref.name)) || options[0];
  const face = DIRS[OPPOSITE[side]];

  const point = cell.offset(0.5, 0.5, 0.5).plus(DIRS[side].scaled(0.5));
  const solid = !CROPS[itemName] && bot.registry.blocksByName[names[0]].boundingBox === 'block';
  const stuck = await approach(bot, cell, (eye, feet) => eye.distanceTo(point) <= 4 && !(solid && bodyInside(feet, cell)));
  if (stuck) return stuck;

  await bot.equip(item, 'hand');
  if (facing && !STICKS_TO_FACE.test(itemName)) {
    const look = FACES_ME.test(itemName) ? OPPOSITE[facing] : facing;
    if (look === 'up' || look === 'down') await bot.look(bot.entity.yaw, look === 'up' ? Math.PI / 2 : -Math.PI / 2, true);
    else await bot.look(YAW[look], 0, true);
  } else {
    await bot.lookAt(point, true);
  }
  await bot.waitForTicks(2); // 转头要到下一个 tick 才真正发给服务器

  const sneak = OPENS_ON_CLICK.test(ref.name);
  if (sneak) {
    bot.setControlState('sneak', true);
    await bot.waitForTicks(2);
  }
  let refused = false;
  try {
    await bot._placeBlockWithOptions(ref, face, { half: vertical, forceLook: 'ignore', swingArm: 'right' });
  } catch (e) {
    if (e.name === 'Interrupted') throw e;
    refused = true;
  } finally {
    if (sneak) bot.setControlState('sneak', false);
  }
  await bot.waitForTicks(2);

  const block = facts(bot.blockAt(cell));
  if (refused || !names.includes(block.name)) return { ok: false, reason: 'rejected', block };
  const wrong = wanted.some(([k, v]) => String(block[k]) !== String(v));
  return wrong ? { ok: false, reason: 'wrong_state', wanted: Object.fromEntries(wanted), block } : { ok: true, block };
};
