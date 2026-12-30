// Usage: npm run arena [-- 题目id ...] [--watch]
//   default: build scenes, run every exam, print the report, shut down (exit code 1 if anything failed)
//   --watch: wait for the owner to join (set ARENA_BIND to this machine's LAN IP) before starting, keep the server up afterwards until Ctrl+C
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const { ArenaServer, BIND_IP, SERVER_PORT, sleep } = require('./server');
const { CAT, OWNER, GROUND_FEET_Y, WORLD_SETUP, at, seatCat } = require('./student');
const EXAMS = require('./exams');

const PLOT_SPACING = 48;

const argv = process.argv.slice(2);
const watch = argv.includes('--watch');
const wanted = argv.filter((a) => !a.startsWith('--'));
const unknown = wanted.filter((id) => !EXAMS.some((e) => e.id === id));
if (unknown.length) {
  console.error(`没有这道题: ${unknown.join(', ')}（现有: ${EXAMS.map((e) => e.id).join(', ')}）`);
  process.exit(2);
}
const plots = EXAMS.map((exam, i) => ({ exam, ox: i * PLOT_SPACING })).filter(({ exam }) => !wanted.length || wanted.includes(exam.id));

const server = new ArenaServer();
let stopping = null;
const shutdown = (code) => {
  stopping ||= server.stop().then(() => process.exit(code));
  return stopping;
};
process.on('SIGINT', () => shutdown(130));
process.on('SIGTERM', () => shutdown(143));

function signCommand(ox, lines) {
  const messages = [0, 1, 2, 3].map((i) => JSON.stringify(lines[i] || '')).join(',');
  return `setblock ${at(ox)(0, 0, -8)} oak_sign[rotation=8]{front_text:{messages:[${messages}]}} replace`;
}

async function takeExam({ exam, ox }) {
  const { bot, ctx } = await seatCat(server, exam, ox); // fresh connection per exam so a stuck cat can't affect the next one
  try {
    const t0 = Date.now();
    ctx.outcome = await exam.run(ctx);
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    await sleep(500);
    const checks = await exam.checks(ctx);
    return { exam, seconds, checks, passed: checks.every(([, ok]) => ok), outcome: ctx.outcome };
  } finally {
    bot.quit();
  }
}

async function main() {
  console.log('[考场] 正在开服...');
  await server.start([CAT, OWNER]);
  await server.run([
    ...WORLD_SETUP,
    ...plots.flatMap(({ ox }) => [`forceload add ${ox - 16} -16 ${ox + 16} 16`]),
  ]);
  await sleep(1500);
  for (const { exam, ox } of plots) await server.run([...exam.build(at(ox)), signCommand(ox, [exam.id, ...exam.title.split('：'), '还没考'])]);

  if (watch) {
    const seat = `tp ${OWNER} ${plots[0].ox} ${GROUND_FEET_Y + 8} -14 0 35`;
    const joined = server.waitLine(new RegExp(`${OWNER} joined the game`), 24 * 3600 * 1000);
    console.log(`[考场] 观看模式：用 Minecraft 连 ${BIND_IP}:${SERVER_PORT}，${OWNER} 进来后自动开考。`);
    await joined;
    await sleep(4000);
    await server.run([seat]).catch(() => {});
  }

  const reports = [];
  for (const plot of plots) {
    console.log(`\n[考场] 开考「${plot.exam.title}」`);
    if (watch) await server.run([`tellraw @a "开考：${plot.exam.title}"`, `tp ${OWNER} ${plot.ox} ${GROUND_FEET_Y + 8} -14 0 35`]).catch(() => {});
    let r;
    try {
      r = await takeExam(plot);
    } catch (e) {
      r = { exam: plot.exam, seconds: '?', checks: [[`考场自身出错，成绩无效: ${e?.message || e}`, false]], passed: false, invalid: true };
    }
    reports.push(r);
    const verdict = r.invalid ? '无效' : r.passed ? '通过' : '没通过';
    await server.run([
      signCommand(plot.ox, [plot.exam.id, ...plot.exam.title.split('：'), `${verdict} ${r.seconds}秒`]),
      `setblock ${at(plot.ox)(1, 0, -8)} ${r.passed ? 'lime' : 'red'}_concrete`,
      ...(watch ? [`tellraw @a "${verdict}：${plot.exam.title}"`] : []),
    ]);
    for (const [text, ok] of r.checks) console.log(`  ${ok ? '✔' : '✘'} ${text}`);
    if (!r.passed && r.outcome) console.log(`  猫猫自己的说法: ${JSON.stringify(r.outcome).slice(0, 700)}`);
  }

  console.log('\n===== 成绩单 =====');
  for (const r of reports) console.log(`${r.invalid ? '⚠️ 无效  ' : r.passed ? '✅ 通过  ' : '❌ 没通过'} ${r.exam.id.padEnd(8)} ${String(r.seconds).padStart(5)}秒  ${r.exam.title}`);
  const allPassed = reports.every((r) => r.passed);
  if (watch) {
    console.log('\n[考场] 考完了，服务器继续开着，按 Ctrl+C 关闭。');
    return;
  }
  await shutdown(allPassed ? 0 : 1);
}

main().catch(async (e) => {
  console.error('[考场] 出错:', e?.message || e);
  await shutdown(2);
});
