// 照相机：从镜头向每个像素射一条光线，碰到哪一格就用游戏自己的模型和贴图上色。纯 JavaScript，不用显卡。
//
//   const camera = new Camera(cells);         cells: Map('x y z' → '方块[状态]')，见 blocks.js
//   camera.shoot({from: [x, y, z], look: [x, y, z], width, height, fov}) → {width, height, data}（RGBA）
//
// 告示牌、旗帜、头颅、潜影盒只画个大概的形状；动物和掉落物不画。
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const { parseBlock } = require('./blocks');

const VERSION = '26.1';
const SKY = [142, 185, 240];
const SUN = (() => { const v = [0.45, 1, 0.3]; const l = Math.hypot(...v); return v.map((x) => x / l); })(); // from the south-east, high up
const TINTS = { grass: [145, 189, 89], leaves: [119, 171, 47], spruce: [97, 153, 97], birch: [128, 167, 85], water: [63, 118, 228], redstone: [220, 30, 10] };
const FACES = ['west', 'east', 'down', 'up', 'north', 'south']; // axis * 2 + (0 low side, 1 high side)
const FACE_LIGHT = { up: 1, down: 0.55, north: 0.78, south: 0.86, west: 0.7, east: 0.74 };

const short = (ref) => (typeof ref === 'object' ? ref.sprite : ref).replace(/^minecraft:/, '').replace(/^block\//, '');

class Assets {
  constructor(dir) {
    this.dir = dir;
    this.states = JSON.parse(fs.readFileSync(path.join(dir, 'blocks_states.json'), 'utf8'));
    this.models = JSON.parse(fs.readFileSync(path.join(dir, 'blocks_models.json'), 'utf8'));
    this.images = new Map();
  }

  image(name) { // 'oak_planks' or 'entity/chest/normal'
    if (!this.images.has(name)) {
      const file = path.join(this.dir, name.startsWith('entity/') ? '' : 'blocks', `${name}.png`);
      let img = null;
      if (fs.existsSync(file)) {
        const { width, height, data } = PNG.sync.read(fs.readFileSync(file));
        img = { width, height: name.startsWith('entity/') ? height : Math.min(height, width), data }; // animated ones: first frame
      }
      this.images.set(name, img);
    }
    return this.images.get(name);
  }

  model(ref) {
    const own = this.models[short(ref)];
    if (!own) return { textures: {}, elements: [] };
    const parent = own.parent ? this.model(own.parent) : { textures: {}, elements: [] };
    return { textures: { ...parent.textures, ...own.textures }, elements: own.elements || parent.elements };
  }
}

const matches = (when, props) => {
  if (!when) return true;
  if (when.OR) return when.OR.some((w) => matches(w, props));
  if (when.AND) return when.AND.every((w) => matches(w, props));
  return Object.entries(when).every(([k, v]) => String(v).split('|').includes(String(props[k])));
};
const first = (v) => (Array.isArray(v) ? v[0] : v);

function defaultUv(face, [x1, y1, z1], [x2, y2, z2]) {
  return {
    down: [x1, 16 - z2, x2, 16 - z1], up: [x1, z1, x2, z2], north: [16 - x2, 16 - y2, 16 - x1, 16 - y1],
    south: [x1, 16 - y2, x2, 16 - y1], west: [z1, 16 - y2, z2, 16 - y1], east: [16 - z2, 16 - y2, 16 - z1, 16 - y1],
  }[face];
}

const tintOf = (name) => {
  if (name === 'redstone_wire') return TINTS.redstone;
  if (/spruce_leaves/.test(name)) return TINTS.spruce;
  if (/birch_leaves/.test(name)) return TINTS.birch;
  if (/leaves|vine|lily_pad/.test(name)) return TINTS.leaves;
  return TINTS.grass;
};

// Blocks the game draws with code instead of a model. Same boxes and texture offsets as the game's own code.
// A box unfolds in the texture as: [down][up] in the first row (depth high), [west][north][east][south] below it
const YAW = { south: 0, west: 90, north: 180, east: 270 };
function codeBox(image, [x, y, z], [w, h, d], [u, v]) {
  const [u1, u2, u3, u4, u5] = [u + d, u + d + w, u + d + 2 * w, u + 2 * d + w, u + 2 * d + 2 * w];
  const [v1, v2] = [v + d, v + d + h];
  const uv = {
    down: [u1, v, u2, v1], up: [u2, v1, u3, v],
    west: [u1, v2, u, v1], north: [u2, v2, u1, v1], east: [u4, v2, u2, v1], south: [u5, v2, u4, v1],
  };
  return { from: [x, y, z], to: [x + w, y + h, z + d], faces: Object.fromEntries(FACES.map((f) => [f, { image, uv: uv[f].map((c) => c * 16 / image.width) }])) };
}
function codeDrawn(name, props, assets) {
  if (/chest$/.test(name)) {
    const metal = name.match(/(exposed_|weathered_|oxidized_)?copper/)?.[0].replace(/^(\w+)_copper$/, 'copper_$1');
    const kind = name === 'ender_chest' ? 'ender' : name === 'trapped_chest' ? 'trapped' : metal || 'normal';
    const half = props.type === 'left' || props.type === 'right' ? props.type : null;
    const image = assets.image(`entity/chest/${kind}${half ? `_${half}` : ''}`);
    const [x, w] = half === 'left' ? [0, 15] : half === 'right' ? [1, 15] : [1, 14];
    const [lockX, lockW] = half === 'left' ? [0, 1] : half === 'right' ? [15, 1] : [7, 2];
    return [{ x: 0, y: YAW[props.facing], boxes: [
      codeBox(image, [x, 0, 1], [w, 10, 14], [0, 19]),
      codeBox(image, [x, 9, 1], [w, 5, 14], [0, 0]), // lid
      codeBox(image, [lockX, 7, 15], [lockW, 4, 1], [0, 0]),
    ] }];
  }
  if (/_bed$/.test(name)) {
    const image = assets.image(`entity/bed/${name.replace(/_bed$/, '')}`);
    const head = props.part === 'head';
    const y = (YAW[props.facing] + 180) % 360;
    const z = head ? 0 : 13; // the outer end, where the legs are
    return [
      { x: 270, y, boxes: [codeBox(image, [0, 0, 7], [16, 16, 6], [0, head ? 0 : 22])] }, // drawn standing up, then laid down
      { x: 0, y, boxes: [codeBox(image, [0, 0, z], [3, 3, 3], [50, head ? 6 : 0]), codeBox(image, [13, 0, z], [3, 3, 3], [50, head ? 18 : 12])] },
    ];
  }
  return null;
}

// Everything a block state is made of, ready for rays: boxes in 0..16 plus how the whole model is turned
function compile(text, assets) {
  const { name, props } = parseBlock(text);
  if (/(^|_)air$|^(barrier|light|structure_void|moving_piston)$/.test(name)) return null;
  if (/^(water|bubble_column|lava)$/.test(name)) {
    const lava = name === 'lava';
    const image = assets.image(lava ? 'lava_still' : 'water_still');
    const top = Number(props.level || 0) === 0 || Number(props.level) >= 8 ? 14.2 : Math.max(2, 14 - Number(props.level) * 1.7);
    return { liquid: name, parts: [{ x: 0, y: 0, boxes: [{ from: [0, 0, 0], to: [16, top, 16], faces: Object.fromEntries(FACES.map((f) => [f, { image, uv: [0, 0, 16, 16], tint: lava ? null : TINTS.water, alpha: lava ? 1 : 0.62 }])) }] }] };
  }
  const drawn = codeDrawn(name, props, assets);
  let picks = [];
  if (!drawn) {
    const s = assets.states[name];
    if (s?.variants) {
      const key = Object.keys(s.variants).find((k) => k === '' || k.split(',').every((kv) => { const [a, b] = kv.split('='); return String(props[a]) === b; }));
      if (key !== undefined) picks = [first(s.variants[key])];
    } else if (s?.multipart) picks = s.multipart.filter((p) => matches(p.when, props)).map((p) => first(p.apply));
  }
  const parts = drawn || picks.map((pick) => {
    const model = assets.model(pick.model);
    const resolve = (ref) => {
      let r = ref;
      for (let i = 0; i < 9 && r !== undefined; i++) {
        r = typeof r === 'object' ? r.sprite : r;
        const key = r.replace(/^#/, '');
        if (!r.startsWith('#') && !(key in model.textures)) return short(r);
        r = model.textures[key];
      }
      return null;
    };
    const boxes = model.elements.map((e) => {
      const rot = e.rotation && e.rotation.angle ? e.rotation : null;
      return {
        from: e.from, to: e.to, noShade: e.shade === false,
        rot: rot && { axis: 'xyz'.indexOf(rot.axis), origin: rot.origin, cos: Math.cos(rot.angle * Math.PI / 180), sin: Math.sin(rot.angle * Math.PI / 180), rescale: rot.rescale },
        faces: Object.fromEntries(Object.entries(e.faces).map(([f, face]) => [f, {
          image: assets.image(resolve(face.texture) || ''), uv: face.uv || defaultUv(f, e.from, e.to), turn: (face.rotation || 0) / 90,
          tint: face.tintindex !== undefined ? tintOf(name) : null,
        }])),
      };
    });
    return { x: pick.x || 0, y: pick.y || 0, uvlock: pick.uvlock, boxes };
  }).filter((p) => p.boxes.length);

  if (!parts.length) { // signs, heads, banners…: their outline in their particle texture
    const pick = picks[0] && assets.model(picks[0].model);
    const image = assets.image(pick?.textures?.particle ? short(pick.textures.particle) : 'oak_planks') || assets.image('oak_planks');
    const known = outline(name, props);
    const shapes = known?.length ? known : [[0.25, 0, 0.25, 0.75, 0.9, 0.75]];
    parts.push({ x: 0, y: 0, boxes: shapes.map((s) => {
      const [from, to] = [s.slice(0, 3).map((v) => v * 16), s.slice(3).map((v) => v * 16)];
      return { from, to, faces: Object.fromEntries(FACES.map((f) => [f, { image, uv: defaultUv(f, from, to) }])) };
    }) });
  }
  // Whole opaque cubes stop light and need no fine test
  const solid = parts.length === 1 && parts[0].boxes.some((b) => !b.rot && b.from.every((v) => v === 0) && b.to.every((v) => v === 16)
    && FACES.every((f) => b.faces[f]?.image && opaque(b.faces[f].image)));
  return { parts, solid };
}
let Block;
function outline(name, props) {
  Block ||= require('prismarine-block')(require('prismarine-registry')(VERSION));
  try { return Block.fromProperties(name, props, 0).shapes; } catch { return null; }
}
function opaque(img) {
  if (img.opaque === undefined) {
    img.opaque = true;
    for (let i = 3; i < img.width * img.height * 4; i += 4) if (img.data[i] < 250) { img.opaque = false; break; }
  }
  return img.opaque;
}

// Undo a model's turn, for points relative to its middle: y in steps of 90 (north → east), then x (north → down)
function unturn(v, part) {
  let [x, y, z] = v;
  for (let a = part.y; a > 0; a -= 90) [x, z] = [z, -x];
  for (let a = part.x; a > 0; a -= 90) [y, z] = [-z, y];
  return [x, y, z];
}
function turnFace(face, part) { // which way a face of the model points in the world
  const i = FACES.indexOf(face);
  let v = [0, 0, 0];
  v[i >> 1] = i & 1 ? 1 : -1;
  for (let a = part.x; a > 0; a -= 90) v = [v[0], v[2], -v[1]];
  for (let a = part.y; a > 0; a -= 90) v = [-v[2], v[1], v[0]];
  const axis = v.findIndex((c) => c !== 0);
  return FACES[axis * 2 + (v[axis] > 0 ? 1 : 0)];
}

function sample(face, name, p, from, to, uvlockUv) {
  const f = (v, a, b) => (b === a ? 0.5 : Math.min(0.9999, Math.max(0, (v - a) / (b - a))));
  let u; let v;
  if (uvlockUv) [u, v] = uvlockUv;
  else {
    switch (name) {
      case 'north': u = 1 - f(p[0], from[0], to[0]); v = 1 - f(p[1], from[1], to[1]); break;
      case 'south': u = f(p[0], from[0], to[0]); v = 1 - f(p[1], from[1], to[1]); break;
      case 'west': u = f(p[2], from[2], to[2]); v = 1 - f(p[1], from[1], to[1]); break;
      case 'east': u = 1 - f(p[2], from[2], to[2]); v = 1 - f(p[1], from[1], to[1]); break;
      case 'up': u = f(p[0], from[0], to[0]); v = f(p[2], from[2], to[2]); break;
      default: u = f(p[0], from[0], to[0]); v = 1 - f(p[2], from[2], to[2]);
    }
    for (let i = 0; i < (face.turn || 0); i++) [u, v] = [v, 1 - u];
    u = (face.uv[0] + (face.uv[2] - face.uv[0]) * u) / 16;
    v = (face.uv[1] + (face.uv[3] - face.uv[1]) * v) / 16;
  }
  const img = face.image;
  const px = Math.min(img.width - 1, Math.max(0, Math.floor(u * img.width)));
  const py = Math.min(img.height - 1, Math.max(0, Math.floor(v * img.height)));
  const i = (py * img.width + px) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

// Where a ray meets the pieces of one block. o: origin relative to the cell in 0..16 units, d: direction.
// Returns hits as {t, color, alpha}, nearest first
function hitBlock(model, o, d) {
  const hits = [];
  for (const part of model.parts) {
    const c = unturn([o[0] - 8, o[1] - 8, o[2] - 8], part);
    const po = [c[0] + 8, c[1] + 8, c[2] + 8];
    const pd = unturn(d, part);
    for (const box of part.boxes) {
      let bo = po; let bd = pd;
      if (box.rot) {
        const { axis, origin, cos, sin, rescale } = box.rot;
        const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
        const back = (v, isPoint) => {
          const r = isPoint ? v.map((x, i) => x - origin[i]) : [...v];
          const [ra, rb] = [r[a] * cos + r[b] * sin, -r[a] * sin + r[b] * cos];
          const k = rescale ? Math.abs(cos) : 1;
          r[a] = ra * k; r[b] = rb * k;
          return isPoint ? r.map((x, i) => x + origin[i]) : r;
        };
        bo = back(po, true); bd = back(pd, false);
      }
      let near = -Infinity; let far = Infinity; let nearFace = 0; let farFace = 0; let miss = false;
      for (let i = 0; i < 3; i++) {
        if (Math.abs(bd[i]) < 1e-9) { if (bo[i] < box.from[i] || bo[i] > box.to[i]) { miss = true; break; } continue; }
        const lo = (box.from[i] - bo[i]) / bd[i]; const hi = (box.to[i] - bo[i]) / bd[i];
        const [enter, leave] = lo < hi ? [lo, hi] : [hi, lo];
        if (enter > near) { near = enter; nearFace = i * 2 + (bd[i] > 0 ? 0 : 1); }
        if (leave < far) { far = leave; farFace = i * 2 + (bd[i] > 0 ? 1 : 0); }
      }
      if (miss || near > far + 1e-7 || far < 1e-6) continue;
      for (const [t, index] of near === far ? [[near, nearFace], [near, farFace]] : [[near, nearFace], [far, farFace]]) {
        if (t < 1e-6) continue;
        const name = FACES[index];
        const face = box.faces[name];
        if (!face?.image) continue;
        const p = [bo[0] + bd[0] * t, bo[1] + bd[1] * t, bo[2] + bd[2] * t];
        const world = turnFace(name, part);
        let lock = null;
        if (part.uvlock) {
          const w = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
          lock = { north: [16 - w[0], 16 - w[1]], south: [w[0], 16 - w[1]], west: [w[2], 16 - w[1]], east: [16 - w[2], 16 - w[1]], up: [w[0], w[2]], down: [w[0], 16 - w[2]] }[world].map((x) => Math.min(0.9999, Math.max(0, x / 16)));
        }
        const [r, g, b, alpha] = sample(face, name, p, box.from, box.to, lock);
        if (alpha < 25) continue;
        const k = box.noShade ? 1 : FACE_LIGHT[world];
        const tint = face.tint || [255, 255, 255];
        hits.push({ t, color: [r * tint[0] / 255 * k, g * tint[1] / 255 * k, b * tint[2] / 255 * k], alpha: face.alpha || alpha / 255, lit: world !== 'down' });
      }
    }
  }
  return hits.sort((x, y) => x.t - y.t);
}

class Camera {
  constructor(cells) {
    const at = [...cells.keys()].map((k) => k.split(' ').map(Number));
    this.min = [0, 1, 2].map((i) => at.reduce((m, p) => Math.min(m, p[i]), Infinity));
    this.max = [0, 1, 2].map((i) => at.reduce((m, p) => Math.max(m, p[i]), -Infinity) + 1);
    this.size = this.min.map((v, i) => this.max[i] - v);
    this.grid = new Uint16Array(this.size[0] * this.size[1] * this.size[2]); // 0 是空气，其余是 models 里的第几个
    const assets = new Assets(require('minecraft-assets')(VERSION).directory);
    this.models = [null];
    const known = new Map();
    for (const [key, text] of cells) {
      if (!known.has(text)) known.set(text, this.models.push(compile(text, assets)) - 1);
      const [x, y, z] = key.split(' ').map(Number);
      this.grid[this.index(x, y, z)] = known.get(text);
    }
  }

  index(x, y, z) { return ((y - this.min[1]) * this.size[2] + (z - this.min[2])) * this.size[0] + (x - this.min[0]); }

  // 沿着光线走。shadow 时只回答有没有东西挡着
  trace(o, d, shadow) {
    let enter = 0; let leave = Infinity;
    for (let i = 0; i < 3; i++) {
      if (Math.abs(d[i]) < 1e-9) { if (o[i] < this.min[i] || o[i] >= this.max[i]) leave = -1; continue; }
      const [a, b] = [(this.min[i] - o[i]) / d[i], (this.max[i] - o[i]) / d[i]];
      enter = Math.max(enter, Math.min(a, b)); leave = Math.min(leave, Math.max(a, b));
    }
    const out = [0, 0, 0];
    let left = 1; // 还剩多少光能穿过去
    if (enter < leave) {
      const start = enter + 1e-6;
      const cell = o.map((v, i) => Math.min(this.max[i] - 1, Math.max(this.min[i], Math.floor(v + d[i] * start))));
      const step = d.map((v) => (v > 0 ? 1 : -1));
      const delta = d.map((v) => (Math.abs(v) < 1e-9 ? Infinity : Math.abs(1 / v)));
      const next = d.map((v, i) => (Math.abs(v) < 1e-9 ? Infinity : (cell[i] + (v > 0 ? 1 : 0) - o[i]) / v));
      let liquid = null;
      while (left > 0.03 && cell.every((v, i) => v >= this.min[i] && v < this.max[i])) {
        const model = this.models[this.grid[this.index(...cell)]];
        if (model && !(model.liquid && model.liquid === liquid)) {
          if (shadow && model.solid) return true;
          for (const hit of hitBlock(model, [(o[0] - cell[0]) * 16, (o[1] - cell[1]) * 16, (o[2] - cell[2]) * 16], d)) {
            if (shadow) { if (hit.alpha > 0.9) return true; continue; }
            let { color } = hit;
            const t = hit.t / 16 - 0.002;
            if (hit.lit && this.trace([o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t], SUN, true)) color = color.map((v) => v * 0.68);
            for (let i = 0; i < 3; i++) out[i] += left * hit.alpha * color[i];
            left *= 1 - hit.alpha;
            if (left <= 0.03 || model.liquid) break;
          }
        }
        liquid = model?.liquid || null;
        const axis = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : (next[1] < next[2] ? 1 : 2);
        next[axis] += delta[axis];
        cell[axis] += step[axis];
      }
    }
    if (shadow) return false;
    return out.map((v, i) => v + left * SKY[i]);
  }

  shoot({ from, look, width = 640, height = 420, fov = 70 }) {
    const unit = (v) => { const l = Math.hypot(...v); return v.map((c) => c / l); };
    const f = unit(look.map((v, i) => v - from[i]));
    const flat = Math.hypot(f[0], f[2]);
    const r = flat < 1e-3 ? [1, 0, 0] : [-f[2] / flat, 0, f[0] / flat]; // 垂直往下拍时，画面上方是北
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    const half = Math.tan((fov * Math.PI) / 360);
    const data = Buffer.alloc(width * height * 4, 255);
    for (let py = 0; py < height; py++) {
      const b = (1 - (2 * (py + 0.5)) / height) * half * (height / width);
      for (let px = 0; px < width; px++) {
        const a = ((2 * (px + 0.5)) / width - 1) * half;
        const color = this.trace(from, unit([0, 1, 2].map((i) => f[i] + r[i] * a + u[i] * b)), false);
        for (let i = 0; i < 3; i++) data[(py * width + px) * 4 + i] = color[i];
      }
    }
    return { width, height, data };
  }
}

module.exports = { Camera };
