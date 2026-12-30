// @description 按共享站位分组批量铺墙/铺地，自动跳过已匹配方块并在时间预算内站定连放
// @args {blocks: [[x,y,z],...], item: string, minTimeLeftMs?: number}

const rawBlocks = Array.isArray(args?.blocks) ? args.blocks : [];
const itemId = String(args?.item || args?.itemId || '').trim().toLowerCase().replace(/^minecraft:/, '');
const minTimeLeftMs = Math.max(4000, Number(args?.minTimeLeftMs) || 8000);

if (rawBlocks.length === 0 || !itemId) {
  return { ok: false, reason: 'invalid_args', error: '请传入 args: { blocks: [[x,y,z], ...], item: "oak_planks" }' };
}

const PASSABLE = new Set([
  'air', 'cave_air', 'void_air', 'short_grass', 'tall_grass', 'fern', 'large_fern',
  'torch', 'wall_torch', 'soul_torch', 'vine', 'snow',
]);
const isPassable = (b) => !b || !b.solid || PASSABLE.has(b.name);
const isSolid = (b) => Boolean(b && b.solid && !PASSABLE.has(b.name));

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
  const cur = api.block(t);
  if (cur?.name === itemId) alreadyCorrect.push([t.x, t.y, t.z]);
  else pending.push(t);
}

const countItem = () => Number(api.self()?.inv?.[itemId]) || 0;

const canReachFrom = (standPos, t) => {
  const dist = Math.hypot(
    (standPos.x + 0.5) - (t.x + 0.5),
    (standPos.y + 1.62) - (t.y + 0.5),
    (standPos.z + 0.5) - (t.z + 0.5)
  );
  if (dist > 4.25) return false;
  const overlapXZ = Math.abs(standPos.x - t.x) === 0 && Math.abs(standPos.z - t.z) === 0;
  const overlapY = standPos.y <= t.y && standPos.y + 1 >= t.y;
  return !(overlapXZ && overlapY);
};

const isWalkableStand = (sx, sy, sz) => (
  isSolid(api.block({ x: sx, y: sy - 1, z: sz })) &&
  isPassable(api.block({ x: sx, y: sy, z: sz })) &&
  isPassable(api.block({ x: sx, y: sy + 1, z: sz }))
);

const pickBestStand = (anchor, rest, curPos) => {
  let best = null;
  let bestScore = -Infinity;
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      if (dx === 0 && dz === 0) continue;
      for (let dy = -2; dy <= 1; dy++) {
        const cand = { x: anchor.x + dx, y: anchor.y + dy, z: anchor.z + dz };
        if (!canReachFrom(cand, anchor) || !isWalkableStand(cand.x, cand.y, cand.z)) continue;
        let cover = 0;
        for (const r of rest) if (canReachFrom(cand, r)) cover++;
        const moveDist = curPos ? Math.hypot(cand.x - curPos.x, cand.y - curPos.y, cand.z - curPos.z) : 0;
        const score = cover * 10 - moveDist * 0.8;
        if (score > bestScore) { bestScore = score; best = cand; }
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
  if (api.cancelled()) { status = 'cancelled'; reason = 'cancelled'; break; }
  if (api.timeLeft() < minTimeLeftMs) { status = 'yielded'; reason = 'time_budget'; break; }
  if (countItem() <= 0) { status = 'blocked'; reason = 'missing_item'; break; }

  let placedThisSpot = 0;
  let progressed = true;
  while (progressed && pending.length > 0) {
    progressed = false;
    if (api.cancelled() || api.timeLeft() < minTimeLeftMs || countItem() <= 0) break;
    const pos = api.self()?.pos;
    if (!pos) break;

    const reachableIdx = [];
    for (let i = 0; i < pending.length; i++) {
      if (canReachFrom(pos, pending[i])) reachableIdx.push(i);
    }
    if (reachableIdx.length === 0) break;

    reachableIdx.sort((a, b) => {
      const ta = pending[a];
      const tb = pending[b];
      if (ta.y !== tb.y) return ta.y - tb.y;
      return Math.hypot(ta.x - pos.x, ta.z - pos.z) - Math.hypot(tb.x - pos.x, tb.z - pos.z);
    });

    const idx = reachableIdx[0];
    const t = pending[idx];
    if (api.block(t)?.name === itemId) {
      alreadyCorrect.push([t.x, t.y, t.z]);
      pending.splice(idx, 1);
      progressed = true;
      continue;
    }

    const res = await api.place(t, itemId, { noMove: true });
    if (res.ok) {
      placed.push([t.x, t.y, t.z]);
      pending.splice(idx, 1);
      placedThisSpot++;
      progressed = true;
    } else if (res.reason === 'missing_item') {
      status = 'blocked';
      reason = 'missing_item';
      break;
    } else if (res.reason === 'occupied') {
      failed.push({ at: [t.x, t.y, t.z], reason: 'occupied', existing: res.before });
      pending.splice(idx, 1);
      progressed = true;
    } else {
      const tries = (retryCount.get(t.key) || 0) + 1;
      retryCount.set(t.key, tries);
      if (tries >= 2) {
        failed.push({ at: [t.x, t.y, t.z], reason: res.reason || 'place_failed' });
        pending.splice(idx, 1);
      } else {
        pending.push(pending.splice(idx, 1)[0]);
        break;
      }
    }
  }

  if (status !== 'done' || pending.length === 0) break;
  if (api.timeLeft() < minTimeLeftMs) { status = 'yielded'; reason = 'time_budget'; break; }

  const curPos = api.self()?.pos;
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

  const mv = await api.goto(stand, { exact: true, timeoutMs: 5500 });
  moves++;
  if (!mv.ok) {
    const mv2 = await api.goto(anchor, { range: 2.5, timeoutMs: 4500 });
    moves++;
    if (!mv2.ok && placedThisSpot === 0) {
      failed.push({ at: [anchor.x, anchor.y, anchor.z], reason: mv.reason || 'move_failed' });
      pending.shift();
    }
  }
}

return {
  status,
  reason,
  placedCount: placed.length,
  alreadyCorrectCount: alreadyCorrect.length,
  failedCount: failed.length,
  remainingCount: pending.length,
  moves,
  failed: failed.slice(0, 15),
  remaining: pending.slice(0, 15).map((t) => [t.x, t.y, t.z]),
};
