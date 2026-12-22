import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/connection/wifi-handoff.ts'], platform: 'node', format: 'cjs', bundle: true, write: false,
  external: ['../mobile/native-device', './network-scan'],
});
const sn = 'GO2TEST000000001';
const dog = { ip: '192.0.2.20', sn };
const phone = '192.0.2.5', hotspot = '192.168.12.5';

function fixture({ wifi = [phone], responses = [[dog]], manual = false, target = sn, pending, findService, error } = {}) {
  const controller = new AbortController();
  const calls = [], statuses = [], deadlines = [];
  let reads = 0, scans = 0;
  const mocks = {
    robotNetwork: {
      wifiAddress: async () => {
        if (pending === 'wifi') return new Promise(() => {});
        return { ip: wifi[Math.min(reads++, wifi.length - 1)] };
      },
    },
    scanForRobots: async (...args) => {
      calls.push(args);
      if (error) throw error;
      if (pending === 'scan') return new Promise(() => {});
      return responses[Math.min(scans++, responses.length - 1)];
    },
  };
  // Use a virtual clock for retry intervals and shorten native-call deadlines
  // so a stalled bridge can be tested without waiting 45 seconds.
  let now = 0;
  const module = {};
  runInNewContext(outputFiles[0].text, {
    module, require: () => mocks, DOMException, AbortController, Date: { now: () => now }, clearTimeout,
    setTimeout(fn, ms) {
      if (ms === 1000) return setTimeout(() => { now += ms; fn(); }, 0);
      deadlines.push(ms);
      return setTimeout(fn, 100);
    },
  });
  const result = module.exports.findDogOnWifi(target, controller.signal, message => statuses.push(message), { manual, findService });
  return { controller, calls, statuses, deadlines, result };
}

const waiting = fixture({ wifi: ['', '169.254.1.9', hotspot, phone], responses: [[], [dog, dog]] });
assert.deepEqual({ ...await waiting.result }, dog);
assert.deepEqual(waiting.calls, [['Go2', undefined, sn, true], ['Go2', undefined, sn, true]]);
assert.match(waiting.statuses[0], /Waiting/);
assert.equal(waiting.deadlines[0], 45_000);
assert.equal(waiting.deadlines.at(-1), 41_000);

const moved = fixture({
  wifi: [phone, '198.51.100.2'], responses: [[dog], [{ sn, ip: '198.51.100.3' }]],
});
assert.equal((await moved.result).ip, '198.51.100.3', 'ignore the reply on the old network');
assert.equal(moved.calls.length, 2);
const invalid = fixture({ target: 'Go2_1234' });
await assert.rejects(invalid.result, /serial/);
assert.equal(invalid.calls.length, 0);
const rejected = fixture({ manual: true, responses: [[
  { ...dog, sn: 'GO2TEST000000002' }, { ...dog, sn: sn.slice(0, -1) },
  ...[phone, '192.168.12.1', '192.168.012.1', '127.0.0.1', '169.254.2.3', '999.0.0.1'].map(ip => ({ sn, ip })),
]] });
await assert.rejects(rejected.result, /not found/);
assert.equal(rejected.calls.length, 2);
const sameSubnet = fixture({ manual: true, wifi: [hotspot], responses: [[{ sn, ip: '192.168.12.9' }]] });
assert.equal((await sameSubnet.result).ip, '192.168.12.9');
for (const conflicting of [{ ...dog, ip: '192.0.2.21' }, { ...dog, sn: 'GO2TEST000000002' }]) {
  await assert.rejects(fixture({ responses: [[dog, conflicting]] }).result, /Conflicting/);
}
const bounded = fixture({ responses: [[]] });
await assert.rejects(bounded.result, /not found/);
assert.equal(bounded.calls.length, 9);
assert.deepEqual({ ...await fixture({ responses: [[]], findService: async ip => {
  assert.equal(ip, phone); return dog.ip;
} }).result }, dog);
let lookups = 0;
const lost = fixture({ manual: true, responses: [[]], findService: async () => { lookups++; return ''; } });
await assert.rejects(lost.result, /iPhone 192\.0\.2\.5/);
assert.equal(lookups, 1);
const crossed = fixture({ wifi: [phone,phone,'192.0.2.6'], manual: true, responses: [[]],
  findService: async ip => ip === phone ? dog.ip : '' });
await assert.rejects(crossed.result, /not found/);
const denied = fixture({ error: new Error('Allow Local Network access'), findService: async () => dog.ip });
await assert.rejects(denied.result, /Allow Local Network/);
let serviceSignal;
const interrupted = fixture({ responses: [[]], findService: (_,signal) => {
  serviceSignal = signal; return new Promise(() => {});
} });
await new Promise(resolve => setImmediate(resolve));
interrupted.controller.abort();
await assert.rejects(interrupted.result, { name: 'AbortError' });
assert.ok(serviceSignal.aborted);
const stalled = fixture({ pending: 'wifi' });
await assert.rejects(stalled.result, /Join the same Wi-Fi/);
assert.equal(stalled.calls.length, 0);
const cancelled = fixture({ pending: 'scan' });
await new Promise(resolve => setImmediate(resolve));
cancelled.controller.abort();
await assert.rejects(cancelled.result, { name: 'AbortError' });
assert.equal(cancelled.calls.length, 1);
console.log('PASS: Wi-Fi return, serial targeting, retries, conflicts, network changes, manual LAN, cancellation and timeout. No network used.');
