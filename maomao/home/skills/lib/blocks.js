// 方块清单：世界和图纸都用这一种文本文件，一行一个方块，写法和 /setblock 一样：
//
//   # scan 12 63 -30 18 68 -24          # 开头的是注释；这一行说明范围，范围里没写到的格子就是空气
//   12 64 -30 oak_log[axis=y]
//   14 64 -29 chest[facing=south,type=single,waterlogged=false]
const fs = require('fs');

const AIR = /^(cave_|void_)?air$/;

function parseBlock(text) {
  const m = /^(?:minecraft:)?([a-z0-9_]+)(?:\[([^\]]*)\])?$/.exec(text);
  if (!m) throw new Error(`看不懂这个方块: ${text}   应该像 chest[facing=south]`);
  const props = {};
  for (const pair of (m[2] || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [k, v] = pair.split('=').map((s) => s.trim());
    if (!v) throw new Error(`看不懂这个状态: ${pair}   应该像 facing=south`);
    props[k] = v;
  }
  return { name: m[1], props };
}

const formatBlock = ({ name, props }) => {
  const states = Object.entries(props).map(([k, v]) => `${k}=${v}`).join(',');
  return states ? `${name}[${states}]` : name;
};
const fromWorld = (block) => ({ name: block.name, props: Object.fromEntries(Object.entries(block.getProperties()).map(([k, v]) => [k, String(v)]).sort()) });

// → {cells: Map('x y z' → '方块[状态]'), range: [x1, y1, z1, x2, y2, z2]}
function read(file) {
  const cells = new Map();
  let range = null;
  const grow = (x1, y1, z1, x2 = x1, y2 = y1, z2 = z1) => {
    range = range ? [Math.min(range[0], x1), Math.min(range[1], y1), Math.min(range[2], z1), Math.max(range[3], x2), Math.max(range[4], y2), Math.max(range[5], z2)] : [x1, y1, z1, x2, y2, z2];
  };
  fs.readFileSync(file === '-' ? 0 : file, 'utf8').split('\n').forEach((raw, i) => {
    const line = raw.trim();
    const where = `${file}:${i + 1}`;
    const header = /^#\s*scan((?:\s+-?\d+){6})\s*$/.exec(line);
    if (header) {
      const n = header[1].trim().split(/\s+/).map(Number);
      return grow(Math.min(n[0], n[3]), Math.min(n[1], n[4]), Math.min(n[2], n[5]), Math.max(n[0], n[3]), Math.max(n[1], n[4]), Math.max(n[2], n[5]));
    }
    if (!line || line.startsWith('#')) return undefined;
    const m = /^(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(\S.*)$/.exec(line);
    if (!m) throw new Error(`${where}: 看不懂 "${line}"   应该是 x y z 方块[状态]`);
    let block;
    try { block = formatBlock(parseBlock(m[4])); } catch (e) { throw new Error(`${where}: ${e.message}`); }
    const key = `${m[1]} ${m[2]} ${m[3]}`;
    if (cells.has(key) && cells.get(key) !== block) throw new Error(`${where}: ${key} 写了两种方块: ${cells.get(key)} 和 ${block}`);
    cells.set(key, block);
    return grow(...m.slice(1, 4).map(Number));
  });
  if (!range) throw new Error(`${file}: 里面没有方块`);
  return { cells, range };
}

// 从下往上，再从北到南，从西到东
const byPlace = (a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0];

module.exports = { AIR, parseBlock, formatBlock, fromWorld, read, byPlace };
