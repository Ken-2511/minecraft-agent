// Host side of a cat's home: creates the home folder, runs its container, and lets it reach the game and nothing else.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const IMAGE = 'maomao-home';
const RUN_ROOT = path.join(__dirname, '.run');
const DOCKER = ['sudo', '-n', 'docker'];

const docker = (args, opts = {}) => execFileSync(DOCKER[0], [...DOCKER.slice(1), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });

// The server runs in offline mode, so whoever reaches it can claim any name, the owner's included. The gate reads the
// (still plain) handshake + login packets and only lets this cat in under its own name.
function readVarInt(buf, at) {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (at + i >= buf.length) return null;
    value |= (buf[at + i] & 0x7f) << (7 * i);
    if (!(buf[at + i] & 0x80)) return { value, next: at + i + 1 };
  }
  throw new Error('bad varint');
}
function readPacket(buf, at) {
  const len = readVarInt(buf, at);
  if (!len) return null;
  if (len.value <= 0 || len.value > 2048) throw new Error('unexpected packet size');
  if (buf.length < len.next + len.value) return null;
  return { body: buf.subarray(len.next, len.next + len.value), next: len.next + len.value };
}
function loginName(buf) {
  const handshake = readPacket(buf, 0);
  if (!handshake) return null;
  const nextState = handshake.body[handshake.body.length - 1];
  if (handshake.body[0] !== 0x00 || nextState !== 2) throw new Error('not a login handshake');
  const login = readPacket(buf, handshake.next);
  if (!login) return null;
  if (login.body[0] !== 0x00) throw new Error('not a login packet');
  const len = readVarInt(login.body, 1);
  return login.body.subarray(len.next, len.next + len.value).toString('utf8');
}
function openGate(socketPath, { port, name }) {
  fs.rmSync(socketPath, { force: true });
  const server = net.createServer((inside) => {
    let seen = Buffer.alloc(0);
    inside.on('error', () => {});
    const onData = (d) => {
      seen = Buffer.concat([seen, d]);
      let claimed;
      try {
        claimed = loginName(seen);
      } catch (e) {
        console.warn(`[gate ${name}] refused: ${e.message}`);
        return inside.destroy();
      }
      if (claimed === null) return;
      inside.off('data', onData);
      if (claimed !== name) {
        console.warn(`[gate ${name}] refused login as ${JSON.stringify(claimed)}`);
        return inside.destroy();
      }
      inside.pause();
      const game = net.connect(port, '127.0.0.1', () => {
        game.write(seen);
        inside.pipe(game).pipe(inside);
      });
      for (const [a, b] of [[inside, game], [game, inside]]) {
        a.on('error', () => b.destroy());
        a.on('close', () => b.destroy());
      }
    };
    inside.on('data', onData);
  });
  server.listen(socketPath, () => fs.chmodSync(socketPath, 0o666));
  return server;
}

class Home {
  // folder: only needed when two homes hold a cat of the same name (side-by-side test arenas)
  constructor(name, { gamePort, folder = name, nodeModules = path.join(__dirname, '..', 'node_modules') }) {
    this.name = name;
    this.gamePort = gamePort;
    this.nodeModules = nodeModules;
    this.root = path.join(RUN_ROOT, folder);
    this.dir = path.join(this.root, 'home');
    this.run = path.join(this.root, 'run');
    this.container = `maomao-${folder.toLowerCase()}`;
  }

  // Fresh home from the template, as the first commit of the cat's own repository
  create({ prepare = () => {} } = {}) {
    fs.rmSync(this.root, { recursive: true, force: true });
    fs.mkdirSync(this.run, { recursive: true });
    fs.cpSync(path.join(__dirname, 'home'), this.dir, { recursive: true });
    fs.symlinkSync('/opt/node_modules', path.join(this.dir, 'node_modules'));
    fs.writeFileSync(path.join(this.dir, '.gitignore'), 'node_modules\n');
    const git = (...a) => execFileSync('git', ['-C', this.dir, ...a], { stdio: 'pipe', env: { PATH: process.env.PATH, HOME: this.run } });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', this.name);
    git('config', 'user.email', `${this.name.toLowerCase()}@maomao.local`);
    const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message); };
    prepare({ dir: this.dir, commit });
    commit('初始技能');
  }

  async start() {
    fs.rmSync(path.join(this.run, 'play.sock'), { force: true });
    this.gate = openGate(path.join(this.run, 'game.sock'), { port: this.gamePort, name: this.name });
    try { docker(['rm', '-f', this.container]); } catch {}
    docker(['run', '-d', '--name', this.container, '--init',
      '--network', 'none', '--read-only', '--tmpfs', '/tmp:size=64m', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--memory', '1200m', '--pids-limit', '200', '--cpus', '2',
      '-e', `CAT_NAME=${this.name}`, '-e', `MC_CLIENT_VERSION=${process.env.MC_CLIENT_VERSION || '26.1'}`,
      '-v', `${path.join(__dirname, 'inside')}:/opt/play:ro`, '-v', `${this.nodeModules}:/opt/node_modules:ro`,
      '-v', `${this.dir}:/home/maomao`, '-v', `${this.run}:/run/maomao`,
      IMAGE]);
    for (let i = 0; i < 80; i++) {
      if (fs.existsSync(path.join(this.run, 'play.sock'))) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`${this.name} 40 秒内没能进入游戏:\n${this.logs()}`);
  }

  logs() {
    try { return execFileSync(DOCKER[0], [...DOCKER.slice(1), 'logs', '--tail', '30', this.container], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return String(e.stderr || e.message); }
  }

  // Run one shell command at home. Resolves { exit, output }; killed (body included) after timeoutSec.
  sh(command, { timeoutSec = 120, maxChars = 8000 } = {}) {
    return new Promise((resolve) => {
      const child = spawn(DOCKER[0], [...DOCKER.slice(1), 'exec', '-w', '/home/maomao', this.container,
        // On timeout bash waits for a running play to report where the script was, then gives up
        'timeout', '-k', '5', String(timeoutSec), 'bash', '-c', `trap 'exit 124' TERM; ${command}`], { stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      const add = (d) => { if (output.length < 400000) output += d; };
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      child.on('close', (exit) => {
        if (exit === 124 || exit === 137) output += `\n（命令超过 ${timeoutSec} 秒，已终止）`;
        if (output.length > maxChars) output = `${output.slice(0, maxChars * 0.6)}\n…… 省略 ${output.length - maxChars} 字 ……\n${output.slice(-maxChars * 0.4)}`;
        resolve({ exit, output });
      });
    });
  }

  stop() {
    try { docker(['rm', '-f', this.container]); } catch {}
    this.gate?.close();
  }
}

module.exports = { Home, loginName };
