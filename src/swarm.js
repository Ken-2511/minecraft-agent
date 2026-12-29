const mineflayer = require('mineflayer');
const { pathfinder } = require('mineflayer-pathfinder');
const pvp = require('mineflayer-pvp').plugin;
const minecraftData = require('minecraft-data');
const { BotController } = require('./controller');

class SwarmManager {
  constructor({ host, port, version, ownerName, prefix = 'MaoMao', maxWorkers = 10, sandbox, createWorkerBrain }) {
    this.host = host;
    this.port = port;
    this.version = version;
    this.ownerName = ownerName;
    this.prefix = prefix;
    this.maxWorkers = Math.max(1, Math.min(10, Number(maxWorkers) || 10));
    this.sandbox = sandbox;
    this.createWorkerBrain = createWorkerBrain;
    this.workers = new Map(); // name -> { name, bot, controller, brain, foodInterval, task, lastReport, startedAt }
    this.chatToOwner = true; // Whisper worker updates to owner via /msg (toggleable via !swarm chat)
    this.onWorkerProgress = () => {};
    this.onWorkerReport = () => {};
  }

  setChatToOwner(enable) {
    this.chatToOwner = Boolean(enable);
    return this.chatToOwner;
  }

  whisperOwner(worker, text) {
    if (!this.chatToOwner || !this.ownerName || !worker?.bot) return;
    const cleaned = String(text || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').replace(/^\/+/, '').trim();
    if (!cleaned) return;
    const maxLen = 160;
    for (let i = 0; i < cleaned.length; i += maxLen) {
      try {
        worker.bot.chat(`/msg ${this.ownerName} ${cleaned.slice(i, i + maxLen)}`);
      } catch {}
    }
  }

  poolNames() {
    const list = [];
    for (let i = 1; i <= this.maxWorkers; i++) list.push(`${this.prefix}${i}`);
    return list;
  }

  pickSlot(requestedName = '') {
    const pool = this.poolNames();
    const req = String(requestedName || '').trim();
    if (req) {
      const exact = pool.find((n) => n.toLowerCase() === req.toLowerCase());
      if (!exact) return { error: `分身名必须是 ${pool[0]}~${pool[pool.length - 1]} 之一` };
      const existing = this.workers.get(exact);
      if (existing && existing.brain?.busy) {
        return { error: `${exact} 正在执行任务中，可用 swarm(tell) 中途指挥或选其他空闲编号` };
      }
      return { name: exact };
    }
    // Prefer an already-connected idle worker first, then first unused slot
    for (const n of pool) {
      const w = this.workers.get(n);
      if (w && !w.brain?.busy) return { name: n };
    }
    for (const n of pool) {
      if (!this.workers.has(n)) return { name: n };
    }
    return { error: `最多同时召唤 ${this.maxWorkers} 只分身，目前全部都在忙，请先 dismiss 空闲分身或稍后再试` };
  }

  async ensureConnected(workerName) {
    const existing = this.workers.get(workerName);
    if (existing && existing.bot && existing.bot.entity) return existing;
    if (existing) this.dismiss(workerName);

    console.log(`[Swarm] Spawning worker ${workerName} -> ${this.host}:${this.port} (v${this.version})...`);
    const bot = mineflayer.createBot({
      host: this.host,
      port: this.port,
      username: workerName,
      version: this.version,
      auth: 'offline',
      hideErrors: false,
    });
    bot.loadPlugin(pathfinder);
    bot.loadPlugin(pvp);

    const record = await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { bot.quit(); } catch {}
          reject(new Error(`分身 ${workerName} 连接超时（15s）`));
        }
      }, 15000);

      const cleanupFail = (reason) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`分身 ${workerName} 连接失败: ${reason}`));
        }
      };

      bot.once('kicked', (r) => cleanupFail(typeof r === 'string' ? r : JSON.stringify(r)));
      bot.once('error', (e) => cleanupFail(e?.message || String(e)));
      bot.once('end', (r) => cleanupFail(r || 'disconnected'));

      bot.once('spawn', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        const mcData = minecraftData(bot.version);
        const controller = new BotController(bot, mcData, this.ownerName);
        const brain = this.createWorkerBrain(workerName);

        const foodInterval = setInterval(async () => {
          if (!controller || bot.food > 14) return;
          await controller.eatFood().catch(() => {});
        }, 5000);

        const worker = {
          name: workerName,
          bot,
          controller,
          brain,
          foodInterval,
          task: '',
          lastReport: '',
          startedAt: Date.now(),
        };
        this.workers.set(workerName, worker);

        bot.on('death', () => {
          controller.cancelCurrentTask();
          worker.lastReport = '在任务中挂掉并重生了';
          console.log(`[Swarm:${workerName}] Died & respawning`);
        });
        bot.on('kicked', (r) => console.warn(`[Swarm:${workerName}] Kicked:`, r));
        bot.on('error', (e) => console.error(`[Swarm:${workerName}] Error:`, e?.message || e));
        bot.on('end', () => {
          clearInterval(foodInterval);
          if (this.workers.get(workerName) === worker) {
            this.workers.delete(workerName);
          }
          console.log(`[Swarm:${workerName}] Disconnected`);
        });

        console.log(`[Swarm] Worker ${workerName} spawned at ${bot.entity.position.toString()}`);
        resolve(worker);
      });
    });

    return record;
  }

  async forkWorker({ name = '', task = '', parentHistory = [], parentSessionId = '', assistantToolMsg = null, currentCallId = '' }) {
    const cleanTask = String(task || '').trim();
    if (!cleanTask) return { ok: false, error: 'fork 必须提供清晰的 task 任务说明' };

    const slot = this.pickSlot(name);
    if (slot.error) return { ok: false, error: slot.error };

    let worker;
    try {
      worker = await this.ensureConnected(slot.name);
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }

    const st = worker.controller.getStatus();
    worker.task = cleanTask;
    worker.lastReport = '已接收任务，正在执行';

    // Linux fork() semantics: deep-copy parent history + sessionId (keeps 99% KV-cache prefix hit),
    // return role:'child' on this tool call, AND append an explicit trailing user identity-handoff
    // so lighter models don't mistake themselves for Main Cat after seeing parent's swarm(fork) call.
    const forkedHistory = JSON.parse(JSON.stringify(parentHistory || []));
    if (assistantToolMsg && Array.isArray(assistantToolMsg.tool_calls) && assistantToolMsg.tool_calls.length > 0) {
      forkedHistory.push(JSON.parse(JSON.stringify(assistantToolMsg)));
      for (const c of assistantToolMsg.tool_calls) {
        if (c.id === currentCallId) {
          forkedHistory.push({
            role: 'tool',
            tool_call_id: c.id,
            content: JSON.stringify({
              role: 'child',
              self: worker.name,
              youAreNotMainCat: true,
              pos: st.position,
              health: st.health,
              food: st.food,
              inventory: st.inventory,
              surroundings: st.surroundings,
              task: cleanTask,
            }),
          });
        } else {
          forkedHistory.push({
            role: 'tool',
            tool_call_id: c.id,
            content: JSON.stringify({ ok: true, role: 'sibling', handledByOther: true }),
          });
        }
      }
    }
    forkedHistory.push({
      role: 'user',
      content: [
        `[分身身份切换：你现在是分身小猫 ${worker.name}，不是主猫猫！]`,
        `注意：上面那条 swarm(fork) 是主猫猫用来把你召唤出来的，你就是刚被召唤出来的子分身 ${worker.name}，绝对不是主猫！`,
        `- 你的当前坐标：(${st.position?.x}, ${st.position?.y}, ${st.position?.z})，血量：${st.health}/20，背包：${JSON.stringify(st.inventory)}`,
        `- 你现在必须亲自立刻执行的任务：${cleanTask}`,
        '- 严禁调用 swarm(fork) 再分身，也不要误以为自己是主猫去干等“分身汇报”；缺工具可从箱子拿或自己砍树合成；如任务中途需要等待（如等小麦长大/等烧炼）可正常使用 sleep；任务全部完成后请调用 swarm(action="dismiss", message="1句话完工总结") 汇报并自动下线消失。',
      ].join('\n'),
    });

    // Launch worker brain asynchronously without blocking parent
    worker.brain.runForked({
      controller: worker.controller,
      forkedHistory,
      forkedSessionId: parentSessionId,
      onProgress: (text) => {
        worker.lastReport = String(text || '').slice(0, 140);
        console.log(`[Swarm:${worker.name}] ${worker.lastReport}`);
        this.whisperOwner(worker, text);
        this.onWorkerProgress(worker.name, worker.lastReport);
      },
      onComplete: (reportText) => {
        const summary = String(reportText || '任务已完成').trim();
        if (summary && summary !== worker.lastReport) {
          this.whisperOwner(worker, summary);
        }
        worker.lastReport = summary.slice(0, 140);
        const finalStatus = worker.controller.getStatus();
        console.log(`[Swarm:${worker.name}] Completed -> ${summary} (auto-dismissing)`);
        // Brief delay so the final /msg whisper flushes cleanly before quitting
        setTimeout(() => {
          if (this.workers.get(worker.name) === worker && !worker.brain?.busy) {
            this.dismiss(worker.name);
          }
        }, 600);
        this.onWorkerReport(worker.name, summary, finalStatus);
      },
    });

    return {
      ok: true,
      role: 'parent',
      child: worker.name,
      status: 'running',
      pos: st.position,
      inventory: st.inventory,
    };
  }

  async tellWorker(name, message) {
    const cleanName = String(name || '').trim();
    const cleanMsg = String(message || '').trim();
    if (!cleanName || !cleanMsg) return { ok: false, error: 'tell 需要提供分身 name 和 message' };

    const worker = [...this.workers.values()].find((w) => w.name.toLowerCase() === cleanName.toLowerCase());
    if (!worker) return { ok: false, error: `分身 ${cleanName} 当前不在线` };

    if (worker.brain.busy) {
      worker.brain.enqueueMessage(`[主猫猫中途指示] ${cleanMsg}`);
      return { ok: true, name: worker.name, queued: true };
    }

    worker.task = cleanMsg;
    worker.lastReport = '收到新指示，执行中';
    worker.brain.handleMessage(
      worker.controller,
      `[主猫猫新任务] ${cleanMsg}`,
      [],
      (reply) => {
        worker.lastReport = String(reply || '').slice(0, 140);
        console.log(`[Swarm:${worker.name}] ${worker.lastReport}`);
        this.whisperOwner(worker, reply);
        this.onWorkerProgress(worker.name, worker.lastReport);
      },
      (finalReply) => {
        const summary = String(finalReply || '任务已完成').trim();
        if (summary && summary !== worker.lastReport) {
          this.whisperOwner(worker, summary);
        }
        worker.lastReport = summary.slice(0, 140);
        const finalStatus = worker.controller.getStatus();
        console.log(`[Swarm:${worker.name}] Completed -> ${summary} (auto-dismissing)`);
        setTimeout(() => {
          if (this.workers.get(worker.name) === worker && !worker.brain?.busy) {
            this.dismiss(worker.name);
          }
        }, 600);
        this.onWorkerReport(worker.name, summary, finalStatus);
      }
    );
    return { ok: true, name: worker.name, started: true };
  }

  getStatus() {
    const active = [...this.workers.values()].map((w) => {
      const st = w.controller.getStatus();
      return {
        name: w.name,
        busy: Boolean(w.brain?.busy),
        mode: st.mode,
        pos: st.position,
        health: st.health,
        food: st.food,
        task: w.task,
        lastReport: w.lastReport,
        inventory: st.inventory,
      };
    });
    return {
      ok: true,
      activeCount: active.length,
      maxWorkers: this.maxWorkers,
      pool: `${this.prefix}1..${this.prefix}${this.maxWorkers}`,
      workers: active,
    };
  }

  stopAllTasks() {
    for (const w of this.workers.values()) {
      try { w.controller.stopAll(); } catch {}
      try { w.brain.markStopped(); } catch {}
      w.lastReport = '已被主人的 !stop 停止';
    }
    return this.workers.size;
  }

  dismiss(name = 'all') {
    const q = String(name || 'all').trim().toLowerCase();
    if (q === 'all' || q === '') {
      const names = [...this.workers.keys()];
      for (const n of names) this.dismiss(n);
      return { ok: true, dismissed: names };
    }
    const worker = [...this.workers.values()].find((w) => w.name.toLowerCase() === q);
    if (!worker) return { ok: false, error: `分身 ${name} 当前不在线` };
    clearInterval(worker.foodInterval);
    try { worker.controller.stopAll(); } catch {}
    try { worker.brain.markStopped(); } catch {}
    this.workers.delete(worker.name);
    try { worker.bot.quit(); } catch {}
    console.log(`[Swarm] Dismissed worker ${worker.name}`);
    return { ok: true, dismissed: [worker.name] };
  }
}

module.exports = { SwarmManager };
