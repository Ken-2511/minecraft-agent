const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const toIds = (q) => (Array.isArray(q) ? q : String(q || '').split(','))
  .map((s) => String(s || '').trim().toLowerCase().replace(/^minecraft:/, ''))
  .filter(Boolean);

const HOSTILE_MOBS = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'bogged', 'wither_skeleton',
  'spider', 'cave_spider', 'creeper', 'witch', 'slime', 'phantom', 'pillager', 'vindicator',
  'evoker', 'ravager', 'blaze', 'ghast', 'magma_cube', 'hoglin', 'piglin_brute', 'silverfish', 'endermite',
]);

function isOpenPortalBlock(block) {
  if (!block || !block.name) return false;
  const isDoorOrGate = (block.name.endsWith('_door') && !block.name.endsWith('trapdoor')) || block.name.endsWith('_fence_gate');
  if (!isDoorOrGate) return false;
  try {
    const props = typeof block.getProperties === 'function' ? block.getProperties() : block.properties;
    return props?.open === true || props?.open === 'true';
  } catch {
    return false;
  }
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
  toIds,
  HOSTILE_MOBS,
  isOpenPortalBlock,
  snapshotInventory,
  diffInventory,
  extractRecentToolEvidence,
};
