import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { transform } from 'esbuild';

// Exercise connectLocal through the offer exchange, with no real transports,
// keychain, crypto operations, or browser storage.
const source = await readFile(new URL('../src/connection/local-connector.ts', import.meta.url), 'utf8');
const { code } = await transform(source, { loader: 'ts', format: 'cjs' });
const greetingSource = await readFile(new URL('../src/connection/go2-greeting.ts', import.meta.url), 'utf8');
const greetingModule = {};
runInNewContext((await transform(greetingSource, { loader: 'ts', format: 'cjs' })).code, { module: greetingModule });
const sn = 'GO2TEST000000001';
const keys = { first: 'a1'.repeat(16), second: 'b2'.repeat(16), account: 'c3'.repeat(16),
  manual: 'd4'.repeat(16), session: 'e5'.repeat(16) };

async function check({ dogProfileId, expected, mode = 'STA-L', data2 = 3, old = false,
  cached = keys.account, failure, events, setup, offline, timeout, status }) {
  const calls = [], messages = [];
  const record = (...args) => messages.push(JSON.stringify(args));
  const logger = { info: record, debug: record, warn: record, error: record, log: record };
  const mocks = {
    cloudApi: { connectFamily: 'Go2' }, log: { webrtc: logger },
    LOCAL_PORT: 9991, LOCAL_OFFER_PORT: 8081,
    discoverLocalRobot: async ({ ip }) => ({ ip, sn, method: old ? 'old' : 'new' }),
    publicGreeting: greetingModule.exports.publicGreeting,
    isDesktopDog: id => id.startsWith('mac-'),
    desktopDogGreeting: async (id, ip) => {
      assert.equal(id, dogProfileId);
      assert.equal(ip, mode === 'AP' ? '192.168.12.1' : '192.0.2.1');
      calls.push('server');
      if (id === 'mac-mismatch') throw Error('The saved key didn’t match this Go2.');
      if (id === 'mac-offline') return null;
      return { publicKey: 'fixture', pathEnding: '12345' };
    },
    readDogKey: async id => { calls.push('read:' + id); return keys[id]; },
    getCachedAesKey: id => { assert.equal(id, sn); calls.push('cache'); return cached; },
    setCachedAesKey: (id, key) => {
      assert.equal(id, sn);
      assert.ok(key === keys.manual, 'Only manual entry may populate the serial cache');
      calls.push('save');
    },
    clearCachedAesKey: id => { assert.equal(id, sn); calls.push('clear'); },
    hexToBytes: key => Buffer.from(key, 'hex'),
    aesGcmDecrypt: async (_, bytes) => {
      calls.push('decrypt');
      if (bytes?.toString('hex') !== keys[expected]) throw new Error('fixture mismatch');
      return 'fixture payload';
    },
    loadPublicKey: key => {
      if (dogProfileId?.startsWith('mac-')) assert.equal(key, 'fixture');
      return {};
    }, generateAesKey: () => keys.session,
    aesEncrypt: async () => 'offer', rsaEncrypt: () => 'wrapped',
    aesDecrypt: async () => JSON.stringify({ sdp: 'answer' }),
    WebRTCConnection: class {
      async createOffer() { return 'offer'; }
      async setAnswer(sdp) { assert.equal(sdp, 'answer'); calls.push('connected'); }
      close() {}
    },
  };
  const requests = [];
  const fetch = async (path, opts) => {
    requests.push([path, opts.headers['X-Robot-Host']]);
    if (offline) throw new TypeError('Network unreachable');
    if (timeout) return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(Error('timeout'))));
    if (status) return { status, ok: false };
    if (path === '/robot-api/con_notify') {
      return { ok: !old, text: async () => btoa(JSON.stringify({ data1: 'fixture', data2 })) };
    }
    if (path === '/robot-api/') return { status: 200 };
    assert.match(path, /^\/robot-api\/con_ing_/);
    if (dogProfileId?.startsWith('mac-')) assert.equal(path, '/robot-api/con_ing_12345');
    return { ok: true, text: async () => 'reply' };
  };
  const module = {};
  runInNewContext(code, { module, require: () => mocks, console: logger, fetch, atob, AbortSignal, AbortController,
    setTimeout: (fn, ms) => setTimeout(fn, timeout ? 1 : ms), clearTimeout });
  const result = setup !== undefined
    ? module.exports.verifySetupHotspot('192.168.12.1', dogProfileId, new AbortController().signal)
    : module.exports.connectLocal(mode === 'AP' ? '192.168.12.1' : '192.0.2.1', mode, {}, record, {
    dogProfileId, promptKey: async (id, options) => {
      assert.equal(id, sn);
      calls.push(options.previousKeyFailed ? 'retry' : 'prompt');
      return keys.manual;
    },
  });
  if (failure) await assert.rejects(result, error => { record(error.message); return failure.test(error.message); });
  else if (setup !== undefined) assert.equal(await result, setup);
  else await result;
  if (setup !== undefined) assert.deepEqual(requests, [['/robot-api/con_notify', '192.168.12.1:9991']]);
  assert.deepEqual(calls, events);
  assert.ok(!Object.values(keys).some(key => messages.join('').includes(key)), 'A key reached logs or status');
}

await check({ setup: true, dogProfileId: 'first', expected: 'first', events: ['read:first', 'decrypt'] });
for (const issue of [{ offline: true }, { timeout: true }, { status: 429 }]) {
  await check({ setup: false, dogProfileId: 'first', ...issue, events: [] });
}
await check({ setup: false, dogProfileId: 'second', expected: 'first', failure: /didn’t match/, events: ['read:second', 'decrypt'] });
await check({ mode: 'AP', dogProfileId: 'first', status: 429, failure: /HTTP 429/, events: [] });
await check({ dogProfileId: 'second', expected: 'second', events: ['read:second', 'decrypt', 'connected'] });
await check({ dogProfileId: 'first', mode: 'AP', expected: 'first', events: ['read:first', 'decrypt', 'connected'] });
for (const mode of ['AP', 'STA-L']) {
  await check({ mode, dogProfileId: 'mac-first', events: ['server', 'connected'] });
  await check({ mode, dogProfileId: 'mac-mismatch', events: ['server'], failure: /didn’t match/ });
  await check({ mode, dogProfileId: 'mac-offline', events: ['server'], failure: /not responding/ });
}
// The account key would work. Refuse to silently switch identities or touch that cache.
await check({ dogProfileId: 'second', expected: 'account', failure: /didn’t match/, events: ['read:second', 'decrypt'] });
for (const legacy of [{ data2: 2 }, { data2: 1 }, { old: true, mode: 'AP' }]) {
  await check({ dogProfileId: 'first', ...legacy, failure: /does not request a saved key/, events: [] });
}
await check({ expected: 'account', events: ['cache', 'decrypt', 'connected'] });
await check({ expected: 'manual', cached: null, events: ['cache', 'prompt', 'save', 'decrypt', 'connected'] });
await check({ expected: 'manual', events: ['cache', 'decrypt', 'clear', 'retry', 'save', 'decrypt', 'connected'] });
console.log('PASS: selected dog on Wi-Fi and AP, mismatch and legacy refusal, key isolation, account and manual login.');
