// @description 贴身护卫主人后台任务：持续跟随主人并自动击退周围 10 格内敌对怪物
// @args {range?: number}
// @longRunning true

const guardRange = Math.max(5, Math.min(18, Number(args?.range) || 10));
api.status('贴身护卫主人中');

while (!api.cancelled()) {
  const me = api.self();
  if (!me?.pos) {
    await api.wait(1000);
    continue;
  }

  if (me.food <= 14) {
    await api.eat();
  }

  const hostiles = api.entities({ kind: 'hostile', radius: guardRange + 4, max: 4 });
  const ref = me.owner || me.pos;
  const threat = hostiles.find((h) => h.name !== 'creeper' && Math.hypot(h.x - ref.x, h.z - ref.z) <= guardRange);

  if (threat) {
    api.status(`击退 ${threat.name}`);
    await api.attack(threat, { timeoutMs: 8000 });
    api.status('贴身护卫主人中');
  } else if (me.owner && me.owner.dist > 4.5) {
    await api.goto('owner', { range: 3, timeoutMs: 6000 });
  } else {
    await api.wait(900);
  }
}

return { stopped: true };
