// @description 持续守着麦田：收割成熟小麦(age=7)、补种空耕地、小麦>=16存箱子，并汇报进度，直到!stop
// @longRunning true

const isMature = (b) => b && b.name === 'wheat' && (Number(b.properties?.age) === 7 || b.metadata === 7);
const storeThreshold = Number(args?.storeThreshold) > 0 ? Number(args.storeThreshold) : 16;
let totalHarvested = 0;
let totalStored = 0;

while (true) {
  if (api.isCancelled()) return `已停止守田（累计收割 ${totalHarvested} 株，存箱 ${totalStored} 次）`;

  // 1. 寻找并收割成熟小麦
  const wheats = api.findBlocks('wheat', 16, 128) || [];
  let harvested = 0;
  for (const pos of wheats) {
    if (api.isCancelled()) return `已停止守田（累计收割 ${totalHarvested} 株，存箱 ${totalStored} 次）`;
    const b = api.blockAt(pos.x, pos.y, pos.z);
    if (isMature(b)) {
      await api.goto(pos.x, pos.y, pos.z, 2.5);
      await api.digAt(pos.x, pos.y, pos.z);
      harvested++;
      totalHarvested++;
    }
  }
  if (harvested > 0) {
    await api.collectDrops(8);
  }

  // 2. 检查并补种空耕地
  const inv = api.getInventory() || {};
  let seeds = inv['wheat_seeds'] || 0;
  if (seeds > 0) {
    const farmlands = api.findBlocks('farmland', 16, 128) || [];
    for (const pos of farmlands) {
      if (api.isCancelled()) return `已停止守田（累计收割 ${totalHarvested} 株，存箱 ${totalStored} 次）`;
      if (seeds <= 0) break;
      const above = api.blockAt(pos.x, pos.y + 1, pos.z);
      if (above && above.name === 'air') {
        await api.goto(pos.x, pos.y, pos.z, 2.5);
        await api.useItemOnBlock(pos.x, pos.y, pos.z, 'wheat_seeds');
        seeds--;
      }
    }
  }

  // 3. 小麦多了存箱子
  const invAfter = api.getInventory() || {};
  if ((invAfter['wheat'] || 0) >= storeThreshold) {
    const res = await api.chest('store', 'wheat', 0);
    if (res?.ok) totalStored++;
  }

  api.setStatus(`累计收割${totalHarvested}株，存箱${totalStored}次，背包麦子${api.getInventory().wheat || 0}`);
  await api.sleep(5000);
}
