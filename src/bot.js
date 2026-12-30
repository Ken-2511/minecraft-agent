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

const splitCsv = (val) => String(val || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

const CONFIG = {
  host: process.env.MC_HOST || '127.0.0.1',
  port: Number(process.env.MC_PORT || 25568),
  version: process.env.MC_CLIENT_VERSION || '26.1',
  username: process.env.BOT_USERNAME || 'MinecraftAgent',
  owner: process.env.OWNER_NAME || 'YourUsername',
  triggers: splitCsv(process.env.TRIGGER_WORDS || '猫猫,agent,bot'),
  passiveBots: new Set(splitCsv(process.env.PASSIVE_BOTS || process.env.IGNORE_USERS)),
  otherBotKeywords: splitCsv(process.env.OTHER_BOT_KEYWORDS),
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
const ACTIVE_WINDOW_MS = 180000;
let lastOtherReplyAt = 0;
const recentPublicChat = [];
let activeSwarm = null;
let signalsBound = false;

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

    const baseBrainConfig = {
      apiKey: CONFIG.openrouterApiKey,
      baseUrl: CONFIG.openrouterBaseUrl,
      reasoningEffort: CONFIG.openrouterReasoningEffort,
      compactTokens: CONFIG.compactTokens,
      ownerName: CONFIG.owner,
      sandbox,
      issueTracker,
      advisor,
    };

    swarm = new SwarmManager({
      host: CONFIG.host,
      port: CONFIG.port,
      version: CONFIG.version,
      ownerName: CONFIG.owner,
      prefix: CONFIG.swarmPrefix,
      maxWorkers: CONFIG.swarmMaxWorkers,
      sandbox,
      createWorkerBrain: (workerName) => new AgentBrain({
        ...baseBrainConfig,
        model: brain?.model || CONFIG.openrouterModel,
        botName: workerName,
        isWorker: true,
        persistHistory: false,
      }),
    });
    activeSwarm = swarm;

    brain = new AgentBrain({
      ...baseBrainConfig,
      model: CONFIG.openrouterModel,
      botName: CONFIG.username,
      swarm,
      isWorker: false,
      persistHistory: true,
    });

    const deliverToBrain = (msg, silentFilter = false) => {
      if (!controller || !brain || !msg) return;
      if (brain.busy) {
        brain.enqueueMessage(msg);
      } else {
        brain.handleMessage(controller, msg, recentPublicChat, (reply) => {
          const clean = String(reply || '').trim();
          if (silentFilter && (!clean || /^\[?silent\]?$/i.test(clean))) return;
          lastOwnerEngageAt = Date.now();
          chatSafe(bot, clean);
        });
      }
    };

    swarm.onWorkerProgress = (workerName, text) => {
      if (!text) return;
      deliverToBrain(
        `[分身 ${workerName} 实时进展] ${text}（若进展正常无需打扰主人，直接回复 [SILENT]；若发现跑偏、重复干活或出错，立刻用 swarm(tell) 纠正或提醒主人）`,
        true
      );
    };

    swarm.onWorkerReport = (workerName, summary, workerStatus) => {
      const posStr = workerStatus?.position
        ? `(${workerStatus.position.x},${workerStatus.position.y},${workerStatus.position.z})`
        : '?';
      deliverToBrain(`[分身 ${workerName} 已完工并自动下线] ${summary} (最后位置:${posStr})`, false);
    };

    console.log(`[Bot] Spawned at ${bot.entity.position.toString()} (v${bot.version}, skills=${sandbox.listSkills().length})`);
    if (brain.shouldResumeOnSpawn) {
      brain.shouldResumeOnSpawn = false;
      setTimeout(() => {
        console.log('[Bot] Auto-resuming interrupted task...');
        lastOwnerEngageAt = Date.now();
        deliverToBrain('[系统提示] 你刚刚重连/重启回到游戏，请结合前情记忆无缝继续刚才正在做的任务。', false);
      }, 1500);
    } else {
      setTimeout(() => {
        chatSafe(bot, `嗨 ${CONFIG.owner}！猫猫 ${CONFIG.username} 上线啦~ 直接喊“猫猫”跟我聊或派活，发 !help 看管理指令！`);
      }, 1000);
    }
  });

  bot.on('chat', async (username, message) => {
    if (!controller || !brain || username === bot.username) return;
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

    // 1. Essential ops/control ! commands
    if (text.startsWith('!')) {
      const [cmdRaw, arg1, arg2] = text.slice(1).trim().split(/\s+/);
      const cmd = (cmdRaw || '').toLowerCase();

      if (cmd === 'help') {
        chatSafe(bot, '管理指令: !stop !status !compact !reset !model !advisor !swarm !issues !chat（日常玩法直接用自然语言跟猫猫说即可~）');
        return;
      }
      if (cmd === 'stop') {
        const res = controller.stopAll();
        brain.markStopped();
        const stoppedWorkers = swarm ? swarm.stopAllTasks() : 0;
        chatSafe(bot, stoppedWorkers > 0 ? `${res.message}（同时已叫停 ${stoppedWorkers} 只分身）` : res.message);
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
      if (cmd === 'reset') {
        controller.stopAll();
        brain.markStopped();
        brain.resetHistory();
        chatSafe(bot, '好啦，已经停止当前动作并清空对话记忆！');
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
      if (cmd === 'advisor') {
        const st = brain.advisor?.getStatus();
        if (!st) {
          chatSafe(bot, '高人顾问未初始化~');
        } else if (arg1) {
          brain.advisor.setModel(arg1);
          chatSafe(bot, `已热切换高人模型为: ${brain.advisor.model} (${brain.advisor.backend})`);
        } else {
          chatSafe(bot, st.configured
            ? `当前高人: ${st.model} (${st.backend}，本小时已请教 ${st.usedLastHour}/${st.maxPerHour} 次；!advisor <模型> 可热切换)`
            : '高人顾问尚未启用（可安装 agy CLI 或在 .env 配 ADVISOR_MODEL）');
        }
        return;
      }
      if (cmd === 'swarm' && swarm) {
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
      if (cmd === 'issues') {
        if (!brain.issueTracker?.isConfigured()) {
          chatSafe(bot, '尚未配置 GITHUB_REPO / GITHUB_TOKEN，请在 .env 中配置后重启~');
          return;
        }
        const res = await brain.issueTracker.listOpen(10);
        if (!res.ok) chatSafe(bot, `获取 GitHub Issues 失败: ${res.error}`);
        else if (res.count === 0) chatSafe(bot, '目前没有未关闭的 GitHub Issues，干干净净！');
        else chatSafe(bot, `当前有 ${res.count} 个未关闭 Issue：${res.issues.slice(0, 5).map((i) => `#${i.number} ${i.title}`).join('；')}`);
        return;
      }
      if (cmd === 'chat') {
        freeChatMode = arg1 ? arg1 === 'on' : !freeChatMode;
        chatSafe(bot, freeChatMode ? '已开启免唤醒对话模式！' : '已切回唤醒词模式，喊“猫猫”叫我哦~');
        return;
      }
      chatSafe(bot, `未知指令 !${cmd}，发 !help 查看可用管理指令，或直接用自然语言告诉我~`);
      return;
    }

    // 2. Natural language via unified CodeAct agent
    const talkingToOtherBot = [...CONFIG.passiveBots, ...CONFIG.otherBotKeywords].some((kw) => kw && lower.includes(kw));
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
    // Stop old brain cleanly before reconnect so two brains never run concurrently or race on history.json
    if (brain) {
      brain.saveHistory();
      brain.persistHistory = false;
      brain.markStopped();
    }
    if (controller) controller.cancelCurrentTask();
    if (swarm) swarm.dismiss('all');
    if (activeSwarm === swarm) activeSwarm = null;
    console.log(`[Bot] Disconnected (${reason}). Reconnecting in 5s...`);
    setTimeout(startBot, 5000);
  });

  if (!signalsBound) {
    signalsBound = true;
    const cleanupOnExit = () => {
      try { activeSwarm?.dismiss('all'); } catch {}
      process.exit(0);
    };
    process.once('SIGINT', cleanupOnExit);
    process.once('SIGTERM', cleanupOnExit);
  }
}

startBot();
