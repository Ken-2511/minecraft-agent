// PROTOTYPE: act like a player's hands — turn the head, see what the crosshair is on, click that and nothing else.
// Not in SANDBOX_API_DOCS yet, so the live cat doesn't know about it.
const { Vec3 } = require('vec3');
const { sleep, normPos, checkUnknownOpts, packBlock, snapshotInventory, diffInventory } = require('../utils');

const BLOCK_REACH = 4.5;
const ENTITY_REACH = 3;
const FACES = {
  down: new Vec3(0, -1, 0), up: new Vec3(0, 1, 0), north: new Vec3(0, 0, -1),
  south: new Vec3(0, 0, 1), west: new Vec3(-1, 0, 0), east: new Vec3(1, 0, 0),
};
const FACE_NAMES = ['down', 'up', 'north', 'south', 'west', 'east']; // protocol order
const REPLACED_WHEN_CLICKED = new Set(['short_grass', 'tall_grass', 'fern', 'large_fern', 'dead_bush', 'vine', 'snow']);
// Items whose right click acts on the air / whatever is ahead rather than on the clicked face
const USED_IN_AIR = /(_bucket|^bucket|^bow|^crossbow|^shield|^trident|^snowball|^egg|^ender_pearl|^potion|_potion)$/;

// What the crosshair can touch. Collision boxes differ: crops have none, fences are taller than they look.
function outline(block) {
  if (!block || block.type === 0 || /(^|_)air$|^(water|lava|bubble_column)$/.test(block.name)) return [];
  if (block.shapes.length === 0) {
    const age = block.getProperties?.().age;
    if (age !== undefined) return [[0, 0, 0, 1, Math.min(1, (Number(age) + 1) / 8), 1]];
    return [[0.1, 0, 0.1, 0.9, 0.9, 0.9]];
  }
  return block.shapes.map(([x0, y0, z0, x1, y1, z1]) => [x0, y0, z0, x1, Math.min(1, y1), z1]);
}

const xyz = (v) => ({ x: v.x, y: v.y, z: v.z });

module.exports = {
  // What is under the crosshair right now, as the vanilla client would see it
  crosshair() {
    const { bot } = this;
    const { yaw, pitch } = bot.entity;
    const eye = this.getEyePos();
    const dir = new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    const facing = Math.abs(dir.x) > Math.abs(dir.z) ? (dir.x > 0 ? 'east' : 'west') : (dir.z > 0 ? 'south' : 'north');

    const block = bot.world.raycast(eye, dir, BLOCK_REACH, (b, iter) => {
      const hit = iter.intersect(outline(b), b.position);
      if (!hit || hit.pos.distanceTo(eye) > BLOCK_REACH) return false;
      b.face = hit.face;
      b.intersect = hit.pos;
      return true;
    });
    const entity = bot.entityAtCursor(ENTITY_REACH);
    if (entity && (!block || entity.position.distanceTo(bot.entity.position) < block.intersect.distanceTo(eye))) {
      return { entity, facing, dist: entity.position.distanceTo(bot.entity.position) };
    }
    if (!block) return { facing };
    const face = FACE_NAMES[block.face];
    const placeAt = REPLACED_WHEN_CLICKED.has(block.name) ? block.position : block.position.plus(FACES[face]);
    return { block, face, placeAt, facing, dist: block.intersect.distanceTo(eye) };
  },

  describeCrosshair(c = this.crosshair()) {
    if (c.entity) return { hit: { entity: c.entity.username || c.entity.name, id: c.entity.id }, dist: Number(c.dist.toFixed(1)), facing: c.facing };
    if (!c.block) return { hit: null, facing: c.facing };
    return { hit: { name: c.block.name, ...xyz(c.block.position) }, face: c.face, dist: Number(c.dist.toFixed(1)), placeAt: xyz(c.placeAt), facing: c.facing };
  },

  // Turn the head towards a block (optionally one of its faces) or entity; ok only if the crosshair really lands on it
  async lookAtTarget(target, opts = {}) {
    checkUnknownOpts(opts, ['face'], 'api.look');
    const { bot } = this;
    const entity = target?.id !== undefined ? bot.entities[target.id] : null;
    let wanted;
    if (entity) {
      await bot.lookAt(entity.position.offset(0, (entity.height || 1) * 0.6, 0), true);
      wanted = (c) => c.entity?.id === entity.id;
    } else {
      if (opts.face !== undefined && !FACES[opts.face]) throw new Error(`api.look 的 face 只能是 ${FACE_NAMES.join('/')}`);
      const p = normPos(target, { label: 'target' });
      const pos = new Vec3(p.x, p.y, p.z);
      const box = outline(bot.blockAt(pos))[0] || [0, 0, 0, 1, 1, 1];
      const aim = [0, 1, 2].map((i) => (box[i] + box[i + 3]) / 2);
      if (opts.face) {
        ['x', 'y', 'z'].forEach((axis, i) => {
          const d = FACES[opts.face][axis];
          if (d) aim[i] = (d > 0 ? box[i + 3] : box[i]) - d * 0.01; // just under the surface, so the ray enters through it
        });
      }
      await bot.lookAt(pos.offset(...aim), true);
      wanted = (c) => c.block?.position.equals(pos) && (!opts.face || c.face === opts.face);
    }
    await sleep(60); // let the server see the new rotation
    const c = this.crosshair();
    const seen = this.describeCrosshair(c);
    if (wanted(c)) return { ok: true, ...seen };
    const what = c.entity ? seen.hit.entity : c.block ? `${c.block.name} 的 ${c.face} 面` : '空气（太远或前面没有东西）';
    return { ok: false, reason: seen.hit ? 'blocked' : 'nothing_hit', hint: `准星实际落在 ${what}`, ...seen };
  },

  // Left button: hit an entity once, or hold until the block breaks
  async leftClick(token = undefined) {
    const c = this.crosshair();
    const seen = this.describeCrosshair(c);
    if (c.entity) {
      this.bot.attack(c.entity);
      await sleep(200);
      return { ok: true, ...seen };
    }
    if (!c.block) return { ok: false, reason: 'nothing_hit', hint: '准星上什么都没有', ...seen };
    if (!c.block.diggable) return { ok: false, reason: 'unbreakable', ...seen };
    if (this.isCancelled(token)) return { ok: false, reason: 'cancelled', ...seen };
    const pos = c.block.position;
    const before = c.block.name;
    let error = null;
    await this.bot.dig(c.block, 'ignore').catch((e) => { error = e; });
    await sleep(120);
    const after = this.bot.blockAt(pos)?.name;
    return after === before
      ? { ok: false, reason: 'not_broken', hint: String(error?.message || '服务器没有让方块消失'), ...seen }
      : { ok: true, ...seen, after };
  },

  // Right button on whatever the crosshair is on, with whatever is in hand
  async rightClick(opts = {}) {
    checkUnknownOpts(opts, ['sneak'], 'api.rightClick');
    const { bot } = this;
    const c = this.crosshair();
    const seen = this.describeCrosshair(c);
    const held = bot.heldItem?.name || null;
    const cells = c.block ? [c.block.position, c.placeAt] : [];
    const state = () => cells.map((p) => bot.blockAt(p)?.stateId);
    const beforeState = state();
    const beforeInv = snapshotInventory(bot);
    let opened = null;
    const onWindow = (w) => { opened = w; };
    bot.once('windowOpen', onWindow);
    try {
      if (opts.sneak) {
        bot.setControlState('sneak', true);
        await sleep(120);
      }
      if (c.entity) await bot.activateEntity(c.entity);
      else if (!c.block || USED_IN_AIR.test(held || '')) bot.activateItem();
      else await bot.activateBlock(c.block, FACES[c.face], c.block.intersect.minus(c.block.position));
      await sleep(250);
    } finally {
      bot.removeListener('windowOpen', onWindow);
      if (opts.sneak) bot.setControlState('sneak', false);
    }
    if (opened) await bot.closeWindow(opened); // prototype: containers are out of scope, just report that it opened
    const afterState = state();
    const changed = cells.filter((_, i) => beforeState[i] !== afterState[i]).map((p) => {
      const b = packBlock(bot.blockAt(p));
      return { name: b.name, x: b.x, y: b.y, z: b.z, props: b.props };
    });
    const { produced, consumed } = diffInventory(beforeInv, snapshotInventory(bot));
    const ok = changed.length > 0 || Boolean(opened) || Object.keys(produced).length > 0 || Object.keys(consumed).length > 0;
    return {
      ok,
      ...(ok ? {} : { reason: 'no_effect', hint: '点了，但世界和背包都没有变化' }),
      ...seen,
      held,
      ...(changed.length ? { changed } : {}),
      ...(opened ? { opened: opened.type } : {}),
    };
  },
};
