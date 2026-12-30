const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HOSTILE_MOBS = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'bogged', 'wither_skeleton',
  'spider', 'cave_spider', 'creeper', 'witch', 'slime', 'phantom', 'pillager', 'vindicator',
  'evoker', 'ravager', 'blaze', 'ghast', 'magma_cube', 'hoglin', 'piglin_brute', 'silverfish', 'endermite',
  'breeze', 'creaking', 'zoglin', 'guardian', 'elder_guardian', 'shulker', 'vex', 'warden',
]);

const PASSIVE_MOBS = new Set([
  'cow', 'pig', 'sheep', 'chicken', 'rabbit', 'horse', 'donkey', 'mule', 'villager',
  'llama', 'trader_llama', 'wandering_trader', 'wolf', 'cat', 'fox', 'goat', 'camel', 'sniffer', 'bee',
]);

const FOOD_PRIORITY = [
  'golden_carrot', 'cooked_beef', 'cooked_porkchop', 'cooked_mutton',
  'cooked_salmon', 'cooked_chicken', 'cooked_cod', 'bread', 'baked_potato',
  'cooked_rabbit', 'apple', 'carrot', 'sweet_berries', 'melon_slice',
  'beef', 'porkchop', 'mutton', 'potato',
];

const FUEL_CAPACITY = {
  coal: 8,
  charcoal: 8,
  oak_planks: 1.5, spruce_planks: 1.5, birch_planks: 1.5, jungle_planks: 1.5,
  acacia_planks: 1.5, dark_oak_planks: 1.5, cherry_planks: 1.5, mangrove_planks: 1.5, bamboo_planks: 1.5,
  oak_log: 1.5, spruce_log: 1.5, birch_log: 1.5, jungle_log: 1.5,
  acacia_log: 1.5, dark_oak_log: 1.5, cherry_log: 1.5, mangrove_log: 1.5,
  stick: 0.5,
  blaze_rod: 12,
  coal_block: 80,
};

const FUEL_PRIORITY = Object.keys(FUEL_CAPACITY);

const WEAPON_PRIORITY = [
  'netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'golden_sword', 'wooden_sword',
  'netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe',
];

const ITEM_GROUPS = {
  '#log': (n) => n.endsWith('_log') || n === 'crimson_stem' || n === 'warped_stem',
  '#planks': (n) => n.endsWith('_planks'),
  '#wool': (n) => n.endsWith('_wool'),
  '#sapling': (n) => n.endsWith('_sapling'),
  '#bed': (n) => n.endsWith('_bed'),
  '#sign': (n) => n.endsWith('_sign') && !n.includes('hanging'),
  '#door': (n) => n.endsWith('_door') && !n.endsWith('trapdoor'),
  '#fence': (n) => n.endsWith('_fence'),
  '#fence_gate': (n) => n.endsWith('_fence_gate'),
  '#ore': (n) => n.endsWith('_ore'),
  '#leaves': (n) => n.endsWith('_leaves'),
  '#food': (n) => FOOD_PRIORITY.includes(n),
  '#hoe': (n) => n.endsWith('_hoe'),
  '#pickaxe': (n) => n.endsWith('_pickaxe'),
  '#axe': (n) => n.endsWith('_axe'),
  '#shovel': (n) => n.endsWith('_shovel'),
  '#sword': (n) => n.endsWith('_sword'),
};

const toIds = (q) => (Array.isArray(q) ? q : String(q || '').split(','))
  .map((s) => String(s || '').trim().toLowerCase().replace(/^minecraft:/, ''))
  .filter(Boolean);

function expandIds(q, mcData, kind = 'block') {
  const registry = kind === 'item' ? mcData?.itemsByName : mcData?.blocksByName;
  const allNames = registry ? Object.keys(registry) : [];
  const raw = toIds(q);
  const resolved = new Set();
  const unknown = [];

  for (const token of raw) {
    if (token.startsWith('#')) {
      const matcher = ITEM_GROUPS[token];
      if (!matcher) {
        unknown.push(token);
        continue;
      }
      for (const name of allNames) {
        if (matcher(name)) resolved.add(name);
      }
    } else if (!registry || registry[token]) {
      resolved.add(token);
    } else {
      unknown.push(token);
    }
  }
  return { ids: [...resolved], unknown };
}

function normPos(input, { allowXZ = false, label = 'pos' } = {}) {
  if (input == null) {
    throw new Error(`${label} 不能为空，请传入坐标对象如 {x:10, y:64, z:-50} 或 [10, 64, -50]`);
  }
  let x;
  let y;
  let z;
  let xzOnly = false;

  if (Array.isArray(input)) {
    if (input.length === 2 && allowXZ) {
      [x, z] = input;
      xzOnly = true;
    } else if (input.length >= 3) {
      [x, y, z] = input;
    } else {
      throw new Error(`${label} 数组长度无效，请传 [x, y, z]${allowXZ ? ' 或 [x, z]' : ''}`);
    }
  } else if (typeof input === 'object') {
    if (input.x === undefined || input.z === undefined) {
      throw new Error(`${label} 缺少 x 或 z 字段，请传 {x:10, y:64, z:-50}`);
    }
    x = input.x;
    z = input.z;
    if (input.y === undefined || input.y === null) {
      if (!allowXZ) throw new Error(`${label} 缺少 y 字段，请传 {x:10, y:64, z:-50}`);
      xzOnly = true;
    } else {
      y = input.y;
    }
  } else {
    throw new Error(`${label} 必须是坐标对象 {x,y,z} 或数组 [x,y,z]，收到: ${typeof input}`);
  }

  const nx = Number(x);
  const nz = Number(z);
  if (!Number.isFinite(nx) || !Number.isFinite(nz)) {
    throw new Error(`${label} 坐标包含非数字/NaN: ${JSON.stringify(input)}`);
  }
  if (xzOnly) {
    return { x: Math.floor(nx), z: Math.floor(nz), xzOnly: true };
  }
  const ny = Number(y);
  if (!Number.isFinite(ny)) {
    throw new Error(`${label} 的 y 坐标不是有效数字: ${JSON.stringify(input)}`);
  }
  return { x: Math.floor(nx), y: Math.floor(ny), z: Math.floor(nz) };
}

function checkUnknownOpts(opts, allowed, fnName) {
  if (opts == null) return;
  if (typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error(`${fnName} 的选项参数必须是对象，收到: ${typeof opts}`);
  }
  const allowSet = new Set(allowed);
  const bad = Object.keys(opts).filter((k) => !allowSet.has(k));
  if (bad.length > 0) {
    throw new Error(`${fnName} 收到未知选项: ${bad.join(', ')}（允许的选项: ${allowed.join(', ')}）`);
  }
}

function normalizeProps(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === 'true') out[k] = true;
    else if (v === 'false') out[k] = false;
    else if (typeof v === 'string' && /^-?\d+$/.test(v)) out[k] = Number(v);
    else out[k] = v;
  }
  return out;
}

function packBlock(b) {
  if (!b) return null;
  let rawProps = {};
  try {
    if (typeof b.getProperties === 'function') rawProps = b.getProperties() || {};
  } catch {}
  const props = normalizeProps(rawProps);
  const pos = b.position ? { x: b.position.x, y: b.position.y, z: b.position.z } : null;
  let fluid;
  if (b.name === 'water' || b.name === 'lava') {
    const level = typeof props.level === 'number' ? props.level : Number(b.metadata ?? 0);
    fluid = {
      type: b.name,
      level,
      source: level === 0,
      falling: level >= 8,
    };
  }
  return {
    name: b.name,
    ...(pos ? { x: pos.x, y: pos.y, z: pos.z } : {}),
    solid: b.boundingBox === 'block',
    props,
    light: b.light ?? 0,
    ...(fluid ? { fluid } : {}),
  };
}

function isOpenPortalBlock(block) {
  if (!block || !block.name) return false;
  const isDoorOrGate = (block.name.endsWith('_door') && !block.name.endsWith('trapdoor')) || block.name.endsWith('_fence_gate');
  if (!isDoorOrGate) return false;
  try {
    const props = typeof block.getProperties === 'function' ? block.getProperties() : (block.props || block.properties);
    return props?.open === true || props?.open === 'true';
  } catch {
    return false;
  }
}

// Doors and gates a player can open by hand (everything except iron)
function isClosedHandDoor(block) {
  if (!block?.name || block.name === 'iron_door') return false;
  const isDoorOrGate = (block.name.endsWith('_door') && !block.name.endsWith('trapdoor')) || block.name.endsWith('_fence_gate');
  return isDoorOrGate && !isOpenPortalBlock(block);
}

// Water cell with farmland right beside it at the same level
function isIrrigationWater(bot, pos) {
  if (!pos || bot.blockAt(pos, false)?.name !== 'water') return false;
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => bot.blockAt(pos.offset(dx, 0, dz), false)?.name === 'farmland');
}

function snapshotInventory(bot) {
  const m = {};
  for (const it of bot.inventory.items()) m[it.name] = (m[it.name] || 0) + it.count;
  return m;
}

function diffInventory(before, after) {
  const produced = {};
  const consumed = {};
  const allKeys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const k of allKeys) {
    const diff = (after[k] || 0) - (before[k] || 0);
    if (diff > 0) produced[k] = diff;
    else if (diff < 0) consumed[k] = -diff;
  }
  return { produced, consumed };
}

function signedInventoryDelta(before, after) {
  const delta = {};
  const allKeys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const k of allKeys) {
    const diff = (after[k] || 0) - (before[k] || 0);
    if (diff !== 0) delta[k] = diff;
  }
  return delta;
}

function levenshtein(a, b) {
  const s = String(a || '').toLowerCase();
  const t = String(b || '').toLowerCase();
  const m = s.length;
  const n = t.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function extractRecentToolEvidence(history = [], maxPairs = 5, { skipTools = [], maxChars = 600, transform = null } = {}) {
  if (!Array.isArray(history) || history.length === 0) return [];
  const skipSet = new Set(skipTools);
  const resultsById = new Map();
  for (const m of history) {
    if (m && m.role === 'tool' && m.tool_call_id) {
      resultsById.set(m.tool_call_id, String(m.content || ''));
    }
  }
  const clip = (s) => {
    const clipped = s.length > maxChars ? `${s.slice(0, maxChars)}...(truncated)` : s;
    return typeof transform === 'function' ? transform(clipped) : clipped;
  };

  const pairs = [];
  for (let i = history.length - 1; i >= 0 && pairs.length < maxPairs; i--) {
    const m = history[i];
    if (!m || m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (let j = m.tool_calls.length - 1; j >= 0 && pairs.length < maxPairs; j--) {
      const tc = m.tool_calls[j];
      const fnName = tc?.function?.name || '';
      if (!fnName || skipSet.has(fnName)) continue;
      pairs.push({
        tool: fnName,
        args: clip(String(tc.function?.arguments || '')),
        result: clip(resultsById.get(tc.id) || '(pending)'),
      });
    }
  }
  return pairs.reverse();
}

module.exports = {
  sleep,
  HOSTILE_MOBS,
  PASSIVE_MOBS,
  FOOD_PRIORITY,
  FUEL_CAPACITY,
  FUEL_PRIORITY,
  WEAPON_PRIORITY,
  ITEM_GROUPS,
  toIds,
  expandIds,
  normPos,
  checkUnknownOpts,
  normalizeProps,
  packBlock,
  isOpenPortalBlock,
  isClosedHandDoor,
  isIrrigationWater,
  snapshotInventory,
  diffInventory,
  signedInventoryDelta,
  levenshtein,
  extractRecentToolEvidence,
};
