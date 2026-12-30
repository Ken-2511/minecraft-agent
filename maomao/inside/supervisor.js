// Container main process: keeps playd running (it exits when the game connection drops)
const { spawn } = require('child_process');
const fs = require('fs');

function start() {
  fs.rmSync('/run/maomao/play.sock', { force: true });
  spawn('node', ['--max-old-space-size=700', '/opt/play/playd.js'], { stdio: 'inherit' }).on('exit', (code, signal) => {
    let why = `原因: bot 进程退出（${signal || code}）`;
    if (fs.existsSync('/run/maomao/frozen')) {
      why = `原因: 脚本连续占着 CPU 没有 await，卡死了 bot 进程。当时在\n${fs.readFileSync('/run/maomao/frozen', 'utf8')}`;
      fs.rmSync('/run/maomao/frozen');
    }
    fs.writeFileSync('/run/maomao/last-exit', why);
    setTimeout(start, 3000);
  });
}

for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
start();
