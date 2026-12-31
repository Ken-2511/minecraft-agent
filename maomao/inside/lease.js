// The body has one owner at a time. A script never gets the real bot but a lease on it: once revoked (timeout, stop,
// error), the call it is waiting on rejects right there and every later call throws, so nothing keeps moving behind
// our back. The lease also remembers who called what, which is what makes a useful stack on interruption.
const { Vec3 } = require('vec3');

// Cheap synchronous reads: called thousands of times by path search, so they are not recorded
const READS = new Set([
  'blockAt', 'findBlock', 'findBlocks', 'nearestEntity', 'canSeeBlock', 'canDigBlock', 'digTime', 'blockAtCursor',
  'entityAtCursor', 'blockInSight', 'supportFeature', 'recipesFor', 'recipesAll', 'getControlState', 'isABed',
  'listeners', 'listenerCount', 'emit', 'eventNames', 'getEquipmentDestSlot', 'findPlayer',
  'bestHarvestTool', 'isMoving', 'isMining', 'isBuilding', 'getPathTo', 'getPathFromTo',
]);
const ADD_LISTENER = new Set(['on', 'once', 'addListener', 'prependListener', 'prependOnceListener']);
const REMOVE_LISTENER = new Set(['off', 'removeListener']);
const PLUGIN_OBJECTS = new Set(['pathfinder']);

function brief(v, depth = 0) {
  if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…` : v);
  if (typeof v === 'function') return 'fn';
  if (v instanceof Vec3) return `(${[v.x, v.y, v.z].map((n) => Number(n.toFixed(2))).join(',')})`;
  if (v.position && v.name) return `${v.name}${brief(v.position)}`;
  if (typeof v.isEnd === 'function') {
    const nums = Object.entries(v).filter(([, x]) => typeof x === 'number').map(([k, x]) => `${k}:${x}`).slice(0, 4);
    return `${v.constructor?.name || 'Goal'}{${nums.join(',')}}`;
  }
  if (depth > 0) return Array.isArray(v) ? '[…]' : '{…}';
  if (Array.isArray(v)) return `[${v.slice(0, 3).map((x) => brief(x, 1)).join(',')}${v.length > 3 ? ',…' : ''}]`;
  if (v.name && v.count !== undefined) return `${v.name}x${v.count}`;
  return `{${Object.entries(v).slice(0, 4).map(([k, x]) => `${k}:${brief(x, 1)}`).join(',')}}`;
}

class Interrupted extends Error {
  constructor(message) {
    super(message);
    this.name = 'Interrupted';
  }
}

// readOnly: names the script that has the body; everything but looking then throws
function createLease(realBot, { onCrash, readOnly }) {
  const lease = { revoked: null, pending: new Set(), last: null };
  const listeners = []; // { event, handler, wrapped }
  const restores = []; // undo what the script assigned on the real objects

  const taken = readOnly === '--look' ? '这个脚本是用 play --look 跑的' : `身体正被 ${readOnly} 用着`;
  const guard = () => { if (lease.revoked) throw new Interrupted(lease.revoked); };

  const wrapFunction = (owner, name, label) => {
    if (readOnly && !READS.has(name) && name !== 'waitForTicks' && name !== 'say') {
      return () => { throw new Error(`${taken}，现在只能看，不能 ${label}`); };
    }
    if (READS.has(name)) {
      return (...args) => {
        guard();
        return owner[name](...args);
      };
    }
    const wrapped = (...args) => {
      guard();
      const call = { label, args, startedAt: Date.now() };
      Error.captureStackTrace(call, wrapped);
      lease.last = call;
      const result = owner[name](...args);
      if (typeof result?.then !== 'function') return result;
      lease.pending.add(call);
      return new Promise((resolve, reject) => {
        call.interrupt = (why) => {
          const e = new Interrupted(why);
          e.stack = `Interrupted: ${why}\n${call.stack.split('\n').slice(1).join('\n')}`;
          reject(e);
        };
        result.then(
          (v) => { lease.pending.delete(call); resolve(v); },
          (e) => {
            lease.pending.delete(call);
            // Library errors usually surface from a timer or packet handler; add who asked for it
            if (e instanceof Error && !e.callSite) {
              e.callSite = call;
              e.stack = `${e.stack}\n    --- 由 ${label}(${call.args.map((a) => brief(a)).join(', ')}) 发起 ---\n${call.stack.split('\n').slice(1).join('\n')}`;
            }
            reject(e);
          }
        );
      });
    };
    return wrapped;
  };

  const addListener = (name) => (event, handler) => {
    guard();
    const wrapped = (...args) => {
      if (lease.revoked) return;
      try {
        const r = handler(...args);
        if (typeof r?.catch === 'function') r.catch(onCrash);
      } catch (e) {
        onCrash(e);
      }
    };
    listeners.push({ event, handler, wrapped });
    realBot[name](event, wrapped);
    return bot;
  };
  const removeListener = (event, handler) => {
    const i = listeners.findIndex((l) => l.event === event && l.handler === handler);
    if (i >= 0) realBot.removeListener(event, listeners.splice(i, 1)[0].wrapped);
    return bot;
  };

  const wrapObject = (target, prefix) => {
    const cache = new Map();
    const overrides = new Map();
    return new Proxy(target, {
      // Whatever a script assigns lasts until it ends. Replaced methods are seen by the script only: they would carry
      // this lease into the library, which goes on living after the lease is dead.
      set(t, prop, value) {
        guard();
        if (readOnly) throw new Error(`${taken}，现在只能看，不能改 bot.${String(prop)}`);
        if (typeof value === 'function' || typeof t[prop] === 'function') {
          overrides.set(prop, value);
        } else {
          const had = Object.prototype.hasOwnProperty.call(t, prop);
          const before = t[prop];
          restores.push(() => { if (had) t[prop] = before; else delete t[prop]; });
          t[prop] = value;
        }
        return true;
      },
      get(t, prop) {
        if (overrides.has(prop)) return overrides.get(prop);
        const value = t[prop];
        if (typeof prop === 'symbol') return value;
        if (prefix === 'bot' && (prop === 'chat' || prop === 'whisper')) {
          return () => { guard(); throw new Error(`bot.${prop} 停用了。说话用 say 命令，脚本里用 await bot.say('…')`); };
        }
        if (prefix === 'bot' && PLUGIN_OBJECTS.has(prop) && value) {
          if (!cache.has(prop)) cache.set(prop, wrapObject(value, `bot.${prop}`));
          return cache.get(prop);
        }
        if (typeof value !== 'function') return value;
        if (!cache.has(prop)) {
          let fn;
          if (prefix === 'bot' && ADD_LISTENER.has(prop)) fn = addListener(prop);
          else if (prefix === 'bot' && REMOVE_LISTENER.has(prop)) fn = removeListener;
          else fn = wrapFunction(t, prop, `${prefix}.${prop}`);
          cache.set(prop, fn);
        }
        return cache.get(prop);
      },
    });
  };
  const bot = wrapObject(realBot, 'bot');

  lease.bot = bot;
  lease.revoke = (why) => {
    if (lease.revoked) return;
    lease.revoked = why;
    for (const { event, wrapped } of listeners.splice(0)) realBot.removeListener(event, wrapped);
    for (const call of lease.pending) call.interrupt(why);
    for (const undo of restores.reverse()) undo();
  };
  return lease;
}

module.exports = { createLease, brief, Interrupted };
