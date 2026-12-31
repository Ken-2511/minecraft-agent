// Throwaway Paper + ViaProxy pair used only by the exam arena. Never touches the real server's files or ports.
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const SOURCE_DIR = process.env.ARENA_SOURCE_SERVER || '/srv/minecraft-server';
const JAVA = process.env.ARENA_JAVA || path.join(SOURCE_DIR, 'java/bin/java');
const RUN_DIR = path.join(__dirname, '.server', process.env.ARENA_NAME || 'default'); // set ARENA_NAME + ports to run arenas side by side
const PAPER_DIR = path.join(RUN_DIR, 'paper');
const PROXY_DIR = path.join(RUN_DIR, 'viaproxy');
const SERVER_PORT = Number(process.env.ARENA_PORT || 25566);
const PROXY_PORT = Number(process.env.ARENA_PROXY_PORT || 25569);
const BIND_IP = process.env.ARENA_BIND || '127.0.0.1'; // offline-mode server: local only by default; set to this machine's LAN IP to let the owner watch
const BACKEND_VERSION = process.env.MC_BACKEND_VERSION || '26.4.1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function offlineUuid(name) {
  const h = crypto.createHash('md5').update(`OfflinePlayer:${name}`).digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  return h.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function canConnect(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.connect(port, host);
    s.setTimeout(500);
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.once('timeout', () => { s.destroy(); resolve(false); });
  });
}

function preparePaper(players) {
  fs.mkdirSync(PAPER_DIR, { recursive: true });
  fs.mkdirSync(PROXY_DIR, { recursive: true });
  // Reuse the already-downloaded jar, libraries and accepted EULA of the real server (read-only copies)
  for (const f of ['server.jar', 'cache', 'libraries', 'versions', 'eula.txt']) {
    const dst = path.join(PAPER_DIR, f);
    if (!fs.existsSync(dst)) fs.cpSync(path.join(SOURCE_DIR, f), dst, { recursive: true });
  }
  fs.rmSync(path.join(PAPER_DIR, 'world'), { recursive: true, force: true }); // fresh world every run
  fs.writeFileSync(path.join(PAPER_DIR, 'whitelist.json'), JSON.stringify(players.map((name) => ({ uuid: offlineUuid(name), name }))));
  fs.writeFileSync(path.join(PAPER_DIR, 'bukkit.yml'), 'settings:\n  connection-throttle: -1\n');
  fs.writeFileSync(path.join(PAPER_DIR, 'server.properties'), [
    `server-port=${SERVER_PORT}`,
    `server-ip=${BIND_IP}`,
    'online-mode=false',
    'enforce-secure-profile=false',
    'white-list=true',
    'enforce-whitelist=true',
    // ARENA_SEED: a naturally generated world, villages and ruins included, instead of the flat one
    ...(process.env.ARENA_SEED ? [`level-seed=${process.env.ARENA_SEED}`] : ['level-type=minecraft\\:flat', 'generate-structures=false']),
    'gamemode=spectator', // visitors never get in the way; the runner switches the exam cat to survival
    'difficulty=peaceful',
    'spawn-protection=0',
    'view-distance=6',
    'simulation-distance=6',
    'pause-when-empty-seconds=-1',
    'motd=MaoMao Exam Arena',
    '',
  ].join('\n'));
}

class ArenaServer {
  constructor() {
    this.children = [];
    this.waiters = new Set();
    this.queue = Promise.resolve();
    this.onLine = () => {};
  }

  async start(players) {
    for (const [port, host] of [[SERVER_PORT, BIND_IP], [PROXY_PORT]]) {
      if (await canConnect(port, host)) throw new Error(`端口 ${port} 已被占用（考场是不是已经开着？）`);
    }
    preparePaper(players);

    this.paper = spawn(JAVA, ['-Xms512M', '-Xmx1536M', '--enable-native-access=ALL-UNNAMED', '-jar', 'server.jar', 'nogui'], {
      cwd: PAPER_DIR, stdio: ['pipe', 'pipe', 'pipe'], detached: true, // own group: Ctrl+C reaches only the runner, which then stops it cleanly
    });
    this.children.push(this.paper);
    let buf = '';
    this.paper.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        for (const w of [...this.waiters]) w(line);
        this.onLine(line);
      }
    });
    this.paper.stderr.resume();
    await this.waitLine(/Done \(/, 120000);

    const log = fs.openSync(path.join(PROXY_DIR, 'viaproxy.out'), 'w');
    this.proxy = spawn(JAVA, ['-Xmx512M', '-jar', path.join(__dirname, '..', 'viaproxy', 'ViaProxy-3.5.1.jar'), 'cli',
      '--bind-address', `127.0.0.1:${PROXY_PORT}`,
      '--backend-address', `${BIND_IP}:${SERVER_PORT}`,
      '--backend-version', BACKEND_VERSION,
      '--auth-method', 'NONE',
      '--chat-signing', 'false',
    ], { cwd: PROXY_DIR, stdio: ['ignore', log, log], detached: true });
    this.children.push(this.proxy);
    for (let i = 0; i < 60 && !(await canConnect(PROXY_PORT)); i++) await sleep(500);
    if (!(await canConnect(PROXY_PORT))) throw new Error(`ViaProxy 启动失败，见 ${PROXY_DIR}/viaproxy.out`);
  }

  waitLine(pattern, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const done = (fn, v) => { clearTimeout(timer); this.waiters.delete(w); this.paper.off('exit', onExit); fn(v); };
      const w = (line) => { if (pattern.test(line)) done(resolve, line); };
      const onExit = (code) => done(reject, new Error(`测试服意外退出（code=${code}），见 ${PAPER_DIR}/logs/latest.log`));
      const timer = setTimeout(() => done(reject, new Error(`等待服务器输出超时: ${pattern}`)), timeoutMs);
      this.waiters.add(w);
      this.paper.once('exit', onExit);
    });
  }

  // Run console commands and fail loudly if the server rejects any, so a broken scene can't masquerade as a failed exam
  run(commands) {
    return this._serial(async () => {
      const bad = [];
      const watch = (line) => { if (/<--\[HERE\]|Unknown or incomplete|Incorrect argument|No player was found|not loaded/.test(line)) bad.push(line); };
      this.waiters.add(watch);
      try {
        const tag = `arena-sync-${crypto.randomUUID()}`;
        const synced = this.waitLine(new RegExp(tag), 15000);
        for (const c of [].concat(commands)) this.paper.stdin.write(`${c}\n`);
        this.paper.stdin.write(`data get storage arena:sync ${tag}\n`.replace(tag, `"${tag}"`));
        await synced;
      } finally {
        this.waiters.delete(watch);
      }
      if (bad.length) throw new Error(`布置场景的指令被服务器拒绝:\n${bad.join('\n')}`);
    });
  }

  // Ask the server itself whether a condition holds, e.g. test('block 1 2 3 minecraft:stone')
  test(condition) {
    return this._serial(async () => {
      const answer = this.waitLine(/Test passed|Test failed|<--\[HERE\]/, 5000);
      this.paper.stdin.write(`execute if ${condition}\n`);
      const line = await answer;
      if (line.includes('HERE')) throw new Error(`判分指令有误: ${condition}\n${line}`);
      return line.includes('Test passed');
    });
  }

  _serial(fn) {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  async stop() {
    const exited = (c) => !c || c.exitCode !== null || c.signalCode !== null;
    if (!exited(this.proxy)) this.proxy.kill('SIGTERM');
    if (!exited(this.paper)) this.paper.stdin.write('stop\n');
    for (let i = 0; i < 40 && !this.children.every(exited); i++) await sleep(500);
    for (const c of this.children) if (!exited(c)) c.kill('SIGKILL');
  }
}

module.exports = { ArenaServer, BIND_IP, SERVER_PORT, PROXY_PORT, sleep };
