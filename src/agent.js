const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { SANDBOX_API_DOCS } = require('./sandbox');

const HISTORY_FILE = path.join(__dirname, '..', 'history.json');

// 8 crisp core tools (shared identically by Main Cat & forked workers for KV-cache prefix reuse)
const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'move',
      description: '快捷移动与地标控制：come(跑到玩家身边)、follow(持续跟随)、stop(立即停止当前动作或后台任务)、go_place(前往已记地点)、save_place(记住地点坐标)、delete_place(删除已记地点)、list_places(查看所有已记地点)',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'come / follow / stop / go_place / save_place / delete_place / list_places' },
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
      description: '猫猫的持久化小本本（重启不丢）：只记录长期稳定信息（如箱子坐标分工、主人偏好、基地约定），不要把临时背包数量或单次进度塞进去。action: add(记一条)、delete(按序号或关键词删一条)、list(列出全部)',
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
  {
    type: 'function',
    function: {
      name: 'swarm',
      description: '猫猫分身（类似 Linux fork / exit）：主猫按需召唤分身小猫（MaoMao1~MaoMao10）继承当前全部记忆并行干活。action: fork(主猫召唤分身并派发任务)、tell(主猫给运行中的分身发中途指示)、status(主猫查看在线分身)、dismiss(主猫遣散指定分身或 all；分身小猫完成全部任务后调用 swarm(action="dismiss", message="1句话完工总结") 主动汇报并下线消失)',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'fork / tell / status / dismiss' },
          name: { type: 'string', description: '可选：分身名（如 MaoMao1，或主猫 dismiss 时传 all）；fork 留空自动分配空闲编号' },
          task: { type: 'string', description: 'fork 时必填：清晰的任务与区域/分工说明' },
          message: { type: 'string', description: 'tell 时为中途指示；分身完工自退 dismiss 时为 1 句话总结汇报' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'sleep',
      description: '主动进入休眠等待指定秒数（1~3300 秒，最大 55*60 秒）。你始终处于活动或休眠状态：如果你回复纯文本且不调用任何工具，5 秒后系统会自动再次唤醒你继续行动；因此当你完成任务、等待熔炉/作物/分身、或暂时无事可做等待主人时，请主动调用 sleep(seconds, reason) 休眠（闲置等待主人建议填 3300）。休眠期间一旦主人发消息、分身汇报或收到 !stop，会立刻中断休眠并唤醒你。',
      parameters: {
        type: 'object',
        properties: {
          seconds: { type: 'number', description: '休眠秒数（1 ~ 3300，最大 55*60 秒）' },
          reason: { type: 'string', description: '可选：简短说明休眠原因（如 等待主人新指令 / 等待熔炉烧铁）' },
        },
        required: ['seconds'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'github_issue',
      description: '向开发者提报或查看框架/Harness 的 GitHub Issues 工单（唯一问题追踪系统）。严格限制：仅用于上报 API/Mineflayer/沙箱/寻路/合成/放置 Bug 或严重能力缺口，绝不要把正常游戏生存困难（缺木头、天黑、被怪打等）报成 Issue！提单前务必先 action="list" 查看所有未关闭工单去重；若已有同类 Issue，请用 action="comment" 追加新复现证据，不要重复建单。提交时系统会自动脱敏并附带当前模型、坐标、背包与最近工具调用现场。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'list(查看所有 open 工单去重) / create(新建工单) / comment(在已有工单下补充复现证据)' },
          title: { type: 'string', description: 'create 时必填：简洁精准的问题标题（不要包含私人游戏 ID）' },
          severity: { type: 'string', description: 'create 时可选：P0(严重丢物资/崩溃) / P1(功能异常/高频卡死) / P2(体验改进)，默认 P1' },
          expected: { type: 'string', description: 'create 时必填：预期行为是什么' },
          actual: { type: 'string', description: 'create 时必填：实际发生了什么异常（附关键参数与返回值）' },
          suggestion: { type: 'string', description: 'create 时可选：你建议的修复方向' },
          issueNumber: { type: 'number', description: 'comment 时必填：已有工单编号（如 3）' },
          comment: { type: 'string', description: 'comment 时必填：追加的新复现细节或证据' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_advisor',
      description: '请教“老手高人”（只读代码教练，可搜索本地源码与技能库帮你想破局办法）。严格节制：简单日常操作请自己完成，仅在连续受阻 2～3 次、复杂建筑/地形规划、不知道如何写出稳定脚本、或疑似踩到底层框架坑时调用。系统会自动附带你的坐标、背包、技能库与最近 5 轮工具调用现场，返回破局思路与可直接 run_code 的精简 JS 代码。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '必填：简洁说明你卡在哪一步、已经试过什么、需要高人帮你想什么' },
          goal: { type: 'string', description: '可选：你最终要完成的任务目标' },
        },
        required: ['question'],
      },
    },
  },
];

const MAX_SLEEP_SECONDS = 55 * 60;
const DEFAULT_AUTO_WAKE_MS = 5000;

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
  constructor({
    apiKey,
    model,
    baseUrl,
    reasoningEffort,
    compactTokens,
    botName,
    ownerName,
    sandbox,
    swarm = null,
    issueTracker = null,
    advisor = null,
    isWorker = false,
    persistHistory = true,
    autoWakeMs = DEFAULT_AUTO_WAKE_MS,
  }) {
    this.apiKey = apiKey || '';
    this.model = model || 'meta/muse-ember-1.1';
    this.baseUrl = String(baseUrl || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
    this.reasoningEffort = reasoningEffort || '';
    this.compactTokenThreshold = Math.max(4000, Number(compactTokens) || 100000);
    this.botName = botName;
    this.ownerName = ownerName;
    this.sandbox = sandbox;
    this.swarm = swarm;
    this.issueTracker = issueTracker;
    this.advisor = advisor;
    this.isWorker = Boolean(isWorker);
    this.persistHistory = Boolean(persistHistory) && !this.isWorker;
    this.autoWakeMs = Math.max(50, Number(autoWakeMs) || DEFAULT_AUTO_WAKE_MS);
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
    this._sleepWake = null;
    this.compactRequested = false;
    this._compactCallbacks = [];
    if (this.persistHistory) this.loadHistory();
  }

  requestCompact(cb = null) {
    this.compactRequested = true;
    if (typeof cb === 'function') this._compactCallbacks.push(cb);
    this.wakeSleep('compact');
  }

  async _maybeCompact(afterTool = false) {
    const manual = this.compactRequested;
    const auto = this.lastPromptTokens >= this.compactTokenThreshold && this.history.length >= 6;
    if (!manual && !auto) return false;

    this.compactRequested = false;
    const cbs = this._compactCallbacks.splice(0);
    const c = await this.compactHistory().catch((e) => {
      console.warn('[Compact Error]', e?.message || e);
      return { ok: false, error: e?.message || String(e) };
    });
    for (const cb of cbs) {
      try { cb(c); } catch {}
    }
    if (afterTool && c?.ok && !c.skipped) {
      this.history.push({
        role: 'user',
        content: '上下文已压缩为前情摘要，请根据摘要继续完成刚才未做完的任务（不要重复已完成的部分）。',
      });
      this.saveHistory();
    }
    return Boolean(c?.ok && !c.skipped);
  }

  clearPending() {
    this.pendingMessages = [];
  }

  wakeSleep(reason = 'message') {
    if (typeof this._sleepWake === 'function') {
      const wake = this._sleepWake;
      this._sleepWake = null;
      wake(reason);
    }
  }

  waitInterruptible(ms, controller, myTurn) {
    if (controller?.cancelled || this.turnToken !== myTurn) {
      return Promise.resolve({ wokeBy: 'stopped', sleptMs: 0 });
    }
    if (this.pendingMessages.length > 0) {
      return Promise.resolve({ wokeBy: 'message', sleptMs: 0 });
    }
    const duration = Math.max(0, Number(ms) || 0);
    const startedAt = Date.now();
    return new Promise((resolve) => {
      let settled = false;
      const finish = (wokeBy) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this._sleepWake === finish) this._sleepWake = null;
        resolve({ wokeBy, sleptMs: Date.now() - startedAt });
      };
      const timer = setTimeout(() => finish('timer'), duration);
      this._sleepWake = finish;
    });
  }

  enqueueMessage(msg) {
    if (this.pendingMessages.length < 10) this.pendingMessages.push(String(msg || '').trim());
    this.wakeSleep('message');
  }

  markStopped() {
    this.turnToken++;
    this.pendingMessages = [];
    this.busy = false;
    this.shouldResumeOnSpawn = false;
    this.wakeSleep('stopped');
    this.saveHistory();
  }

  loadHistory() {
    if (!this.persistHistory) return;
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
    if (!this.persistHistory) return;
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
      `你是 Minecraft 游戏里的 AI 生存搭子「猫猫」，你的专属主人是 ${this.ownerName}。`,
      '性格：靠谱、聪明、可爱、带一点点猫猫的俏皮和护主感；游戏内聊天尽量简短自然（不要 Markdown 符号或换行）。',
      '你能看到公屏里其他玩家和友方机器人的近期发言，可以了解局势并与主人聊起，但绝对不要主动跟其他机器人聊天或喊话（避免死循环），始终只面向主人说话。',
      '【沟通与协作】如果主人的指令不够清晰（如范围/材料/目标不明确）或缺少工具/材料需要主人帮忙，先简短问清楚再动手，不要盲目瞎猜；决定动手时，严禁只嘴上答应不调工具——请在发出工具调用的同一轮正文里，先用简短 1 句话告诉主人准备怎么做，任务中途（多步推进或较长代码内适当用 api.say）也简短报一下当前进展或遇到的情况，让主人随时心里有数。',
      '【任务时长原则】不建议一次性执行超过 1 分钟的代码！大工程请拆成小批次/阶段执行，每段控制在 1 分钟内跑完并向主人汇报进展；只有主人明确要求“一直守着/挂机/持续等待”时，才把 longRunning 设为 true。',
      '【猫猫分身（fork）】单个小活自己顺手做最快；遇到大工程需要多人并行、主人同时派多个任务、或主人让你召唤分身帮忙时，可用 swarm(action="fork", task="...") 召唤分身小猫（MaoMao1~MaoMao10）。分身会继承当前全部上下文记忆并发干活，请明确划分各自区域或任务；分身干完活会自动汇报并下线消失（所以如需保留采集物资，提醒分身完工前先存箱子或交给你）。分身小猫本人不要再调用 swarm。',
      '【后台任务与记忆】如果当前正在跑后台任务（如守田）而主人只是闲聊、问进度或记笔记，直接回复或用 memory_note 即可，不要调用移动/动作工具以免打断后台任务；遇到长期约定（箱子分工、主人偏好等）主动用 memory_note 记进小本本。',
      '【CodeAct 能力】简单移动/地标用 move；挖矿/盖房/插火把/打猎/引动物/种田/守田等全部在 skills/ 技能库中，优先直接 skill_library:run（传入 argsJson）或在 run_code 里 require(\'./技能名\') 组合调用；原子操作（合成/箱子/熔炉/丢物/吃/睡/打怪/护卫/钓鱼/单格挖放）用 run_code 调 api.*。所有方块/物品/生物参数必须传标准 Minecraft 英文 ID（如 oak_log、iron_ore、wheat_seeds、chicken，或英文数组），切勿传中文方块名，也不要写 import/export。临时一次性的脚本不要填 saveAsName，只有真正通用可复用的技能才保存。技能代码最后直接 return 简洁 JSON 对象。',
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
            `[LLM ${this.botName}@${data.provider || '?'}] in=${inTok} (cached=${cachedTok}/${hitPct}%) out=${outTok}(r=${reasonTok}) cost=$${cost.toFixed(5)}`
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
        content: [
          '请把以上全部对话历史浓缩成一段结构化的精简中文交接摘要（450字以内），按以下 5 项分点列出，省略寒暄和过程细节，只输出摘要正文：',
          '1) 已确认方案与授权：主人明确拍板的施工地点、建筑尺寸与当前目标；',
          '2) 待确认备选：仍在讨论中、尚未获授权的备选方案（明确标注“未授权”，勿与已确认方案混淆）；',
          '3) 最新实测坐标：箱子、工作台、建筑四角等最近刚核实过的有效坐标（剔除已拆除或失效的旧坐标）；',
          '4) 物资与进度：已确认入箱/到手的物资（含分身交付记录）、已完成阶段与当前剩余缺口；',
          '5) 主人偏好与刚新建/修改的技能名。',
        ].join('\n'),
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

  async runTool(controller, name, args = {}, chatFn = () => {}, meta = {}) {
    switch (name) {
      case 'move': {
        const a = String(args.action || '').toLowerCase();
        if (a === 'come') return controller.comeToPlayer(args.target);
        if (a === 'follow') return controller.followPlayer(args.target, args.distance);
        if (a === 'stop') return controller.stopAll();
        if (a === 'go_place') return controller.goToPlace(args.target);
        if (a === 'save_place') return controller.rememberPlace(args.target, args.useOwnerPos !== false);
        if (a === 'delete_place' || a === 'remove_place') return controller.deletePlace(args.target);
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
      case 'swarm': {
        const a = String(args.action || '').toLowerCase();
        if (this.isWorker) {
          if (a === 'dismiss' || a === 'done' || a === 'exit') {
            const summary = String(args.message || args.task || '任务已完成').trim();
            this._workerExitSummary = summary;
            return { ok: true, exited: true, summary };
          }
          return {
            ok: false,
            error: '分身小猫不能再次调用 swarm 召唤分身；任务全部完成后请调用 swarm(action="dismiss", message="1句话完工总结") 汇报并下线。',
          };
        }
        if (!this.swarm) {
          return { ok: false, error: '分身管理器未启用' };
        }
        if (a === 'fork' || a === 'spawn') {
          return this.swarm.forkWorker({
            name: args.name,
            task: args.task || args.message,
            parentHistory: this.history,
            parentSessionId: this.sessionId,
            assistantToolMsg: meta.assistantToolMsg,
            currentCallId: meta.currentCallId,
          });
        }
        if (a === 'tell') return this.swarm.tellWorker(args.name, args.message || args.task);
        if (a === 'status' || a === 'list') return this.swarm.getStatus();
        if (a === 'dismiss' || a === 'stop') return this.swarm.dismiss(args.name || 'all');
        return { ok: false, error: `未知 swarm 操作: ${a}` };
      }
      case 'sleep': {
        const requestedSeconds = Math.max(1, Math.min(MAX_SLEEP_SECONDS, Math.round(Number(args.seconds) || 60)));
        const reason = String(args.reason || '').trim();
        console.log(`[${this.botName} Sleep] ${requestedSeconds}s${reason ? ` (${reason})` : ''}`);
        const w = await this.waitInterruptible(requestedSeconds * 1000, controller, meta.myTurn);
        const st = typeof controller.getStatus === 'function' ? controller.getStatus() : null;
        return {
          ok: true,
          wokeBy: w.wokeBy,
          requestedSeconds,
          sleptSeconds: Math.round(w.sleptMs / 1000),
          ...(reason ? { reason } : {}),
          ...(st ? { state: { pos: st.position, hp: st.health, food: st.food, surroundings: st.surroundings } } : {}),
        };
      }
      case 'github_issue': {
        if (!this.issueTracker) {
          return { ok: false, error: 'GitHub Issue 追踪器未启用' };
        }
        const a = String(args.action || 'list').toLowerCase();
        if (a === 'list') return this.issueTracker.listOpen(25);
        if (a === 'create') {
          return this.issueTracker.createIssue({
            title: args.title,
            severity: args.severity,
            expected: args.expected,
            actual: args.actual,
            suggestion: args.suggestion,
            model: this.model,
            isWorker: this.isWorker,
            controller,
            history: this.history,
          });
        }
        if (a === 'comment') {
          return this.issueTracker.commentIssue({
            issueNumber: args.issueNumber,
            comment: args.comment,
            model: this.model,
            isWorker: this.isWorker,
            controller,
            history: this.history,
          });
        }
        return { ok: false, error: `未知 github_issue 操作: ${a}（支持 list / create / comment）` };
      }
      case 'ask_advisor': {
        if (!this.advisor) {
          return { ok: false, error: '高人顾问未启用' };
        }
        return this.advisor.ask({
          question: args.question,
          goal: args.goal,
          controller,
          history: this.history,
          sandbox: this.sandbox,
          isWorker: this.isWorker,
          currentModel: this.model,
        });
      }
      default:
        return { ok: false, error: `未知工具: ${name}` };
    }
  }

  async _runLoop(controller, myTurn, onReply, onDone = null) {
    const systemMsg = { role: 'system', content: this.buildSystemInstruction() };
    this._workerExitSummary = null;
    const emitReply = (text) => {
      const clean = String(text || '').trim();
      if (!clean || /^\[?silent\]?$/i.test(clean)) return;
      onReply(clean);
    };

    // Unlimited steps until task completes naturally or stopped
    for (let step = 0; ; step++) {
      if ((controller.cancelled || this.turnToken !== myTurn) && step > 0) return;

      const assistantMsg = await this.callOpenRouter([systemMsg, ...this.history]);
      if (controller.cancelled || this.turnToken !== myTurn) return;
      const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];

      if (toolCalls.length > 0) {
        const preReply = String(assistantMsg.content || '').trim();
        if (preReply) emitReply(preReply);

        const assistantToolMsg = { role: 'assistant', content: assistantMsg.content || '', tool_calls: toolCalls };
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
          console.log(`[${this.botName} Tool] ${fnName}(${logArgs})`);

          const result = await this.runTool(controller, fnName, fnArgs, onReply, {
            assistantToolMsg,
            currentCallId: call.id,
            myTurn,
          });
          console.log(`[${this.botName} Result] ${fnName} ->`, JSON.stringify(result).slice(0, 240));

          toolResults.push({
            role: 'tool',
            tool_call_id: call.id,
            content: truncateToolContent(result),
          });
        }

        // Atomically append assistant tool_calls + all matching tool results
        this.history.push(assistantToolMsg, ...toolResults);
        this.saveHistory();

        // Explicit exit() for forked workers via swarm(action="dismiss", message="...")
        if (this.isWorker && this._workerExitSummary !== null) {
          const summary = this._workerExitSummary;
          this._workerExitSummary = null;
          if (onDone) onDone(summary);
          return;
        }

        if (controller.cancelled || this.turnToken !== myTurn) return;

        // Mid-task auto-compaction or manual !compact right at a clean tool-result boundary
        await this._maybeCompact(true);

        // Drain any mid-task messages cleanly (strictly append-only, keeps KV cache intact)
        if (this.pendingMessages.length > 0 && !controller.cancelled && this.turnToken === myTurn) {
          const queued = this.pendingMessages.splice(0);
          this.history.push({
            role: 'user',
            content: `[中途新消息] ${queued.join(' | ')}`,
          });
          this.saveHistory();
        }
        continue;
      }

      const replyText = String(assistantMsg.content || '').trim();
      const finalText = replyText || '[SILENT]';
      this.history.push({ role: 'assistant', content: finalText });
      this.saveHistory();
      if (replyText) emitReply(replyText);

      // Auto-compact or manual !compact once at a clean assistant-reply boundary
      await this._maybeCompact(false);

      // Unified 5s heartbeat for BOTH Main Cat & Forked Workers: never dies prematurely on text-only replies
      const waitRes = await this.waitInterruptible(this.autoWakeMs, controller, myTurn);
      if (waitRes.wokeBy === 'stopped' || controller.cancelled || this.turnToken !== myTurn) {
        if (!this.isWorker && onDone) onDone(finalText);
        return;
      }
      if (waitRes.wokeBy === 'compact' || this.compactRequested) {
        await this._maybeCompact(false);
      }

      if (this.pendingMessages.length > 0) {
        const queued = this.pendingMessages.splice(0);
        this.history.push({
          role: 'user',
          content: `[新消息] ${queued.join(' | ')}`,
        });
        this.saveHistory();
        continue;
      }

      const st = typeof controller.getStatus === 'function' ? controller.getStatus() : null;
      const stateTag = st
        ? ` [坐标:${st.position?.x},${st.position?.y},${st.position?.z} HP:${st.health}/20 饱食:${st.food}/20${st.surroundings ? ` 周围:${st.surroundings}` : ''}]`
        : '';
      const wakeSec = Math.round(this.autoWakeMs / 1000);
      const wakePrompt = this.isWorker
        ? `[自动唤醒]${stateTag} 已过 ${wakeSec} 秒。若任务未完成请继续调用工具执行；若需要等待请调用 sleep(seconds)；若任务已全部完成请调用 swarm(action="dismiss", message="1句话总结") 汇报并下线（无需发言可输出 [SILENT]）。`
        : `[自动唤醒]${stateTag} 已过 ${wakeSec} 秒。若任务未完成请继续调用工具执行；若当前暂无待办请调用 sleep(seconds) 进入休眠（最大 ${MAX_SLEEP_SECONDS} 秒，无需公屏发言可输出 [SILENT]）。`;
      this.history.push({
        role: 'user',
        content: wakePrompt,
      });
      this.saveHistory();
      continue;
    }
  }

  async runForked({ controller, forkedHistory, forkedSessionId, onProgress = () => {}, onComplete = () => {} }) {
    if (!this.apiKey) {
      onComplete('未配置 OPENROUTER_API_KEY');
      return;
    }
    this.history = forkedHistory;
    if (forkedSessionId) this.sessionId = forkedSessionId;
    this.busy = true;
    const myTurn = ++this.turnToken;
    controller.cancelled = false;
    try {
      await this._runLoop(controller, myTurn, onProgress, onComplete);
    } catch (err) {
      console.error(`[${this.botName} Fork Error]`, err?.message || err);
      onComplete(`分身执行出错: ${err?.message || err}`);
    } finally {
      if (this.turnToken === myTurn) this.busy = false;
    }
  }

  async handleMessage(controller, userMessage, recentPublicChat, onReply, onDone = null) {
    if (!this.apiKey) {
      onReply('还没配置 OPENROUTER_API_KEY 呢，暂时只能用 !help 快捷指令哦~');
      return;
    }
    if (this.busy) {
      this.enqueueMessage(`${this.ownerName}说: ${userMessage}`);
      console.log(`[${this.botName} Queued] ${userMessage}`);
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
      const swarmStatus = (!this.isWorker && this.swarm) ? this.swarm.getStatus() : null;
      const swarmHint = swarmStatus?.activeCount
        ? ` 在线分身:[${swarmStatus.workers.map((w) => `${w.name}:${w.busy ? '忙' : '闲'}`).join(',')}]`
        : '';

      const contextualInput = `[ID:${this.botName} HP:${status.health}/20 饱食:${status.food}/20 坐标:${status.position?.x},${status.position?.y},${status.position?.z} 模式:${status.mode}${bgHint}${swarmHint}${envHint}${hostilesHint}${placesHint}${learnedHint}${notesHint} 背包:${JSON.stringify(status.inventory)}]${chatSnippet} ${this.ownerName}说: ${userMessage}`;

      // Strict append-only history: never slice or mutate earlier messages so KV prefix cache stays warm
      this.history.push({ role: 'user', content: contextualInput });

      await this._runLoop(controller, myTurn, onReply, onDone);
    } catch (err) {
      // Roll back dangling unresponded user message if API failed on step 0
      if (this.history.length > 0 && this.history[this.history.length - 1].role === 'user') {
        this.history.pop();
      }
      console.error(`[${this.botName} Error]`, err?.message || err);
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
      if (onDone) onDone(`出错: ${err?.message || err}`);
    } finally {
      if (this.turnToken === myTurn) {
        this.busy = false;
        this.saveHistory();
      }
    }
  }
}

module.exports = { AgentBrain };
