const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Vec3 } = require('vec3');
const {
  HOSTILE_MOBS,
  PASSIVE_MOBS,
  expandIds,
  normPos,
  checkUnknownOpts,
  packBlock,
  snapshotInventory,
  signedInventoryDelta,
  levenshtein,
} = require('./utils');

const SKILLS_DIR = path.join(__dirname, '..', 'skills');
const BACKUPS_DIR = path.join(SKILLS_DIR, '.backups');

const FORBIDDEN_PATTERNS = [
  { pat: /\bprocess\b/, msg: '禁止访问 process' },
  { pat: /\bchild_process\b/, msg: '禁止访问 child_process' },
  { pat: /\beval\s*\(/, msg: '禁止调用 eval' },
  { pat: /\bFunction\s*\(/, msg: '禁止调用 Function' },
  { pat: /\bglobalThis\b/, msg: '禁止访问 globalThis' },
  { pat: /\b__proto__\b/, msg: '禁止访问 __proto__' },
  { pat: /constructor\s*\.\s*constructor/, msg: '禁止访问 constructor 链' },
  { pat: /\bfetch\s*\(/, msg: '禁止网络请求 fetch' },
  { pat: /\bimport\s*\(/, msg: '沙箱内禁止动态 import()，请改用 require(\'./技能名\')' },
  { pat: /^\s*import\s+/m, msg: '沙箱内不要写 import，请改用 require(\'./技能名\')' },
  { pat: /^\s*export\s+/m, msg: '沙箱内不要写 export，导出工具函数请用 module.exports = { ... }' },
];

const LEGACY_API_HINTS = {
  getPos: 'api.self().pos',
  getMotionState: 'api.self()',
  getOwnerPos: 'api.self().owner',
  getInventory: 'api.self().inv',
  heldItem: 'api.self().held',
  blockAt: 'api.block(pos)',
  findEntities: 'api.entities({radius?, name?, kind?})',
  gotoXZ: 'api.goto({x, z})',
  goToPlace: 'const lm = api.landmark(name); await api.goto(lm)',
  come: "await api.goto('owner')",
  getPlace: 'api.landmark(name)',
  deletePlace: '顶层 memory(action="landmark_del") 工具',
  digAt: 'api.dig(pos, {collect?, force?, noMove?})',
  placeBlock: 'api.place(pos, item, {against?, text?, noMove?})',
  setSignText: 'api.useBlock(pos, {text})',
  useItemOnBlock: 'api.useBlock(pos, {item?})（倒水请用 api.place(pos, "water_bucket")）',
  activateItem: 'api.useItem(item?, {offHand?, holdMs?})',
  unequip: 'api.equip(null, slot?)',
  collectDrops: 'api.pickup(radius?)',
  attackEntity: 'api.attack(entity, {once?, timeoutMs?})',
  interactEntity: 'api.useEntity(entity, item?)',
  smelt: 'api.furnace(pos, {input?, fuel?, take?})',
  sleepInBed: 'api.useBlock(bedPos)',
  sleep: 'api.wait(ms)',
  isCancelled: 'api.cancelled()',
  timeLeftMs: 'api.timeLeft()',
  setStatus: 'api.status(text)',
  jump: "api.control('jump', 300)",
  sneak: "api.control('sneak', 500)",
};

const VALID_CONTROLS = new Set(['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']);

const SANDBOX_API_DOCS = `
【v2 沙箱指令集（run_code / skills/*.js）】
规则：① 所有 pos 统一传方块整数对象 {x,y,z} 或 [x,y,z]（可直接透传 findBlocks/entities/self().pos/landmark 返回对象，内核一律 floor）；② 物品/方块/生物名用标准 MC 英文 ID，支持组标签 #log/#planks/#wool/#sapling/#bed/#food/#ore/#hoe/#pickaxe/#axe/#shovel/#sword；③ 所有 async 动作必须逐个 await（禁止并发）且返回 {ok, reason?, hint?, ...证据}，ok:true 表示内核已核验世界状态；④ run_code 外层会自动附带执行收据 {status, result, failed, stats, inv, pos, events, warnings}，有失败动作时 status='partial' 且禁止 saveAsName 保存坏技能。

- 感知（同步，直接返回数据或 null）:
  api.self() -> {pos, hp, food, held:{name,dura}|null, offhand, armor:{head,chest,legs,feet}, inv, free, inWater, inLava, onGround, vehicle, sleeping, time:{isDay,tick}, raining, owner:{x,y,z,dist}|null}
  api.block(pos) -> {name, x,y,z, solid, props, light, fluid?:{type,level,source,falling}} | null(区块未加载)
  api.findBlocks(ids, {radius=32, max=16, where?}?) -> [block & {dist}]（由近到远，如 findBlocks('wheat', {where:{age:7}}) 或 findBlocks('#log', {radius:32})）
  api.entities({name?, kind?, radius=24, max=16}?) -> [{id, name, kind:'player'|'hostile'|'animal'|'item'|'other', x,y,z, dist, item?, count?}]
  api.landmark(name) -> {name, x,y,z} | null（精确匹配）
  api.recipe(item) -> {item, yields, needs:{id:n}, table:boolean} | null

- 移动与控制（async）:
  await api.goto(target, {range=2, exact=false, timeoutMs=20000}?) -> {ok, from, to, dist}（target 支持 {x,y,z} / {x,z}水平寻路 / 实体对象 / 'owner'，远距离自动分段；途中关着的木门/栅栏门会自动打开并随手关上，reason='no_path' 表示确实没有路）
  await api.lookAt(target)（自动瞄准目标方块中心或实体中心）
  await api.control(keys, ms=300)（按住 'jump'|'sneak'|'sprint'|'forward'|'back'|'left'|'right' 或数组，最多 5000ms 自动松开）
  await api.pickup(radius=6) -> {ok, got}

- 方块/物品/实体/容器（async，自动走近目标）:
  await api.dig(pos, {collect=true, force=false, noMove=false}?) -> {ok, was, after, got}（自动选工具、防空手挖石头、防岩浆与正脚下）
  await api.place(pos, item, {against?, text?, back?, standing?, noMove?}?) -> {ok, placed, before, after}（放方块/告示牌+写字/倒水 place(空气坑,'water_bucket') 会射线防挡并核验 fluid.source / 播种 place(耕地上方,'wheat_seeds')）
  await api.useBlock(pos, {item?, text?, back?, noMove?}?) -> {ok, before, after, used?, got?}（开关门/锄地/骨粉/改告示牌 text/对床睡觉/空桶舀静态水源 {item:'bucket'}）
  await api.useItem(item?, {offHand=false, holdMs=0}?) -> {ok, changed, held, used, got}（原始手持右键：扔雪球/拉弓举盾 holdMs，效果看 changed）
  await api.useEntity(entity, item?) -> {ok, target, used?, got?, vehicle?}（喂动物繁殖/剪羊毛/挤奶/上船骑马）
  await api.attack(entityOrName, {once=false, timeoutMs=15000}?) -> {ok, target, killed}（自动切武器，默认打死才 ok:true）
  await api.equip(itemOrNull, slot='auto') -> {ok, slot, item}（护甲自动穿对应槽，支持 'hand'|'offhand'|'head'|'chest'|'legs'|'feet'，传 null 卸下）
  await api.drop(item, count) -> {ok, dropped}（count 必填正整数或 'all'）
  await api.craft(item, count=1) -> {ok, item, made, consumed, missing?, table?}（count 为想要的成品数，缺料报 missing）
  await api.chest(pos, {take?, put?}?) -> {ok, at, moved?, short?, contents}（不传第2参=查看；take/put 用映射如 {iron_ingot:8, cobblestone:'all'}）
  await api.furnace(pos, {input?, fuel?, take?}?) -> {ok, at, input, fuel, output, taken?, burning, etaSec}（非阻塞，fuel 可传 'auto'）
  await api.eat(item?) -> {ok, ate, food:{before,after}}

- 运行时与复用:
  api.say(text) | await api.wait(ms<=15000) | api.status(text) | api.cancelled() | api.timeLeft() | require('./技能名')（严禁 import/export/bot）
`.trim();

function sanitizeSkillName(name) {
  return String(name || 'skill')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\u4e00-\u9fa5-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 32) || 'custom_skill';
}

function stripCodeFences(text) {
  let s = String(text || '').trim();
  const match = s.match(/```(?:javascript|js)?\s*([\s\S]*?)```/i);
  if (match) s = match[1].trim();
  return s;
}

function armorSlotName(bot, slotIdx) {
  return bot.inventory.slots[slotIdx]?.name || null;
}

function countFreeSlots(bot) {
  let free = 0;
  for (let i = 9; i <= 44; i++) {
    if (!bot.inventory.slots[i]) free++;
  }
  return free;
}

class CodeSandbox {
  constructor() {
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  }

  parseSkillFile(filePath) {
    const baseName = path.basename(filePath, '.js');
    const stat = fs.statSync(filePath);
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    let description = baseName;
    let longRunning = false;
    let argsHint = '';
    let bodyStart = 0;
    while (bodyStart < lines.length) {
      const line = lines[bodyStart].trim();
      if (line.startsWith('// @description ')) {
        description = line.slice('// @description '.length).trim() || baseName;
        bodyStart++;
      } else if (line.startsWith('// @longRunning ')) {
        longRunning = line.slice('// @longRunning '.length).trim().toLowerCase() === 'true';
        bodyStart++;
      } else if (line.startsWith('// @args ')) {
        argsHint = line.slice('// @args '.length).trim();
        bodyStart++;
      } else if (line === '' && bodyStart > 0) {
        bodyStart++;
        break;
      } else {
        break;
      }
    }
    return {
      name: baseName,
      description,
      ...(argsHint ? { args: argsHint } : {}),
      longRunning,
      code: lines.slice(bodyStart).join('\n').trim(),
      createdAt: stat.mtime.toISOString(),
      filePath,
    };
  }

  listSkills() {
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
    const out = [];
    for (const f of fs.readdirSync(SKILLS_DIR).filter((x) => x.endsWith('.js'))) {
      try {
        const p = this.parseSkillFile(path.join(SKILLS_DIR, f));
        out.push({
          name: p.name,
          description: p.description,
          ...(p.args ? { args: p.args } : {}),
          longRunning: p.longRunning,
        });
      } catch {}
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  // Exact match only (no fuzzy includes matching!)
  loadSkill(name) {
    const clean = sanitizeSkillName(name);
    const exact = path.join(SKILLS_DIR, `${clean}.js`);
    if (fs.existsSync(exact)) return this.parseSkillFile(exact);
    return null;
  }

  saveSkill(name, description, code, longRunning = false, argsHint = '') {
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    const clean = sanitizeSkillName(name);
    const targetPath = path.join(SKILLS_DIR, `${clean}.js`);
    if (fs.existsSync(targetPath)) {
      fs.copyFileSync(targetPath, path.join(BACKUPS_DIR, `${clean}-${Date.now()}.js`));
    }
    const descClean = String(description || clean).replace(/[\r\n]+/g, ' ').trim();
    const argsClean = String(argsHint || '').replace(/[\r\n]+/g, ' ').trim();
    const header = [
      `// @description ${descClean}`,
      ...(argsClean ? [`// @args ${argsClean}`] : []),
      ...(longRunning ? ['// @longRunning true'] : []),
      '',
    ].join('\n');
    const trimmed = String(code || '').trim();
    fs.writeFileSync(targetPath, `${header}${trimmed}\n`);
    return { name: clean, description: descClean, ...(argsClean ? { args: argsClean } : {}), longRunning: Boolean(longRunning) };
  }

  deleteSkill(name) {
    const found = this.loadSkill(name);
    if (!found) {
      const candidates = this.listSkills().map((s) => s.name);
      return { ok: false, reason: 'not_found', candidates, error: `未找到名为「${name}」的技能（精确匹配；现有：${candidates.join('、') || '无'}）` };
    }
    if (found.filePath && fs.existsSync(found.filePath)) fs.unlinkSync(found.filePath);
    return { ok: true, deleted: found.name, message: `已删除技能「${found.name}」。` };
  }

  readSkill(name) {
    const found = this.loadSkill(name);
    if (!found) {
      const candidates = this.listSkills().map((s) => s.name);
      return { ok: false, reason: 'not_found', candidates, error: `未找到名为「${name}」的技能（现有：${candidates.join('、') || '无'}）` };
    }
    return { ok: true, name: found.name, description: found.description, ...(found.args ? { args: found.args } : {}), longRunning: found.longRunning, code: found.code };
  }

  validateCode(code) {
    if (!code || code.length > 8000) return '代码为空或超过 8000 字符上限';
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.pat.test(code)) return `安全沙箱拦截：${rule.msg}`;
    }
    const reqMatches = code.matchAll(/\brequire\s*\(([^)]*)\)/g);
    for (const m of reqMatches) {
      const arg = String(m[1] || '').trim();
      const lit = arg.match(/^(['"])(\.\/[a-zA-Z0-9_\u4e00-\u9fa5./-]+)\1$/);
      if (!lit || lit[2].includes('..')) {
        return `安全沙箱拦截：require 只允许加载 skills/ 内的相对路径（如 require('./map2d')），拒绝: require(${arg})`;
      }
    }
    return null;
  }

  createFakeBotProxy() {
    return new Proxy({}, {
      get(_t, prop) {
        throw new Error(`沙箱内没有原生 bot 对象（尝试访问 bot.${String(prop)}），请改用 api.*（如 api.self() / api.dig(pos) / api.place(pos, item)）`);
      },
    });
  }

  createSafeRequire(safeApi) {
    const skillsRoot = path.resolve(SKILLS_DIR);
    const cache = new Map();
    const loadingStack = new Set();
    const fakeBot = this.createFakeBotProxy();

    const safeRequire = (specifier) => {
      if (typeof specifier !== 'string' || !specifier.startsWith('./') || specifier.includes('..')) {
        throw new Error(`require 只允许加载 skills/ 内的相对路径（如 './map2d'），收到: ${specifier}`);
      }
      const lowerSpec = specifier.toLowerCase();
      const candidates = specifier.endsWith('.js')
        ? [path.resolve(skillsRoot, specifier), path.resolve(skillsRoot, lowerSpec)]
        : [path.resolve(skillsRoot, `${specifier}.js`), path.resolve(skillsRoot, `${lowerSpec}.js`)];

      const resolved = candidates.find(
        (p) => (p.startsWith(skillsRoot + path.sep)) && fs.existsSync(p) && fs.statSync(p).isFile()
      );
      if (!resolved) {
        const available = this.listSkills().map((s) => s.name);
        throw new Error(`在 skills/ 中找不到 ${specifier}（现有技能: ${available.join(', ') || '无'}）`);
      }
      if (cache.has(resolved)) return cache.get(resolved);
      if (loadingStack.has(resolved)) {
        throw new Error(`检测到技能循环 require: ${path.basename(resolved)}`);
      }

      const parsed = this.parseSkillFile(resolved);
      const err = this.validateCode(parsed.code);
      if (err) throw new Error(`引入 ${path.basename(resolved)} 失败: ${err}`);

      loadingStack.add(resolved);
      try {
        const baseGlobals = {
          api: safeApi,
          bot: fakeBot,
          require: safeRequire,
          Math, JSON, Array, Object, Number, String, Boolean, Set, Map, Date,
          console: { log: (...a) => console.log(`[Skill:${parsed.name}]`, ...a) },
        };
        const isLibraryModule = /\bmodule\.exports\b|\bexports\s*\./.test(parsed.code);
        if (isLibraryModule) {
          const mod = { exports: {} };
          const modCtx = vm.createContext({ ...baseGlobals, module: mod, exports: mod.exports });
          vm.runInContext(parsed.code, modCtx, { timeout: 5000, filename: path.basename(resolved) });
          cache.set(resolved, mod.exports);
          return mod.exports;
        }

        const fnCtx = vm.createContext(baseGlobals);
        const compiledFn = vm.runInContext(
          `(async (args) => {\n${parsed.code}\n})`,
          fnCtx,
          { timeout: 5000, filename: path.basename(resolved) }
        );
        const runner = (subArgs = {}) => {
          const frozen = subArgs && typeof subArgs === 'object' ? Object.freeze({ ...subArgs }) : Object.freeze({});
          return compiledFn(frozen);
        };
        cache.set(resolved, runner);
        return runner;
      } finally {
        loadingStack.delete(resolved);
      }
    };

    return safeRequire;
  }

  createSafeApi(controller, chatFn, taskToken, execState) {
    const bot = controller.bot;
    const mcData = controller.mcData;
    const isCancelled = () => Boolean(controller.cancelled || controller.taskToken !== taskToken);

    const trackAction = async (opName, targetHint, fn) => {
      if (isCancelled()) return { ok: false, reason: 'cancelled' };
      execState.actions++;
      const res = await controller.runExclusive(opName, taskToken, fn);
      if (res && res.ok === false) {
        execState.failedCount++;
        if (execState.failed.length < 5) {
          execState.failed.push({
            op: opName,
            ...(targetHint ? { at: targetHint } : {}),
            reason: res.reason || 'failed',
            ...(res.hint ? { hint: res.hint } : {}),
          });
        }
      }
      return res;
    };

    const waitMs = async (ms) => {
      let left = Math.min(15000, Math.max(0, Number(ms) || 0));
      while (left > 0 && !isCancelled()) {
        const chunk = Math.min(500, left);
        await new Promise((r) => setTimeout(r, chunk));
        left -= chunk;
      }
    };

    const rawApi = {
      // --- 1. Sensing (sync, pure data or null) ---
      self: () => {
        const p = bot.entity?.position;
        if (!p) return null;
        const bp = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
        const feetBlk = bot.blockAt(new Vec3(bp.x, bp.y, bp.z));
        const held = bot.heldItem;
        const ownerEnt = controller.getPlayerEntity(controller.ownerName);
        const owner = ownerEnt
          ? {
            x: Math.floor(ownerEnt.position.x),
            y: Math.floor(ownerEnt.position.y),
            z: Math.floor(ownerEnt.position.z),
            dist: Number(ownerEnt.position.distanceTo(p).toFixed(1)),
          }
          : null;
        return {
          pos: bp,
          hp: Math.round(bot.health ?? 20),
          food: Math.round(bot.food ?? 20),
          held: held
            ? {
              name: held.name,
              ...(held.maxDurability ? { dura: held.maxDurability - (held.durabilityUsed || 0) } : {}),
            }
            : null,
          offhand: armorSlotName(bot, 45),
          armor: {
            head: armorSlotName(bot, 5),
            chest: armorSlotName(bot, 6),
            legs: armorSlotName(bot, 7),
            feet: armorSlotName(bot, 8),
          },
          inv: snapshotInventory(bot),
          free: countFreeSlots(bot),
          inWater: Boolean(bot.entity.isInWater || feetBlk?.name === 'water'),
          inLava: Boolean(bot.entity.isInLava || feetBlk?.name === 'lava'),
          onGround: Boolean(bot.entity.onGround),
          vehicle: bot.vehicle?.name || null,
          sleeping: Boolean(bot.isSleeping),
          time: {
            isDay: bot.time?.isDay ?? true,
            tick: Number(bot.time?.timeOfDay ?? 0),
          },
          raining: Boolean(bot.isRaining),
          owner,
        };
      },

      block: (posInput) => {
        const p = normPos(posInput, { label: 'pos' });
        return packBlock(bot.blockAt(new Vec3(p.x, p.y, p.z)));
      },

      findBlocks: (idsQuery, opts = {}) => {
        checkUnknownOpts(opts, ['radius', 'max', 'where'], 'api.findBlocks');
        const { ids, unknown } = expandIds(idsQuery, mcData, 'block');
        if (ids.length === 0) {
          throw new Error(`findBlocks 收到未知方块 ID: ${unknown.join(', ') || idsQuery}（请用标准英文 ID 或 #log/#ore/#bed 等组标签）`);
        }
        const radius = Math.max(1, Math.min(48, Number(opts?.radius) || 32));
        const max = Math.max(1, Math.min(128, Number(opts?.max) || 16));
        const where = opts?.where && typeof opts.where === 'object' ? opts.where : null;
        const numIds = ids.map((n) => mcData.blocksByName[n]?.id).filter((id) => id !== undefined);
        if (numIds.length === 0) return [];

        const scanCap = where ? Math.min(256, max * 6) : max;
        const pts = bot.findBlocks({ matching: numIds, maxDistance: radius, count: scanCap });
        const bp = bot.entity?.position;
        const out = [];
        for (const pt of pts) {
          const pk = packBlock(bot.blockAt(pt));
          if (!pk) continue;
          if (where) {
            let match = true;
            for (const [k, rawV] of Object.entries(where)) {
              const v = rawV === 'true' ? true : rawV === 'false' ? false : (typeof rawV === 'string' && /^-?\d+$/.test(rawV) ? Number(rawV) : rawV);
              const actual = pk.props[k] !== undefined ? pk.props[k] : pk.fluid?.[k];
              if (actual !== v) { match = false; break; }
            }
            if (!match) continue;
          }
          const dist = bp ? Number(Math.hypot(pt.x + 0.5 - bp.x, pt.y + 0.5 - bp.y, pt.z + 0.5 - bp.z).toFixed(1)) : 0;
          out.push({ ...pk, dist });
          if (out.length >= max) break;
        }
        return out;
      },

      entities: (opts = {}) => {
        checkUnknownOpts(opts, ['name', 'kind', 'radius', 'max'], 'api.entities');
        const bp = bot.entity?.position;
        if (!bp) return [];
        const radius = Math.max(1, Math.min(56, Number(opts?.radius) || 24));
        const max = Math.max(1, Math.min(64, Number(opts?.max) || 16));
        const nameFilter = opts?.name ? new Set(expandIds(opts.name, null, 'entity').ids) : null;
        const kindFilter = opts?.kind ? String(opts.kind).toLowerCase() : '';

        const out = [];
        for (const e of Object.values(bot.entities)) {
          if (!e || !e.position || e === bot.entity) continue;
          const dist = e.position.distanceTo(bp);
          if (dist > radius) continue;
          const name = e.name || e.username || 'unknown';
          let kind = 'other';
          if (e.type === 'player') kind = 'player';
          else if (e.name === 'item') kind = 'item';
          else if (HOSTILE_MOBS.has(name)) kind = 'hostile';
          else if (PASSIVE_MOBS.has(name)) kind = 'animal';

          if (kindFilter && kind !== kindFilter) continue;
          if (nameFilter && !nameFilter.has(name.toLowerCase()) && !(e.username && nameFilter.has(e.username.toLowerCase()))) continue;

          const dropped = (e.name === 'item' && typeof e.getDroppedItem === 'function') ? e.getDroppedItem() : null;
          out.push({
            id: e.id,
            name: e.type === 'player' ? (e.username || name) : name,
            kind,
            x: Math.floor(e.position.x),
            y: Math.floor(e.position.y),
            z: Math.floor(e.position.z),
            dist: Number(dist.toFixed(1)),
            ...(dropped ? { item: dropped.name, count: dropped.count } : {}),
          });
        }
        return out.sort((a, b) => a.dist - b.dist).slice(0, max);
      },

      landmark: (name) => {
        if (!name || typeof name !== 'string') {
          throw new Error('api.landmark(name) 必须传入地标名称字符串');
        }
        return controller.getLandmark(name);
      },

      recipe: (itemId) => controller.getRecipeInfo(itemId),

      // --- 2. Movement & Controls ---
      goto: (target, opts = {}) => {
        const hint = target === 'owner'
          ? 'owner'
          : (target && typeof target === 'object' && target.x !== undefined ? [Math.floor(target.x), target.y !== undefined ? Math.floor(target.y) : null, Math.floor(target.z)] : null);
        return trackAction('goto', hint, () => controller.gotoTarget(target, opts, taskToken));
      },

      lookAt: async (target) => {
        if (target && typeof target === 'object' && target.id !== undefined && bot.entities[target.id]) {
          const e = bot.entities[target.id];
          await bot.lookAt(e.position.offset(0, (e.height || 1.2) * 0.6, 0), true);
          return { ok: true };
        }
        const p = normPos(target, { label: 'target' });
        await bot.lookAt(new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5), true);
        return { ok: true };
      },

      control: (keys, ms = 300) => {
        const list = Array.isArray(keys) ? keys : [keys];
        const cleanKeys = list.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean);
        if (cleanKeys.length === 0 || cleanKeys.some((k) => !VALID_CONTROLS.has(k))) {
          throw new Error(`api.control 无效按键: ${JSON.stringify(keys)}（允许: ${[...VALID_CONTROLS].join(', ')}）`);
        }
        const dur = Math.max(50, Math.min(5000, Number(ms) || 300));
        return trackAction('control', null, async () => {
          try {
            for (const k of cleanKeys) bot.setControlState(k, true);
            await waitMs(dur);
          } finally {
            for (const k of cleanKeys) bot.setControlState(k, false);
          }
          return { ok: true, keys: cleanKeys, ms: dur };
        });
      },

      pickup: (radius = 6) => trackAction('pickup', null, () => controller.collectNearbyDrops(radius, taskToken)),

      // --- 3. World, Item, Entity, Container Actions ---
      dig: (pos, opts = {}) => {
        const p = normPos(pos, { label: 'pos' });
        return trackAction('dig', [p.x, p.y, p.z], () => controller.digPos(p, opts, taskToken));
      },

      place: (pos, item, opts = {}) => {
        const p = normPos(pos, { label: 'pos' });
        return trackAction('place', [p.x, p.y, p.z], () => controller.placePos(p, item, opts, taskToken));
      },

      useBlock: (pos, opts = {}) => {
        const p = normPos(pos, { label: 'pos' });
        return trackAction('useBlock', [p.x, p.y, p.z], () => controller.useBlockPos(p, opts, taskToken));
      },

      useItem: (item = '', opts = {}) => trackAction('useItem', null, () => controller.useItemRaw(item, opts)),

      useEntity: (entity, item = '') => trackAction('useEntity', null, () => controller.useEntityTarget(entity, item, taskToken)),

      attack: (target, opts = {}) => trackAction('attack', null, () => controller.attackTarget(target, opts, taskToken)),

      equip: (item, slot = 'auto') => trackAction('equip', null, () => controller.equipItem(item, slot)),

      drop: (item, count) => trackAction('drop', null, () => controller.dropItem(item, count)),

      craft: (item, count = 1) => trackAction('craft', null, () => controller.craftItem(item, count, taskToken)),

      chest: (pos, spec = null) => {
        const p = normPos(pos, { label: 'pos' });
        return trackAction('chest', [p.x, p.y, p.z], () => controller.chestOp(p, spec));
      },

      furnace: (pos, spec = null) => {
        const p = normPos(pos, { label: 'pos' });
        return trackAction('furnace', [p.x, p.y, p.z], () => controller.furnaceOp(p, spec));
      },

      eat: (item = '') => trackAction('eat', null, () => controller.eatFood(item)),

      // Prototype "player hands" set, deliberately undocumented until it beats the actions above in the arena
      look: (target, opts = {}) => trackAction('look', null, () => controller.lookAtTarget(target, opts)),
      leftClick: () => trackAction('leftClick', null, () => controller.leftClick(taskToken)),
      rightClick: (opts = {}) => trackAction('rightClick', null, () => controller.rightClick(opts)),
      hold: (item) => trackAction('hold', null, () => controller.equipItem(item, 'hand')),

      // --- 4. Runtime & Chat ---
      say: (text) => chatFn(text),
      wait: waitMs,
      cancelled: isCancelled,
      timeLeft: () => (execState.deadline ? Math.max(0, execState.deadline - Date.now()) : Infinity),
      status: (text) => {
        const clean = String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
        execState.lastStatus = clean;
        if (controller.bgTask && controller.bgTask.token === taskToken) {
          controller.bgTask.status = clean;
        }
      },
    };

    const validNames = Object.keys(rawApi);
    return new Proxy(Object.freeze(rawApi), {
      get(target, prop) {
        if (typeof prop === 'symbol' || prop in target) return target[prop];
        const key = String(prop);
        if (LEGACY_API_HINTS[key]) {
          throw new Error(`api.${key} 在 v2 中已移除/更名，请改用 ${LEGACY_API_HINTS[key]}`);
        }
        const closest = validNames
          .map((n) => ({ n, d: levenshtein(key, n) }))
          .sort((a, b) => a.d - b.d)
          .slice(0, 3)
          .map((x) => `api.${x.n}`);
        throw new Error(`不存在 api.${key}（你是不是想用 ${closest.join(' / ')}？）`);
      },
    });
  }

  async executeCode(controller, rawCode, { saveAsName = '', taskName = '', description = '', argsHint = '', longRunning = false, args = {}, chatFn = () => {} } = {}) {
    const code = stripCodeFences(rawCode);
    const err = this.validateCode(code);
    if (err) return { status: 'error', ok: false, error: err };

    controller.cancelCurrentTask();
    controller.cancelled = false;
    controller.mode = longRunning ? 'bg' : 'busy';
    const myToken = controller.taskToken;
    const label = taskName || saveAsName || 'code_task';
    const startInv = snapshotInventory(controller.bot);
    const startPos = controller.getFlooredPos();

    const execState = {
      actions: 0,
      failedCount: 0,
      failed: [],
      events: [],
      died: false,
      lastStatus: '',
      deadline: longRunning ? 0 : Date.now() + 60000,
    };

    const safeApi = this.createSafeApi(controller, chatFn, myToken, execState);
    const safeRequire = this.createSafeRequire(safeApi);
    const fakeBot = this.createFakeBotProxy();
    const frozenArgs = args && typeof args === 'object' ? Object.freeze({ ...args }) : Object.freeze({});
    const context = vm.createContext({
      api: safeApi,
      bot: fakeBot,
      args: frozenArgs,
      require: safeRequire,
      Math, JSON, Array, Object, Number, String, Boolean, Set, Map, Date,
      console: { log: (...a) => console.log('[Sandbox]', ...a) },
    });

    let compiled;
    try {
      compiled = vm.runInContext(`(async () => {\n${code}\n})`, context, { timeout: 5000 });
    } catch (e) {
      controller.mode = 'idle';
      return { status: 'error', ok: false, error: `代码语法错误：${e.message}` };
    }

    // Background long-running task (non-blocking)
    if (longRunning) {
      if (saveAsName) {
        this.saveSkill(saveAsName, description || saveAsName, code, true, argsHint);
      }
      controller.bgTask = {
        token: myToken,
        name: label,
        description: description || label,
        status: '运行中',
        startedAt: Date.now(),
      };
      console.log(`[Sandbox BG] Started "${label}" (token=${myToken})`);

      Promise.resolve()
        .then(() => compiled())
        .then((res) => console.log(`[Sandbox BG] "${label}" ended:`, res))
        .catch((e) => console.warn(`[Sandbox BG] "${label}" error:`, e?.message || e))
        .finally(() => {
          if (controller.bgTask?.token === myToken) {
            controller.bgTask = null;
            if (controller.mode === 'bg') controller.mode = 'idle';
          }
        });

      return {
        status: 'running',
        ok: true,
        background: true,
        task: label,
        ...(saveAsName ? { savedSkill: sanitizeSkillName(saveAsName) } : {}),
        message: `后台任务「${label}」已在后台持续运行（不阻塞聊天，说 !stop 或派新活可随时停止）。`,
      };
    }

    // Attach live event sink (hurt/death) for the duration of this script
    controller._eventSink = (ev) => {
      if (ev.type === 'death') execState.died = true;
      if (execState.events.length < 8) execState.events.push(ev.text);
    };

    const runPromise = compiled();
    let timer;
    let status = 'done';
    let result = null;
    let runError = null;

    try {
      result = await Promise.race([
        runPromise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.cancelCurrentTask();
            reject(new Error('脚本执行超时（上限 60 秒）'));
          }, 60000);
        }),
      ]);
      if (execState.died) status = 'died';
      else if (controller.isCancelled(myToken)) status = 'cancelled';
      else if (execState.failedCount > 0 || (result && typeof result === 'object' && (result.ok === false || Boolean(result.error)))) status = 'partial';
    } catch (e) {
      runError = String(e?.message || e);
      status = execState.died ? 'died' : runError === '脚本执行超时（上限 60 秒）' ? 'timeout' : 'error';
    } finally {
      clearTimeout(timer);
      controller._eventSink = null;
      if (controller.taskToken === myToken) controller.mode = 'idle';
    }

    const endInv = snapshotInventory(controller.bot);
    const invDelta = signedInventoryDelta(startInv, endInv);
    const endPos = controller.getFlooredPos();
    const warnings = [];
    if (result && typeof result === 'object' && result.ok === true && execState.failedCount > 0) {
      warnings.push(`你 return 了 ok:true，但内核记录到 ${execState.failedCount} 个失败动作，请先检查 failed 列表`);
    }
    if (controller.actionBusy) {
      warnings.push(`脚本结束时仍有未完成的动作 ${controller._activeAction}（可能漏了 await）`);
    }

    const failedList = execState.failedCount > execState.failed.length
      ? [...execState.failed, `+${execState.failedCount - execState.failed.length} more`]
      : execState.failed;

    const receipt = {
      status,
      ok: status === 'done',
      ...(runError ? { error: runError } : { result: result === undefined ? null : result }),
      ...(failedList.length ? { failed: failedList } : {}),
      stats: { actions: execState.actions, failed: execState.failedCount },
      ...(Object.keys(invDelta).length ? { inv: invDelta } : {}),
      pos: { from: startPos, to: endPos },
      ...(execState.events.length ? { events: execState.events } : {}),
      ...(warnings.length ? { warnings } : {}),
    };

    if (saveAsName) {
      if (status === 'done') {
        const saved = this.saveSkill(saveAsName, description || saveAsName, code, false, argsHint);
        receipt.savedSkill = saved.name;
      } else {
        receipt.saveRejected = `脚本状态为 ${status}（有失败动作或错误），已拒绝保存为技能「${saveAsName}」以免污染技能库`;
      }
    }

    return receipt;
  }

  async runSkill(controller, name, chatFn = () => {}, args = {}) {
    const skill = this.loadSkill(name);
    if (!skill) {
      const candidates = this.listSkills().map((s) => s.name);
      return { ok: false, reason: 'not_found', candidates, error: `未找到名为「${name}」的技能（精确匹配；现有：${candidates.join('、') || '无'}）` };
    }
    return this.executeCode(controller, skill.code, {
      taskName: skill.name,
      description: skill.description,
      longRunning: Boolean(skill.longRunning),
      args,
      chatFn,
    });
  }
}

module.exports = { CodeSandbox, SANDBOX_API_DOCS };
