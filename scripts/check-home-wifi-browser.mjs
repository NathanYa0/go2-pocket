import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

// Only serve the component and its styles. No project env, proxies, or real radios.
const server = await createServer({ appType: 'custom', configFile: false, envDir: false, server: { host: '127.0.0.1', port: 0 } });
server.middlewares.use('/setup', (_req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><html data-theme="light"><body><div id="app" class="app-root connection-screen"></div></body></html>');
});
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ channel: existsSync(chromium.executablePath()) ? undefined : 'chrome' });
  const page = await browser.newPage({ viewport: { width: 414, height: 896 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin + '/setup');
  for (const path of ['ui/styles', 'mobile/mobile', 'mobile/phone-layout']) {
    await page.addStyleTag({ url: origin + '/src/' + path + '.css' });
  }
  const sn = 'GO2TEST000000001';
  await page.evaluate(async sn => {
    const state = window.state = {
      checked: [], released: [], writes: [], scans: [], exits: [], wifi: '192.168.12.5',
    };
    window.CapacitorCustomPlatform = { name: 'ios' };
    window.Capacitor = {
      PluginHeaders: [{ name: 'RobotDiscovery', methods: [{ name: 'wifiAddress', rtype: 'promise' }] }],
      nativePromise: async (name, method) => {
        if (name !== 'RobotDiscovery' || method !== 'wifiAddress') throw Error('Unexpected native request');
        return { ip: state.wifi };
      },
    };
    const { nativeBle } = await import('/src/mobile/native-ble.ts');
    const { HomeWifiSetup } = await import('/src/ui/components/home-wifi-setup.ts');
    localStorage.setItem('go2.dogAddress.maple', JSON.stringify({ ip: '192.0.2.50', sn }));
    nativeBle.scanDogs = async () => [{ name: 'Go2_Test', address: state.checked.length ? 'right' : 'wrong' }];
    nativeBle.identifyDog = async (address, id) => {
      state.checked.push([address, id]);
      return address === 'right' ? sn : 'GO2TEST000000002';
    };
    nativeBle.releaseDog = async address => { state.released.push(address); };
    nativeBle.joinDogWifi = async ({ password, ...options }) => {
      state.writes.push({ ...options, received: password === 'fixture-only' });
      await new Promise(resolve => { window.ack = resolve; });
    };
    window.fetch = async path => {
      const url = new URL(path, location.href);
      state.scans.push([url.pathname, url.searchParams.get('family'), url.searchParams.get('sn')]);
      return new Promise(resolve => {
        window.reply = ip => resolve(Response.json({ robots: [{ ip, sn }] }));
      });
    };
    window.render = () => {
      const setup = new HomeWifiSetup(document.querySelector('#app'), { id: 'maple', name: 'Maple' }, (mode, robot) => {
        state.exits.push({ mode, robot });
        setup.destroy();
      });
    };
    window.render();
  }, sn);

  const state = () => page.evaluate(() => window.state);
  const status = page.getByRole('status'), password = page.locator('[name=password]');
  const submit = page.locator('[type=submit]'), reveal = page.locator('[name=reveal]');
  const region = page.locator('form [name=country]');
  const advanced = page.locator('form summary', { hasText: 'Advanced' });
  async function checkRegion() {
    assert.ok(await advanced.isVisible());
    assert.ok(await region.isHidden());
    assert.equal(await region.inputValue(), 'CN');
    assert.equal(await region.locator('option:checked').textContent(), 'China');
  }
  async function overrideRegion() {
    await advanced.click();
    await region.selectOption('CA');
    await advanced.click();
    assert.ok(await region.isHidden());
    assert.equal(await region.inputValue(), 'CA');
  }
  const suspend = () => page.evaluate(() => window.dispatchEvent(new Event('go2-suspend')));
  const resume = () => page.evaluate(() => window.dispatchEvent(new Event('go2-resume')));
  const screenshot = async name => {
    assert.equal(await password.inputValue(), '');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: 'output/wifi-' + name + '.png' });
  };
  assert.match(await status.innerText(), /serial number does not match/);
  assert.ok(await password.isHidden());
  assert.deepEqual((await state()).released, ['wrong']);
  await page.locator('[data-scan]').click();
  await password.waitFor();
  await checkRegion();
  assert.match(await page.locator('[data-verified]').innerText(), /Maple/);
  assert.deepEqual((await state()).checked, [['wrong', 'maple'], ['right', 'maple']]);
  await page.locator('[name=ssid]').fill('Home Wi-Fi');
  await page.locator('h3:visible').click();
  await screenshot('form');
  await password.fill('short');
  await submit.click();
  assert.match(await status.innerText(), /8–63 bytes/);
  await password.fill('fixture-only');
  await reveal.check();
  assert.equal(await password.getAttribute('type'), 'text');
  assert.equal((await state()).writes.length, 0);
  await submit.click();
  assert.ok(await submit.isDisabled());
  assert.equal(await password.inputValue(), '');
  assert.equal(await password.getAttribute('type'), 'password');
  assert.ok(!await reveal.isChecked());
  assert.deepEqual((await state()).writes, [{ address: 'right', dogProfileId: 'maple', sn,
    ssid: 'Home Wi-Fi', country: 'CN', received: true }]);
  await page.evaluate(() => window.ack());
  await page.locator('[data-step="3"]').waitFor();
  assert.match(await status.innerText(), /Waiting for your iPhone/);
  assert.equal(await page.locator('[data-ssid]').innerText(), 'Home Wi-Fi');
  assert.deepEqual((await state()).released, ['wrong', 'right']);
  assert.deepEqual((await state()).scans, []);
  await screenshot('join');

  // Return on the LAN, suspend mid-scan and discard the delayed response.
  await suspend();
  await page.evaluate(() => { window.state.wifi = '192.0.2.5'; });
  await resume();
  await page.waitForFunction(() => window.state.scans.length === 1);
  await suspend();
  await page.evaluate(() => window.reply('192.0.2.20'));
  assert.deepEqual((await state()).exits, []);
  await resume();
  await page.waitForFunction(() => window.state.scans.length === 2);
  await page.evaluate(() => window.reply('192.0.2.21'));
  await page.locator('.home-wifi').waitFor({ state: 'detached' });
  assert.deepEqual((await state()).scans, [['/scan', 'Go2', sn], ['/scan', 'Go2', sn]]);
  assert.deepEqual((await state()).exits, [{ mode: 'STA-L', robot: { ip: '192.0.2.21', sn } }]);
  assert.equal((await state()).writes.length, 1);

  // Cancelling a new setup before submit must release the Bluetooth connection.
  await page.evaluate(() => window.render());
  await password.fill('fixture-only');
  const field = await password.elementHandle();
  await page.locator('[data-cancel]').click();
  assert.equal(await field.evaluate(input => input.value), '');
  await resume();
  const final = await state();
  assert.equal(final.exits.at(-1).mode, 'AP');
  assert.deepEqual(final.released, ['wrong', 'right', 'right']);
  assert.equal(final.writes.length, 1);
  assert.equal(final.scans.length, 2);

  // A collapsed override still applies to this request, but not a new form.
  await page.evaluate(() => window.render());
  await overrideRegion();
  await page.locator('[name=ssid]').fill('Fixture');
  await password.fill('fixture-only');
  await submit.click();
  assert.equal((await state()).writes.at(-1).country, 'CA');
  await page.locator('[data-cancel]').click();
  await page.evaluate(async () => {
    window.ack();
    const { BtPage } = await import('/src/ui/components/bt-page.ts');
    const { nativeBle } = await import('/src/mobile/native-ble.ts');
    nativeBle.robot = { connected: true, address: 'manual-fixture', protocol: 'nus' };
    window.fetch = async (path, options) => {
      if (path === '/ble-api/info') return Response.json({ protocol: 'nus' });
      if (path !== '/ble-api/wifi') throw Error('Unexpected BLE request');
      window.manualRegion = JSON.parse(options.body).country;
      return Response.json({ success: true });
    };
    new BtPage(document.querySelector('#app'), () => {});
  });
  await advanced.waitFor();
  await checkRegion();
  await overrideRegion();
  await page.locator('form input[type=text]').fill('Test network');
  await page.locator('form input[type=password]').fill('fixture-only');
  await page.getByRole('button', { name: 'Connect Go2 to Wi-Fi', exact: true }).click();
  assert.equal(await page.evaluate(() => window.manualRegion), 'CA');
  assert.deepEqual(errors, []);
  console.log('PASS: dog identity, Wi-Fi submission, password cleanup, resume, stale scan, cancel, default China and Advanced overrides on both forms. Mock devices only.');
} finally {
  await browser?.close();
  await server.close();
}
