// The thinking part, outside the container: talks to the model and passes its shell commands into the cat's home.
const fs = require('fs');
const path = require('path');

const BASE_URL = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');

const TERMINAL = {
  type: 'function',
  function: {
    name: 'terminal',
    description: '在你家里（/home/maomao）执行一条 bash 命令，返回输出和退出码。每次都是新的 shell，从家目录开始。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeout: { type: 'number', description: '秒，默认 120，最多 600' },
      },
      required: ['command'],
    },
  },
};

const systemPrompt = (home, extra) => `你是猫猫 ${home.name}，住在 Minecraft 里，同时也是一名程序员。你通过终端控制自己的身体、编写和维护自己的技能。
主人交代的事做完后，不再调用工具，用一两句话告诉主人结果；要如实，没做成就说没做成。${extra ? `\n${extra}` : ''}

下面是你家里的 README.md：

${fs.readFileSync(path.join(home.dir, 'README.md'), 'utf8')}`;

class Budget {
  constructor(maxUsd) {
    this.maxUsd = maxUsd;
    this.spent = 0;
  }
}

async function askModel(messages, budget) {
  if (budget.spent >= budget.maxUsd) throw Object.assign(new Error(`达到费用上限 $${budget.maxUsd}`), { overBudget: true });
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: process.env.OPENROUTER_MODEL,
          messages,
          tools: [TERMINAL],
          ...(process.env.OPENROUTER_REASONING_EFFORT ? { reasoning: { effort: process.env.OPENROUTER_REASONING_EFFORT } } : {}),
        }),
        signal: AbortSignal.timeout(120000),
      });
      const data = await res.json();
      if (!data.choices?.[0]?.message) throw new Error(`HTTP ${res.status} ${JSON.stringify(data.error || data).slice(0, 300)}`);
      budget.spent += Number(data.usage?.cost) || 0;
      return data.choices[0].message;
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
    }
  }
}

// One task from the owner, until the cat answers without calling a tool
async function doTask(home, task, { budget, extra = '', maxTurns = 40, onStep = () => {} }) {
  const messages = [{ role: 'system', content: systemPrompt(home, extra) }, { role: 'user', content: task }];
  for (let turn = 1; turn <= maxTurns; turn++) {
    const reply = await askModel(messages, budget);
    messages.push({ role: 'assistant', content: reply.content || '', ...(reply.tool_calls?.length ? { tool_calls: reply.tool_calls } : {}) });
    if (!reply.tool_calls?.length) return { answer: reply.content || '', turns: turn, messages };
    for (const call of reply.tool_calls) {
      let result;
      try {
        const { command, timeout = 120 } = JSON.parse(call.function.arguments);
        const { exit, output } = await home.sh(String(command), { timeoutSec: Math.min(600, Math.max(1, Number(timeout) || 120)) });
        result = `${output.trimEnd()}\n[退出码 ${exit}]`;
        onStep(command, result);
      } catch (e) {
        result = `工具调用无效: ${e.message}`;
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: result });
    }
  }
  return { answer: '', turns: maxTurns, messages, ranOut: true };
}

module.exports = { doTask, Budget };
