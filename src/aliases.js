// 中文 -> Minecraft 英文方块/物品/生物别名映射

const BLOCK_ALIASES = {
  // 木头 / 原木
  木头: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log'],
  原木: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log'],
  树: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log'],
  wood: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log'],
  log: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log'],
  橡木: ['oak_log'],
  白桦木: ['birch_log'],
  云杉木: ['spruce_log'],
  樱花木: ['cherry_log'],

  // 石头与矿物
  石头: ['stone', 'cobblestone', 'deepslate'],
  圆石: ['stone', 'cobblestone'],
  深板岩: ['deepslate', 'cobbled_deepslate'],
  泥土: ['dirt', 'grass_block'],
  草方块: ['grass_block'],
  草丛: ['short_grass', 'tall_grass', 'fern', 'large_fern'],
  草: ['short_grass', 'tall_grass', 'fern', 'large_fern'],
  野草: ['short_grass', 'tall_grass', 'fern', 'large_fern'],
  grass: ['short_grass', 'tall_grass', 'fern', 'large_fern'],
  耕地: ['farmland'],
  沙子: ['sand', 'red_sand'],
  砂砾: ['gravel'],
  粘土: ['clay'],
  煤: ['coal_ore', 'deepslate_coal_ore'],
  煤矿: ['coal_ore', 'deepslate_coal_ore'],
  煤炭: ['coal_ore', 'deepslate_coal_ore'],
  coal: ['coal_ore', 'deepslate_coal_ore'],
  铁: ['iron_ore', 'deepslate_iron_ore'],
  铁矿: ['iron_ore', 'deepslate_iron_ore'],
  iron: ['iron_ore', 'deepslate_iron_ore'],
  铜: ['copper_ore', 'deepslate_copper_ore'],
  铜矿: ['copper_ore', 'deepslate_copper_ore'],
  金: ['gold_ore', 'deepslate_gold_ore'],
  金矿: ['gold_ore', 'deepslate_gold_ore'],
  钻石: ['diamond_ore', 'deepslate_diamond_ore'],
  钻石矿: ['diamond_ore', 'deepslate_diamond_ore'],
  红石: ['redstone_ore', 'deepslate_redstone_ore'],
  青金石: ['lapis_ore', 'deepslate_lapis_ore'],
  绿宝石: ['emerald_ore', 'deepslate_emerald_ore'],
  甘蔗: ['sugar_cane'],
  小麦: ['wheat'],
  南瓜: ['pumpkin'],
  西瓜: ['melon'],
  花: ['dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet', 'oxeye_daisy', 'cornflower', 'lily_of_the_valley'],
};

const ITEM_ALIASES = {
  木头: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log'],
  原木: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log'],
  木板: ['oak_planks', 'birch_planks', 'spruce_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks', 'mangrove_planks', 'cherry_planks', 'pale_oak_planks'],
  planks: ['oak_planks', 'birch_planks', 'spruce_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks', 'mangrove_planks', 'cherry_planks', 'pale_oak_planks'],
  木棍: ['stick'],
  工作台: ['crafting_table'],
  熔炉: ['furnace'],
  箱子: ['chest'],
  火把: ['torch'],
  石头: ['cobblestone', 'stone', 'cobbled_deepslate'],
  圆石: ['cobblestone'],
  泥土: ['dirt'],
  沙子: ['sand'],
  煤: ['coal', 'charcoal'],
  煤炭: ['coal', 'charcoal'],
  铁: ['raw_iron', 'iron_ingot'],
  铁矿: ['raw_iron', 'iron_ingot'],
  铁锭: ['iron_ingot'],
  粗铁: ['raw_iron'],
  粗铜: ['raw_copper'],
  粗金: ['raw_gold'],
  金: ['raw_gold', 'gold_ingot'],
  金锭: ['gold_ingot'],
  铜锭: ['copper_ingot'],
  玻璃: ['glass'],
  钻石: ['diamond'],
  鱼竿: ['fishing_rod'],
  钓鱼竿: ['fishing_rod'],
  木镐: ['wooden_pickaxe'],
  石镐: ['stone_pickaxe'],
  铁镐: ['iron_pickaxe'],
  木斧: ['wooden_axe'],
  石斧: ['stone_axe'],
  铁斧: ['iron_axe'],
  木剑: ['wooden_sword'],
  石剑: ['stone_sword'],
  铁剑: ['iron_sword'],
  木锹: ['wooden_shovel'],
  石锹: ['stone_shovel'],
  木锄: ['wooden_hoe'],
  石锄: ['stone_hoe'],
  铁锄: ['iron_hoe'],
  锄头: ['wooden_hoe', 'stone_hoe', 'iron_hoe', 'diamond_hoe'],
  小麦种子: ['wheat_seeds'],
  种子: ['wheat_seeds', 'beetroot_seeds', 'melon_seeds', 'pumpkin_seeds'],
  小麦: ['wheat'],
  盾牌: ['shield'],
  床: ['white_bed', 'red_bed', 'blue_bed', 'yellow_bed', 'green_bed', 'black_bed'],
  羊毛: ['white_wool', 'light_gray_wool', 'gray_wool', 'black_wool', 'brown_wool'],
  面包: ['bread'],
  苹果: ['apple'],
  牛肉: ['cooked_beef', 'beef'],
  生牛肉: ['beef'],
  猪肉: ['cooked_porkchop', 'porkchop'],
  生猪肉: ['porkchop'],
  羊肉: ['cooked_mutton', 'mutton'],
  生羊肉: ['mutton'],
  鸡肉: ['cooked_chicken', 'chicken'],
  生鸡肉: ['chicken'],
  土豆: ['potato', 'baked_potato'],
  生鱼: ['cod', 'salmon'],
  鳕鱼: ['cod', 'cooked_cod'],
  鲑鱼: ['salmon', 'cooked_salmon'],
  小鱼干: ['cooked_cod', 'cooked_salmon', 'cod', 'salmon'],
  食物: ['cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'bread', 'baked_potato', 'apple', 'golden_carrot', 'cooked_cod', 'cooked_salmon', 'sweet_berries', 'carrot', 'melon_slice'],
};

const MOB_ALIASES = {
  僵尸: ['zombie', 'husk', 'drowned', 'zombie_villager'],
  骷髅: ['skeleton', 'stray', 'bogged'],
  小白: ['skeleton', 'stray'],
  蜘蛛: ['spider', 'cave_spider'],
  苦力怕: ['creeper'],
  爬行者: ['creeper'],
  末影人: ['enderman'],
  女巫: ['witch'],
  史莱姆: ['slime'],
  幻翼: ['phantom'],
  掠夺者: ['pillager', 'vindicator'],
  猪: ['pig'],
  牛: ['cow'],
  羊: ['sheep'],
  鸡: ['chicken'],
  兔子: ['rabbit'],
  动物: ['cow', 'pig', 'sheep', 'chicken', 'rabbit'],
};

const HUNTABLE_ANIMALS = new Set(['cow', 'pig', 'sheep', 'chicken', 'rabbit']);

const LURE_ITEMS_BY_ANIMAL = {
  cow: ['wheat'],
  sheep: ['wheat'],
  pig: ['carrot', 'potato', 'beetroot'],
  chicken: ['wheat_seeds', 'beetroot_seeds', 'melon_seeds', 'pumpkin_seeds', 'torchflower_seeds'],
  rabbit: ['carrot', 'golden_carrot', 'dandelion'],
};

const HOSTILE_MOBS = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager',
  'skeleton', 'stray', 'bogged', 'wither_skeleton',
  'spider', 'cave_spider', 'creeper', 'witch',
  'slime', 'phantom', 'pillager', 'vindicator', 'evoker',
  'ravager', 'blaze', 'ghast', 'magma_cube', 'hoglin', 'piglin_brute', 'silverfish', 'endermite',
]);

function resolveNames(query, aliasMap, registryByName) {
  if (!query) return [];
  const q = String(query).trim().toLowerCase();
  if (!q) return [];
  if (aliasMap[query.trim()]) return aliasMap[query.trim()].filter((n) => !registryByName || registryByName[n]);
  if (aliasMap[q]) return aliasMap[q].filter((n) => !registryByName || registryByName[n]);

  if (registryByName) {
    if (registryByName[q]) return [q];
    // Fuzzy substring match on English names
    const matches = Object.keys(registryByName).filter((name) => name.includes(q));
    if (matches.length > 0) return matches.slice(0, 12);
  }
  return [q];
}

module.exports = {
  BLOCK_ALIASES,
  ITEM_ALIASES,
  MOB_ALIASES,
  HOSTILE_MOBS,
  HUNTABLE_ANIMALS,
  LURE_ITEMS_BY_ANIMAL,
  resolveNames,
};
