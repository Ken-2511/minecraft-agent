const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { BLOCK_ALIASES, ITEM_ALIASES, resolveNames } = require('./aliases');

const SKILLS_DIR = path.join(__dirname, '..', 'skills');
const BACKUPS_DIR = path.join(SKILLS_DIR, '.backups');

const FORBIDDEN_PATTERNS = [
  /\bprocess\b/,
  /\brequire\b/,
  /\bimport\s*\(/,
  /\bchild_process\b/,
  /\beval\s*\(/,
  /\bFunction\s*\(/,
  /\bglobalThis\b/,
  /\b__proto__\b/,
  /constructor\s*\.\s*constructor/,
  /\bfetch\s*\(/,
];

const SANDBOX_API_DOCS = `
调用 run_code(code, saveAsName?, description?, longRunning?, argsJson?) 时，code 必须是纯 JS 函数体（禁止 require/process/fs/fetch/eval），可直接使用 args（调用传入参数对象）和以下安全 api（带 async 的必须 await）并 return 一句简短中文结果：
- 状态/感知: api.getPos() | api.getOwnerPos() | api.getInventory() | api.getPlace(name) | api.blockAt(x,y,z) -> {name, boundingBox, metadata, properties}（成熟小麦为 name==='wheat' && (Number(properties?.age)===7 || metadata===7)） | api.findBlocks(query, maxDist=24, count=64)（上限128） | api.findEntities(maxDist=20) | api.isCancelled() | api.setStatus(text)（更新后台任务实时进度，方便主人聊天随时询问）
- 移动/动作: await api.goto(x,y,z, range=1.5) | await api.goToPlace(name) | await api.come() | await api.lookAt(x,y,z) | await api.jump() | await api.sneak(bool) | await api.swingArm() | await api.spin(turns=1) | await api.sleep(ms) | api.say(text)
- 方块/交互: await api.equip(itemQuery) | await api.digAt(x,y,z) | await api.collectDrops(radius=6) | await api.placeBlock(x,y,z, mat='') | await api.useItemOnBlock(x,y,z, itemQuery)（拿锄头右键泥土/草方块开垦，或拿种子右键耕地播种！）
- 组合能力: await api.mine(q, count) | await api.craft(q, count) | await api.give(q, count) | await api.chest(act, q, count) | await api.smelt(q, count) | await api.placeTorches(count, radius) | api.Vec3
守田/挂机等持续任务请传 longRunning: true（后台运行不阻塞聊天，纯本地循环零 API 费用，直到主人派新活或发 !stop 才停；循环里每轮用 await api.sleep(5000)，随时用 api.setStatus('已收X麦子') 更新进度，且务必检查 if (api.isCancelled()) return '已取消';）。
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
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.test(code)) return `安全沙箱拦截：包含禁止关键字 (${pat})`;
    }
    return null;
  }

  createSafeApi(controller, chatFn, taskToken) {
    const bot = controller.bot;
    const mcData = controller.mcData;
    const isCancelled = () => Boolean(controller.cancelled || controller.taskToken !== taskToken);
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
      return { name: b.name, boundingBox: b.boundingBox, metadata: b.metadata, properties };
    };

    return Object.freeze({
      Vec3,
      getPos: () => {
        const p = bot.entity?.position;
        return p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null;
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
      getPlace: (name) => {
        const wps = controller.loadWaypoints();
        const k = wps[name] ? name : Object.keys(wps).find((x) => x.includes(name) || name.includes(x));
        return k ? { ...wps[k] } : null;
      },
      say: (text) => chatFn(text),
      sleep,
      isCancelled,
      setStatus: (text) => {
        if (controller.bgTask && controller.bgTask.token === taskToken) {
          controller.bgTask.status = String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
        }
      },
      goto: async (x, y, z, range = 1.5) => {
        if (isCancelled()) return false;
        await controller.gotoGoal(new goals.GoalNear(Number(x), Number(y), Number(z), Number(range) || 1.5), 15000);
        return true;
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
        const names = resolveNames(query, BLOCK_ALIASES, mcData.blocksByName);
        const ids = names.map((n) => mcData.blocksByName[n]?.id).filter((id) => id !== undefined);
        if (ids.length === 0) return [];
        const pts = bot.findBlocks({ matching: ids, maxDistance: Math.min(48, Number(maxDist) || 24), count: Math.min(128, Number(count) || 64) });
        return pts.map((p) => {
          const info = packBlock(bot.blockAt(p));
          return { x: p.x, y: p.y, z: p.z, name: info?.name || '', metadata: info?.metadata, properties: info?.properties || {} };
        });
      },
      findEntities: (maxDist = 20) => {
        const bp = bot.entity.position;
        return Object.values(bot.entities)
          .filter((e) => e && e.position && e !== bot.entity && e.position.distanceTo(bp) <= Math.min(40, Number(maxDist) || 20))
          .map((e) => ({ name: e.name || e.username || 'unknown', type: e.type, x: Math.round(e.position.x), y: Math.round(e.position.y), z: Math.round(e.position.z), dist: Math.round(e.position.distanceTo(bp)) }))
          .slice(0, 20);
      },
      equip: async (itemQuery) => {
        const names = new Set(resolveNames(itemQuery, ITEM_ALIASES, mcData.itemsByName));
        const it = bot.inventory.items().find((i) => names.has(i.name) || i.name.includes(String(itemQuery || '').toLowerCase()));
        if (!it) return false;
        await bot.equip(it, 'hand');
        return true;
      },
      digAt: async (x, y, z) => {
        const pos = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
        const b = bot.blockAt(pos);
        if (!b || b.name === 'air') return false;
        if (bot.entity.position.distanceTo(pos) > 4.2) {
          await controller.gotoGoal(new goals.GoalNear(pos.x, pos.y, pos.z, 3), 10000);
        }
        const fresh = bot.blockAt(pos);
        if (!fresh || !bot.canDigBlock(fresh)) return false;
        const tool = bot.pathfinder.bestHarvestTool(fresh);
        if (tool) await bot.equip(tool, 'hand').catch(() => {});
        await controller.digWithTimeout(fresh, 8000);
        return true;
      },
      collectDrops: async (radius = 6) => {
        await controller.collectNearbyDrops(Math.min(10, Number(radius) || 6));
      },
      placeBlock: async (x, y, z, materialQuery = '') => {
        const res = await controller.placeSingleBlockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), materialQuery);
        return res === true;
      },
      useItemOnBlock: async (x, y, z, itemQuery = '') => {
        const pos = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
        const targetBlock = bot.blockAt(pos);
        if (!targetBlock || targetBlock.name === 'air') return false;
        if (itemQuery) {
          const names = new Set(resolveNames(itemQuery, ITEM_ALIASES, mcData.itemsByName));
          const it = bot.inventory.items().find((i) => names.has(i.name) || i.name.includes(String(itemQuery).toLowerCase()));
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
      mine: (q, c = 4) => this.runSubAction(controller, isCancelled, () => controller.mineBlocks(q, c)),
      craft: (q, c = 1) => this.runSubAction(controller, isCancelled, () => controller.craftItem(q, c)),
      give: (q = 'all', c = 0) => this.runSubAction(controller, isCancelled, () => controller.giveItems(q, c, controller.ownerName)),
      chest: (a = 'list', q = 'all', c = 0) => this.runSubAction(controller, isCancelled, () => controller.useChest(a, q, c)),
      smelt: (q = '', c = 0) => this.runSubAction(controller, isCancelled, () => controller.smeltItems(q, c)),
      placeTorches: (c = 4, r = 12) => this.runSubAction(controller, isCancelled, () => controller.placeTorches(c, r)),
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
    const safeApi = this.createSafeApi(controller, chatFn, taskToken);
    const sandbox = vm.createContext({
      api: safeApi,
      args: safeArgs,
      Math, JSON, Array, Object, Number, String, Boolean, Set, Map,
      console: { log: (...a) => console.log('[CodeAct]', ...a) },
    });

    const cleanupIfCurrent = () => {
      if (controller.taskToken !== taskToken) return;
      try { controller.bot.setControlState('sneak', false); } catch {}
      try { controller.bot.setControlState('jump', false); } catch {}
      if (controller.bgTask?.token === taskToken) controller.bgTask = null;
      controller.mode = 'idle';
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

      let savedNote = '';
      if (saveAsName && String(saveAsName).trim()) {
        const saved = this.saveSkill(saveAsName, description, code, true);
        savedNote = `（已保存为技能「${saved.name}」）`;
      }

      if (earlyOutcome.done) {
        cleanupIfCurrent();
        return { ok: true, message: `${earlyOutcome.res ? String(earlyOutcome.res) : '执行完成'}${savedNote}` };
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
        message: `已在后台启动长期任务「${taskLabel}」${savedNote}，期间随时可以跟我聊天，发 !stop 可停止。`,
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

      let savedNote = '';
      if (saveAsName && String(saveAsName).trim()) {
        const saved = this.saveSkill(saveAsName, description, code, false);
        savedNote = `（已保存为可复用技能「${saved.name}」）`;
      }
      return { ok: true, message: `${result ? String(result) : '执行完成'}${savedNote}` };
    } catch (e) {
      return { ok: false, timedOut, error: e?.message || String(e) };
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
