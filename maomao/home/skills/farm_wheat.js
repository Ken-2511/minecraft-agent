// 收割附近所有成熟的小麦，捡起来，并在原地补种。
//
//   play skills/farm_wheat.js '{"radius": 16}'
//   → {ripe, harvested, replanted, problems}
const goto = require('./goto');
const place = require('./place');

async function pickUpNear(bot, pos) {
  for (let i = 0; i < 5; i++) {
    await bot.waitForTicks(10); // 掉落物要半秒后才能捡
    const drop = bot.nearestEntity((e) => e.name === 'item' && e.position.distanceTo(pos) < 4);
    if (!drop) return;
    await goto(bot, drop.position, { range: i < 2 ? 1 : 0, timeoutSec: 5 });
  }
}

module.exports = async function farmWheat(bot, { radius = 16 } = {}) {
  const ripe = bot.findBlocks({
    matching: (b) => b.name === 'wheat' && Number(b.getProperties().age) === 7,
    maxDistance: radius,
    count: 100,
  });
  const report = { ripe: ripe.length, harvested: 0, replanted: 0, problems: [] };
  const empty = [];
  for (const pos of ripe) {
    const walked = await goto(bot, pos, { range: 1 });
    if (!walked.ok) {
      report.problems.push({ at: pos, goto: walked });
      continue;
    }
    await bot.dig(bot.blockAt(pos), true);
    report.harvested++;
    empty.push(pos);
    await pickUpNear(bot, pos);
  }
  // 收完再种：头几格掉的种子可能不够
  for (const pos of empty) {
    const sown = await place(bot, pos, 'wheat_seeds');
    if (sown.ok) report.replanted++;
    else report.problems.push({ at: pos, place: sown });
  }
  return report;
};
