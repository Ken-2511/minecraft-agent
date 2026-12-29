require('dotenv').config();
const mineflayer = require('mineflayer');
const { pathfinder } = require('mineflayer-pathfinder');
const pvp = require('mineflayer-pvp').plugin;
const minecraftData = require('minecraft-data');
const { BotController, chatSafe } = require('./controller');
const { CodeSandbox } = require('./sandbox');
const { AgentBrain } = require('./agent');
const { SwarmManager } = require('./swarm');
const { IssueTracker } = require('./issues');
const { Advisor } = require('./advisor');

const CONFIG = {
  host: process.env.MC_HOST || '127.0.0.1',
  port: Number(process.env.MC_PORT || 25568),
  version: process.env.MC_CLIENT_VERSION || '26.1',
  username: process.env.BOT_USERNAME || 'MinecraftAgent',
  owner: process.env.OWNER_NAME || 'YourUsername',
  triggers: (process.env.TRIGGER_WORDS || '猫猫,agent,bot')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  passiveBots: new Set(
    (process.env.PASSIVE_BOTS || process.env.IGNORE_USERS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  ),
  otherBotKeywords: (process.env.OTHER_BOT_KEYWORDS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
  openrouterModel: process.env.OPENROUTER_MODEL || 'meta/muse-ember-1.1',
  openrouterBaseUrl: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
  openrouterReasoningEffort: process.env.OPENROUTER_REASONING_EFFORT || '',
  compactTokens: Number(process.env.COMPACT_TOKENS) || 100000,
  swarmPrefix: process.env.SWARM_PREFIX || 'MaoMao',
  swarmMaxWorkers: Number(process.env.SWARM_MAX_WORKERS) || 10,
  githubRepo: process.env.GITHUB_REPO || '',
  githubToken: process.env.GITHUB_TOKEN || '',
  advisorBackend: process.env.ADVISOR_BACKEND || '',
  advisorModel: process.env.ADVISOR_MODEL || '',
  advisorBin: process.env.ADVISOR_BIN || '',
  advisorMaxPerHour: Number(process.env.ADVISOR_MAX_PER_HOUR) || 10,
  advisorTimeoutSec: Number(process.env.ADVISOR_TIMEOUT_SEC) || 120,
};

let freeChatMode = false;
let lastOwnerEngageAt = 0;
const ACTIVE_WINDOW_MS = 180000; // 3分钟连续对话窗口
let lastOtherReplyAt = 0;
const recentPublicChat = [];

function recordPublicChat(username, text) {
  recentPublicChat.push(`${username}: ${text.slice(0, 80)}`);
  if (recentPublicChat.length > 10) recentPublicChat.shift();
}

function startBot() {
  console.log(`[Bot] Connecting as ${CONFIG.username} to ${CONFIG.host}:${CONFIG.port} (v${CONFIG.version}, model=${CONFIG.openrouterModel})...`);

  const bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: CONFIG.username,
    version: CONFIG.version,
    auth: 'offline',
    hideErrors: false,
  });

  bot.loadPlugin(pathfinder);
  bot.loadPlugin(pvp);

  let controller = null;
  let sandbox = null;
  let swarm = null;
  let brain = null;
  let foodInterval = null;

  bot.once('spawn', () => {
    const mcData = minecraftData(bot.version);
    controller = new BotController(bot, mcData, CONFIG.owner);
    sandbox = new CodeSandbox();
    const issueTracker = new IssueTracker({
      token: CONFIG.githubToken,
      repo: CONFIG.githubRepo,
      ownerName: CONFIG.owner,
      botName: CONFIG.username,
      passiveBots: CONFIG.passiveBots,
    });
    const advisor = new Advisor({
      backend: CONFIG.advisorBackend,
      model: CONFIG.advisorModel,
      agyBin: CONFIG.advisorBin,
      openrouterApiKey: CONFIG.openrouterApiKey,
      openrouterBaseUrl: CONFIG.openrouterBaseUrl,
      maxPerHour: CONFIG.advisorMaxPerHour,
      timeoutSec: CONFIG.advisorTimeoutSec,
    });
    swarm = new SwarmManager({
      host: CONFIG.host,
      port: CONFIG.port,
      version: CONFIG.version,
      ownerName: CONFIG.owner,
      prefix: CONFIG.swarmPrefix,
      maxWorkers: CONFIG.swarmMaxWorkers,
      sandbox,
      createWorkerBrain: (workerName) => new AgentBrain({
        apiKey: CONFIG.openrouterApiKey,
        model: brain?.model || CONFIG.openrouterModel,
        baseUrl: CONFIG.openrouterBaseUrl,
        reasoningEffort: CONFIG.openrouterReasoningEffort,
        compactTokens: CONFIG.compactTokens,
        botName: workerName,
        ownerName: CONFIG.owner,
        sandbox,
        issueTracker,
        advisor,
        isWorker: true,
        persistHistory: false,
      }),
    });
    brain = new AgentBrain({
      apiKey: CONFIG.openrouterApiKey,
      model: CONFIG.openrouterModel,
      baseUrl: CONFIG.openrouterBaseUrl,
      reasoningEffort: CONFIG.openrouterReasoningEffort,
      compactTokens: CONFIG.compactTokens,
      botName: CONFIG.username,
      ownerName: CONFIG.owner,
      sandbox,
      swarm,
      issueTracker,
      advisor,
      isWorker: false,
      persistHistory: true,
    });

    // Active supervision: wake Main Cat on worker progress so Main Cat can spot mistakes & intervene via swarm(tell)
    swarm.onWorkerProgress = (workerName, text) => {
      if (!controller || !brain || !text) return;
      const line = `[分身 ${workerName} 实时进展] ${text}（若进展正常无需打扰主人，直接回复 [SILENT]；若发现跑偏、重复干活或出错，立刻用 swarm(tell) 纠正或提醒主人）`;
      if (brain.busy) {
        brain.enqueueMessage(line);
      } else {
        brain.handleMessage(controller, line, recentPublicChat, (reply) => {
          const clean = String(reply || '').trim();
          if (!clean || /^\[?silent\]?$/i.test(clean)) return;
          lastOwnerEngageAt = Date.now();
          chatSafe(bot, clean);
        });
      }
    };

    // SIGCHLD-style callback: when a forked worker finishes, notify Main Cat (queued if busy, woken if idle)
    swarm.onWorkerReport = (workerName, summary, workerStatus) => {
      if (!controller || !brain) return;
      const posStr = workerStatus?.position
        ? `(${workerStatus.position.x},${workerStatus.position.y},${workerStatus.position.z})`
        : '?';
      const report = `[分身 ${workerName} 已完工并自动下线] ${summary} (最后位置:${posStr})`;
      if (brain.busy) {
        brain.enqueueMessage(report);
      } else {
        brain.handleMessage(controller, report, recentPublicChat, (reply) => {
          lastOwnerEngageAt = Date.now();
          chatSafe(bot, reply);
        });
      }
    };

    console.log(`[Bot] Spawned at ${bot.entity.position.toString()} (v${bot.version}, skills=${sandbox.listSkills().length})`);
    if (brain.shouldResumeOnSpawn) {
      brain.shouldResumeOnSpawn = false;
      setTimeout(() => {
        console.log('[Bot] Auto-resuming interrupted task...');
        lastOwnerEngageAt = Date.now();
        brain.handleMessage(
          controller,
          '[系统提示] 你刚刚重连/重启回到游戏，请结合前情记忆无缝继续刚才正在做的任务。',
          recentPublicChat,
          (reply) => {
            lastOwnerEngageAt = Date.now();
            chatSafe(bot, reply);
          }
        );
      }, 1500);
    } else {
      setTimeout(() => {
        chatSafe(bot, `嗨 ${CONFIG.owner}！升级版猫猫 ${CONFIG.username} 上线啦~ 直接喊“猫猫”跟我聊或派活，或 !help 看指令！`);
      }, 1000);
    }

    foodInterval = setInterval(async () => {
      if (!controller || bot.food > 14) return;
      await controller.eatFood().catch(() => {});
    }, 5000);
  });

  bot.on('chat', async (username, message) => {
    if (!controller || !brain) return;
    if (username === bot.username) return;

    const text = message.trim();
    if (!text) return;

    if (username !== CONFIG.owner) recordPublicChat(username, text);
    if (CONFIG.passiveBots.has(username.toLowerCase())) return;

    const lower = text.toLowerCase();
    const mentioned = CONFIG.triggers.some((t) => lower.includes(t)) || lower.includes(CONFIG.username.toLowerCase());

    if (username !== CONFIG.owner) {
      if (mentioned && Date.now() - lastOtherReplyAt > 30000) {
        lastOtherReplyAt = Date.now();
        chatSafe(bot, `你好呀 ${username}！不过猫猫只听主人 ${CONFIG.owner} 的指挥哦~`);
      }
      return;
    }

    // 1. Direct ! commands from owner
    if (text.startsWith('!')) {
      const [cmdRaw, ...rest] = text.slice(1).trim().split(/\s+/);
      const cmd = (cmdRaw || '').toLowerCase();
      const [arg1, arg2, arg3] = rest;

      if (cmd === 'help') {
        chatSafe(bot, '指令: !come !follow !guard !stop !mine !craft !build !chest !smelt !torch !fish !hunt !lure !save !go !places !notes !skills !run !forget !give !inv !swarm !issues !advisor !model !compact !chat !reset');
        return;
      }
      if (cmd === 'advisor') {
        const st = brain.advisor?.getStatus();
        if (!st) {
          chatSafe(bot, '高人顾问未初始化~');
          return;
        }
        if (arg1) {
          brain.advisor.setModel(arg1);
          chatSafe(bot, `已热切换高人模型为: ${brain.advisor.model} (${brain.advisor.backend})`);
        } else {
          chatSafe(bot, st.configured
            ? `当前高人: ${st.model} (${st.backend}，本小时已请教 ${st.usedLastHour}/${st.maxPerHour} 次；!advisor <模型> 可热切换)`
            : '高人顾问尚未启用（可安装 agy CLI 或在 .env 配 ADVISOR_MODEL）');
        }
        return;
      }
      if (cmd === 'issues') {
        if (!brain.issueTracker?.isConfigured()) {
          chatSafe(bot, '尚未配置 GITHUB_REPO / GITHUB_TOKEN，请在 .env 中配置后重启~');
          return;
        }
        const res = await brain.issueTracker.listOpen(10);
        if (!res.ok) {
          chatSafe(bot, `获取 GitHub Issues 失败: ${res.error}`);
        } else if (res.count === 0) {
          chatSafe(bot, '目前没有未关闭的 GitHub Issues，干干净净！');
        } else {
          const top = res.issues.slice(0, 5).map((i) => `#${i.number} ${i.title}`).join('；');
          chatSafe(bot, `当前有 ${res.count} 个未关闭 Issue：${top}`);
        }
        return;
      }
      if (cmd === 'stop') {
        const res = controller.stopAll();
        brain.markStopped();
        const stoppedWorkers = swarm ? swarm.stopAllTasks() : 0;
        chatSafe(bot, stoppedWorkers > 0 ? `${res.message}（同时已叫停 ${stoppedWorkers} 只分身）` : res.message);
        return;
      }
      if (cmd === 'swarm') {
        if (!swarm) return;
        if (arg1 === 'dismiss' || arg1 === 'off') {
          const res = swarm.dismiss(arg2 || 'all');
          chatSafe(bot, res.ok ? `已遣散分身: ${(res.dismissed || []).join('、') || '无'}` : res.error);
        } else if (arg1 === 'chat' || arg1 === 'msg' || arg1 === 'whisper') {
          const next = arg2 ? ['on', 'true', '1', '开'].includes(arg2.toLowerCase()) : !swarm.chatToOwner;
          swarm.setChatToOwner(next);
          chatSafe(bot, next ? '已开启分身小猫私聊汇报（通过 /msg 发给你）~' : '已关闭分身小猫私聊汇报（静默干活，仅向主猫汇报）~');
        } else {
          const st = swarm.getStatus();
          const chatHint = swarm.chatToOwner ? '私聊:开' : '私聊:关';
          if (st.activeCount === 0) {
            chatSafe(bot, `当前没有在线分身（可用池: ${st.pool}，${chatHint}；!swarm chat 可切换私聊）`);
          } else {
            const desc = st.workers.map((w) => `${w.name}(${w.busy ? '忙' : '闲'}:${w.lastReport.slice(0, 20)})`).join('；');
            chatSafe(bot, `在线分身 ${st.activeCount}/${st.maxWorkers} (${chatHint}): ${desc}`);
          }
        }
        return;
      }
      if (cmd === 'come') {
        chatSafe(bot, '好嘞，马上跑过去！');
        const res = await controller.comeToPlayer(CONFIG.owner);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'follow') {
        const res = controller.followPlayer(CONFIG.owner, Number(arg1) || 3);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'guard') {
        const res = controller.setGuardMode(arg1 !== 'off');
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      const fmtRes = (res) => {
        if (!res) return '完成';
        if (!res.ok) return res.error || JSON.stringify(res);
        if (res.background) return `已在后台启动「${res.task}」（发 !stop 停止）`;
        if (res.message) return res.message;
        if (res.result !== undefined) return typeof res.result === 'string' ? res.result : JSON.stringify(res.result);
        return JSON.stringify(res);
      };

      if (cmd === 'mine') {
        if (!arg1) { chatSafe(bot, '用法: !mine <木头/石头/铁矿/草丛> [数量]'); return; }
        const qty = Number(arg2) || 4;
        chatSafe(bot, `收到！这就去挖 ${qty} 个 ${arg1}！`);
        const res = await sandbox.runSkill(controller, 'mine_blocks', (m) => chatSafe(bot, m), { query: arg1, count: qty });
        chatSafe(bot, fmtRes(res));
        return;
      }
      if (cmd === 'craft') {
        if (!arg1) { chatSafe(bot, '用法: !craft <木板/木棍/工作台/木锄/石镐等> [数量]'); return; }
        const res = await controller.craftItem(arg1, Number(arg2) || 1);
        chatSafe(bot, fmtRes(res));
        return;
      }
      if (cmd === 'build') {
        chatSafe(bot, '收到！猫猫开始就地盖一座小房子啦~');
        const res = await sandbox.runSkill(controller, 'build_shelter', (m) => chatSafe(bot, m), { width: 5, depth: 5, height: 3, material: arg1 || '' });
        chatSafe(bot, fmtRes(res));
        return;
      }
      if (cmd === 'chest') {
        const res = await controller.useChest(arg1 || 'list', arg2 || 'all', Number(arg3) || 0);
        chatSafe(bot, fmtRes(res));
        return;
      }
      if (cmd === 'smelt') {
        chatSafe(bot, `收到！猫猫去找熔炉烧炼 ${arg1 || '矿石/食物'}~`);
        const res = await controller.smeltItems(arg1 || '', Number(arg2) || 0);
        chatSafe(bot, fmtRes(res));
        return;
      }
      if (cmd === 'torch') {
        const qty = Number(arg1) || 4;
        const res = await sandbox.runSkill(controller, 'place_torches', (m) => chatSafe(bot, m), { count: qty, radius: Number(arg2) || 12 });
        chatSafe(bot, fmtRes(res));
        return;
      }
      if (cmd === 'fish') {
        const qty = Number(arg1) || 3;
        chatSafe(bot, `耶！猫猫去水边钓 ${qty} 次小鱼干啦~（随时 !stop）`);
        const res = await controller.startFishing(qty, (i, total, item) => chatSafe(bot, `上钩啦 (${i}/${total})！钓到 ${item}~`));
        chatSafe(bot, fmtRes(res));
        return;
      }
      if (cmd === 'hunt') {
        chatSafe(bot, `收到！猫猫出门狩猎 ${arg1 || '动物'}~`);
        const res = await sandbox.runSkill(controller, 'hunt_animals', (m) => chatSafe(bot, m), { query: arg1 || '', count: Number(arg2) || 2 });
        chatSafe(bot, fmtRes(res));
        return;
      }
      if (cmd === 'lure') {
        chatSafe(bot, `收到！猫猫拿着诱饵去外面引 ${arg1 || '小动物'} 啦~`);
        const res = await sandbox.runSkill(controller, 'lure_animals', (m) => chatSafe(bot, m), { query: arg1 || '', destination: arg2 || '', count: Number(arg3) || 1 });
        chatSafe(bot, fmtRes(res));
        return;
      }
      if (cmd === 'save') {
        const res = controller.rememberPlace(arg1, true);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'go') {
        if (!arg1) { chatSafe(bot, '用法: !go <地名>'); return; }
        chatSafe(bot, `出发！猫猫跑去“${arg1}”啦~`);
        const res = await controller.goToPlace(arg1);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'places') {
        chatSafe(bot, controller.listPlaces().message);
        return;
      }
      if (cmd === 'notes' || cmd === 'note') {
        if (!arg1) {
          chatSafe(bot, controller.listNotes().message);
        } else if (arg1 === 'del' || arg1 === 'rm') {
          const res = controller.removeNote(rest.slice(1).join(' '));
          chatSafe(bot, res.ok ? res.message : res.error);
        } else {
          const res = controller.addNote(rest.join(' '));
          chatSafe(bot, res.ok ? res.message : res.error);
        }
        return;
      }
      if (cmd === 'skills') {
        const list = sandbox.listSkills();
        chatSafe(bot, list.length ? `已保存技能: ${list.map((s) => s.name).join('、')}` : '技能库里还没有自定义技能哦！');
        return;
      }
      if (cmd === 'run') {
        if (!arg1) { chatSafe(bot, '用法: !run <技能名> [key=val ...]'); return; }
        const runArgs = {};
        for (const pair of rest.slice(1)) {
          const eq = pair.indexOf('=');
          if (eq > 0) {
            const k = pair.slice(0, eq);
            const v = pair.slice(eq + 1);
            runArgs[k] = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : (v === 'true' ? true : v === 'false' ? false : v);
          }
        }
        const res = await sandbox.runSkill(controller, arg1, (m) => chatSafe(bot, m), runArgs);
        chatSafe(bot, fmtRes(res));
        return;
      }
      if (cmd === 'forget') {
        if (!arg1) { chatSafe(bot, '用法: !forget <技能名>'); return; }
        const res = sandbox.deleteSkill(arg1);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'give') {
        const res = await controller.giveItems(arg1 || 'all', Number(arg2) || 0, CONFIG.owner);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'eat') {
        const res = await controller.eatFood();
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'sleep') {
        const res = await controller.sleepInBed();
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'inv' || cmd === 'status') {
        const st = controller.getStatus();
        const us = brain.getUsageStats();
        const items = Object.entries(st.inventory).map(([k, v]) => `${k}x${v}`).join(', ') || '空';
        const bgText = st.bgTask ? ` 后台:${st.bgTask.name}(${st.bgTask.status})` : '';
        chatSafe(bot, `血量 ${st.health}/20 饱食 ${st.food}/20 模式:${st.mode}${bgText} 上下文:${us.lastPromptTokens}/${us.compactThreshold}tok(缓存${us.cacheHitPercent}%) 背包: ${items}`);
        return;
      }
      if (cmd === 'compact') {
        const announceCompact = (res) => {
          if (!res?.ok) chatSafe(bot, `压缩失败：${res?.error || '未知错误'}`);
          else if (res.skipped) chatSafe(bot, res.message);
          else chatSafe(bot, `上下文已压缩（${res.beforeMessages}条 / ~${res.beforeTokens}tok -> 摘要），记忆轻装上阵啦~`);
        };
        if (brain.busy) {
          chatSafe(bot, '收到！这就无缝压缩上下文~');
          brain.requestCompact(announceCompact);
          return;
        }
        brain.busy = true;
        try {
          announceCompact(await brain.compactHistory());
        } finally {
          brain.busy = false;
        }
        return;
      }
      if (cmd === 'model') {
        if (!arg1) {
          chatSafe(bot, `当前模型: ${brain.model}（发 !model <模型ID> 可热切换）`);
        } else {
          brain.setModel(arg1);
          chatSafe(bot, `已热切换模型为: ${brain.model}`);
        }
        return;
      }
      if (cmd === 'chat') {
        freeChatMode = arg1 ? arg1 === 'on' : !freeChatMode;
        chatSafe(bot, freeChatMode ? '已开启免唤醒对话模式！' : '已切回唤醒词模式，喊“猫猫”叫我哦~');
        return;
      }
      if (cmd === 'reset') {
        brain.resetHistory();
        chatSafe(bot, '好啦，已经清空刚才的对话记忆！');
        return;
      }
      return;
    }

    // 2. Natural language via unified CodeAct agent
    const talkingToOtherBot =
      [...CONFIG.passiveBots, ...CONFIG.otherBotKeywords].some((kw) => kw && lower.includes(kw));
    const inActiveWindow = (Date.now() - lastOwnerEngageAt) <= ACTIVE_WINDOW_MS && !talkingToOtherBot;

    if (mentioned || freeChatMode || inActiveWindow) {
      lastOwnerEngageAt = Date.now();
      await brain.handleMessage(controller, text, recentPublicChat, (reply) => {
        lastOwnerEngageAt = Date.now();
        chatSafe(bot, reply);
      });
    }
  });

  bot.on('death', () => {
    controller?.cancelCurrentTask();
    chatSafe(bot, '呜呜我挂掉了，正在重生回来找你！');
  });

  bot.on('kicked', (reason) => console.warn('[Bot] Kicked:', reason));
  bot.on('error', (err) => console.error('[Bot] Error:', err?.message || err));
  bot.on('end', (reason) => {
    if (foodInterval) clearInterval(foodInterval);
    if (swarm) swarm.dismiss('all');
    console.log(`[Bot] Disconnected (${reason}). Reconnecting in 5s...`);
    setTimeout(startBot, 5000);
  });

  const cleanupOnExit = () => {
    try { swarm?.dismiss('all'); } catch {}
    process.exit(0);
  };
  process.once('SIGINT', cleanupOnExit);
  process.once('SIGTERM', cleanupOnExit);
}

startBot();
