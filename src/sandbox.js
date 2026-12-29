const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');

const toIds = (q) => (Array.isArray(q) ? q : String(q || '').split(','))
  .map((s) => String(s || '').trim().toLowerCase().replace(/^minecraft:/, ''))
  .filter(Boolean);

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

const SANDBOX_API_DOCS = `
调用 run_code(code, saveAsName?, description?, longRunning?, argsJson?) 时，code 是纯 JS 代码（禁止 process/fs/fetch/eval/import/export），所有方块/物品/生物参数请直接传标准 Minecraft 英文 ID（单个字符串如 'oak_log' 或数组如 ['oak_log','birch_log']），可直接使用 args、require('./技能名')（不要写 import）和以下原子 api（带 async 必须 await），最后直接 return 简洁 JSON 数据对象：
- 状态/感知: api.getPos() | api.getMotionState() -> {pos, blockPos, onGround, inWater} | api.getOwnerPos() | api.getInventory() | api.heldItem() | api.getPlace(name) | api.deletePlace(name) | api.blockAt(x,y,z) -> {name, boundingBox, metadata, properties, light}（成熟小麦: name==='wheat' && (Number(properties?.age)===7 || metadata===7)） | api.findBlocks(ids, maxDist=24, count=64)（上限128） | api.findEntities(maxDist=24) -> [{id,name,type,item?,count?,x,y,z,dist}] | api.isCancelled() | api.timeLeftMs() | api.setStatus(text)
- 移动/动作: await api.goto(x,y,z, range=1.5, {timeoutMs}?) -> {ok, reason, start, end, distance}（支持目标格占用预检） | await api.gotoXZ(x,z, {timeoutMs}?) -> {ok, reason, start, end, distance} | await api.goToPlace(name) | await api.come() | await api.lookAt(x,y,z) | await api.jump() | await api.sneak(bool) | await api.swingArm() | await api.spin(turns=1) | await api.sleep(ms) | api.say(text)
- 方块/交互: await api.equip(itemId) | await api.unequip() | await api.digAt(x,y,z, {noMove}?) -> bool（伸手够得着直接原地挖，自动抬头挖树与防弹回） | await api.collectDrops(radius=6) | await api.placeBlock(x,y,z, itemId='', {noMove, text?, standing?}?) -> {ok, reason, before, after}（严格匹配 itemId 不乱替代；对着箱子等交互方块自动潜行防误开；放告示牌优先贴墙并可直接传 text 写字） | await api.setSignText(x,y,z, text, back=false) -> {ok, lines} | await api.useItemOnBlock(x,y,z, itemId)（开垦/播种/右键方块）
- 协议/生存原子能力: await api.craft(itemId, runs=1) -> {ok, status, requestedRuns, completedRuns, produced, consumed, unexpected?}（runs=配方执行次数，如 craft('oak_planks',4) 执行4次产16块；内部安全逐次合成，成功/失败均带真实库存对账） | await api.give(itemIdOrAll, count) | await api.chest(act, itemIdOrAll, count, {at:{x,y,z}}?) -> {ok, at, ...} | await api.smelt(itemId, count, fuelId='') | await api.eat() | await api.sleepInBed() | await api.attack(mobId='') | await api.attackEntity(id) | api.setGuard(bool) | await api.fish(count=3) | api.Vec3
- 复用技能: const fn = require('./find_nearest_water'); const w = await fn({ radius: 32 });（工具模块可用 module.exports = { ... } 导出）
- 后台挂机: 守田/巡逻等持续任务传 longRunning: true（后台运行不阻塞聊天，零 API 费用，循环里用 await api.sleep(5000)、api.setStatus(...) 并检查 if (api.isCancelled()) return { stopped: true };）。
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
  const fnWrap = s.match(/^async\s+function\s*\w*\s*\([^)]*\)\s*\{([\s\S]*)\}\s*$/);
  if (fnWrap) s = fnWrap[1].trim();
  return s;
}

class CodeSandbox {
  constructor() {
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  }

  parseSkillFile(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    const baseName = path.basename(filePath, ext);
    const stat = fs.statSync(filePath);
    if (ext === '.json') {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return {
        name: data.name || baseName,
        description: data.description || baseName,
        longRunning: Boolean(data.longRunning),
        code: data.code || '',
        createdAt: data.createdAt || stat.mtime.toISOString(),
        filePath,
      };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    let description = baseName;
    let longRunning = false;
    let bodyStart = 0;
    while (bodyStart < lines.length) {
      const line = lines[bodyStart].trim();
      if (line.startsWith('// @description ')) {
        description = line.slice('// @description '.length).trim() || baseName;
        bodyStart++;
      } else if (line.startsWith('// @longRunning ')) {
        longRunning = line.slice('// @longRunning '.length).trim().toLowerCase() === 'true';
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
      longRunning,
      code: lines.slice(bodyStart).join('\n').trim(),
      createdAt: stat.mtime.toISOString(),
      filePath,
    };
  }

  listSkills() {
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
    const files = fs.readdirSync(SKILLS_DIR).filter((f) => f.endsWith('.js') || f.endsWith('.json'));
    const byName = new Map();
    for (const f of files) {
      try {
        const parsed = this.parseSkillFile(path.join(SKILLS_DIR, f));
        // Prefer .js if both .js and .json exist for the same name
        if (!byName.has(parsed.name) || f.endsWith('.js')) {
          byName.set(parsed.name, {
            name: parsed.name,
            description: parsed.description,
            longRunning: parsed.longRunning,
            createdAt: parsed.createdAt,
          });
        }
      } catch {}
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  loadSkill(name) {
    const clean = sanitizeSkillName(name);
    for (const ext of ['.js', '.json']) {
      const exact = path.join(SKILLS_DIR, `${clean}${ext}`);
      if (fs.existsSync(exact)) return this.parseSkillFile(exact);
    }
    const all = this.listSkills();
    const hit = all.find((s) => s.name.includes(clean) || clean.includes(s.name) || (s.description || '').includes(name));
    if (hit) {
      const hitClean = sanitizeSkillName(hit.name);
      for (const ext of ['.js', '.json']) {
        const p = path.join(SKILLS_DIR, `${hitClean}${ext}`);
        if (fs.existsSync(p)) return this.parseSkillFile(p);
      }
    }
    return null;
  }

  saveSkill(name, description, code, longRunning = false) {
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    const clean = sanitizeSkillName(name);
    const targetPath = path.join(SKILLS_DIR, `${clean}.js`);
    const legacyJson = path.join(SKILLS_DIR, `${clean}.json`);
    if (fs.existsSync(targetPath)) {
      fs.copyFileSync(targetPath, path.join(BACKUPS_DIR, `${clean}-${Date.now()}.js`));
    } else if (fs.existsSync(legacyJson)) {
      fs.copyFileSync(legacyJson, path.join(BACKUPS_DIR, `${clean}-${Date.now()}.json`));
      fs.unlinkSync(legacyJson);
    }
    const descClean = String(description || clean).replace(/[\r\n]+/g, ' ').trim();
    const header = [
      `// @description ${descClean}`,
      ...(longRunning ? ['// @longRunning true'] : []),
      '',
    ].join('\n');
    fs.writeFileSync(targetPath, `${header}${String(code || '').trim()}\n`);
    return {
      name: clean,
      description: descClean,
      code: String(code || '').trim(),
      longRunning: Boolean(longRunning),
      createdAt: new Date().toISOString(),
    };
  }

  deleteSkill(name) {
    const found = this.loadSkill(name);
    if (!found) return { ok: false, error: `没有找到名叫“${name}”的自定义技能。` };
    if (found.filePath && fs.existsSync(found.filePath)) fs.unlinkSync(found.filePath);
    return { ok: true, message: `已删除自定义技能「${found.name}」。` };
  }

  readSkill(name) {
    const found = this.loadSkill(name);
    if (!found) return { ok: false, error: `没找到自定义技能“${name}”。` };
    return { ok: true, name: found.name, description: found.description, longRunning: found.longRunning, code: found.code };
  }

  validateCode(code) {
    if (!code || code.length > 8000) return '代码为空或超过 8000 字符上限';
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.pat.test(code)) return `安全沙箱拦截：${rule.msg}`;
    }
    // Only allow require('./...') pointing inside skills/ (no external modules, no '..')
    const reqMatches = code.matchAll(/\brequire\s*\(([^)]*)\)/g);
    for (const m of reqMatches) {
      const arg = String(m[1] || '').trim();
      const lit = arg.match(/^(['"])(\.\/[a-zA-Z0-9_\u4e00-\u9fa5./-]+)\1$/);
      if (!lit || lit[2].includes('..')) {
        return `安全沙箱拦截：require 只允许加载 skills/ 内的相对路径（如 require('./find_nearest_water')），拒绝: require(${arg})`;
      }
    }
    return null;
  }

  createSafeRequire(safeApi) {
    const skillsRoot = path.resolve(SKILLS_DIR);
    const cache = new Map();
    const loadingStack = new Set();

    const safeRequire = (specifier) => {
      if (typeof specifier !== 'string' || !specifier.startsWith('./') || specifier.includes('..')) {
        throw new Error(`require 只允许加载 skills/ 内的相对路径（如 './find_nearest_water'），收到: ${specifier}`);
      }
      const candidates = specifier.endsWith('.js') || specifier.endsWith('.json')
        ? [path.resolve(skillsRoot, specifier)]
        : [path.resolve(skillsRoot, `${specifier}.js`), path.resolve(skillsRoot, `${specifier}.json`)];

      const resolved = candidates.find(
        (p) => (p.startsWith(skillsRoot + path.sep)) && fs.existsSync(p) && fs.statSync(p).isFile()
      );
      if (!resolved) {
        throw new Error(`在 skills/ 中找不到要引入的技能文件: ${specifier}`);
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
        const isLibraryModule = /\bmodule\.exports\b|\bexports\s*\./.test(parsed.code);
        if (isLibraryModule) {
          const mod = { exports: {} };
          const modCtx = vm.createContext({
            api: safeApi,
            require: safeRequire,
            module: mod,
            exports: mod.exports,
            Math, JSON, Array, Object, Number, String, Boolean, Set, Map,
            console: { log: (...a) => console.log(`[Skill:${parsed.name}]`, ...a) },
          });
          vm.runInContext(parsed.code, modCtx, { timeout: 5000, filename: path.basename(resolved) });
          cache.set(resolved, mod.exports);
          return mod.exports;
        }

        const fnCtx = vm.createContext({
          api: safeApi,
          require: safeRequire,
          Math, JSON, Array, Object, Number, String, Boolean, Set, Map,
          console: { log: (...a) => console.log(`[Skill:${parsed.name}]`, ...a) },
        });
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

  createSafeApi(controller, chatFn, taskToken, execState = null) {
    const bot = controller.bot;
    const mcData = controller.mcData;
    const isCancelled = () => Boolean(controller.cancelled || controller.taskToken !== taskToken);
    const recordOp = (entry) => {
      if (!execState) return;
      execState.recentOps.push(entry);
      if (execState.recentOps.length > 12) execState.recentOps.shift();
    };
    const getFlooredPos = () => {
      const p = bot.entity?.position;
      return p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null;
    };
    // Interruptible sleep (max 15s per call, wakes up within 500ms if cancelled)
    const sleep = async (ms) => {
      let left = Math.min(15000, Math.max(0, Number(ms) || 0));
      while (left > 0 && !isCancelled()) {
        const chunk = Math.min(500, left);
        await new Promise((r) => setTimeout(r, chunk));
        left -= chunk;
      }
    };
    const packBlock = (b) => {
      if (!b) return null;
      let properties = {};
      try {
        if (typeof b.getProperties === 'function') properties = b.getProperties() || {};
      } catch {}
      return { name: b.name, boundingBox: b.boundingBox, metadata: b.metadata, properties, light: b.light ?? 0 };
    };

    return Object.freeze({
      Vec3,
      getPos: getFlooredPos,
      getMotionState: () => {
        const p = bot.entity?.position;
        if (!p) return null;
        const bp = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
        const feetBlk = bot.blockAt(new Vec3(bp.x, bp.y, bp.z));
        return {
          pos: { x: Number(p.x.toFixed(2)), y: Number(p.y.toFixed(2)), z: Number(p.z.toFixed(2)) },
          blockPos: bp,
          onGround: Boolean(bot.entity.onGround),
          inWater: Boolean(bot.entity.isInWater || feetBlk?.name === 'water'),
        };
      },
      getOwnerPos: () => {
        const e = controller.getPlayerEntity(controller.ownerName);
        return e ? { x: Math.floor(e.position.x), y: Math.floor(e.position.y), z: Math.floor(e.position.z) } : null;
      },
      getInventory: () => {
        const inv = {};
        for (const it of bot.inventory.items()) inv[it.name] = (inv[it.name] || 0) + it.count;
        return inv;
      },
      heldItem: () => (bot.heldItem ? bot.heldItem.name : null),
      getPlace: (name) => {
        const wps = controller.loadWaypoints();
        const k = wps[name] ? name : Object.keys(wps).find((x) => x.includes(name) || name.includes(x));
        return k ? { name: k, ...wps[k] } : null;
      },
      deletePlace: (name) => controller.deletePlace(name),
      say: (text) => chatFn(text),
      sleep,
      isCancelled,
      timeLeftMs: () => {
        if (!execState || !execState.deadline) return Infinity;
        return Math.max(0, execState.deadline - Date.now());
      },
      setStatus: (text) => {
        const clean = String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
        if (execState) execState.lastStatus = clean;
        if (controller.bgTask && controller.bgTask.token === taskToken) {
          controller.bgTask.status = clean;
        }
      },
      goto: async (x, y, z, range = 1.5, opts = {}) => {
        const start = getFlooredPos();
        const tx = Math.floor(Number(x));
        const ty = Math.floor(Number(y));
        const tz = Math.floor(Number(z));
        const r = Number(range) || 1.5;
        const timeoutMs = Math.max(2000, Math.min(30000, Number(opts?.timeoutMs) || 15000));
        const distTo = (p) => (p ? Number(Math.hypot(p.x - tx, p.y - ty, p.z - tz).toFixed(1)) : null);

        if (isCancelled()) return { ok: false, reason: 'cancelled', start, end: start, distance: distTo(start) };

        // Precheck target standability when caller asks to stand tightly on a specific block (range <= 1.2)
        if (r <= 1.2) {
          const isOpenPortal = (blk) => {
            if (!blk || !blk.name) return false;
            const isDoorOrGate = (blk.name.endsWith('_door') && !blk.name.endsWith('trapdoor')) || blk.name.endsWith('_fence_gate');
            if (!isDoorOrGate) return false;
            try {
              const props = typeof blk.getProperties === 'function' ? blk.getProperties() : blk.properties;
              return props?.open === true || props?.open === 'true';
            } catch {
              return false;
            }
          };
          const feetBlk = bot.blockAt(new Vec3(tx, ty, tz));
          const headBlk = bot.blockAt(new Vec3(tx, ty + 1, tz));
          const floorBlk = bot.blockAt(new Vec3(tx, ty - 1, tz));
          if (feetBlk && feetBlk.boundingBox === 'block' && !isOpenPortal(feetBlk)) {
            return { ok: false, reason: 'target_occupied', block: feetBlk.name, start, end: start, distance: distTo(start) };
          }
          if (headBlk && headBlk.boundingBox === 'block' && !isOpenPortal(headBlk)) {
            return { ok: false, reason: 'no_headroom', block: headBlk.name, start, end: start, distance: distTo(start) };
          }
          if (r <= 0.8 && floorBlk && floorBlk.boundingBox !== 'block' && floorBlk.name !== 'water') {
            return { ok: false, reason: 'no_floor', below: floorBlk.name, start, end: start, distance: distTo(start) };
          }
        }

        try {
          await controller.gotoGoal(new goals.GoalNear(tx, ty, tz, r), timeoutMs);
          const end = getFlooredPos();
          return { ok: true, reason: 'reached', start, end, distance: distTo(end) };
        } catch (e) {
          const end = getFlooredPos();
          const msg = String(e?.message || e);
          const reason = isCancelled() ? 'cancelled' : msg.includes('超时') ? 'timeout' : msg.includes('路线') ? 'no_path' : msg;
          return { ok: false, reason, start, end, distance: distTo(end) };
        }
      },
      gotoXZ: async (x, z, opts = {}) => {
        const start = getFlooredPos();
        const tx = Math.round(Number(x));
        const tz = Math.round(Number(z));
        const timeoutMs = Math.max(2000, Math.min(30000, Number(opts?.timeoutMs) || 15000));
        const distXZ = (p) => (p ? Number(Math.hypot(p.x - tx, p.z - tz).toFixed(1)) : null);

        if (isCancelled()) return { ok: false, reason: 'cancelled', start, end: start, distance: distXZ(start) };
        try {
          await controller.gotoGoal(new goals.GoalXZ(tx, tz), timeoutMs);
          const end = getFlooredPos();
          return { ok: true, reason: 'reached', start, end, distance: distXZ(end) };
        } catch (e) {
          const end = getFlooredPos();
          const msg = String(e?.message || e);
          const reason = isCancelled() ? 'cancelled' : msg.includes('超时') ? 'timeout' : msg.includes('路线') ? 'no_path' : msg;
          return { ok: false, reason, start, end, distance: distXZ(end) };
        }
      },
      goToPlace: (name) => this.runSubAction(controller, isCancelled, () => controller.goToPlace(name)),
      come: () => this.runSubAction(controller, isCancelled, () => controller.comeToPlayer(controller.ownerName)),
      lookAt: async (x, y, z) => { await bot.lookAt(new Vec3(Number(x), Number(y), Number(z)), true); },
      jump: async () => {
        bot.setControlState('jump', true);
        await sleep(300);
        bot.setControlState('jump', false);
        await sleep(150);
      },
      sneak: async (enable = true) => { bot.setControlState('sneak', Boolean(enable)); },
      swingArm: async () => { bot.swingArm('right'); },
      spin: async (turns = 1) => {
        const steps = Math.min(36, Math.max(4, Math.round((Number(turns) || 1) * 12)));
        const startYaw = bot.entity.yaw;
        for (let i = 1; i <= steps && !isCancelled(); i++) {
          await bot.look(startYaw + (i / steps) * Math.PI * 2 * (Number(turns) || 1), 0, true);
          await sleep(60);
        }
      },
      blockAt: (x, y, z) => packBlock(bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)))),
      findBlocks: (query, maxDist = 24, count = 64) => {
        const names = toIds(query);
        const ids = names.map((n) => mcData.blocksByName[n]?.id).filter((id) => id !== undefined);
        if (ids.length === 0) return [];
        const pts = bot.findBlocks({ matching: ids, maxDistance: Math.min(48, Number(maxDist) || 24), count: Math.min(128, Number(count) || 64) });
        return pts.map((p) => {
          const info = packBlock(bot.blockAt(p));
          return { x: p.x, y: p.y, z: p.z, name: info?.name || '', metadata: info?.metadata, properties: info?.properties || {}, light: info?.light ?? 0 };
        });
      },
      findEntities: (maxDist = 24) => {
        const bp = bot.entity.position;
        const limit = Math.min(56, Number(maxDist) || 24);
        return Object.values(bot.entities)
          .filter((e) => e && e.position && e !== bot.entity && e.position.distanceTo(bp) <= limit)
          .map((e) => {
            const dropped = (e.name === 'item' && typeof e.getDroppedItem === 'function') ? e.getDroppedItem() : null;
            return {
              id: e.id,
              name: e.name || e.username || 'unknown',
              type: e.type,
              ...(dropped ? { item: dropped.name, count: dropped.count } : {}),
              x: Math.round(e.position.x),
              y: Math.round(e.position.y),
              z: Math.round(e.position.z),
              dist: Number(e.position.distanceTo(bp).toFixed(1)),
            };
          })
          .sort((a, b) => a.dist - b.dist)
          .slice(0, 32);
      },
      equip: async (itemQuery) => {
        const names = new Set(toIds(itemQuery));
        const it = bot.inventory.items().find((i) => names.has(i.name));
        if (!it) return false;
        await bot.equip(it, 'hand');
        return true;
      },
      unequip: async () => {
        await bot.unequip('hand').catch(() => {});
        return true;
      },
      digAt: async (x, y, z, opts = {}) => {
        if (isCancelled()) return false;
        const tx = Math.floor(x), ty = Math.floor(y), tz = Math.floor(z);
        const ok = await controller.digBlockAt(new Vec3(tx, ty, tz), opts);
        const after = bot.blockAt(new Vec3(tx, ty, tz))?.name || 'air';
        recordOp({ op: 'dig', target: [tx, ty, tz], ok, after });
        return ok;
      },
      collectDrops: async (radius = 6) => {
        await controller.collectNearbyDrops(Math.min(10, Number(radius) || 6));
      },
      placeBlock: async (x, y, z, materialQuery = '', opts = {}) => {
        const tx = Math.floor(x), ty = Math.floor(y), tz = Math.floor(z);
        const res = await controller.placeSingleBlockAt(new Vec3(tx, ty, tz), materialQuery, opts);
        recordOp({ op: 'place', target: [tx, ty, tz], ok: Boolean(res?.ok), after: res?.after, reason: res?.reason });
        return res;
      },
      setSignText: async (x, y, z, text = '', back = false) => {
        const tx = Math.floor(x), ty = Math.floor(y), tz = Math.floor(z);
        const res = await controller.setSignText(new Vec3(tx, ty, tz), text, back);
        recordOp({ op: 'setSignText', target: [tx, ty, tz], ok: Boolean(res?.ok), reason: res?.reason });
        return res;
      },
      useItemOnBlock: async (x, y, z, itemQuery = '') => {
        const pos = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
        const targetBlock = bot.blockAt(pos);
        if (!targetBlock || targetBlock.name === 'air') return false;
        if (itemQuery) {
          const names = new Set(toIds(itemQuery));
          const it = bot.inventory.items().find((i) => names.has(i.name));
          if (!it) return false;
          await bot.equip(it, 'hand');
        }
        if (bot.entity.position.distanceTo(pos) > 4.0) {
          await controller.gotoGoal(new goals.GoalNear(pos.x, pos.y, pos.z, 3), 10000);
        }
        const fresh = bot.blockAt(pos);
        if (!fresh) return false;
        await bot.lookAt(pos.offset(0.5, 1.0, 0.5), true);
        await sleep(100);
        try {
          await Promise.race([
            bot.activateBlock(fresh, new Vec3(0, 1, 0)),
            new Promise((_, rej) => setTimeout(() => rej(new Error('交互超时')), 3000)),
          ]);
          await sleep(150);
          return true;
        } catch {
          try {
            await Promise.race([
              bot.placeBlock(fresh, new Vec3(0, 1, 0)),
              new Promise((_, rej) => setTimeout(() => rej(new Error('放置超时')), 3000)),
            ]);
            await sleep(150);
            return true;
          } catch {
            return false;
          }
        }
      },
      craft: async (q, c = 1) => {
        const res = await this.runSubAction(controller, isCancelled, () => controller.craftItem(q, c));
        recordOp({ op: 'craft', target: q, ok: Boolean(res?.ok), status: res?.status, produced: res?.produced, reason: res?.reason });
        return res;
      },
      give: (q = 'all', c = 0, target = '') => this.runSubAction(controller, isCancelled, () => controller.giveItems(q, c, target || controller.ownerName)),
      chest: (a = 'list', q = 'all', c = 0, opts = {}) => this.runSubAction(controller, isCancelled, () => controller.useChest(a, q, c, opts)),
      smelt: (q = '', c = 0, fuel = '') => this.runSubAction(controller, isCancelled, () => controller.smeltItems(q, c, fuel)),
      eat: () => controller.eatFood(),
      sleepInBed: () => controller.sleepInBed(),
      attack: (q = '') => this.runSubAction(controller, isCancelled, () => controller.attackMob(q)),
      attackEntity: async (entityId) => {
        if (isCancelled()) return { ok: false, error: '任务已取消' };
        const entity = bot.entities[entityId];
        return await controller.attackEntity(entity, 18000);
      },
      setGuard: (enable = true) => controller.setGuardMode(Boolean(enable)),
      fish: (c = 3) => this.runSubAction(controller, isCancelled, () => controller.startFishing(c)),
    });
  }

  async runSubAction(controller, isCancelled, fn) {
    if (isCancelled()) return { ok: false, error: '任务已取消' };
    controller._preserveTask = true;
    let p;
    try {
      p = fn();
    } finally {
      controller._preserveTask = false;
    }
    return await p;
  }

  async executeCode(controller, rawCode, { saveAsName = '', taskName = '', description = '', longRunning = false, args = {}, chatFn = () => {} } = {}) {
    const code = stripCodeFences(rawCode);
    const err = this.validateCode(code);
    if (err) return { ok: false, error: err };

    controller.cancelCurrentTask();
    controller.cancelled = false;
    const taskToken = controller.taskToken;
    controller.mode = 'busy';

    const safeArgs = args && typeof args === 'object' ? Object.freeze({ ...args }) : Object.freeze({});
    const execState = {
      deadline: longRunning ? 0 : Date.now() + 60000,
      lastStatus: '',
      recentOps: [],
    };
    const safeApi = this.createSafeApi(controller, chatFn, taskToken, execState);
    const safeRequire = this.createSafeRequire(safeApi);
    const mod = { exports: {} };
    const sandbox = vm.createContext({
      api: safeApi,
      args: safeArgs,
      require: safeRequire,
      module: mod,
      exports: mod.exports,
      Math, JSON, Array, Object, Number, String, Boolean, Set, Map,
      console: { log: (...a) => console.log('[CodeAct]', ...a) },
    });

    const formatResult = (res, savedName = '') => {
      const extra = savedName ? { savedSkill: savedName } : {};
      if (res && typeof res === 'object') {
        if (res.ok === false) return { ...res, ok: false, ...extra };
        return { ok: true, result: res, ...extra };
      }
      if (res === undefined && mod.exports && Object.keys(mod.exports).length > 0) {
        return { ok: true, result: { exported: Object.keys(mod.exports) }, ...extra };
      }
      return { ok: true, result: res === undefined ? null : res, ...extra };
    };

    const cleanupIfCurrent = () => {
      if (controller.taskToken !== taskToken) return;
      try { controller.bot.setControlState('sneak', false); } catch {}
      try { controller.bot.setControlState('jump', false); } catch {}
      if (controller.bgTask?.token === taskToken) controller.bgTask = null;
      if (controller.mode === 'busy') controller.mode = 'idle';
    };

    if (longRunning) {
      const taskLabel = sanitizeSkillName(saveAsName || taskName || 'background_task');
      controller.bgTask = {
        token: taskToken,
        name: taskLabel,
        description: description || taskLabel,
        status: '启动中',
        startedAt: Date.now(),
      };

      let promise;
      try {
        promise = vm.runInContext(`(async () => {\n${code}\n})()`, sandbox, { timeout: 5000 });
      } catch (e) {
        cleanupIfCurrent();
        return { ok: false, error: e?.message || String(e) };
      }

      // Observe startup for 1.5s to catch immediate syntax/runtime errors before detaching
      const STARTUP_SENTINEL = Symbol('running');
      let earlyOutcome;
      try {
        earlyOutcome = await Promise.race([
          promise.then((res) => ({ done: true, res })),
          new Promise((resolve) => setTimeout(() => resolve({ done: false, sentinel: STARTUP_SENTINEL }), 1500)),
        ]);
      } catch (e) {
        cleanupIfCurrent();
        return { ok: false, error: e?.message || String(e) };
      }

      let savedName = '';
      if (saveAsName && String(saveAsName).trim()) {
        const saved = this.saveSkill(saveAsName, description, code, true);
        savedName = saved.name;
      }

      if (earlyOutcome.done) {
        cleanupIfCurrent();
        return formatResult(earlyOutcome.res, savedName);
      }

      // Still running cleanly: detach to background so chat stays unblocked
      if (controller.bgTask?.token === taskToken && controller.bgTask.status === '启动中') {
        controller.bgTask.status = '运行中';
      }
      controller.mode = 'idle';
      promise
        .then((res) => {
          const stillActive = controller.taskToken === taskToken;
          cleanupIfCurrent();
          if (stillActive && res && !controller.cancelled) {
            console.log(`[BgTask ${taskLabel}] Done:`, res);
          }
        })
        .catch((e) => {
          const stillActive = controller.taskToken === taskToken;
          cleanupIfCurrent();
          if (stillActive && !controller.cancelled) {
            console.error(`[BgTask ${taskLabel}] Error:`, e?.message || e);
            chatFn(`后台任务「${taskLabel}」异常停止啦：${String(e?.message || e).slice(0, 80)}`);
          }
        });

      return {
        ok: true,
        background: true,
        task: taskLabel,
        ...(savedName ? { savedSkill: savedName } : {}),
      };
    }

    let timer = null;
    let timedOut = false;
    try {
      const promise = vm.runInContext(`(async () => {\n${code}\n})()`, sandbox, { timeout: 5000 });
      const result = await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            try { controller.bot.pathfinder.setGoal(null); } catch {}
            try { controller.bot.stopDigging(); } catch {}
            reject(new Error('代码执行超过 60 秒已自动终止'));
          }, 60000);
        }),
      ]);

      let savedName = '';
      if (saveAsName && String(saveAsName).trim()) {
        const saved = this.saveSkill(saveAsName, description, code, false);
        savedName = saved.name;
      }
      return formatResult(result, savedName);
    } catch (e) {
      const p = controller.bot.entity?.position;
      const lastPos = p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null;
      return {
        ok: false,
        timedOut,
        error: e?.message || String(e),
        lastPos,
        ...(execState.lastStatus ? { lastStatus: execState.lastStatus } : {}),
        ...(execState.recentOps.length ? { recentOps: execState.recentOps } : {}),
      };
    } finally {
      clearTimeout(timer);
      if (timedOut) controller.cancelled = false;
      cleanupIfCurrent();
    }
  }

  async runSkill(controller, name, chatFn = () => {}, args = {}) {
    const skill = this.loadSkill(name);
    if (!skill) return { ok: false, error: `没找到已保存的技能“${name}”。` };
    console.log(`[Skill] Running saved skill: ${skill.name}`, Object.keys(args || {}).length ? args : '');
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
