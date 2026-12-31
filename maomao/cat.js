// Cats that live in the game: each wakes when it is called by name or spoken to in private, works in its own home,
// goes back to sleep, remembers. COSTS MONEY while awake.
// Usage: node maomao/cat.js 登录名… [--max-usd 2, each; default no limit]
//   server address and owner come from .env; the rest from maomao/.run/cats.json: {"登录名": {"nick": "昵称", "kind": "小鲸鱼"}}, kind defaults to 猫猫
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const path = require('path');
const { Home } = require('./home');
const { Brain, Budget } = require('./brain');

const EVERYONE = ['大家'];

// cats: login name → nickname. folder: where their homes are kept, under .run
async function bringUp(cats, { gamePort, owner, kinds = {}, folder = '', maxUsd = Infinity, ...rest }) {
  const shared = path.join(__dirname, '.run', folder, 'shared.git');
  const homes = Object.keys(cats).map((name) => new Home(name, { gamePort, owner, cats, kind: kinds[name], shared, folder: path.join(folder, name) }));
  for (const home of homes) {
    if (!home.exists) home.create();
    home.share();
  }
  return Promise.all(homes.map(async (home) => {
    const { name } = home;
    const log = (line) => console.log(`[${name}] ${line}`);
    await home.start(homes.filter((h) => h !== home));
    const brain = new Brain(home, {
      budget: new Budget(maxUsd), owner, file: path.join(home.root, 'conversation.json'), say: (text) => home.tell(owner, text),
      onStep: (command, result) => log(`$ ${command.replace(/\s+/g, ' ').slice(0, 200)}  → ${result.replace(/\s+/g, ' ').slice(-160)}`), ...rest,
    });
    const names = [name, cats[name], ...EVERYONE].filter(Boolean).map((n) => n.toLowerCase());
    home.listen(({ from, text, private: isPrivate }) => {
      const line = `<${from}${isPrivate ? ' 私聊' : ''}> ${text}`;
      log(line);
      const called = isPrivate || names.some((n) => text.toLowerCase().includes(n));
      brain.hear(line, { wakes: called });
    });
    brain.live();
    log('上线了');
    return { home, brain };
  }));
}
module.exports = { bringUp };

if (require.main === module) {
  const i = process.argv.indexOf('--max-usd');
  const names = process.argv.slice(2, i > 0 ? i : undefined);
  if (!names.length || !process.env.OWNER_NAME) { console.error('用法: node maomao/cat.js 登录名… [--max-usd 2]，.env 里要有 OWNER_NAME'); process.exit(2); }
  let known = {};
  try { known = JSON.parse(fs.readFileSync(path.join(__dirname, '.run', 'cats.json'), 'utf8')); } catch {}
  bringUp(Object.fromEntries(names.map((n) => [n, known[n]?.nick || n])), { kinds: Object.fromEntries(names.map((n) => [n, known[n]?.kind])), gamePort: Number(process.env.MC_PORT), owner: process.env.OWNER_NAME, maxUsd: i > 0 ? Number(process.argv[i + 1]) : Infinity }).then((cats) => {
    for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { for (const { home } of cats) home.stop(); process.exit(0); });
  }, (e) => { console.error(e); process.exit(1); });
}
