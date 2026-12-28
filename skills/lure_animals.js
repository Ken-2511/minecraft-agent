// @description 手持诱饵从外面引新动物到指定地点或主人身边（自动跳过已在目的地的动物并收起诱饵），支持 args: { query, destination, count }（query 传 MC 英文实体 ID 如 'chicken'/'cow'）

const rawQuery = args?.query;
const destName = String(args?.destination || '').trim();
const targetCount = Math.max(1, Math.min(5, Number(args?.count) || 1));

const BAITS = {
  cow: ['wheat'],
  sheep: ['wheat'],
  pig: ['carrot', 'potato', 'beetroot'],
  chicken: ['wheat_seeds', 'melon_seeds', 'pumpkin_seeds', 'beetroot_seeds'],
};
const allBaits = new Set(Object.values(BAITS).flat());

const inv = api.getInventory();
const queryIds = rawQuery
  ? (Array.isArray(rawQuery) ? rawQuery : String(rawQuery).split(',')).map((s) => String(s || '').trim().toLowerCase().replace(/^minecraft:/, '')).filter(Boolean)
  : ['cow', 'sheep', 'pig', 'chicken'];
const query = queryIds.join(',');
const candidates = queryIds.filter((n) => BAITS[n]);

const lureable = candidates.filter((a) => BAITS[a].some((b) => (inv[b] || 0) > 0));
if (lureable.length === 0) {
  return { ok: false, error: '背包缺少对应诱饵（牛/羊需wheat，猪需carrot/potato，鸡需seeds）' };
}

const getDest = () => {
  if (destName) {
    const wp = api.getPlace(destName);
    if (wp) return { x: wp.x, y: wp.y, z: wp.z, label: wp.name };
  }
  const owner = api.getOwnerPos();
  return owner ? { x: owner.x, y: owner.y, z: owner.z, label: 'owner' } : null;
};

let dest = getDest();
if (!dest) return { ok: false, error: `找不到目的地: ${destName || 'owner'}` };

const putAwayBait = async () => {
  if (allBaits.has(api.heldItem())) await api.unequip();
};

const lureSet = new Set(lureable);
const broughtIds = new Set();
const broughtAnimals = [];
const roamOffsets = [[24, 0], [0, 24], [-24, 0], [0, -24]];
const deadline = Date.now() + 54000;

try {
  for (let n = 0; n < targetCount && !api.isCancelled() && Date.now() < deadline; n++) {
    await putAwayBait();
    dest = getDest() || dest;

    const findTarget = () => api.findEntities(50).find(
      (e) => lureSet.has(e.name) && !broughtIds.has(e.id) && Math.hypot(e.x - dest.x, e.z - dest.z) > 7.5
    );

    let animal = findTarget();
    for (let r = 0; !animal && r < roamOffsets.length && !api.isCancelled() && Date.now() < deadline; r++) {
      const [dx, dz] = roamOffsets[r];
      try { await api.gotoXZ(dest.x + dx, dest.z + dz); } catch {}
      animal = findTarget();
    }
    if (!animal) break;

    try { await api.goto(animal.x, animal.y, animal.z, 3.5); } catch {}
    const curInv = api.getInventory();
    const bait = BAITS[animal.name].find((b) => (curInv[b] || 0) > 0);
    if (!bait) break;

    await api.equip(bait);
    await api.lookAt(animal.x, animal.y + 1, animal.z);
    await api.sleep(800);

    let lost = 0;
    let arrived = false;
    while (!api.isCancelled() && Date.now() < deadline) {
      if (api.heldItem() !== bait) await api.equip(bait);
      dest = getDest() || dest;
      const now = api.findEntities(50).find((e) => e.id === animal.id);
      if (!now) break;

      if (Math.hypot(now.x - dest.x, now.z - dest.z) <= 5.5) {
        arrived = true;
        break;
      }

      const bp = api.getPos();
      if (Math.hypot(now.x - bp.x, now.z - bp.z) > 6.5) {
        lost++;
        if (lost > 6) break;
        try { await api.goto(now.x, now.y, now.z, 3); } catch {}
        await api.sleep(600);
        continue;
      }
      lost = 0;

      const dx = dest.x - bp.x;
      const dz = dest.z - bp.z;
      const horiz = Math.hypot(dx, dz);
      const step = Math.min(5, horiz);
      const nx = Math.round(bp.x + (horiz > 0.1 ? (dx / horiz) * step : 0));
      const nz = Math.round(bp.z + (horiz > 0.1 ? (dz / horiz) * step : 0));
      try { await api.goto(nx, dest.y, nz, 1.5); } catch { try { await api.gotoXZ(nx, nz); } catch {} }
      await api.sleep(600);
    }

    if (arrived) {
      broughtIds.add(animal.id);
      broughtAnimals.push(animal.name);
    }
  }
} finally {
  await putAwayBait();
}

if (broughtAnimals.length === 0) return { ok: false, brought: 0, error: `未找到或未能带回新的 ${query || lureable.join('/')}` };
return { ok: true, brought: broughtAnimals.length, destination: dest.label, animals: broughtAnimals };
