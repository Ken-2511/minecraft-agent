const { Vec3 } = require('vec3');
const Move = require('mineflayer-pathfinder/lib/move');

const MAX_REGION = 600; // give up proving anything once the area around the goal is this large
const JUMP_REACH = 4;
const DROP_REACH = 4;
const WATER_DROP_REACH = 20;

/**
 * Proves that a goal cannot be reached, by exploring from the goal's side. Searching from the bot's side never
 * finishes outdoors, whereas a sealed room or gateless pen is small. Returns true only when certain; false means
 * "reachable or unknown".
 */
async function isSealedOff(bot, movements, goal, isAborted) {
  if (!Number.isFinite(goal?.x) || !Number.isFinite(goal?.y) || !Number.isFinite(goal?.z) || !Number.isFinite(goal?.rangeSq)) return false;
  const loaded = (x, y, z) => Boolean(bot.blockAt(new Vec3(x, y, z), false));
  const standable = (x, y, z) => {
    const cell = { x, y, z };
    const feet = movements.getBlock(cell, 0, 0, 0);
    if (!feet.safe && !feet.liquid) return false;
    if (!movements.getBlock(cell, 0, 1, 0).safe) return false;
    return feet.liquid || feet.climbable || movements.getBlock(cell, 0, -1, 0).physical;
  };
  let sliceStart = Date.now();
  const breathe = async () => {
    if (Date.now() - sliceStart < 8) return;
    await new Promise((r) => setImmediate(r));
    sliceStart = Date.now();
  };

  const region = new Map();
  const key = (x, y, z) => `${x},${y},${z}`;
  const r = Math.ceil(Math.sqrt(goal.rangeSq));
  if (r > 6) return false;
  for (let x = goal.x - r; x <= goal.x + r; x++) {
    for (let y = goal.y - r; y <= goal.y + r; y++) {
      for (let z = goal.z - r; z <= goal.z + r; z++) {
        if (!goal.isEnd(new Vec3(x, y, z))) continue;
        if (!loaded(x, y, z)) return false;
        if (standable(x, y, z)) region.set(key(x, y, z), new Move(x, y, z, 0, 0));
      }
    }
  }

  // 1) Everything one can walk to from the goal. Leaving is possible -> not sealed.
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

  // 2) One-way entrances: somewhere outside from which a single step, jump or drop lands inside (e.g. a pit).
  const checked = new Set();
  for (const cell of region.values()) {
    const inWater = movements.getBlock(cell, 0, 0, 0).liquid;
    for (let dx = -JUMP_REACH; dx <= JUMP_REACH; dx++) {
      for (let dz = -JUMP_REACH; dz <= JUMP_REACH; dz++) {
        const adjacent = Math.abs(dx) <= 1 && Math.abs(dz) <= 1;
        const top = inWater && adjacent ? WATER_DROP_REACH : DROP_REACH;
        for (let dy = -1; dy <= top; dy++) {
          const [x, y, z] = [cell.x + dx, cell.y + dy, cell.z + dz];
          const k = key(x, y, z);
          if (region.has(k) || checked.has(k)) continue;
          checked.add(k);
          if (isAborted()) return false;
          await breathe();
          if (!loaded(x, y, z)) return false;
          if (!standable(x, y, z)) continue;
          if (movements.getNeighbors(new Move(x, y, z, 0, 0)).some((n) => region.has(key(n.x, n.y, n.z)))) return false;
        }
      }
    }
  }
  return true;
}

module.exports = { isSealedOff };
