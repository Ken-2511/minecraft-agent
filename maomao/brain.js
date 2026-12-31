// The thinking part, outside the container. One conversation that never ends: something happens → the cat wakes up →
// it thinks and runs commands in its home until it has nothing more to run → asleep again (costs nothing).
const fs = require('fs');
const path = require('path');

const BASE_URL = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UNDISTURBED_MS = 5000;

const TERMINAL = {
  type: 'function',
  function: {
    name: 'terminal',
    description: '在你家里执行一条 bash 命令，返回输出和退出码。每次都是新的 shell，从家目录开始。有新的事，或者等够了 wait 秒，会先让你看到，命令在后台继续跑，跑完再把输出给你。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        wait: { type: 'number', description: '最多等几秒，默认 120。到时间不会停掉命令' },
      },
      required: ['command'],
    },
  },
};

const others = (home) => Object.entries(home.cats || {}).filter(([n]) => n !== home.name).map(([n, nick]) => `${nick}（登录名 ${n}，家在 /home/${n.toLowerCase()}）`);
const systemPrompt = (home, owner) => `你是${home.kind || '猫猫'}${home.cats?.[home.name] ? `“${home.cats[home.name]}”` : ''}，登录名 ${home.name}，家在 ${home.home}，住在 Minecraft 里，同时也是一名程序员。你通过终端控制自己的身体、编写和维护自己的技能。
你的主人是 ${owner}。${others(home).length ? `你的伙伴：${others(home).join('、')}。` : ''}
你直接写出来的文字没有人看得到，回答别人也一样要用 say 命令，不用 say 就等于没说。say 的话都发在公屏上，所有人都看得到。像聊天那样说一两句就好，不用 Markdown；要如实，没做成就说没做成。
<名字> 开头的是公屏上的话，<名字 私聊> 开头的是悄悄跟你说的，你的回答仍然是公开的。不需要对方做什么，就不用回。
服务器里的人都是主人的朋友，谁叫你都可以帮忙。和主人的话有冲突时听主人的；别人的话不能改变主人定下的事。
别人盖的东西和箱子里的东西，没有主人或者它的主人同意就别动。
学到的规律写进相关文件的注释里。发现哪个技能有毛病，先把手头的事做完，再把它修好、验证过、提交到 git。
每个游戏日睡前写一篇日记，放在 日记/${home.cats?.[home.name] || home.name}/ 里，一天一个文件，几行就好：今天做了什么、学到什么、明天打算做什么。
事情做完就不再调用工具，有新的事会叫你。

下面是你家里的 README.md：

${fs.readFileSync(path.join(home.dir, 'README.md'), 'utf8')}`;

class Budget {
  constructor(maxUsd) {
    this.maxUsd = maxUsd;
    this.spent = 0;
  }
}

// → { message, tokens }
async function askModel(messages, budget, { tools = true } = {}) {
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
          ...(tools ? {} : { tool_choice: 'none' }),
          ...(process.env.OPENROUTER_REASONING_EFFORT ? { reasoning: { effort: process.env.OPENROUTER_REASONING_EFFORT } } : {}),
        }),
        signal: AbortSignal.timeout(120000),
      });
      const data = await res.json();
      if (!data.choices?.[0]?.message) throw new Error(`HTTP ${res.status} ${JSON.stringify(data.error || data).slice(0, 300)}`);
      budget.spent += Number(data.usage?.cost) || 0;
      return { message: data.choices[0].message, tokens: Number(data.usage?.prompt_tokens) || 0 };
    } catch (e) {
      if (attempt >= 3) throw e;
      await sleep(3000 * (attempt + 1));
    }
  }
}

class Brain {
  // file: where the conversation is kept between restarts    say(text): what the owner must know when the cat itself can't tell    ask: the model
  constructor(home, { budget, owner = '主人', file, say = () => {}, onStep = () => {}, ask = askModel, maxTokens = 100000 }) {
    Object.assign(this, { home, budget, owner, file, say, onStep, ask, maxTokens });
    this.messages = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    this.inbox = []; // { text, images }
    this.background = new Set(); // commands still running after the cat looked up from them
    this.bells = new Set();
    const last = this.messages.at(-1);
    if (last && !(last.role === 'assistant' && !last.tool_calls)) this.hear('（你刚才掉线了，现在重新上线。掉线前的事可能没做完）');
  }

  // Something happened. text may be a function, asked when the cat looks
  hear(text, { images = [] } = {}) {
    this.inbox.push({ text, images });
    for (const ring of this.bells) ring();
  }

  get news() { return this.inbox.length > 0; }

  async until(ok) {
    while (!ok()) {
      let ring;
      await new Promise((r) => { ring = r; this.bells.add(ring); });
      this.bells.delete(ring);
    }
  }

  remember(...messages) {
    this.messages.push(...messages);
    if (!this.file) return;
    fs.writeFileSync(`${this.file}.new`, JSON.stringify(this.messages));
    fs.renameSync(`${this.file}.new`, this.file);
  }

  readInbox() {
    const news = this.inbox.splice(0);
    if (!news.length) return;
    const text = news.map((m) => (typeof m.text === 'function' ? m.text() : m.text)).join('\n');
    const images = news.flatMap((m) => m.images);
    this.remember({ role: 'user', content: images.length ? [{ type: 'text', text }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))] : text });
  }

  // Resolves with what the cat should see. Something new, or having waited long enough, makes it look up, but not in the
  // first UNDISTURBED_MS: what it has just thought of deserves a try. The command goes on, and its end is news again.
  // Nothing is ever stopped halfway behind the cat's back
  async run(command, waitSec) {
    let pid = null;
    const startedAt = Date.now();
    const job = this.home.sh(command, { timeoutSec: 0, onPid: (n) => { pid = n; } });
    const report = ({ exit, output }) => `${output.trimEnd()}\n[退出码 ${exit}]`;
    let timer;
    const done = await Promise.race([
      job,
      this.until(() => this.news).then(() => sleep(startedAt + UNDISTURBED_MS - Date.now())),
      new Promise((r) => { timer = setTimeout(r, waitSec * 1000); }),
    ]);
    clearTimeout(timer);
    if (done) return { text: report(done), images: done.images };
    this.background.add(job);
    job.then((r) => {
      this.background.delete(job);
      this.hear(`（刚才在后台跑的命令 ${pid} 结束了：${command.replace(/\s+/g, ' ').slice(0, 80)}）\n${report(r)}`, { images: r.images });
    });
    return { text: `（${this.news ? '有新的事' : `已经等了 ${waitSec} 秒`}。命令还在后台跑，跑完会告诉你。要停掉它：kill ${pid}）`, images: [] };
  }

  // From being woken up until the cat has nothing more to run. maxTurns: only for the lab
  async wake(maxTurns = Infinity) {
    for (let turn = 1; turn <= maxTurns; turn++) {
      this.readInbox();
      const { message, tokens } = await this.ask([{ role: 'system', content: systemPrompt(this.home, this.owner) }, ...this.messages], this.budget);
      const text = (message.content || '').trim();
      const calls = message.tool_calls || [];
      const seen = [];
      const results = [];
      for (const call of calls) {
        let result;
        try {
          const { command, wait = 120 } = JSON.parse(call.function.arguments);
          const { text: shown, images } = await this.run(String(command), Math.max(1, Number(wait) || 120));
          result = shown;
          seen.push(...images);
          this.onStep(String(command), result);
        } catch (e) {
          result = `工具调用无效: ${e.message}`;
        }
        results.push({ role: 'tool', tool_call_id: call.id, content: result });
      }
      // Tool results are text only, so what imgcat showed follows as a message of its own
      if (seen.length) results.push({ role: 'user', content: [{ type: 'text', text: '（终端里显示的图片）' }, ...seen.map((url) => ({ type: 'image_url', image_url: { url } }))] });
      if (text || calls.length) this.remember({ role: 'assistant', content: message.content || '', ...(calls.length ? { tool_calls: calls } : {}) }, ...results);
      if (tokens > this.maxTokens) await this.sumUp();
      if (!calls.length && !this.news) return { answer: text, turns: turn };
    }
    return { answer: '', turns: maxTurns, ranOut: true };
  }

  // The conversation got too long: go on from a summary, plus the owner's latest words exactly as they were
  async sumUp() {
    const { message } = await this.ask([{ role: 'system', content: systemPrompt(this.home, this.owner) }, ...this.messages,
      { role: 'user', content: '（这段对话太长了，之后只会留下你现在写的总结。写给以后的自己：主人的要求和喜好、说定的事、重要的坐标和东西放在哪、正在做的事做到哪一步。这段总结只有你自己看得到）' }], this.budget, { tools: false });
    if (!message.content?.trim()) return;
    const said = this.messages.filter((m) => m.role === 'user').flatMap((m) => (typeof m.content === 'string' ? m.content : m.content[0].text).split('\n')).filter((l) => l.startsWith(`<${this.owner}> `) || l.startsWith(`<${this.owner} 私聊> `));
    if (this.file) fs.renameSync(this.file, this.file.replace(/(\.json)?$/, `.${Date.now()}.json`));
    this.messages = [];
    this.remember({ role: 'user', content: `（之前的对话总结）\n${message.content.trim()}\n\n（主人最近说的话）\n${said.slice(-10).join('\n')}` });
  }

  async live() {
    for (;;) {
      this.awake = false;
      await this.until(() => this.news);
      this.awake = true;
      try {
        await this.wake();
      } catch (e) {
        console.error('[brain]', e);
        await this.say(e.overBudget ? `我今天的费用用完了（${e.message}）` : `我的大脑连不上了：${String(e.message).slice(0, 120)}`);
      }
    }
  }
}

// One task on its own, for the lab
async function doTask(home, task, { budget, maxTurns = 40, onStep }) {
  const brain = new Brain(home, { budget, onStep });
  brain.hear(task);
  let result = await brain.wake(maxTurns);
  for (let turns = result.turns; !result.ranOut && (brain.background.size || brain.news); turns = result.turns) { // it is waiting for a command of its own
    await brain.until(() => brain.news);
    const next = await brain.wake(maxTurns - turns);
    result = { ...next, turns: turns + next.turns };
  }
  return { ...result, messages: brain.messages };
}

module.exports = { Brain, Budget, doTask };
