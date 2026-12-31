// Worker thread: notices when a script freezes the main thread (a loop that never awaits), looks at where it is stuck,
// and terminates just that script. The bot stays logged in.
const { parentPort, workerData } = require('worker_threads');
const { Session } = require('inspector');
const fs = require('fs');

const { beat, frozenMs } = workerData;
const session = new Session();
session.connectToMainThread();
const urls = new Map(); // call frames only carry a script id
session.on('Debugger.scriptParsed', ({ params }) => urls.set(params.scriptId, decodeURI(params.url.replace('file://', ''))));
session.on('Debugger.paused', ({ params }) => {
  const frames = params.callFrames.map((f) => `    at ${f.functionName || '<anonymous>'} (${urls.get(f.location.scriptId)}:${f.location.lineNumber + 1}:${f.location.columnNumber + 1})`);
  parentPort.postMessage(frames.join('\n'));
  fs.writeFileSync('/run/maomao/frozen', frames.filter((f) => !/\/opt\/|node:/.test(f)).join('\n').replaceAll(`${process.env.HOME}/`, '')); // in case the process doesn't survive
  session.post('Runtime.terminateExecution');
  session.post('Debugger.resume');
  session.post('Debugger.disable');
});

let last = -1;
let since = Date.now();
setInterval(() => {
  const now = Atomics.load(beat, 0);
  if (now !== last) {
    last = now;
    since = Date.now();
  } else if (Date.now() - since > frozenMs) {
    since = Date.now();
    session.post('Debugger.enable');
    session.post('Debugger.pause');
  }
}, 250);
