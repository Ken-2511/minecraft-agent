// Cats that live in the game: whatever happens to one (somebody speaks, it gets hurt or dies, a command of its ends, day
// breaks) wakes it; it works in its own home, goes back to sleep, remembers. COSTS MONEY while awake.
// Usage: node maomao/cat.js 登录名… [--max-usd 2, each; default no limit]
//   server address and owner come from .env; the rest from maomao/.run/cats.json: {"登录名": {"nick": "昵称", "kind": "小鲸鱼", "dawn": false}}
//   kind defaults to 猫猫, dawn (daybreak wakes it) to true
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const path = require('path');
const { Home } = require('./home');
const { Brain, Budget } = require('./brain');

// What happens around the body becomes news for the brain. Hits come many a second: those it hasn't seen yet are one piece of news
function attend(home, brain, { log = () => {}, dawn = true } = {}) {
  let harm = null; // { lost, deaths, hp, near }
  const tell = () => {
    const { lost, deaths, hp, near } = harm;
    harm = null;
    const nearby = near.length && { 附近: near.map((m) => `${m.name} ${m.distance} 格`) };
    const line = JSON.stringify(deaths ? { 事件: '死亡', 次数: deaths, 已复活: true, ...nearby } : { 事件: '掉血', 掉了: +lost.toFixed(1), 还剩: Math.round(hp), ...nearby });
    log(line);
    return line;
  };
  home.listen((m) => {
    if (m.from) {
      if (m.from === home.name) return;
      const line = `<${m.from}${m.private ? ' 私聊' : ''}> ${m.text}`;
      log(line);
      brain.hear(line);
      return;
    }
    if (m.dawn) {
      if (!dawn) return;
      const line = JSON.stringify({ 事件: '天亮了', 时间: m.dawn });
      log(line);
      brain.hear(line);
      return;
    }
    const first = !harm;
    harm ||= { lost: 0, deaths: 0 };
    harm.lost += m.lost;
    harm.deaths += m.died ? 1 : 0;
    Object.assign(harm, { hp: m.hp, near: m.near });
    if (first) brain.hear(tell);
  });
}

// cats: login name → nickname. folder: where their homes are kept, under .run
async function bringUp(cats, { gamePort, owner, kinds = {}, dawn = {}, folder = '', maxUsd = Infinity, ...rest }) {
  const shared = path.join(__dirname, '.run', folder, 'shared.git');
  const homes = Object.keys(cats).map((name) => new Home(name, { gamePort, owner, cats, kind: kinds[name], shared, folder: path.join(folder, name) }));
  for (const home of homes) {
    if (!home.exists) home.create();
    home.share();
  }
  return Promise.all(homes.map(async (home) => {
    const log = (line) => console.log(`[${home.name}] ${line}`);
    await home.start(homes.filter((h) => h !== home));
    const brain = new Brain(home, {
      budget: new Budget(maxUsd), owner, file: path.join(home.root, 'conversation.json'), say: (text) => home.say(text),
      onStep: (command, result) => log(`$ ${command.replace(/\s+/g, ' ').slice(0, 200)}  → ${result.replace(/\s+/g, ' ').slice(-160)}`), ...rest,
    });
    attend(home, brain, { log, dawn: dawn[home.name] });
    brain.live();
    log('上线了');
    return { home, brain };
  }));
}
module.exports = { bringUp, attend };

if (require.main === module) {
  const i = process.argv.indexOf('--max-usd');
  const names = process.argv.slice(2, i > 0 ? i : undefined);
  if (!names.length || !process.env.OWNER_NAME) { console.error('用法: node maomao/cat.js 登录名… [--max-usd 2]，.env 里要有 OWNER_NAME'); process.exit(2); }
  let known = {};
  try { known = JSON.parse(fs.readFileSync(path.join(__dirname, '.run', 'cats.json'), 'utf8')); } catch {}
  bringUp(Object.fromEntries(names.map((n) => [n, known[n]?.nick || n])), { kinds: Object.fromEntries(names.map((n) => [n, known[n]?.kind])), dawn: Object.fromEntries(names.map((n) => [n, known[n]?.dawn])), gamePort: Number(process.env.MC_PORT), owner: process.env.OWNER_NAME, maxUsd: i > 0 ? Number(process.argv[i + 1]) : Infinity }).then((cats) => {
    for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { for (const { home } of cats) home.stop(); process.exit(0); });
  }, (e) => { console.error(e); process.exit(1); });
}
