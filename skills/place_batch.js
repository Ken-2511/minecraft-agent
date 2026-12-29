// @description 按共享站位分组批量铺墙/铺地，自动跳过已匹配方块并在时间预算内站定连放，支持 args: { blocks: [[x,y,z],...], itemId, minTimeLeftMs? }

const rawBlocks = Array.isArray(args?.blocks) ? args.blocks : [];
const itemId = String(args?.itemId || '').trim().toLowerCase().replace(/^minecraft:/, '');
const minTimeLeftMs = Math.max(4000, Number(args?.minTimeLeftMs) || 8000);

if (rawBlocks.length === 0) {
  return { ok: false, status: 'failed', reason: 'empty_blocks', error: '请传入 args.blocks: [[x,y,z], ...]' };
}

const PASSABLE = new Set([
  'air', 'cave_air', 'void_air', 'short_grass', 'tall_grass', 'fern', 'large_fern',
  'torch', 'wall_torch', 'soul_torch', 'vine', 'snow',
]);
const isPassable = (b) => !b || b.boundingBox === 'empty' || PASSABLE.has(b.name);
const isSolid = (b) => Boolean(b && !isPassable(b) && b.boundingBox === 'block');

// Normalize & deduplicate coordinates
const seen = new Set();
const targets = [];
for (const pt of rawBlocks) {
  const x = Math.floor(Array.isArray(pt) ? pt[0] : pt.x);
  const y = Math.floor(Array.isArray(pt) ? pt[1] : pt.y);
  const z = Math.floor(Array.isArray(pt) ? pt[2] : pt.z);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
  const k = `${x},${y},${z}`;
  if (seen.has(k)) continue;
  seen.add(k);
  targets.push({ x, y, z, key: k });
}

const alreadyCorrect = [];
const placed = [];
const failed = [];
const pending = [];

for (const t of targets) {
  const cur = api.blockAt(t.x, t.y, t.z);
  if (itemId && cur?.name === itemId) {
    alreadyCorrect.push([t.x, t.y, t.z]);
  } else {
    pending.push(t);
  }
}

const countItem = () => {
  if (!itemId) return Infinity;
  const inv = api.getInventory();
  if (Array.isArray(inv)) {
    return inv.filter((i) => i.name === itemId).reduce((s, i) => s + (Number(i.count) || 0), 0);
  }
  return Number(inv?.[itemId]) || 0;
};

const canReachFrom = (standPos, t) => {
  const ex = standPos.x + 0.5;
  const ey = standPos.y + 1.62;
  const ez = standPos.z + 0.5;
  const dist = Math.hypot(ex - (t.x + 0.5), ey - (t.y + 0.5), ez - (t.z + 0.5));
  if (dist > 4.25) return false;
  // Avoid placing inside own body
  const overlapXZ = Math.abs((standPos.x + 0.5) - (t.x + 0.5)) < 0.85 && Math.abs((standPos.z + 0.5) - (t.z + 0.5)) < 0.85;
  const overlapY = standPos.y <= t.y + 0.5 && standPos.y + 1.8 >= t.y;
  return !(overlapXZ && overlapY);
};

const isWalkableStand = (sx, sy, sz) => {
  const floor = api.blockAt(sx, sy - 1, sz);
  const b1 = api.blockAt(sx, sy, sz);
  const b2 = api.blockAt(sx, sy + 1, sz);
  return isSolid(floor) && isPassable(b1) && isPassable(b2);
};

const pickBestStand = (anchor, rest, curPos) => {
  let best = null;
  let bestScore = -Infinity;
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      if (dx === 0 && dz === 0) continue;
      for (let dy = -2; dy <= 1; dy++) {
        const sx = anchor.x + dx;
        const sy = anchor.y + dy;
        const sz = anchor.z + dz;
        const cand = { x: sx, y: sy, z: sz };
        if (!canReachFrom(cand, anchor)) continue;
        if (!isWalkableStand(sx, sy, sz)) continue;
        let cover = 0;
        for (const r of rest) {
          if (canReachFrom(cand, r)) cover++;
        }
        const moveDist = curPos ? Math.hypot(sx - curPos.x, sy - curPos.y, sz - curPos.z) : 0;
        const score = cover * 10 - moveDist * 0.8;
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
    }
  }
  return best;
};

let moves = 0;
let status = 'done';
let reason = 'completed';
const retryCount = new Map();

while (pending.length > 0) {
  if (api.isCancelled()) {
    status = 'cancelled';
    reason = 'cancelled';
    break;
  }
  if (api.timeLeftMs() < minTimeLeftMs) {
    status = 'yielded';
    reason = 'time_budget';
    break;
  }
  if (countItem() <= 0) {
    status = 'blocked';
    reason = 'missing_item';
    break;
  }

  // Phase 1: Place every currently reachable block without moving (sorted closest-first, lower-y first)
  let placedThisSpot = 0;
  let progressed = true;
  while (progressed && pending.length > 0) {
    progressed = false;
    if (api.isCancelled() || api.timeLeftMs() < minTimeLeftMs || countItem() <= 0) break;

    const pos = api.getPos();
    if (!pos) break;
    const reachableIdx = [];
    for (let i = 0; i < pending.length; i++) {
      if (canReachFrom(pos, pending[i])) reachableIdx.push(i);
    }
    if (reachableIdx.length === 0) break;

    // Sort lower Y first (so upper blocks get support), then closer first
    reachableIdx.sort((a, b) => {
      const ta = pending[a], tb = pending[b];
      if (ta.y !== tb.y) return ta.y - tb.y;
      const da = Math.hypot(ta.x - pos.x, ta.z - pos.z);
      const db = Math.hypot(tb.x - pos.x, tb.z - pos.z);
      return da - db;
    });

    const idx = reachableIdx[0];
    const t = pending[idx];
    const cur = api.blockAt(t.x, t.y, t.z);
    if (itemId && cur?.name === itemId) {
      alreadyCorrect.push([t.x, t.y, t.z]);
      pending.splice(idx, 1);
      progressed = true;
      continue;
    }

    const res = await api.placeBlock(t.x, t.y, t.z, itemId, { noMove: true });
    if (res?.ok) {
      placed.push([t.x, t.y, t.z]);
      pending.splice(idx, 1);
      placedThisSpot++;
      progressed = true;
    } else if (res?.reason === 'missing_item') {
      status = 'blocked';
      reason = 'missing_item';
      break;
    } else if (res?.reason === 'occupied') {
      failed.push({ at: [t.x, t.y, t.z], reason: 'occupied', existing: res.before });
      pending.splice(idx, 1);
      progressed = true;
    } else {
      const tries = (retryCount.get(t.key) || 0) + 1;
      retryCount.set(t.key, tries);
      if (tries >= 2) {
        failed.push({ at: [t.x, t.y, t.z], reason: res?.reason || 'place_failed' });
        pending.splice(idx, 1);
      } else {
        // Move to end so other blocks or a better stand can be tried
        pending.push(pending.splice(idx, 1)[0]);
        break;
      }
    }
  }

  if (status !== 'done' || pending.length === 0) break;
  if (api.timeLeftMs() < minTimeLeftMs) {
    status = 'yielded';
    reason = 'time_budget';
    break;
  }

  // Phase 2: Move ONCE to the standing cell covering the most remaining blocks around the nearest target
  const curPos = api.getPos();
  pending.sort((a, b) => {
    if (a.y !== b.y) return a.y - b.y;
    const da = curPos ? Math.hypot(a.x - curPos.x, a.z - curPos.z) : 0;
    const db = curPos ? Math.hypot(b.x - curPos.x, b.z - curPos.z) : 0;
    return da - db;
  });

  const anchor = pending[0];
  const stand = pickBestStand(anchor, pending, curPos);
  if (!stand) {
    failed.push({ at: [anchor.x, anchor.y, anchor.z], reason: 'no_valid_stand' });
    pending.shift();
    continue;
  }

  const mv = await api.goto(stand.x, stand.y, stand.z, 0.8, { timeoutMs: 5500 });
  moves++;
  if (!mv?.ok) {
    // Try direct fallback move near anchor once; if still unreachable, record failure and skip
    const mv2 = await api.goto(anchor.x, anchor.y, anchor.z, 2.5, { timeoutMs: 4500 });
    moves++;
    if (!mv2?.ok && placedThisSpot === 0) {
      failed.push({ at: [anchor.x, anchor.y, anchor.z], reason: mv?.reason || 'move_failed' });
      pending.shift();
    }
  }
}

return {
  ok: status === 'done' && failed.length === 0,
  status,
  reason,
  placedCount: placed.length,
  alreadyCorrectCount: alreadyCorrect.length,
  failedCount: failed.length,
  remainingCount: pending.length,
  moves,
  failed: failed.slice(0, 20),
  remaining: pending.slice(0, 20).map((t) => [t.x, t.y, t.z]),
};
