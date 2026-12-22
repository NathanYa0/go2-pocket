import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

// The URL parser can give a custom scheme a "null" origin even if the web
// view gives the page an app origin. No actual HTTP or discovery packets.
const { outputFiles } = await build({
  entryPoints: ['src/mobile/platform.ts'], bundle: true, platform: 'node', format: 'cjs', write: false,
  external: ['@capacitor/core', '@capacitor/app', './native-device', './native-ble'],
});
const location = { href: 'capacitor://localhost/', protocol: 'capacitor:', host: 'localhost',
  origin: 'capacitor://localhost', search: '' };
const module = {}, calls = [], scans = [];
const window = { fetch: async () => new Response('web') };
const mocks = {
  Capacitor: { getPlatform: () => 'ios', isNativePlatform: () => true },
  App: { addListener() {} },
  robotNetwork: { scan: async options => { scans.push(options); return { robots: [] }; } },
  CapacitorHttp: { request: async options => {
    calls.push(options);
    return { status: 200, data: btoa('test reply'), headers: { 'content-type': 'text/plain' } };
  } },
};
runInNewContext(outputFiles[0].text, {
  require: () => mocks, window, location, module, document: { body: { dataset: {} } },
  URL, URLSearchParams, Headers, Request, Response, DOMException, TextEncoder, atob,
});
await module.exports.installPlatform();
const path = 'capacitor://localhost/robot-api/con_notify';
const options = { method: 'POST', headers: { 'X-Robot-Host': '192.168.12.1:9991' } };
assert.equal(await (await window.fetch(path, options)).text(), 'test reply');
assert.equal(calls[0].url, 'http://192.168.12.1:9991/con_notify');
assert.equal(calls[0].method, 'POST');
assert.equal(calls[0].data, undefined);
assert.equal(calls[0].headers['x-robot-host'], undefined);
await window.fetch('capacitor://localhost/scan?family=Go2&sn=GO2TEST000000001');
assert.equal(scans[0].sn, 'GO2TEST000000001');
for (const other of ['https://localhost', 'capacitor://external', 'other://localhost']) {
  assert.equal(await (await window.fetch(other + '/robot-api/con_notify', options)).text(), 'web');
}
await assert.rejects(window.fetch(path, { ...options, signal: AbortSignal.abort() }), { name: 'AbortError' });
assert.equal(calls.length, 1);
console.log('PASS: iOS hotspot request, local discovery, origin isolation and cancellation. Mock transport only.');
