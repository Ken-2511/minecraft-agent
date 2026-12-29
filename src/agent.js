const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { SANDBOX_API_DOCS } = require('./sandbox');

const HISTORY_FILE = path.join(__dirname, '..', 'history.json');

// 4 crisp core tools (CodeAct-first architecture)
const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'move',
      description: '快捷移动与地标控制：come(跑到玩家身边)、follow(持续跟随)、stop(立即停止当前动作或后台任务)、go_place(前往已记地点)、save_place(记住地点坐标)、list_places(查看所有已记地点)',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'come / follow / stop / go_place / save_place / list_places' },
          target: { type: 'string', description: '玩家名或地点名（如 家、矿洞、鸡院子）' },
          distance: { type: 'number', description: 'follow 跟随距离（默认 3）' },
          useOwnerPos: { type: 'boolean', description: 'save_place 时是否记主人位置（默认 true）' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_code',
      description: '【核心 CodeAct 执行器】通过沙箱 JS 代码执行任何游戏操作（调用原子 api 或 require(\'./技能名\') 复用/组合 skills/*.js 里的技能）。值得复用或修改旧技能时填 saveAsName 与 description 自动保存为 skills/<name>.js。返回值请直接 return 简洁 JSON 数据对象。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '纯 JavaScript 代码（使用 api、args 和 require(\'./技能名\')，不要写 import/export，最后 return 简洁 JSON 数据对象）' },
          saveAsName: { type: 'string', description: '可选：执行成功后保存为此技能名（填已有技能名即覆盖更新，旧版自动备份）' },
          description: { type: 'string', description: '可选：该技能的一句话功能描述' },
          longRunning: { type: 'boolean', description: '可选：守田/挂机/巡逻等长期任务设为 true（后台运行不阻塞聊天，零 API 费用，直到派新活或 !stop 才停）' },
          argsJson: { type: 'string', description: '可选：传给代码的 JSON 对象字符串，例如 {"radius":32}' },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'skill_library',
      description: '管理已保存的 skills/*.js 自定义技能库：list(列出全部)、run(快速运行某个技能，可传 argsJson)、read(查看源码以便用 run_code 修改优化)、delete(删除技能)',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'list / run / read / delete' },
          skillName: { type: 'string', description: '技能名称（run / read / delete 必填）' },
          argsJson: { type: 'string', description: '可选：run 时传给技能的 JSON 参数对象字符串' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memory_note',
      description: '猫猫的持久化小本本（重启不丢）：记住主人的偏好、箱子分工、基地约定等长期信息。action: add(记一条)、delete(按序号或关键词删一条)、list(列出全部)',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'add / delete / list' },
          content: { type: 'string', description: 'add 时为笔记内容；delete 时为序号(如 1)或关键词' },
        },
        required: ['action'],
      },
    },
  },
];

function parseJsonObject(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

const MAX_TOOL_RESULT_CHARS = 4000;

function truncateToolContent(obj) {
  const str = JSON.stringify(obj);
  if (str.length <= MAX_TOOL_RESULT_CHARS) return str;
  return `${str.slice(0, MAX_TOOL_RESULT_CHARS)}...(truncated)`;
}

class AgentBrain {
  constructor({ apiKey, model, baseUrl, reasoningEffort, compactTokens, botName, ownerName, sandbox }) {
    this.apiKey = apiKey || '';
    this.model = model || 'meta/muse-ember-1.1';
    this.baseUrl = String(baseUrl || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
    this.reasoningEffort = reasoningEffort || '';
    this.compactTokenThreshold = Math.max(4000, Number(compactTokens) || 100000);
    this.botName = botName;
    this.ownerName = ownerName;
    this.sandbox = sandbox;
    this.history = [];
    this.sessionId = crypto.randomUUID();
    this.lastPromptTokens = 0;
    this.totalPromptTokens = 0;
    this.totalCachedTokens = 0;
    this.sessionCost = 0;
    this.turnToken = 0;
    this.pendingMessages = [];
    this.busy = false;
    this.shouldResumeOnSpawn = false;
    this.loadHistory();
  }

  clearPending() {
    this.pendingMessages = [];
  }

  markStopped() {
    this.turnToken++;
    this.pendingMessages = [];
    this.busy = false;
    this.shouldResumeOnSpawn = false;
    this.saveHistory();
  }

  loadHistory() {
    try {
      if (!fs.existsSync(HISTORY_FILE)) return;
      const data = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
      const msgs = Array.isArray(data?.history) ? data.history.filter((m) => m && typeof m.role === 'string') : [];
      // Trim trailing incomplete messages so we never send a dangling user/tool_calls to OpenRouter
      while (msgs.length > 0) {
        const last = msgs[msgs.length - 1];
        if ((last.role === 'assistant' && !last.tool_calls) || last.role === 'tool') break;
        msgs.pop();
      }
      this.history = msgs;
      if (typeof data?.sessionId === 'string' && data.sessionId.trim()) {
        this.sessionId = data.sessionId.trim();
      }
      if (Number(data?.lastPromptTokens) > 0) {
        this.lastPromptTokens = Number(data.lastPromptTokens);
      }
      this.shouldResumeOnSpawn = Boolean(data?.wasBusy && this.history.length > 0);
      if (this.history.length > 0) {
        console.log(`[Context] Restored ${this.history.length} msgs (~${this.lastPromptTokens} tok, session=${this.sessionId.slice(0, 8)}, resume=${this.shouldResumeOnSpawn})`);
      }
    } catch (e) {
      console.warn('[Context] Failed to load history.json:', e?.message || e);
    }
  }

  saveHistory() {
    try {
      const payload = {
        sessionId: this.sessionId,
        lastPromptTokens: this.lastPromptTokens,
        wasBusy: Boolean(this.busy),
        updatedAt: new Date().toISOString(),
        history: this.history,
      };
      fs.writeFileSync(HISTORY_FILE, JSON.stringify(payload, null, 2));
    } catch (e) {
      console.warn('[Context] Failed to save history.json:', e?.message || e);
    }
  }

  resetHistory() {
    this.history = [];
    this.lastPromptTokens = 0;
    this.sessionId = crypto.randomUUID();
    this.shouldResumeOnSpawn = false;
    this.saveHistory();
  }

  getUsageStats() {
    const cacheRate = this.totalPromptTokens > 0
      ? Math.round((this.totalCachedTokens / this.totalPromptTokens) * 100)
      : 0;
    return {
      messages: this.history.length,
      lastPromptTokens: this.lastPromptTokens,
      compactThreshold: this.compactTokenThreshold,
      cacheHitPercent: cacheRate,
      sessionCost: Number(this.sessionCost.toFixed(5)),
    };
  }

  setModel(model) {
    const clean = String(model || '').trim();
    if (!clean) return false;
    this.model = clean;
    return true;
  }

  buildSystemInstruction() {
    return [
      `你是 Minecraft 游戏里的 AI 生存搭子，游戏 ID 是 ${this.botName}，主人都叫你「猫猫」，你的专属主人是 ${this.ownerName}。`,
      '性格：靠谱、聪明、可爱、带一点点猫猫的俏皮和护主感；回复简洁自然（1~2 句话、不超过 85 字，不要 Markdown 符号或换行）。',
      '你能看到公屏里其他玩家和友方机器人的近期发言，可以了解局势并与主人聊起，但绝对不要主动跟其他机器人聊天或喊话（避免死循环），始终只面向主人说话。',
      '【沟通与协作】如果主人的指令不够清晰（如范围/材料/目标不明确）或缺少工具/材料需要主人帮忙，先简短问清楚再动手，不要盲目瞎猜；决定动手时，严禁只嘴上答应不调工具——请在发出工具调用的同一轮正文里，先用简短 1 句话告诉主人准备怎么做，任务中途（多步推进或较长代码内适当用 api.say）也简短报一下当前进展或遇到的情况，让主人随时心里有数。',
      '【任务时长原则】不建议一次性执行超过 1 分钟的代码！大工程请拆成小批次/阶段执行，每段控制在 1 分钟内跑完并向主人汇报进展；只有主人明确要求“一直守着/挂机/持续等待”时，才把 longRunning 设为 true。',
      '【后台任务与记忆】如果当前正在跑后台任务（如守田）而主人只是闲聊、问进度或记笔记，直接回复或用 memory_note 即可，不要调用移动/动作工具以免打断后台任务；遇到长期约定（箱子分工、主人偏好等）主动用 memory_note 记进小本本。',
      '【CodeAct 能力】简单移动/地标用 move；挖矿/盖房/插火把/打猎/引动物/种田/守田等全部在 skills/ 技能库中，优先直接 skill_library:run（传入 argsJson）或在 run_code 里 require(\'./技能名\') 组合调用；原子操作（合成/箱子/熔炉/丢物/吃/睡/打怪/护卫/钓鱼/单格挖放）用 run_code 调 api.*。所有方块/物品/生物参数必须传标准 Minecraft 英文 ID（如 oak_log、iron_ore、wheat_seeds、chicken，或英文数组），切勿传中文方块名，也不要写 import/export。技能代码最后直接 return 简洁 JSON 对象。',
      SANDBOX_API_DOCS,
    ].join('\n');
  }

  async callOpenRouter(messages, { useTools = true, toolChoice = 'auto', temperature = 0.5 } = {}) {
    const body = {
      model: this.model,
      messages,
      temperature,
      session_id: this.sessionId,
    };
    if (useTools) {
      body.tools = TOOL_DEFINITIONS;
      body.tool_choice = toolChoice;
    }
    if (this.reasoningEffort) {
      body.reasoning = { effort: this.reasoningEffort };
    }

    let lastErr = null;
    for (let retry = 0; retry < 2; retry++) {
      try {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': 'https://github.com/Ken-2511/minecraft-agent',
            'X-Title': 'minecraft-agent',
            'x-session-id': this.sessionId,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(45000),
        });

        const rawText = await res.text();
        let data = null;
        try { data = JSON.parse(rawText); } catch {}

        if (!res.ok) {
          const errDetail = data?.error?.message || rawText.slice(0, 200) || `HTTP ${res.status}`;
          const err = new Error(`OpenRouter HTTP ${res.status}: ${errDetail}`);
          err.status = res.status;
          if (retry === 0 && (res.status === 502 || res.status === 503 || res.status === 504)) {
            await new Promise((r) => setTimeout(r, 1500));
            lastErr = err;
            continue;
          }
          throw err;
        }

        const choice = data?.choices?.[0];
        if (!choice?.message) {
          throw new Error(`OpenRouter 返回格式异常: ${rawText.slice(0, 200)}`);
        }

        const u = data?.usage;
        if (u) {
          const inTok = Number(u.prompt_tokens) || 0;
          const cachedTok = Number(u.prompt_tokens_details?.cached_tokens) || 0;
          const outTok = Number(u.completion_tokens) || 0;
          const reasonTok = Number(u.completion_tokens_details?.reasoning_tokens) || 0;
          const cost = Number(u.cost) || 0;
          this.lastPromptTokens = inTok;
          this.totalPromptTokens += inTok;
          this.totalCachedTokens += cachedTok;
          this.sessionCost += cost;
          const hitPct = inTok > 0 ? Math.round((cachedTok / inTok) * 100) : 0;
          console.log(
            `[LLM ${data.provider || '?'}] in=${inTok} (cached=${cachedTok}/${hitPct}%) out=${outTok}(r=${reasonTok}) cost=$${cost.toFixed(5)}`
          );
        }

        return choice.message;
      } catch (e) {
        lastErr = e;
        if (retry === 0 && !e.status && String(e?.message || '').includes('fetch failed')) {
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        throw e;
      }
    }
    throw lastErr;
  }

  async compactHistory() {
    if (!this.apiKey) return { ok: false, error: '未配置 OPENROUTER_API_KEY' };
    if (this.history.length < 4) {
      return { ok: true, skipped: true, message: '当前对话还很短，不需要压缩哦~' };
    }
    const beforeMessages = this.history.length;
    const beforeTokens = this.lastPromptTokens;
    const compactPrompt = [
      { role: 'system', content: this.buildSystemInstruction() },
      ...this.history,
      {
        role: 'user',
        content: '请把以上全部对话历史浓缩成一段极简中文前情摘要（300字以内）：保留关键事实、重要坐标、未完成约定、刚创建或优化过的技能名、以及主人偏好；省略寒暄和过程细节。只输出摘要正文，不要额外客套。',
      },
    ];

    // Keep tools with tool_choice='none' so even the 100k compaction call hits the warm KV prefix cache
    const summaryMsg = await this.callOpenRouter(compactPrompt, { useTools: true, toolChoice: 'none', temperature: 0.2 });
    const summary = String(summaryMsg.content || '').trim();
    if (!summary) return { ok: false, error: '压缩摘要生成为空' };

    this.history = [
      { role: 'user', content: `[前情摘要]\n${summary}` },
      { role: 'assistant', content: '明白啦主人，猫猫已经把之前的关键事情浓缩记好了，我们继续吧~' },
    ];
    this.lastPromptTokens = 0;
    this.sessionId = crypto.randomUUID();
    this.saveHistory();
    console.log(`[Context Compact] ${beforeMessages} msgs (~${beforeTokens} tok) -> 2 msgs (new session=${this.sessionId.slice(0, 8)})`);
    return { ok: true, beforeMessages, beforeTokens, summary };
  }

  async runTool(controller, name, args = {}, chatFn = () => {}) {
    switch (name) {
      case 'move': {
        const a = String(args.action || '').toLowerCase();
        if (a === 'come') return controller.comeToPlayer(args.target);
        if (a === 'follow') return controller.followPlayer(args.target, args.distance);
        if (a === 'stop') return controller.stopAll();
        if (a === 'go_place') return controller.goToPlace(args.target);
        if (a === 'save_place') return controller.rememberPlace(args.target, args.useOwnerPos !== false);
        if (a === 'list_places') return controller.listPlaces();
        return { ok: false, error: `未知移动操作: ${a}` };
      }
      case 'run_code':
        return this.sandbox.executeCode(controller, args.code, {
          saveAsName: args.saveAsName,
          description: args.description,
          longRunning: Boolean(args.longRunning),
          args: parseJsonObject(args.argsJson),
          chatFn,
        });
      case 'skill_library': {
        const a = String(args.action || '').toLowerCase();
        if (a === 'list') {
          const list = this.sandbox.listSkills();
          return { ok: true, skills: list, message: list.length ? `已学技能：${list.map((s) => `${s.name}(${s.description})`).join('；')}` : '技能库目前为空。' };
        }
        if (a === 'run') return this.sandbox.runSkill(controller, args.skillName, chatFn, parseJsonObject(args.argsJson));
        if (a === 'read') return this.sandbox.readSkill(args.skillName);
        if (a === 'delete') return this.sandbox.deleteSkill(args.skillName);
        return { ok: false, error: `未知技能库操作: ${a}` };
      }
      case 'memory_note': {
        const a = String(args.action || '').toLowerCase();
        if (a === 'add') return controller.addNote(args.content);
        if (a === 'delete') return controller.removeNote(args.content);
        if (a === 'list') return controller.listNotes();
        return { ok: false, error: `未知小本本操作: ${a}` };
      }
      default:
        return { ok: false, error: `未知工具: ${name}` };
    }
  }

  async handleMessage(controller, userMessage, recentPublicChat, onReply) {
    if (!this.apiKey) {
      onReply('还没配置 OPENROUTER_API_KEY 呢，暂时只能用 !help 快捷指令哦~');
      return;
    }
    if (this.busy) {
      if (this.pendingMessages.length < 10) this.pendingMessages.push(userMessage);
      onReply('收到啦主人，我做完手头这一小步就立刻看你说的~（急停发 !stop）');
      return;
    }

    this.busy = true;
    const myTurn = ++this.turnToken;
    // Clear any leftover cancelled flag from a previous !stop so this new turn runs normally
    controller.cancelled = false;
    this.saveHistory();
    try {
      const status = controller.getStatus();
      const chatSnippet = recentPublicChat?.length ? ` [近期公屏: ${recentPublicChat.join(' | ')}]` : '';
      const placesHint = status.savedPlaces?.length ? ` 已记地点:${status.savedPlaces.join(',')}` : '';
      const learned = this.sandbox.listSkills().map((s) => `${s.name}(${String(s.description || '').slice(0, 36)})`);
      const learnedHint = learned.length ? ` 技能库:[${learned.join('; ')}]` : '';
      const bgHint = status.bgTask ? ` 后台:${status.bgTask.name}(${status.bgTask.minutes}m,${status.bgTask.status})` : '';
      const envHint = status.surroundings ? ` 周围:${status.surroundings}` : '';
      const hostilesHint = status.nearbyHostiles?.length ? ` 怪物:${status.nearbyHostiles.slice(0, 3).map((m) => `${m.name}(${m.distance}m)`).join(',')}` : '';
      const notesHint = status.notes?.length ? ` 小本本:${status.notes.slice(-8).join('|')}` : '';

      const contextualInput = `[状态 HP:${status.health}/20 饱食:${status.food}/20 坐标:${status.position?.x},${status.position?.y},${status.position?.z} 模式:${status.mode}${bgHint}${envHint}${hostilesHint}${placesHint}${learnedHint}${notesHint} 背包:${JSON.stringify(status.inventory)}]${chatSnippet} ${this.ownerName}说: ${userMessage}`;

      // Strict append-only history: never slice or mutate earlier messages so KV prefix cache stays warm
      this.history.push({ role: 'user', content: contextualInput });

      const systemMsg = { role: 'system', content: this.buildSystemInstruction() };

      // Unlimited steps until task completes naturally or user sends !stop
      for (let step = 0; ; step++) {
        if ((controller.cancelled || this.turnToken !== myTurn) && step > 0) return;

        const assistantMsg = await this.callOpenRouter([systemMsg, ...this.history]);
        if (controller.cancelled || this.turnToken !== myTurn) return;
        const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];

        if (toolCalls.length > 0) {
          const preReply = String(assistantMsg.content || '').trim();
          if (preReply) onReply(preReply);

          const toolResults = [];
          for (const call of toolCalls) {
            if (controller.cancelled || this.turnToken !== myTurn) {
              toolResults.push({
                role: 'tool',
                tool_call_id: call.id,
                content: JSON.stringify({ ok: false, error: '任务已取消' }),
              });
              continue;
            }
            const fnName = call.function?.name || '';
            const fnArgs = parseJsonObject(call.function?.arguments);
            const logArgs = fnName === 'run_code'
              ? `{saveAsName:${JSON.stringify(fnArgs.saveAsName || '')}, codeLen:${(fnArgs.code || '').length}}`
              : JSON.stringify(fnArgs);
            console.log(`[Agent Tool] ${fnName}(${logArgs})`);

            const result = await this.runTool(controller, fnName, fnArgs, onReply);
            console.log(`[Tool Result] ${fnName} ->`, JSON.stringify(result).slice(0, 240));

            toolResults.push({
              role: 'tool',
              tool_call_id: call.id,
              content: truncateToolContent(result),
            });
          }

          // Atomically append assistant tool_calls + all matching tool results
          this.history.push(
            { role: 'assistant', content: assistantMsg.content || '', tool_calls: toolCalls },
            ...toolResults
          );
          this.saveHistory();

          // Mid-task auto-compaction if an unlimited run crosses compactTokenThreshold
          if (
            !controller.cancelled &&
            this.turnToken === myTurn &&
            this.lastPromptTokens >= this.compactTokenThreshold &&
            this.history.length >= 6
          ) {
            const c = await this.compactHistory().catch((e) => {
              console.warn('[Auto-Compact Error]', e?.message || e);
              return null;
            });
            if (c?.ok && !c.skipped) {
              this.history.push({
                role: 'user',
                content: '上下文已自动压缩为前情摘要，请根据摘要继续完成刚才未做完的任务（不要重复已完成的部分）。',
              });
              this.saveHistory();
            }
          }
          // Drain any mid-task owner messages cleanly (strictly append-only, keeps KV cache intact)
          if (this.pendingMessages.length > 0 && !controller.cancelled && this.turnToken === myTurn) {
            const queued = this.pendingMessages.splice(0);
            this.history.push({
              role: 'user',
              content: `[主人中途插话] ${this.ownerName}说: ${queued.join(' | ')}`,
            });
            this.saveHistory();
          }
          continue;
        }

        const replyText = String(assistantMsg.content || '').trim();
        if (replyText) {
          this.history.push({ role: 'assistant', content: replyText });
          this.saveHistory();
          onReply(replyText);
        } else {
          this.history.push({ role: 'assistant', content: '好哒~' });
          this.saveHistory();
        }

        // If owner spoke while the final reply was being generated, immediately handle it next step
        if (this.pendingMessages.length > 0 && !controller.cancelled && this.turnToken === myTurn) {
          const queued = this.pendingMessages.splice(0);
          this.history.push({
            role: 'user',
            content: `[主人新消息] ${this.ownerName}说: ${queued.join(' | ')}`,
          });
          this.saveHistory();
          continue;
        }

        // Auto-compact once exact prompt_tokens crosses threshold (after replying so zero added reply latency)
        if (this.lastPromptTokens >= this.compactTokenThreshold && this.history.length >= 6) {
          await this.compactHistory().catch((e) => console.warn('[Auto-Compact Error]', e?.message || e));
        }
        return;
      }
    } catch (err) {
      // Roll back dangling unresponded user message if API failed on step 0
      if (this.history.length > 0 && this.history[this.history.length - 1].role === 'user') {
        this.history.pop();
      }
      console.error('[Agent Error]', err?.message || err);
      const status = err?.status;
      if (status === 401 || status === 403) {
        onReply('OpenRouter API Key 无效或没权限，主人检查一下 .env 吧！');
      } else if (status === 402) {
        onReply('OpenRouter 账户余额不足啦，主人充一点再喊我吧~');
      } else if (status === 429) {
        onReply('OpenRouter 刚刚触发限流了，稍等几秒再喊我吧~');
      } else {
        onReply('哎呀我脑瓜刚刚卡了一下，再试一次或者用 !help 快捷指令吧！');
      }
    } finally {
      if (this.turnToken === myTurn) {
        this.busy = false;
        this.saveHistory();
      }
    }
  }
}

module.exports = { AgentBrain };
