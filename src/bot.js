require('dotenv').config();
const mineflayer = require('mineflayer');
const { pathfinder } = require('mineflayer-pathfinder');
const pvp = require('mineflayer-pvp').plugin;
const minecraftData = require('minecraft-data');
const { BotController, chatSafe } = require('./controller');
const { CodeSandbox } = require('./sandbox');
const { GeminiBrain } = require('./gemini');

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
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-4-helium',
  geminiThinkingLevel: process.env.GEMINI_THINKING_LEVEL || 'low',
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
  console.log(`[Bot] Connecting as ${CONFIG.username} to ${CONFIG.host}:${CONFIG.port} (v${CONFIG.version}, brain=${CONFIG.geminiModel})...`);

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
  let brain = null;
  let foodInterval = null;

  bot.once('spawn', () => {
    const mcData = minecraftData(bot.version);
    controller = new BotController(bot, mcData, CONFIG.owner);
    sandbox = new CodeSandbox();
    brain = new GeminiBrain({
      apiKey: CONFIG.geminiApiKey,
      model: CONFIG.geminiModel,
      thinkingLevel: CONFIG.geminiThinkingLevel,
      botName: CONFIG.username,
      ownerName: CONFIG.owner,
      sandbox,
    });

    console.log(`[Bot] Spawned at ${bot.entity.position.toString()} (v${bot.version}, skills=${sandbox.listSkills().length})`);
    setTimeout(() => {
      chatSafe(bot, `嗨 ${CONFIG.owner}！升级版猫猫 ${CONFIG.username} 上线啦~ 直接喊“猫猫”跟我聊或派活，或 !help 看指令！`);
    }, 1000);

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
        chatSafe(bot, '指令: !come !follow !guard !stop !mine !craft !build !chest !smelt !torch !fish !hunt !lure !save !go !places !notes !skills !run !forget !give !inv !chat !reset');
        return;
      }
      if (cmd === 'stop') {
        const res = controller.stopAll();
        brain.busy = false;
        chatSafe(bot, res.message);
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
      if (cmd === 'mine') {
        if (!arg1) { chatSafe(bot, '用法: !mine <木头/石头/铁矿/草丛> [数量]'); return; }
        const qty = Number(arg2) || 4;
        chatSafe(bot, `收到！这就去挖 ${qty} 个 ${arg1}！`);
        const res = await controller.mineBlocks(arg1, qty);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'craft') {
        if (!arg1) { chatSafe(bot, '用法: !craft <木板/木棍/工作台/木锄/石镐等> [数量]'); return; }
        const res = await controller.craftItem(arg1, Number(arg2) || 1);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'build') {
        chatSafe(bot, '收到！猫猫开始就地盖一座小房子啦~');
        const res = await controller.buildShelter(5, 5, 3, arg1 || '');
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'chest') {
        const res = await controller.useChest(arg1 || 'list', arg2 || 'all', Number(arg3) || 0);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'smelt') {
        chatSafe(bot, `收到！猫猫去找熔炉烧炼 ${arg1 || '矿石/食物'}~`);
        const res = await controller.smeltItems(arg1 || '', Number(arg2) || 0);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'torch') {
        const qty = Number(arg1) || 4;
        const res = await controller.placeTorches(qty, Number(arg2) || 12);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'fish') {
        const qty = Number(arg1) || 3;
        chatSafe(bot, `耶！猫猫去水边钓 ${qty} 次小鱼干啦~（随时 !stop）`);
        const res = await controller.startFishing(qty, (i, total, item) => chatSafe(bot, `上钩啦 (${i}/${total})！钓到 ${item}~`));
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'hunt') {
        chatSafe(bot, `收到！猫猫出门狩猎 ${arg1 || '动物'}~`);
        const res = await controller.huntAnimals(arg1 || '', Number(arg2) || 2);
        chatSafe(bot, res.ok ? res.message : res.error);
        return;
      }
      if (cmd === 'lure') {
        chatSafe(bot, `收到！猫猫拿着诱饵去外面引 ${arg1 || '小动物'} 啦~`);
        const res = await controller.lureAnimals(arg1 || '', arg2 || '', Number(arg3) || 1);
        chatSafe(bot, res.ok ? res.message : res.error);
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
        chatSafe(bot, res.ok ? res.message : res.error);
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
        const items = Object.entries(st.inventory).map(([k, v]) => `${k}x${v}`).join(', ') || '空';
        const bgText = st.bgTask ? ` 后台:${st.bgTask.name}(${st.bgTask.status})` : '';
        chatSafe(bot, `血量 ${st.health}/20 饱食 ${st.food}/20 模式:${st.mode}${bgText} 背包: ${items}`);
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
    console.log(`[Bot] Disconnected (${reason}). Reconnecting in 5s...`);
    setTimeout(startBot, 5000);
  });
}

startBot();
