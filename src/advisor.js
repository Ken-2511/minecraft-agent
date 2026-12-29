const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SANDBOX_API_DOCS } = require('./sandbox');

const DEFAULT_MAX_PER_HOUR = 10;
const DEFAULT_TIMEOUT_SEC = 120;
const MAX_ADVICE_CHARS = 3400;

function resolveAgyBin(configured = '') {
  const candidates = [
    configured,
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    '/usr/local/bin/agy',
    '/usr/bin/agy',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return configured || 'agy';
}

function extractRecentToolEvidence(history = [], maxPairs = 5) {
  if (!Array.isArray(history) || history.length === 0) return [];
  const resultsById = new Map();
  for (const m of history) {
    if (m && m.role === 'tool' && m.tool_call_id) {
      resultsById.set(m.tool_call_id, String(m.content || ''));
    }
  }
  const pairs = [];
  for (let i = history.length - 1; i >= 0 && pairs.length < maxPairs; i--) {
    const m = history[i];
    if (!m || m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (let j = m.tool_calls.length - 1; j >= 0 && pairs.length < maxPairs; j--) {
      const tc = m.tool_calls[j];
      const fnName = tc?.function?.name || '';
      if (!fnName || fnName === 'sleep' || fnName === 'ask_advisor') continue;
      const rawArgs = String(tc.function?.arguments || '');
      const rawRes = resultsById.get(tc.id) || '(pending)';
      pairs.push({
        tool: fnName,
        args: rawArgs.length > 500 ? `${rawArgs.slice(0, 500)}...(truncated)` : rawArgs,
        result: rawRes.length > 500 ? `${rawRes.slice(0, 500)}...(truncated)` : rawRes,
      });
    }
  }
  return pairs.reverse();
}

function extractRecentOwnerMessages(history = [], maxCount = 2) {
  if (!Array.isArray(history)) return [];
  const out = [];
  for (let i = history.length - 1; i >= 0 && out.length < maxCount; i--) {
    const m = history[i];
    if (!m || m.role !== 'user' || typeof m.content !== 'string') continue;
    const text = m.content;
    if (text.startsWith('[自动唤醒]') || text.startsWith('[前情摘要]')) continue;
    out.push(text.length > 260 ? `${text.slice(0, 260)}...` : text);
  }
  return out.reverse();
}

class Advisor {
  constructor({
    backend = '',
    model = '',
    agyBin = '',
    openrouterApiKey = '',
    openrouterBaseUrl = 'https://openrouter.ai/api/v1',
    maxPerHour = DEFAULT_MAX_PER_HOUR,
    timeoutSec = DEFAULT_TIMEOUT_SEC,
    projectDir = path.join(__dirname, '..'),
  } = {}) {
    this.agyBin = resolveAgyBin(agyBin);
    const hasAgy = Boolean(this.agyBin && fs.existsSync(this.agyBin));
    const normBackend = String(backend || '').trim().toLowerCase();
    if (normBackend === 'off' || normBackend === 'none' || normBackend === 'disabled') {
      this.backend = 'off';
    } else if (normBackend === 'agy' || normBackend === 'openrouter') {
      this.backend = normBackend;
    } else if (hasAgy) {
      this.backend = 'agy';
    } else if (model && openrouterApiKey) {
      this.backend = 'openrouter';
    } else {
      this.backend = 'off';
    }

    this.model = String(model || (this.backend === 'agy' ? 'gemini-4-neon-high' : '')).trim();
    this.openrouterApiKey = openrouterApiKey || '';
    this.openrouterBaseUrl = String(openrouterBaseUrl || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
    this.maxPerHour = Math.max(1, Number(maxPerHour) || DEFAULT_MAX_PER_HOUR);
    this.timeoutSec = Math.max(15, Math.min(180, Number(timeoutSec) || DEFAULT_TIMEOUT_SEC));
    this.projectDir = projectDir;
    this.callTimestamps = [];
  }

  isConfigured() {
    if (this.backend === 'off') return false;
    if (this.backend === 'agy') return Boolean(this.agyBin && fs.existsSync(this.agyBin));
    if (this.backend === 'openrouter') return Boolean(this.openrouterApiKey && this.model);
    return false;
  }

  setModel(model) {
    const clean = String(model || '').trim();
    if (!clean) return false;
    this.model = clean;
    return true;
  }

  getStatus() {
    const now = Date.now();
    this.callTimestamps = this.callTimestamps.filter((t) => now - t < 3600000);
    return {
      configured: this.isConfigured(),
      backend: this.backend,
      model: this.model,
      usedLastHour: this.callTimestamps.length,
      maxPerHour: this.maxPerHour,
    };
  }

  buildPrompt({ question, goal, controller, history, sandbox, isWorker }) {
    const st = typeof controller?.getStatus === 'function' ? controller.getStatus() : null;
    const skills = typeof sandbox?.listSkills === 'function'
      ? sandbox.listSkills().map((s) => `${s.name}: ${s.description}`).join('\n- ')
      : '';
    const evidence = extractRecentToolEvidence(history, 5);
    const ownerMsgs = extractRecentOwnerMessages(history, 2);

    const blocks = [
      '你是经验丰富的 Minecraft CodeAct 老手教练，正在只读模式下指导一只 AI 生存小猫（运行在 Mineflayer + Node vm 沙箱中）解决当前卡点。',
      '【严格规则】',
      '1) 你处于无头只读顾问模式：只能使用只读文件读取/代码搜索工具查看当前仓库（src/、skills/ 等），绝对不要调用任何终端/shell 命令（无头模式会自动拒绝命令权限），不要修改任何文件、不要创建计划文件/artifact，直接把完整回答输出在最终文本回复中。',
      '2) 请直接用简洁中文给出高可执行度的破局建议（800 字以内）：',
      '   - 简短指出卡点根因或更稳的策略；',
      '   - 尽量附一段可直接放进 `run_code` 运行的完整精简 JS 代码（只能使用下方沙箱 api.* 或 require(\'./技能名\')，严禁 import/export/fs/process/bot，所有方块/物品/生物名用标准 MC 英文 ID，单段控制在 1 分钟内跑完）；',
      '   - 如果你核对源码后确认是底层内核 Bug（小猫自己在沙箱内无法绕过），请明确指出根因并建议小猫用 `github_issue` 工具提单给开发者。',
      '',
      '【当前沙箱 API 速查】',
      SANDBOX_API_DOCS,
    ];

    if (skills) {
      blocks.push('', '【当前已有 skills/ 技能库】', `- ${skills}`);
    }

    blocks.push(
      '',
      '【求助小猫现场】',
      `- 身份: ${isWorker ? '分身小猫' : '主猫猫'}`,
      `- 问题: ${question}`,
      ...(goal ? [`- 最终目标: ${goal}`] : []),
      ...(st ? [
        `- 坐标: (${st.position?.x}, ${st.position?.y}, ${st.position?.z}) HP:${st.health}/20 饱食:${st.food}/20 模式:${st.mode}`,
        `- 周围: ${st.surroundings || '未知'}`,
        `- 背包: ${JSON.stringify(st.inventory || {})}`,
        ...(st.savedPlaces?.length ? [`- 已记地点: ${st.savedPlaces.join(', ')}`] : []),
        ...(st.notes?.length ? [`- 小本本: ${st.notes.slice(-5).join(' | ')}`] : []),
      ] : [])
    );

    if (ownerMsgs.length > 0) {
      blocks.push('', '【主人近期指令参考】', ...ownerMsgs.map((m, i) => `${i + 1}. ${m}`));
    }

    if (evidence.length > 0) {
      blocks.push('', '【最近工具调用与返回现场】');
      for (const e of evidence) {
        blocks.push(`- ${e.tool}(${e.args}) => ${e.result}`);
      }
    }

    return blocks.join('\n');
  }

  runAgyCli(prompt) {
    return new Promise((resolve, reject) => {
      const args = [
        '-p', prompt,
        '--mode', 'plan',
        '--output-format', 'text',
        '--print-timeout', `${this.timeoutSec}s`,
      ];
      if (this.model) args.push('--model', this.model);

      const extraPath = `${path.join(os.homedir(), '.local', 'bin')}:${process.env.PATH || ''}`;
      const child = spawn(this.agyBin, args, {
        cwd: this.projectDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PATH: extraPath },
      });

      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { child.kill('SIGKILL'); } catch {}
          reject(new Error(`agy 调用超时（>${this.timeoutSec}s）`));
        }
      }, (this.timeoutSec + 15) * 1000);

      child.stdout.on('data', (d) => {
        if (stdout.length < 2 * 1024 * 1024) stdout += d.toString();
      });
      child.stderr.on('data', (d) => {
        if (stderr.length < 256 * 1024) stderr += d.toString();
      });
      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`agy 启动失败: ${err.message}`));
        }
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const out = stdout.trim();
        if (!out) {
          const detail = stderr.trim().slice(0, 350) || `exit code ${code}`;
          reject(new Error(`agy 未返回正文: ${detail}`));
          return;
        }
        resolve(out);
      });
    });
  }

  async runOpenRouter(prompt) {
    const res = await fetch(`${this.openrouterBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.openrouterApiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://github.com/Ken-2511/minecraft-agent',
        'X-Title': 'minecraft-agent-advisor',
      },
      body: JSON.stringify({
        model: this.model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3,
      }),
      signal: AbortSignal.timeout(this.timeoutSec * 1000),
    });
    const raw = await res.text();
    let data = null;
    try { data = JSON.parse(raw); } catch {}
    if (!res.ok) {
      throw new Error(`OpenRouter Advisor HTTP ${res.status}: ${data?.error?.message || raw.slice(0, 200)}`);
    }
    const u = data?.usage;
    if (u) {
      console.log(`[Advisor OpenRouter/${this.model}] in=${u.prompt_tokens || 0} out=${u.completion_tokens || 0} cost=$${Number(u.cost || 0).toFixed(5)}`);
    }
    return String(data?.choices?.[0]?.message?.content || '').trim();
  }

  async ask({ question = '', goal = '', controller = null, history = [], sandbox = null, isWorker = false, currentModel = '' } = {}) {
    if (!this.isConfigured()) {
      return { ok: false, error: '高人顾问未启用或未配置（可安装 agy CLI 或在 .env 配置 ADVISOR_MODEL）' };
    }
    const cleanQ = String(question || '').trim();
    if (!cleanQ) {
      return { ok: false, error: 'ask_advisor 必须提供清晰的 question（你卡在什么问题上）' };
    }
    if (this.backend === 'openrouter' && currentModel && currentModel === this.model) {
      return { ok: false, error: '当前主模型本身就是高人模型，直接自己解决就好啦~' };
    }

    const now = Date.now();
    this.callTimestamps = this.callTimestamps.filter((t) => now - t < 3600000);
    if (this.callTimestamps.length >= this.maxPerHour) {
      return {
        ok: false,
        reason: 'rate_limited',
        error: `高人休息中（每小时最多请教 ${this.maxPerHour} 次，已用满），请先自己尝试或稍后再问。`,
      };
    }

    const prompt = this.buildPrompt({ question: cleanQ, goal: String(goal || '').trim(), controller, history, sandbox, isWorker });
    const startedAt = Date.now();
    console.log(`[Advisor ${this.backend}/${this.model}] Asking: ${cleanQ.slice(0, 100)}`);

    try {
      const rawAdvice = this.backend === 'agy'
        ? await this.runAgyCli(prompt)
        : await this.runOpenRouter(prompt);
      if (!rawAdvice) {
        return { ok: false, error: '高人没有返回有效建议，请重试或自己换个方案。' };
      }
      this.callTimestamps.push(now);
      const elapsedSec = Number(((Date.now() - startedAt) / 1000).toFixed(1));
      console.log(`[Advisor ${this.backend}/${this.model}] Replied ${rawAdvice.length} chars in ${elapsedSec}s (${this.callTimestamps.length}/${this.maxPerHour} this hour)`);
      const advice = rawAdvice.length > MAX_ADVICE_CHARS
        ? `${rawAdvice.slice(0, MAX_ADVICE_CHARS)}...(truncated)`
        : rawAdvice;
      return {
        ok: true,
        backend: this.backend,
        model: this.model,
        elapsedSec,
        advice,
      };
    } catch (e) {
      console.error(`[Advisor Error]`, e?.message || e);
      return { ok: false, error: e?.message || String(e) };
    }
  }
}

module.exports = { Advisor };
