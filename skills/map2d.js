// @description 绘制周围 2D 俯视字符地形图与相对高度图（区分静态水源 ~ 与流动水 w），用于建房/倒水/施工前后全局验收
// @args {radius?: number}

const me = api.self();
if (!me?.pos) return { ok: false, error: '无法获取当前坐标' };

const pos = me.pos;
const owner = me.owner;
const radius = Math.max(2, Math.min(10, Number(args?.radius) || 6));
const floorRefY = pos.y - 1;

const PASSABLE = new Set([
  'air', 'cave_air', 'void_air', 'short_grass', 'tall_grass', 'fern', 'large_fern',
  'torch', 'wall_torch', 'soul_torch', 'vine', 'snow', 'wheat', 'carrots', 'potatoes',
  'beetroots', 'dandelion', 'poppy', 'brown_mushroom', 'red_mushroom', 'firefly_bush',
]);
const isPassable = (b) => !b || !b.solid || PASSABLE.has(b.name);

const classify = (blk, above) => {
  const n = blk?.name || '';
  const an = above?.name || '';
  if (n === 'lava') return '!';
  if (n === 'water') return blk.fluid?.source ? '~' : 'w';
  if (n === 'farmland' || an === 'wheat' || an === 'carrots' || an === 'potatoes') return 'F';
  if (n === 'chest' || n === 'trapped_chest' || n === 'barrel' || an === 'chest' || an === 'barrel') return 'C';
  if (n.includes('ore')) return 'O';
  if (n.endsWith('_log') || n.endsWith('_leaves')) return 'T';
  if (n === 'grass_block' || n === 'dirt' || n === 'dirt_path' || n === 'stone' || n === 'cobblestone' || n === 'deepslate' || n === 'sand' || n === 'gravel') return '.';
  return '#';
};

const fmtDy = (dy) => {
  if (dy === null) return ' W';
  if (dy > 9) return '+9';
  if (dy < -9) return '-9';
  return dy > 0 ? `+${dy}` : dy === 0 ? ' 0' : `${dy}`;
};

const terrain = [];
const height = [];

for (let dz = -radius; dz <= radius; dz++) {
  const z = pos.z + dz;
  const tRow = [];
  const hRow = [];

  for (let dx = -radius; dx <= radius; dx++) {
    const x = pos.x + dx;
    let surfaceY = null;
    let surfaceBlk = null;
    let aboveBlk = null;

    for (let y = pos.y + 3; y >= pos.y - 4; y--) {
      const b = api.block({ x, y, z });
      const a1 = api.block({ x, y: y + 1, z });
      const a2 = api.block({ x, y: y + 2, z });
      if (b && !isPassable(b) && isPassable(a1) && isPassable(a2)) {
        surfaceY = y;
        surfaceBlk = b;
        aboveBlk = a1;
        break;
      }
      if (b && (b.name === 'water' || b.name === 'lava') && isPassable(a1)) {
        surfaceY = y;
        surfaceBlk = b;
        aboveBlk = a1;
        break;
      }
    }

    let sym = '#';
    if (x === pos.x && z === pos.z) {
      sym = '@';
    } else if (owner && x === owner.x && z === owner.z) {
      sym = 'P';
    } else if (surfaceBlk) {
      sym = classify(surfaceBlk, aboveBlk);
    } else {
      const eyeBlk = api.block({ x, y: pos.y + 1, z }) || api.block({ x, y: pos.y, z });
      if (eyeBlk?.name?.includes('ore')) sym = 'O';
      else if (eyeBlk?.name?.endsWith('_log') || eyeBlk?.name?.endsWith('_leaves')) sym = 'T';
      else if (eyeBlk?.name === 'chest' || eyeBlk?.name === 'barrel') sym = 'C';
    }

    tRow.push(sym);
    hRow.push(fmtDy(surfaceY === null ? null : surfaceY - floorRefY));
  }

  terrain.push(`z=${z}: ${tRow.join(' ')}`);
  height.push(`z=${z}: ${hRow.join(' ')}`);
}

return {
  origin: pos,
  xRange: [pos.x - radius, pos.x + radius],
  zRange: [pos.z - radius, pos.z + radius],
  legend: '@=me P=owner .=floor ~=water_source w=flowing_water !=lava F=farm C=chest T=tree O=ore #=solid/wall; height=dy vs floor (W=wall)',
  terrain,
  height,
};
