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

// Runs one command ($1). It is a background job only so that the trap fires at once instead of after the command.
// It first prints its own pid between two \036, so that the cat can stop it. timeout runs with --foreground: only this
// shell gets the signal, and it takes down the whole tree, nested timeouts included
const SHELL = `
exec 2>&1
stop() { for p in $(pgrep -P $1); do stop $p; done; kill -TERM $1; }
trap 'stop $job 2>/dev/null; wait $job; play --status; exit 143' TERM
printf '\\036%s\\036' $$
bash -c "$1" &
job=$!
wait $job
code=$?
play --status
exit $code`;

class Home {
  // folder: only needed when two homes hold a cat of the same name (side-by-side test arenas)
  // cats: login name → nickname, everybody's    shared: the bare repository all cats push to
  constructor(name, { gamePort, folder = name, owner = '', cats = {}, kind, shared, nodeModules = path.join(__dirname, '..', 'node_modules') }) {
    Object.assign(this, { name, owner, cats, kind, shared });
    this.home = `/home/${name.toLowerCase()}`;
    this.gamePort = gamePort;
    this.nodeModules = nodeModules;
    this.root = path.join(RUN_ROOT, folder);
    this.dir = path.join(this.root, 'home');
    this.run = path.join(this.root, 'run');
    this.container = `maomao-${folder.toLowerCase().replaceAll('/', '-')}`;
  }

  get exists() { return fs.existsSync(path.join(this.dir, '.git')); }

  // Fresh home from the template, as the first commit of the cat's own repository. Wipes the old one
  create({ prepare = () => {} } = {}) {
    fs.rmSync(this.root, { recursive: true, force: true });
    fs.mkdirSync(this.run, { recursive: true });
    const cloned = this.shared && fs.existsSync(this.shared);
    if (cloned) execFileSync('git', ['clone', '-q', this.shared, this.dir], { stdio: 'pipe' });
    else fs.cpSync(path.join(__dirname, 'home'), this.dir, { recursive: true });
    fs.symlinkSync('/opt/node_modules', path.join(this.dir, 'node_modules'));
    fs.writeFileSync(path.join(this.dir, '.gitignore'), 'node_modules\n');
    const git = (...a) => execFileSync('git', ['-C', this.dir, ...a], { stdio: 'pipe', env: { PATH: process.env.PATH, HOME: this.run } });
    if (!cloned) git('init', '-q', '-b', 'main');
    git('config', 'user.name', this.name);
    git('config', 'user.email', `${this.name.toLowerCase()}@maomao.local`);
    const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message); };
    prepare({ dir: this.dir, commit });
    if (!cloned) commit('初始技能');
  }

  // The first home becomes the shared repository; a cat can add to it but never rewrite it
  share() {
    if (!this.shared) return;
    const git = (...a) => execFileSync('git', a, { stdio: 'pipe' });
    if (!fs.existsSync(this.shared)) {
      git('init', '-q', '--bare', '-b', 'main', this.shared);
      git('-C', this.shared, 'config', 'receive.denyNonFastForwards', 'true');
      git('-C', this.shared, 'config', 'receive.denyDeletes', 'true');
      git('-C', this.dir, 'push', '-q', this.shared, 'HEAD:main');
    }
    try { git('-C', this.dir, 'remote', 'remove', 'origin'); } catch {}
    git('-C', this.dir, 'remote', 'add', 'origin', '/srv/maomao.git');
    git('-C', this.dir, 'config', 'branch.main.remote', 'origin');
    git('-C', this.dir, 'config', 'branch.main.merge', 'refs/heads/main');
  }

  // others: the homes this cat may look into
  async start(others = []) {
    this.stopped = false;
    fs.rmSync(path.join(this.run, 'play.sock'), { force: true });
    this.gate = openGate(path.join(this.run, 'game.sock'), { port: this.gamePort, name: this.name });
    try { docker(['rm', '-f', this.container]); } catch {}
    docker(['run', '-d', '--name', this.container, '--init',
      '--network', 'none', '--read-only', '--tmpfs', '/tmp:size=64m', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--memory', '1200m', '--pids-limit', '200', '--cpus', '2',
      '-e', `CAT_NAME=${this.name}`, '-e', `MC_CLIENT_VERSION=${process.env.MC_CLIENT_VERSION || '26.1'}`,
      '-v', `${path.join(__dirname, 'inside')}:/opt/play:ro`, '-v', `${this.nodeModules}:/opt/node_modules:ro`,
      '-v', `${this.dir}:${this.home}`, '-v', `${this.run}:/run/maomao`,
      ...others.flatMap((o) => ['-v', `${o.dir}:${o.home}:ro`]), ...(this.shared ? ['-v', `${this.shared}:/srv/maomao.git`] : []),
      '-e', `HOME=${this.home}`, '-e', `PATH=${this.home}/skills:/opt/play:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
      '-e', `OWNER_NAME=${this.owner}`,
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

  // Run one shell command at home, then show the prompt (`play --status`) like a terminal would. Resolves
  // { exit, output, images }; killed (body included) after timeoutSec, 0 = never. images: what the command showed with imgcat.
  sh(command, { timeoutSec = 120, maxChars = 8000, onPid = () => {} } = {}) {
    return new Promise((resolve) => {
      const child = spawn(DOCKER[0], [...DOCKER.slice(1), 'exec', '-w', this.home, this.container,
        // On timeout stop everything the command started (each play reports where its script was), then give up
        ...(timeoutSec ? ['timeout', '--foreground', '-k', '6', String(timeoutSec)] : []), 'bash', '-c', SHELL, 'bash', command], { stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      const add = (d) => {
        if (output.length < 20e6) output += d;
        const pid = /^\x1e(\d+)\x1e/.exec(output);
        if (pid) { output = output.slice(pid[0].length); onPid(Number(pid[1])); }
      };
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      child.on('close', (exit) => {
        const images = [];
        output = output.replace(/\x1b\]1337;File=[^:\x07]*:([A-Za-z0-9+/=]*)\x07/g, (_, data) => {
          images.push(`data:image/${data.startsWith('/9j/') ? 'jpeg' : 'png'};base64,${data}`);
          return `[图片 ${images.length}]`;
        });
        if (timeoutSec && (exit === 124 || exit === 137)) output += `\n（命令超过 ${timeoutSec} 秒，已终止）`;
        if (output.length > maxChars) output = `${output.slice(0, maxChars * 0.6)}\n…… 省略 ${output.length - maxChars} 字 ……\n${output.slice(-maxChars * 0.4)}`;
        resolve({ exit, output, images });
      });
    });
  }

  // One request to the body process; onReply gets every line it answers. Resolves when it hangs up
  _body(request, onReply = () => {}) {
    return new Promise((resolve) => {
      const socket = net.connect(path.join(this.run, 'play.sock'), () => socket.write(`${JSON.stringify(request)}\n`));
      let buf = '';
      socket.on('data', (d) => {
        buf += d;
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const l of lines) onReply(JSON.parse(l));
      });
      socket.on('error', () => {});
      socket.on('close', resolve);
      this.ears = request.listen ? socket : this.ears;
    });
  }

  // Speak in the game as the cat
  say(text) { return this._body({ say: text }); }

  // From now on, onEvent({ from, text, private }) for everything said, by this cat too, ({ lost, died, hp, near })
  // when hurt, and ({ dawn: '06:00' }) at daybreak
  async listen(onEvent) {
    while (!this.stopped) {
      await this._body({ listen: true }, onEvent);
      await new Promise((r) => setTimeout(r, 1000)); // the body is logging in again
    }
  }

  stop() {
    this.stopped = true;
    this.ears?.destroy();
    try { docker(['rm', '-f', this.container]); } catch {}
    this.gate?.close();
  }
}

module.exports = { Home, loginName };
