const test = require('node:test');
const assert = require('node:assert');
const { AgentBrain } = require('../src/agent');

const call = (id, name, args) => ({
  content: '',
  tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }],
});
const DISMISS = call('end', 'swarm', { action: 'dismiss', message: '完工' });

function makeController() {
  return {
    cancelled: false,
    cancelCurrentTask() { this.cancelled = true; },
    stopAll() { this.cancelCurrentTask(); return { ok: true }; },
    getStatus: () => ({ position: { x: 0, y: 64, z: 0 }, health: 20, food: 20, inventory: {} }),
  };
}

// Worker brain (never touches history.json) driven by scripted LLM replies
async function runWorker(replies, sandbox = {}) {
  const controller = makeController();
  const brain = new AgentBrain({ apiKey: 'test', botName: 'T', ownerName: 'O', sandbox, isWorker: true, autoWakeMs: 50 });
  const seen = [];
  brain.callOpenRouter = async (messages) => {
    seen.push(messages.at(-1));
    const next = replies[seen.length - 1];
    assert.ok(next, 'unexpected extra LLM call');
    return typeof next === 'function' ? next(brain, controller) : next;
  };
  const reports = [];
  await brain.runForked({ controller, forkedHistory: [], onComplete: (t) => reports.push(t) });
  return { brain, seen, reports };
}

test('script timeout is reported back to the model instead of ending the loop', async () => {
  const sandbox = {
    executeCode: async (controller) => {
      controller.cancelCurrentTask();
      return { status: 'timeout', ok: false };
    },
  };
  const { seen, reports } = await runWorker([call('1', 'run_code', { code: 'x' }), DISMISS], sandbox);
  assert.equal(seen.length, 2);
  assert.match(seen[1].content, /timeout/);
  assert.deepEqual(reports, ['完工']);
});

test('model can sleep after calling quick(stop)', async () => {
  const { seen, reports } = await runWorker([
    call('1', 'quick', { action: 'stop' }),
    call('2', 'sleep', { seconds: 1 }),
    DISMISS,
  ]);
  assert.equal(JSON.parse(seen[2].content).wokeBy, 'timer');
  assert.deepEqual(reports, ['完工']);
});

test('markStopped (!stop) still ends the loop, during an LLM call or a sleep', async () => {
  const midCall = await runWorker([(brain) => { brain.markStopped(); return DISMISS; }]);
  assert.equal(midCall.seen.length, 1);
  assert.equal(midCall.brain.busy, false);

  const midSleep = await runWorker([(brain) => {
    setTimeout(() => brain.markStopped(), 50);
    return call('1', 'sleep', { seconds: 30 });
  }]);
  assert.equal(midSleep.seen.length, 1);
  assert.deepEqual(midSleep.reports, []);
});
