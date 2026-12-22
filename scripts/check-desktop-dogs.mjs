import assert from 'node:assert/strict';
import { createCipheriv, generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { ServerResponse } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const host = '127.0.0.1:5186', ip = '192.168.42.15';
const key = randomBytes(16), wrongKey = randomBytes(16);
const publicKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

function greeting() {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const text = '0123456789' + publicKey + '0B0C0D0E0F';
  const data1 = Buffer.concat([cipher.update(text), cipher.final(), nonce, cipher.getAuthTag()]).toString('base64');
  return { data2: 3, data1 };
}

function adapter(address, netmask = '255.255.255.0') {
  return [{ address, family: 'IPv4', internal: false, netmask }];
}

async function loadPlugin(t, interfaces) {
  const checks = fileURLToPath(new URL('../output/checks/', import.meta.url));
  await mkdir(checks, { recursive: true });
  const root = await mkdtemp(join(checks, 'desktop-dogs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, '.env'), [
    'DOG1_NAME=Maple', 'DOG1_DEVICE=Go2_12345', 'DOG1_AES_KEY=' + key.toString('hex'),
    'DOG2_NAME=Pepper', 'DOG2_AES_KEY=' + wrongKey.toString('hex'), 'UNRELATED=fixture-private',
  ].join('\n'));
  const outfile = join(root, 'plugin.mjs');
  await build({ entryPoints: [fileURLToPath(new URL('../server/desktop-dogs.ts', import.meta.url))],
    bundle: true, packages: 'external', platform: 'node', format: 'esm', outfile });

  const adapters = t.mock.method(os, 'networkInterfaces', () => interfaces);
  syncBuiltinESMExports();
  t.after(() => { adapters.mock.restore(); syncBuiltinESMExports(); });
  return { root, ...await import(pathToFileURL(outfile).href) };
}

// Run Vite's middleware in memory. There is no listening socket, LAN access or real .env.
test('desktop exposes only named profiles and the selected dog’s authenticated greeting', async t => {
  const requests = [];
  const valid = greeting();
  let answer = () => new Response(btoa(JSON.stringify(valid)));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = new Request(url, options);
    requests.push(request);
    return answer();
  });

  const { root, desktopDogsPlugin } = await loadPlugin(t, { en0: adapter('192.168.42.10') });
  let handler;
  await desktopDogsPlugin().configureServer({
    config: { root },
    middlewares: { use(path, fn) { assert.equal(path, '/go2-dogs'); handler = fn; } },
  });

  async function post(action, body = {}, headers = {}) {
    const raw = Buffer.from(JSON.stringify(body));
    const req = Object.assign(Readable.from([raw]), {
      method: 'POST', url: '/' + action,
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 5186 },
      headers: { host, origin: 'http://' + host, 'content-type': 'application/json',
        'content-length': String(raw.length), 'sec-fetch-site': 'same-origin', ...headers },
    });
    const res = new ServerResponse(req);
    let text;
    res.end = chunk => { text = String(chunk); };
    await handler(req, res);
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
    for (const secret of [key.toString('hex'), wrongKey.toString('hex'), 'fixture-private', valid.data1]) {
      assert.ok(!text.includes(secret), 'Sensitive fixture data reached a response');
    }
    return { status: res.statusCode, text };
  }

  const list = await post('list');
  assert.equal(list.status, 200);
  const { dogs } = JSON.parse(list.text);
  assert.equal(dogs.length, 2);
  const id = dogs.find(dog => dog.name === 'Maple').id;
  const other = dogs.find(dog => dog.name === 'Pepper').id;
  assert.ok(id && other && id !== other);
  assert.deepEqual(dogs.find(dog => dog.id === id), { id, name: 'Maple', device: 'Go2_12345' });
  assert.deepEqual(dogs.find(dog => dog.id === other), { id: other, name: 'Pepper' });
  const denied = async (...args) => assert.ok((await post(...args)).status >= 400, 'Expected rejection');
  for (const headers of [
    { origin: 'http://127.0.0.1:9000' }, { 'sec-fetch-site': 'cross-site' }, { 'content-type': 'text/plain' },
    { host: '127.0.0.1:9000', origin: 'http://127.0.0.1:9000' },
  ]) await denied('greeting', { id, ip }, headers);
  await denied('list', {}, { origin: 'https://example.invalid' });
  await denied('greeting', { id: 'unknown', ip });
  for (const target of ['192.168.43.15', '192.168.42.10', '192.168.42.255', '127.0.0.1']) {
    await denied('greeting', { id, ip: target });
  }
  assert.equal(requests.length, 0);

  const success = await post('greeting', { id, ip });
  assert.equal(success.status, 200);
  assert.deepEqual(JSON.parse(success.text), { publicKey, pathEnding: '12345' });
  await denied('greeting', { id: other, ip });
  for (const reply of [
    () => new Response('invalid'),
    () => new Response(btoa(JSON.stringify({ ...valid, data2: 2 }))),
    () => new Response(btoa(JSON.stringify({ ...valid, padding: 'x'.repeat(1024 * 1024) }))),
    () => Response.redirect('https://example.invalid/', 302),
  ]) {
    answer = reply;
    await denied('greeting', { id, ip });
  }
  assert.equal(requests.length, 6);
  for (const request of requests) {
    assert.equal(request.url, 'http://' + ip + ':9991/con_notify');
    assert.equal(request.method, 'POST');
    assert.equal(request.body, null);
    assert.notEqual(request.redirect, 'follow');
  }
});

test('Wi-Fi fallback checks only the selected subnet and returns a verified address', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('Unexpected network request'); });
  const interfaces = {
    en0: adapter('192.168.42.10', '255.255.255.248'),
    en1: adapter('10.0.0.1', '255.255.255.252'),
  };
  const { findWifiDog } = await loadPlugin(t, interfaces);
  const { signal } = new AbortController();
  const visited = [];
  const miss = async address => { visited.push(address); return false; };
  assert.equal(await findWifiDog('en0', signal, miss), '');
  assert.deepEqual(visited.sort(), [9, 11, 12, 13, 14].map(n => '192.168.42.' + n).sort());

  const match = '192.168.42.11';
  assert.equal(await findWifiDog('en0', signal, async address => address === match), match);
  visited.length = 0;
  assert.equal(await findWifiDog('en0', AbortSignal.abort(), miss), '');
  assert.equal(await findWifiDog('missing', signal, miss), '');
  interfaces.en0 = adapter('203.0.113.1', '255.255.255.252');
  assert.equal(await findWifiDog('en0', signal, miss), '');
  assert.deepEqual(visited, []);

  // The phone or Mac switched networks during the only probe on this /30.
  interfaces.en0 = adapter('192.168.42.9', '255.255.255.252');
  const result = await findWifiDog('en0', signal, async address => {
    visited.push(address);
    interfaces.en0 = adapter('192.168.43.9', '255.255.255.252');
    return true;
  });
  assert.deepEqual(visited, ['192.168.42.10']);
  assert.equal(result, '');
  assert.equal(fetch.mock.callCount(), 0);
});
