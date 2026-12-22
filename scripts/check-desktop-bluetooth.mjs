import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const original = process.cwd(), dir = await mkdtemp(join(tmpdir(), 'go2-bt-test-'));
try {
  await build({ entryPoints: [resolve('server/desktop-bluetooth.ts')], outfile: join(dir, 'test.mjs'),
    bundle: true, platform: 'node', format: 'esm' });
  process.chdir(dir);
  const { desktopBluetooth } = await import(pathToFileURL(join(dir, 'test.mjs')).href);
  const dog = { id: 'one', device: 'Go2_test', key: 'a'.repeat(32) }, address = 'test-address', sn = '1234567890ABCDEF';
  let connected = false, armed = true, writes = 0, disconnected = 0, changedIdentity = false;
  const call = async (path, body) => {
    if (path === '/status') return { connected, address };
    if (path.startsWith('/scan')) return { robots: [{ name: dog.device, address }] };
    if (path.startsWith('/connect?')) { connected = true; return {}; }
    if (path.startsWith('/v3/aes-key?')) return { armed };
    if (path === '/info') return { address, sn_gcm: changedIdentity ? 'OTHERDOG00000000' : sn };
    if (path === '/disconnect') { connected = false; disconnected++; return {}; }
    if (path === '/wifi') { writes++; assert.equal(body.ap_mode, false); return { success: true }; }
    throw Error('Unexpected route');
  };
  const api = desktopBluetooth(call), active = () => false;
  const details = { address, sn, ssid: 'test-wifi', password: 'test-pass', country: 'US' };
  assert.equal((await api('/bt-join', details, dog, active)).status, 400);
  assert.equal(writes, 0);
  assert.equal((await api('/bt-identify', { address: 'wrong' }, dog, active)).status, 400);
  armed = false;
  assert.equal((await api('/bt-identify', { address }, dog, active)).status, 400);
  assert(disconnected > 0);
  armed = true;
  const identified = await api('/bt-identify', { address }, dog, active);
  assert.deepEqual(identified, { status: 200, body: { sn } });
  assert(!JSON.stringify(identified).includes(dog.key));
  changedIdentity = true;
  assert.equal((await api('/bt-join', details, dog, active)).status, 400);
  assert.equal(writes, 0);
  changedIdentity = false;
  assert.equal((await api('/bt-join', details, dog, () => true)).status, 400);
  assert.equal(writes, 0);
  assert.equal((await api('/bt-join', details, dog, active)).status, 200);
  assert.equal(writes, 1);
  assert.equal(connected, false);
  console.log('PASS: verified-device-only Wi-Fi changes, mismatched identity, cancellation, cleanup, and no key in browser responses. Mock bridge only.');
} finally { process.chdir(original); await rm(dir, { recursive: true, force: true }); }
