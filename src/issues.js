const MAX_CREATES_PER_HOUR = 5;

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[`'"[\]()（）【】.,!?;:：，。！？_\-\s]+/g, '');
}

class IssueTracker {
  constructor({ token = '', repo = '', ownerName = '', botName = '', passiveBots = [] } = {}) {
    this.token = String(token || '').trim();
    this.repo = String(repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    this.ownerName = String(ownerName || '').trim();
    this.botName = String(botName || '').trim();
    this.passiveBots = [...passiveBots].map((s) => String(s || '').trim()).filter(Boolean);
    this.createdTimestamps = [];
  }

  isConfigured() {
    return Boolean(this.token && this.repo && this.repo.includes('/'));
  }

  sanitize(text) {
    let out = String(text ?? '');
    // Redact any secrets / tokens
    out = out.replace(/\b(?:sk-or-v1-[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED]');
    // Mask owner, bot, and friend/other-bot IDs so public GitHub issues stay privacy-clean
    const masks = [
      [this.ownerName, '<OWNER>'],
      [this.botName, '<BOT>'],
      ...this.passiveBots.map((n) => [n, '<OTHER_BOT>']),
    ];
    for (const [raw, replacement] of masks) {
      if (!raw || raw.length < 3) continue;
      out = out.replace(new RegExp(escapeRegex(raw), 'gi'), replacement);
    }
    return out;
  }

  extractRecentEvidence(history = [], maxPairs = 5) {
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
        if (!fnName || fnName === 'github_issue' || fnName === 'sleep') continue;
        const rawArgs = String(tc.function?.arguments || '');
        const rawRes = resultsById.get(tc.id) || '(pending)';
        pairs.push({
          tool: fnName,
          args: this.sanitize(rawArgs.length > 700 ? `${rawArgs.slice(0, 700)}...(truncated)` : rawArgs),
          result: this.sanitize(rawRes.length > 700 ? `${rawRes.slice(0, 700)}...(truncated)` : rawRes),
        });
      }
    }
    return pairs.reverse();
  }

  buildContextBlock({ model = '', isWorker = false, controller = null, history = [] } = {}) {
    const st = typeof controller?.getStatus === 'function' ? controller.getStatus() : null;
    const posStr = st?.position ? `(${st.position.x}, ${st.position.y}, ${st.position.z})` : 'unknown';
    const invStr = st?.inventory ? JSON.stringify(st.inventory) : '{}';
    const evidence = this.extractRecentEvidence(history, 5);

    const lines = [
      '---',
      '### Auto-Captured Context',
      `- **Reporter**: ${isWorker ? 'worker-cat' : 'main-cat'}`,
      `- **Model**: \`${this.sanitize(model || 'unknown')}\``,
      `- **Position**: \`${posStr}\``,
      `- **Inventory**: \`${this.sanitize(invStr.slice(0, 400))}\``,
    ];

    if (evidence.length > 0) {
      lines.push('', '<details>', `<summary>Recent tool calls (${evidence.length})</summary>`, '');
      for (const e of evidence) {
        lines.push(`**\`${e.tool}\`**`);
        lines.push('```json');
        lines.push(`args: ${e.args}`);
        lines.push(`result: ${e.result}`);
        lines.push('```');
      }
      lines.push('</details>');
    }
    return lines.join('\n');
  }

  async ghFetch(endpoint, { method = 'GET', body = null } = {}) {
    if (!this.isConfigured()) {
      throw new Error('未配置 GITHUB_TOKEN 或 GITHUB_REPO，无法访问 GitHub Issues');
    }
    const url = `https://api.github.com/repos/${this.repo}${endpoint}`;
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'minecraft-agent-issue-tracker',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000),
    });

    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (!res.ok) {
      const msg = data?.message || text.slice(0, 200) || `HTTP ${res.status}`;
      throw new Error(`GitHub API ${res.status}: ${msg}`);
    }
    return data;
  }

  async listOpen(limit = 20) {
    if (!this.isConfigured()) {
      return { ok: false, error: '未配置 GITHUB_TOKEN 或 GITHUB_REPO（请在 .env 中配置）' };
    }
    try {
      const perPage = Math.max(1, Math.min(50, Number(limit) || 20));
      const items = await this.ghFetch(`/issues?state=open&per_page=${perPage}`);
      const issues = (Array.isArray(items) ? items : [])
        .filter((it) => !it.pull_request)
        .map((it) => ({
          number: it.number,
          title: it.title,
          labels: (it.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean),
          comments: it.comments || 0,
          createdAt: it.created_at,
          url: it.html_url,
        }));
      return { ok: true, count: issues.length, issues };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  async createIssue({ title = '', severity = 'P1', expected = '', actual = '', suggestion = '', model = '', isWorker = false, controller = null, history = [] } = {}) {
    if (!this.isConfigured()) {
      return { ok: false, error: '未配置 GITHUB_TOKEN 或 GITHUB_REPO（请在 .env 中配置）' };
    }
    const cleanTitle = this.sanitize(String(title || '').trim()).slice(0, 140);
    if (!cleanTitle) return { ok: false, error: 'create 必须提供清晰的 title 标题' };

    // Rate limit: max 5 new issues per rolling hour
    const now = Date.now();
    this.createdTimestamps = this.createdTimestamps.filter((t) => now - t < 3600000);
    if (this.createdTimestamps.length >= MAX_CREATES_PER_HOUR) {
      return { ok: false, reason: 'rate_limited', error: `每小时最多新建 ${MAX_CREATES_PER_HOUR} 个 Issue，请合并到已有 Issue 或稍后再试` };
    }

    // Automatic dedupe against open issues
    const openRes = await this.listOpen(30);
    if (openRes.ok && openRes.issues.length > 0) {
      const normNew = normalizeTitle(cleanTitle);
      const dup = openRes.issues.find((it) => {
        const normOld = normalizeTitle(it.title);
        if (!normNew || !normOld) return false;
        return normNew === normOld || (normNew.length >= 8 && (normOld.includes(normNew) || normNew.includes(normOld)));
      });
      if (dup) {
        return {
          ok: false,
          duplicate: true,
          existingIssue: { number: dup.number, title: dup.title, url: dup.url },
          error: `已存在相似的未关闭 Issue #${dup.number}「${dup.title}」，请改用 action="comment" 补充复现证据，不要重复建单。`,
        };
      }
    }

    const sev = ['P0', 'P1', 'P2'].includes(String(severity || '').toUpperCase())
      ? String(severity).toUpperCase()
      : 'P1';

    const sections = [
      `## Expected\n${this.sanitize(expected || '(not specified)')}`,
      `## Actual\n${this.sanitize(actual || '(not specified)')}`,
    ];
    if (suggestion && String(suggestion).trim()) {
      sections.push(`## Suggestion\n${this.sanitize(suggestion)}`);
    }
    sections.push(this.buildContextBlock({ model, isWorker, controller, history }));

    try {
      const created = await this.ghFetch('/issues', {
        method: 'POST',
        body: {
          title: `[${sev}] ${cleanTitle}`,
          body: sections.join('\n\n'),
          labels: ['bot-reported', sev],
        },
      });
      this.createdTimestamps.push(now);
      console.log(`[Issue Created] #${created.number} ${created.title} (${created.html_url})`);
      return {
        ok: true,
        number: created.number,
        title: created.title,
        url: created.html_url,
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  async commentIssue({ issueNumber, comment = '', model = '', isWorker = false, controller = null, history = [] } = {}) {
    if (!this.isConfigured()) {
      return { ok: false, error: '未配置 GITHUB_TOKEN 或 GITHUB_REPO（请在 .env 中配置）' };
    }
    const num = Number(issueNumber);
    if (!Number.isInteger(num) || num <= 0) {
      return { ok: false, error: 'comment 必须提供有效的 issueNumber（正整数）' };
    }
    const cleanComment = this.sanitize(String(comment || '').trim());
    if (!cleanComment) {
      return { ok: false, error: 'comment 必须提供补充说明内容' };
    }

    const body = `${cleanComment}\n\n${this.buildContextBlock({ model, isWorker, controller, history })}`;
    try {
      const res = await this.ghFetch(`/issues/${num}/comments`, {
        method: 'POST',
        body: { body },
      });
      console.log(`[Issue Comment] #${num} (${res.html_url})`);
      return {
        ok: true,
        issueNumber: num,
        url: res.html_url,
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }
}

module.exports = { IssueTracker };
