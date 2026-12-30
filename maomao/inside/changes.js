// What a script changed in the world around the body: plain facts, printed after every play.
// Silent mistakes (a gate left open, a chest facing the wrong way) are invisible otherwise.
const NEARBY = 8;
const MAX_KINDS = 12;
const MAX_SPOTS = 3;

const props = (b) => Object.fromEntries(Object.entries(b.getProperties()).filter(([k]) => k !== 'waterlogged').map(([k, v]) => [k, String(v)]));
const full = (b) => {
  const p = Object.entries(props(b)).map(([k, v]) => `${k}=${v}`).join(',');
  return b.name + (p ? `[${p}]` : '');
};
function describe(before, after) {
  if (before.name !== after.name) return `${before.name} → ${full(after)}`;
  const [a, b] = [props(before), props(after)];
  const diff = Object.keys(b).filter((k) => a[k] !== b[k]).map((k) => `${k}=${a[k]}→${b[k]}`);
  return diff.length ? `${after.name} ${diff.join(',')}` : null;
}

module.exports = function trackChanges(bot) {
  const cells = new Map(); // position → { before, after }: only the net change counts
  const onUpdate = (before, after) => {
    if (!before || !after || after.position.distanceTo(bot.entity.position) > NEARBY) return;
    const key = after.position.toString();
    cells.set(key, { before: cells.get(key)?.before || before, after });
  };
  bot.on('blockUpdate', onUpdate);
  return () => {
    bot.removeListener('blockUpdate', onUpdate);
    const kinds = new Map();
    for (const { before, after } of cells.values()) {
      const what = describe(before, after);
      if (what) kinds.set(what, [...(kinds.get(what) || []), after.position]);
    }
    const lines = [...kinds].map(([what, at]) => {
      const spots = at.slice(0, MAX_SPOTS).map((p) => `(${p.x}, ${p.y}, ${p.z})`).join(' ');
      return `${what}${at.length > 1 ? ` ×${at.length}` : ''}  ${spots}${at.length > MAX_SPOTS ? ' …' : ''}`;
    });
    if (lines.length > MAX_KINDS) lines.splice(MAX_KINDS, Infinity, `… 还有 ${kinds.size - MAX_KINDS} 种变化`);
    return lines;
  };
};
