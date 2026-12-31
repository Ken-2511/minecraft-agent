// Runs the cat's scripts the way node would: fresh from disk every time, with the right file names and line numbers,
// require.main, process.argv, stdin/stdout… `bot` and `Vec3` are extra, and await works at the top level of the main file.
const { Console } = require('console');
const fs = require('fs');
const path = require('path');
const { Writable } = require('stream');
const util = require('util');
const vm = require('vm');
const { createRequire } = require('module');
const { Vec3 } = require('vec3');

const libRequire = createRequire(__filename); // mineflayer, vec3, mineflayer-pathfinder, minecraft-data …

// print(to, data, enc): 'out' | 'err'. exit(code) ends the script. crash(e): an error outside its promise chain
function createLoader({ args, cwd, pid, mainFile, print, exit, crash }) {
  // Scripts get their own copy of the pathfinder classes, so patching a prototype doesn't outlive the script
  for (const file of Object.keys(require.cache)) if (file.includes('/mineflayer-pathfinder/')) delete require.cache[file];

  // --- process, console, fs: the caller's, not the bot process's own ---
  const stream = (to) => new Writable({
    decodeStrings: false,
    write(chunk, enc, done) { if (Buffer.isBuffer(chunk)) print(to, chunk.toString('base64'), 'base64'); else print(to, chunk); done(); },
  });
  const stdinPath = `/proc/${pid}/fd/0`;
  const own = {
    argv: [process.execPath, ...(mainFile ? [mainFile] : []), ...args],
    env: { ...process.env },
    stdout: stream('out'),
    stderr: stream('err'),
    exitCode: undefined,
    exit: (code) => exit(code ?? own.exitCode ?? 0),
    kill: (target, signal) => (target === process.pid ? own.exit(1) : process.kill(target, signal)),
    abort: () => own.exit(134),
  };
  for (const name of ['on', 'once', 'off', 'addListener', 'removeListener', 'prependListener']) own[name] = () => scriptProcess;
  let stdin;
  const scriptProcess = new Proxy(process, {
    get(t, k) {
      if (k === 'stdin') return (stdin ||= fs.createReadStream(stdinPath));
      if (k in own) return own[k];
      return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
    },
    set(t, k, v) { own[k] = v; return true; },
  });
  const console = new Console({ stdout: own.stdout, stderr: own.stderr });
  const scriptFs = { ...fs, readFileSync: (file, ...rest) => fs.readFileSync(file === 0 || file === '/dev/stdin' ? stdinPath : file, ...rest) };

  // --- timers: a script isn't over while one is running, and none survives it ---
  const timers = new Map();
  const timer = (start, stop, repeats) => {
    const set = (fn, ms, ...rest) => {
      const id = start(() => {
        if (!repeats) timers.delete(id);
        try { const r = fn(...rest); if (typeof r?.catch === 'function') r.catch(crash); } catch (e) { crash(e); }
      }, ms);
      timers.set(id, stop);
      return id;
    };
    if (!repeats) set[util.promisify.custom] = (ms, value) => new Promise((resolve) => { set(() => resolve(value), ms); });
    return set;
  };
  const clear = (id) => { timers.get(id)?.(id); timers.delete(id); };
  const globals = {
    bot: null, // set by run()
    Vec3,
    console,
    process: scriptProcess,
    setTimeout: timer(setTimeout, clearTimeout, false),
    setInterval: timer(setInterval, clearInterval, true),
    setImmediate: timer((fn) => setImmediate(fn), clearImmediate, false),
    clearTimeout: clear, clearInterval: clear, clearImmediate: clear,
  };

  // --- modules ---
  const BUILTINS = { fs: scriptFs, process: scriptProcess, console };
  const cache = new Map();
  let main;
  const resolve = (spec, fromDir) => {
    const base = path.resolve(fromDir, spec);
    const found = [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')]
      .find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
    if (!found) throw Object.assign(new Error(`Cannot find module '${spec}'\n从 ${fromDir} 找的`), { code: 'MODULE_NOT_FOUND' });
    return fs.realpathSync(found);
  };
  const requireFrom = (dir) => {
    const req = (spec) => {
      if (/^(\.\.?(\/|$)|\/)/.test(spec)) return load(resolve(spec, dir)).exports;
      return BUILTINS[spec.replace(/^node:/, '')] || libRequire(spec);
    };
    req.resolve = (spec) => (/^(\.|\/)/.test(spec) ? resolve(spec, dir) : libRequire.resolve(spec));
    req.main = main;
    return req;
  };

  // The code runs inside an async function (that is what allows await), up to its first await just like normal code
  function execute(source, filename, module, dir, prefix = '') {
    const names = Object.keys(globals);
    const body = `${prefix}return (async () => { try { ${source.replace(/^#!.*/, '')}\n } catch (e) { module.error = e; throw e; } finally { module.loaded = true; } })()`;
    const fn = vm.compileFunction(body, ['exports', 'require', 'module', '__filename', '__dirname', ...names], { filename });
    return fn.call(module.exports, module.exports, requireFrom(dir), module, filename, dir, ...names.map((n) => globals[n]));
  }
  function load(file) {
    if (cache.has(file)) return cache.get(file);
    const module = { id: file, filename: file, exports: {}, loaded: false };
    cache.set(file, module);
    const source = fs.readFileSync(file, 'utf8');
    if (file.endsWith('.json')) {
      module.exports = JSON.parse(source);
      return module;
    }
    const done = execute(source, file, module, path.dirname(file));
    done.catch(() => {});
    if (module.error) throw module.error;
    if (!module.loaded) throw new Error(`${file} 在最外层用了 await，只能直接运行，不能被 require`);
    return module;
  }

  return {
    timers,
    exitCode: () => own.exitCode,
    dispose() { for (const id of [...timers.keys()]) clear(id); stdin?.destroy(); },
    runFile(bot, file) {
      globals.bot = bot;
      const real = resolve(file, cwd);
      main = { id: '.', filename: real, exports: {}, loaded: false };
      cache.set(real, main);
      return execute(fs.readFileSync(real, 'utf8'), real, main, path.dirname(real)).then(() => undefined);
    },
    runSource(bot, source) {
      globals.bot = bot;
      main = { id: '.', filename: '[stdin]', exports: {}, loaded: false };
      return execute(source, '[stdin]', main, cwd).then(() => undefined);
    },
    // -e and -p: an expression gives its value, otherwise it is code that may return one
    runInline(bot, code) {
      globals.bot = bot;
      const module = { id: '[eval]', exports: {}, loaded: false };
      try {
        vm.compileFunction(`return (async () => (${code}\n))`); // only a syntax check
      } catch {
        return execute(code, '[eval]', module, cwd);
      }
      return execute(`return (${code}\n)`, '[eval]', module, cwd);
    },
  };
}

module.exports = { createLoader };
