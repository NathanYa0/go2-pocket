import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

// Exercise real app navigation with no project env, robot transports or cloud access.
const server = await createServer({ appType: 'custom', configFile: false, envDir: false, server: { host: '127.0.0.1', port: 0 } });
server.middlewares.use('/test', (_req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><html data-theme="light"><body><div id="app"></div></body></html>');
});
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ channel: existsSync(chromium.executablePath()) ? undefined : 'chrome' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (route.request().url().startsWith(origin + '/')) return route.continue();
    errors.push('External request blocked');
    return route.abort();
  });
  await page.route(origin + '/src/connection/local-connector.ts*', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      export async function verifySetupHotspot(ip, dogProfileId, signal) {
        const s = window.fixture;
        s.checks.push([ip, dogProfileId]);
        if (!(signal instanceof AbortSignal)) throw Error('Missing cancellation signal');
        if (s.result === 'wrong') throw Error('The saved key didn’t match this Go2.');
        if (s.result === 'pending') return new Promise(resolve => {
          window.finishCheck = () => { s.aborted = signal.aborted; resolve(true); };
        });
        return s.result;
      }
      export async function connectLocal(ip, mode, callbacks, onStep, opts) {
        window.fixture.calls.push({ mode, ip, id: opts.dogProfileId, sn: opts.sn });
        window.confirmConnection = () => callbacks.onValidated();
        return { close() {}, send() {} };
      }`,
  }));

  const sn = 'GO2TEST000000002', ip = '192.0.2.25';
  const state = () => page.evaluate(() => window.fixture);
  async function open(result, wifi = '192.168.12.5') {
    await page.goto(origin + '/test');
    for (const path of ['ui/styles', 'mobile/mobile', 'mobile/phone-layout']) {
      await page.addStyleTag({ url: origin + '/src/' + path + '.css' });
    }
    await page.evaluate(async ({ result, wifi, sn, ip }) => {
      localStorage.clear();
      const s = window.fixture = {
        result, wifi, calls: [], checks: [], scans: 0, identities: [], writes: [], queries: [], searches: [], drives: 0,
      };
      window.CapacitorCustomPlatform = { name: 'ios' };
      window.Capacitor = {
        PluginHeaders: [
          { name: 'DogProfiles', methods: ['list', 'findWifi'].map(name => ({ name, rtype: 'promise' })) },
          { name: 'RobotDiscovery', methods: [{ name: 'wifiAddress', rtype: 'promise' }] },
        ],
        nativePromise: async (plugin, method, options) => {
          if (plugin === 'DogProfiles' && method === 'list') return { dogs: [
            { id: 'one', name: 'Maple', device: 'Go2_12345' }, { id: 'two', name: 'Luna', device: 'Go2_12346' },
          ] };
          if (plugin === 'DogProfiles' && method === 'findWifi') {
            const { id, phoneIp, requestId } = options;
            s.searches.push({ id, phoneIp, requestId, queries: s.queries.length });
            return new Promise(resolve => { window.replyWifi = () => resolve({ ip }); });
          }
          if (plugin === 'RobotDiscovery' && method === 'wifiAddress') return { ip: s.wifi };
          throw Error('Unexpected native call');
        },
      };
      const { loadDogProfiles } = await import('/src/mobile/dog-profiles.ts');
      await loadDogProfiles();
      const { nativeBle } = await import('/src/mobile/native-ble.ts');
      s.nearby = [{ name: 'Go2_12345', address: 'other' }, { name: 'Go2_12346', address: 'fixture' }];
      nativeBle.scanDogs = async () => { s.scans++; return s.nearby; };
      nativeBle.identifyDog = async (address, id) => { s.identities.push([address, id]); return sn; };
      nativeBle.joinDogWifi = async options => {
        s.writes.push([options.dogProfileId, options.sn]);
        s.wifi = '192.0.2.30';
      };
      nativeBle.releaseDog = async () => {};
      window.fetch = async path => {
        const url = new URL(path, location.href);
        if (url.origin !== location.origin || url.pathname !== '/scan') throw Error('Unexpected network request');
        s.queries.push([url.searchParams.get('family'), url.searchParams.get('sn')]);
        return Response.json({ robots: s.emptyUdp ? [] : [{ ip, sn }] });
      };
      const { App } = await import('/src/ui/app.ts');
      const app = new App(document.querySelector('#app'));
      app.enableVideoAndSubscribe = () => {};
      app.showControlUi = () => { s.drives++; };
    }, { result, wifi, sn, ip });
    await page.locator('[data-go=connection]').click();
    await page.locator('#dog-select').selectOption('two');
    assert.equal(await page.locator('#mode-select').inputValue(), 'AP');
  }

  const setup = page.locator('#setup-wifi-btn');
  const expectedCheck = [['192.168.12.1', 'two']];
  async function expectForm(checks) {
    await setup.click();
    await page.locator('[name=ssid]').waitFor();
    const s = await state();
    assert.deepEqual(s.checks, checks);
    assert.deepEqual(s.calls, [], 'Wi-Fi setup must not start an AP driving connection');
    assert.deepEqual(s.identities, [['fixture', 'two']]);
    assert.deepEqual(s.writes, []);
    assert.equal(await page.locator('.home-wifi h2').textContent(), 'Luna');
    assert.doesNotMatch(await page.locator('.home-wifi').innerText(), /Go2_1234/);
  }

  async function validateLan(writes) {
    await page.waitForFunction(() => window.fixture.calls.length > 0);
    const lan = await state();
    assert.deepEqual(lan.calls, [{ mode: 'STA-L', ip, id: 'two', sn }]);
    assert.deepEqual(lan.writes, writes);
    assert.deepEqual(lan.queries, [['Go2', sn]]);
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('go2.dogAddress.two')));
    assert.equal(await saved(), null);
    await page.evaluate(() => window.confirmConnection());
    await page.locator('.pocket-wifi-address').waitFor();
    assert.equal(await page.locator('.pocket-wifi-address strong').textContent(), ip);
    assert.deepEqual(await saved(), { ip, sn });
    assert.equal((await state()).drives, 0);
  }

  // An unreachable AP may still have working BLE. Save only after LAN validation.
  await open(false);
  await expectForm(expectedCheck);
  await page.locator('[name=ssid]').fill('Test network');
  await page.locator('[name=password]').fill('fixture-only');
  await page.locator('[type=submit]').click();
  await validateLan([['two', sn]]);
  assert.deepEqual((await state()).searches, []);

  await open(true);
  await expectForm(expectedCheck);
  await page.locator('[data-already]').click();
  await page.locator('[data-manual]').click();
  assert.equal(await page.locator('#mode-select').inputValue(), 'STA-L');
  assert.equal(await page.locator('#dog-select').inputValue(), 'two');
  assert.ok(await page.locator('#ip-input').isEditable());
  assert.equal(await page.locator('#ip-input').inputValue(), '');
  assert.deepEqual((await state()).calls, []);

  // Already on home Wi-Fi. Authenticate the BLE-selected dog on the LAN
  // after targeted UDP returns nothing, without sending a Wi-Fi change.
  await open('wrong', '192.0.2.30');
  await expectForm([]);
  await page.evaluate(() => { window.fixture.emptyUdp = true; });
  assert.equal(await page.locator('[name=ssid]').inputValue(), '');
  assert.equal(await page.locator('[name=password]').inputValue(), '');
  await page.locator('[data-already]').click();
  await page.waitForFunction(() => !!window.replyWifi);
  const already = await state();
  assert.deepEqual(already.writes, []);
  assert.deepEqual(already.calls, []);
  assert.deepEqual(already.queries, [['Go2', sn]]);
  assert.equal(already.searches.length, 1);
  const { requestId, ...search } = already.searches[0];
  assert.equal(typeof requestId, 'string');
  assert.ok(requestId.length > 0);
  assert.deepEqual(search, { id: 'two', phoneIp: '192.0.2.30', queries: 1 });
  assert.doesNotMatch(await page.locator('.home-wifi').innerText(), /confirmed the Wi-Fi change|change is unconfirmed/i);
  await page.evaluate(() => window.replyWifi());
  await validateLan([]);

  // Never send the selected profile to another dog or accept a partial match.
  await open(false);
  await page.evaluate(() => { window.fixture.nearby.pop(); });
  await setup.click();
  await page.locator('[data-scan]').waitFor();
  assert.match(await page.locator('.home-wifi [role=status]').innerText(), /Found Maple.*Luna/);
  assert.deepEqual((await state()).identities, []);
  assert.ok(await page.locator('[name=password]').isHidden());
  await page.evaluate(() => { window.fixture.nearby = [{ name: 'Go2_1234', address: 'unknown' }]; });
  await page.locator('[data-scan]').click();
  await page.locator('[data-scan]').waitFor();
  assert.deepEqual((await state()).identities, []);
  await page.evaluate(() => { window.fixture.nearby = ['a','b'].map(address => ({ name: 'Go2_12346', address })); });
  await page.locator('[data-scan]').click();
  await page.locator('[data-scan]').waitFor();
  assert.match(await page.locator('.home-wifi [role=status]').innerText(), /More than one/);
  assert.deepEqual((await state()).identities, []);
  assert.deepEqual((await state()).writes, []);

  await open('wrong');
  await setup.click();
  await page.locator('#connection-status.status-error').waitFor();
  assert.match(await page.locator('#connection-status').innerText(), /key didn’t match/);
  assert.deepEqual((await state()).checks, expectedCheck);
  assert.equal((await state()).scans, 0);
  assert.deepEqual((await state()).calls, []);
  assert.ok(await setup.isEnabled());

  await open('pending');
  await setup.click();
  await page.waitForFunction(() => !!window.finishCheck);
  await page.locator('#conn-back-btn').click();
  await page.evaluate(() => window.finishCheck());
  await page.locator('[data-go=connection]').waitFor();
  assert.equal((await state()).aborted, true);
  assert.equal((await state()).scans, 0);

  await open(true);
  await page.locator('#connect-btn').click();
  await page.waitForFunction(() => !!window.confirmConnection);
  await page.evaluate(() => window.confirmConnection());
  await page.waitForFunction(() => window.fixture.drives === 1);
  const drive = await state();
  assert.deepEqual(drive.calls, [{ mode: 'AP', ip: '192.168.12.1', id: 'two', sn: '' }]);
  assert.deepEqual(drive.checks, []);
  assert.equal(drive.scans, 0);
  assert.deepEqual(errors, []);
  console.log('PASS: hotspot verification, offline fallback, BLE identity, already joined without writes, native discovery, validated LAN address, mismatch, cancel and drive-only routes. Mock transports only.');
} finally {
  await browser?.close();
  await server.close();
}
