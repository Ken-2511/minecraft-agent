// 规划好直接走过去，给别的技能用。opts 和 route 一样，返回和 goto 一样
const route = require('../route');
const goto = require('../goto');

module.exports = async (bot, target, opts) => goto(bot, await route(bot, target, opts));
