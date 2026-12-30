// Loads the cat's scripts fresh on every run (an edit takes effect immediately) with correct file names and line numbers
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');

const libRequire = createRequire(__filename); // mineflayer, vec3, mineflayer-pathfinder, minecraft-data …

function createLoader(console) {
  // Scripts get their own copy of the pathfinder classes, so patching a prototype doesn't outlive the script
  for (const file of Object.keys(require.cache)) if (file.includes('/mineflayer-pathfinder/')) delete require.cache[file];
  const cache = new Map();

  const resolve = (spec, fromDir) => {
    const base = path.resolve(fromDir, spec);
    const found = [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')]
      .find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
    if (!found) throw new Error(`Cannot find module '${spec}' from ${fromDir}`);
    return found;
  };
  const requireFrom = (dir) => (spec) => (/^(\.|\/)/.test(spec) ? load(resolve(spec, dir)) : libRequire(spec));

  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} };
    cache.set(file, mod);
    const source = fs.readFileSync(file, 'utf8');
    if (file.endsWith('.json')) {
      mod.exports = JSON.parse(source);
      return mod.exports;
    }
    const fn = vm.compileFunction(source, ['exports', 'require', 'module', '__filename', '__dirname', 'console'], { filename: file });
    fn.call(mod.exports, mod.exports, requireFrom(path.dirname(file)), mod, file, path.dirname(file), console);
    return mod.exports;
  }

  // One-liners: an expression prints its value, otherwise it is an async function body
  function compileInline(code, dir) {
    const compile = (body, lineOffset) => vm.compileFunction(`return (async () => {${body}})()`, ['bot', 'args', 'require', 'console'], { filename: '命令行代码', lineOffset });
    let fn;
    try {
      fn = compile(`return (\n${code}\n)`, -1);
    } catch {
      fn = compile(`\n${code}\n`, -1);
    }
    return (bot, ...args) => fn(bot, args[0], requireFrom(dir), console);
  }

  return { load, resolve, compileInline };
}

module.exports = { createLoader };
