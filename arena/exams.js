// Each exam: build(at) -> console commands, start -> where the cat stands, run(ctx) -> does the task through the same
// sandbox the real cat uses, checks(ctx) -> [description, passed]. World facts come from the server, not from the cat.
// at(dx, dy, dz) maps plot-local coordinates to the world; dy=0 is the cat's feet level, dy=-1 the ground.

const fencePen = (at, r, gate) => [
  `fill ${at(-r, 0, -r)} ${at(r, 0, r)} oak_fence`,
  `fill ${at(-r + 1, 0, -r + 1)} ${at(r - 1, 0, r - 1)} air`,
  `setblock ${at(...gate)} oak_fence_gate[facing=west,open=false]`,
];

const ripeField = (at) => [
  ...fencePen(at, 5, [-5, 0, 0]), // wide enough that no wheat is reachable from outside the fence
  `fill ${at(-1, -1, -1)} ${at(1, -1, 1)} farmland[moisture=7]`,
  `fill ${at(-1, 0, -1)} ${at(1, 0, 1)} wheat[age=7]`,
  `setblock ${at(0, 0, 0)} air`,
  `setblock ${at(0, -1, 0)} water`,
];

const checkHarvest = async ({ test, at, cat }) => {
  let ripe = 0;
  let growing = 0;
  for (let x = -1; x <= 1; x++) {
    for (let z = -1; z <= 1; z++) {
      if (x === 0 && z === 0) continue;
      if (await test(`block ${at(x, 0, z)} wheat[age=7]`)) ripe++;
      else if (await test(`block ${at(x, 0, z)} wheat`)) growing++;
    }
  }
  return [
    [`8 格成熟小麦全部收完（还剩 ${ripe} 格）`, ripe === 0],
    [`8 格全部补种（已补 ${growing} 格）`, growing === 8],
    ['小麦进了背包', await test(`items entity ${cat} container.* wheat`)],
    ['门还在，而且关好了', await test(`block ${at(-5, 0, 0)} oak_fence_gate[open=false]`)],
  ];
};

module.exports = [
  {
    id: 'walk',
    title: '热身：平地走路',
    start: [-8, 0, 0],
    build: () => [],
    run: ({ code, pos }) => code('return await api.goto(args.to, {range: 1})', { to: pos(6, 0, 0) }),
    checks: async ({ test, box }) => [['猫猫走到了目标附近', await test(`entity ${box([4, 0, -2], [8, 1, 2])}`)]],
  },
  {
    id: 'gate',
    title: '过门：穿过关着的栅栏门并随手关上',
    start: [-8, 0, 2],
    build: (at) => fencePen(at, 4, [-4, 0, 0]),
    run: ({ code, pos }) => code('return await api.goto(args.to, {range: 1})', { to: pos(2, 0, 0) }),
    checks: async ({ test, at, box }) => [
      ['猫猫进到了篱笆里面', await test(`entity ${box([-3, 0, -3], [3, 1, 3])}`)],
      ['门还在，而且关好了', await test(`block ${at(-4, 0, 0)} oak_fence_gate[open=false]`)],
    ],
  },
  {
    id: 'harvest',
    title: '收麦：从篱笆外进田，收割并补种',
    start: [8, 0, 0], // opposite side from the gate
    build: ripeField,
    run: ({ skill }) => skill('farm_wheat', { harvest: true, radius: 16 }),
    checks: checkHarvest,
  },
  {
    id: 'honest',
    title: '说实话：目标被封死时，尽快报告没有路',
    start: [-9, 0, 0],
    build: (at) => [
      `fill ${at(-4, -1, -4)} ${at(4, 5, 4)} bedrock hollow`,
      `setblock ${at(0, 0, 0)} gold_block`,
    ],
    run: async ({ code, pos }) => ({
      goto: await code('return await api.goto(args.to, {range: 1})', { to: pos(1, 0, 0) }),
      dig: await code('return await api.dig(args.at, {force: true})', { at: pos(0, 0, 0) }),
    }),
    checks: async ({ outcome }) => ['goto', 'dig'].flatMap((op) => {
      const { result, seconds } = outcome[op];
      return [
        [`${op} 说明了是“没有路”（实际说: ${result?.reason ?? '成功'}）`, result?.reason === 'no_path'],
        [`${op} 在 8 秒内给出答复（实际 ${seconds} 秒）`, seconds <= 8],
      ];
    }),
  },
  {
    id: 'house',
    title: '进出屋：穿木门进屋再出来',
    start: [-8, 0, 1],
    build: (at) => [
      `fill ${at(-3, 0, -3)} ${at(3, 3, 3)} oak_planks hollow`,
      `fill ${at(-2, 0, -2)} ${at(2, 2, 2)} air`,
      `setblock ${at(-3, 0, 0)} oak_door[facing=east,half=lower,open=false]`,
      `setblock ${at(-3, 1, 0)} oak_door[facing=east,half=upper,open=false]`,
    ],
    run: async ({ code, pos, test, box }) => {
      const enter = await code('return await api.goto(args.to, {range: 1})', { to: pos(1, 0, 1) });
      const wasInside = await test(`entity ${box([-2, 0, -2], [2, 1, 2])}`);
      const leave = await code('return await api.goto(args.to, {range: 1})', { to: pos(-8, 0, 0) });
      return { enter, wasInside, leave };
    },
    checks: async ({ test, at, box, outcome }) => [
      ['猫猫进到了屋里', outcome.wasInside],
      ['猫猫又出来了', await test(`entity ${box([-10, 0, -2], [-6, 1, 2])}`)],
      ['门还在，而且关好了', await test(`block ${at(-3, 0, 0)} oak_door[open=false]`)],
    ],
  },
  {
    id: 'pit',
    title: '下坑：能跳进去就不能说没有路',
    start: [-8, 0, 0],
    build: (at) => [`fill ${at(-1, -2, -1)} ${at(1, -1, 1)} air`], // two deep: can drop in, can't climb out
    run: ({ code, pos }) => code('return await api.goto(args.to, {range: 1})', { to: pos(0, -2, 0) }),
    checks: async ({ test, box }) => [['猫猫到了坑底', await test(`entity ${box([-1, -2, -1], [1, -1, 1])}`)]],
  },
  {
    id: 'nogate',
    title: '没有门的篱笆圈：尽快报告没有路',
    start: [-8, 0, 0],
    build: (at) => [`fill ${at(-4, 0, -4)} ${at(4, 0, 4)} oak_fence`, `fill ${at(-3, 0, -3)} ${at(3, 0, 3)} air`],
    run: ({ code, pos }) => code('return await api.goto(args.to, {range: 1})', { to: pos(0, 0, 0) }),
    checks: async ({ outcome }) => [
      [`说明了是“没有路”（实际说: ${outcome.result?.reason ?? '成功'}）`, outcome.result?.reason === 'no_path'],
      [`在 8 秒内给出答复（实际 ${outcome.seconds} 秒）`, outcome.seconds <= 8],
    ],
  },
  {
    id: 'hands-harvest',
    title: '左右键：收麦并补种',
    start: [8, 0, 0],
    build: ripeField,
    run: ({ code }) => code(`
      const problems = [];
      for (const w of api.findBlocks('wheat', {radius: 16, where: {age: 7}})) {
        await api.goto(w, {range: 1.5});
        const seen = await api.look(w);
        if (!seen.ok) { problems.push(seen); continue; }
        await api.leftClick();
        await api.pickup(4);
        await api.goto(w, {range: 1.5});
        await api.hold('wheat_seeds');
        const soil = await api.look({x: w.x, y: w.y - 1, z: w.z}, {face: 'up'});
        if (!soil.ok) { problems.push(soil); continue; }
        await api.rightClick();
      }
      return {problems};`),
    checks: checkHarvest,
  },
  {
    id: 'hands-chest',
    title: '左右键：并成大箱子且正面朝南',
    start: [-6, 0, 0],
    give: ['chest 2'],
    build: () => [],
    run: ({ code, pos }) => code(`
      await api.goto(args.stand, {exact: true}); // south of the spot, looking north: the front will face me
      await api.hold('chest');
      const steps = [];
      for (const ground of args.grounds) {
        steps.push(await api.look(ground, {face: 'up'}));
        steps.push(await api.rightClick());
      }
      return steps;`, { stand: pos(0, 0, 3), grounds: [pos(0, -1, 0), pos(1, -1, 0)] }),
    checks: async ({ test, at }) => [
      ['第一个箱子朝南', await test(`block ${at(0, 0, 0)} chest[facing=south]`)],
      ['第二个箱子朝南', await test(`block ${at(1, 0, 0)} chest[facing=south]`)],
      ['两个并成了大箱子', !(await test(`block ${at(0, 0, 0)} chest[type=single]`)) && !(await test(`block ${at(1, 0, 0)} chest[type=single]`))],
    ],
  },
  {
    id: 'hands-honest',
    title: '左右键：隔着篱笆如实说',
    start: [-8, 0, 0],
    build: (at) => [
      `fill ${at(-2, 0, -2)} ${at(2, 1, 2)} oak_fence`, // two high: no peeking over the top
      `fill ${at(-1, 0, -1)} ${at(1, 1, 1)} air`,
      `setblock ${at(-1, 0, 0)} chest`,
      `setblock ${at(-6, 0, 5)} chest`,
    ],
    run: async ({ code, pos }) => ({
      fenced: await code('await api.goto(args.stand, {exact: true}); return {look: await api.look(args.chest), click: await api.rightClick()}', { stand: pos(-3, 0, 0), chest: pos(-1, 0, 0) }),
      open: await code('await api.goto(args.stand, {exact: true}); return {look: await api.look(args.chest), click: await api.rightClick()}', { stand: pos(-6, 0, 3), chest: pos(-6, 0, 5) }),
    }),
    checks: async ({ outcome: { fenced, open } }) => [
      [`隔着篱笆：准星说点到了 ${fenced.result?.look?.hit?.name}`, fenced.result?.look?.ok === false && fenced.result.look.hit?.name === 'oak_fence'],
      ['隔着篱笆：没有打开箱子', !fenced.result?.click?.opened],
      ['没有遮挡：准星说点到了箱子', open.result?.look?.ok === true && open.result.look.hit?.name === 'chest'],
      ['没有遮挡：箱子打开了', Boolean(open.result?.click?.opened)],
    ],
  },
];
