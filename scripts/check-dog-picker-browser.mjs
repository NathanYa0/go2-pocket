import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

// Emulate the native metadata bridge. The picker must never fetch a key.
const server = await createServer({ appType: 'custom', configFile: false, envDir: false, server: { host: '127.0.0.1', port: 0 } });
server.middlewares.use('/picker', (_req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><html data-theme="light"><body><div id="app" class="app-root connection-screen"><div class="connection-modal"></div></div></body></html>');
});
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ channel: existsSync(chromium.executablePath()) ? undefined : 'chrome' });
  const page = await browser.newPage({ viewport: { width: 414, height: 896 } });
  page.setDefaultTimeout(5000);
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin + '/picker');
  for (const path of ['ui/styles', 'mobile/mobile', 'mobile/phone-layout']) {
    await page.addStyleTag({ url: origin + '/src/' + path + '.css' });
  }
  await page.evaluate(async () => {
    window.CapacitorCustomPlatform = { name: 'ios' };
    window.dogs = [{ id: 'one', name: 'Maple' }, { id: 'two', name: 'Pepper <Go2>' }];
    window.reads = [];
    window.Capacitor = {
      PluginHeaders: [
        { name: 'RobotDiscovery', methods: [{ name: 'wifiAddress', rtype: 'promise' }] },
        { name: 'DogProfiles', methods: ['list', 'getKey', 'findWifi'].map(name => ({ name, rtype: 'promise' })) },
      ],
      nativePromise: async (_, method, options) => {
        if (method === 'wifiAddress') return { ip: '192.0.2.25' };
        if (method === 'findWifi') {
          window.lookup = [options.id, options.phoneIp];
          return { ip: '192.0.2.27' };
        }
        window.reads.push(method);
        return { dogs: window.dogs };
      },
    };
    const profiles = await import('/src/mobile/dog-profiles.ts');
    const { ConnectionPanel } = await import('/src/ui/connection-panel.ts');
    const { cloudApi } = await import('/src/api/unitree-cloud.ts');
    window.loggedIn = true;
    Object.defineProperty(cloudApi, 'isLoggedIn', { get: () => window.loggedIn });
    cloudApi.listDevices = async () => [{ sn: 'GO2TEST000000009', alias: 'Account dog', series: 'Go2' }];
    window.fetch = async () => Response.json({ robots: [
      { sn: 'GO2TEST000000001', ip: '192.0.2.11' }, { sn: 'GO2TEST000000002', ip: '192.0.2.12' },
    ] });
    window.connects = [];
    window.render = async () => {
      window.panel?.destroy();
      await profiles.loadDogProfiles();
      window.panel = new ConnectionPanel(document.querySelector('.connection-modal'),
        config => window.connects.push(config), () => {}, () => {});
    };
    window.validated = () => profiles.rememberDog('two', { ip: '192.0.2.12', sn: 'GO2TEST000000002' });
    localStorage.setItem('unitree_last_ip_go2', '192.0.2.99');
    await window.render();
  });

  const dog = page.locator('#dog-select'), ip = page.locator('#ip-input');
  const mode = page.locator('#mode-select'), connect = page.locator('#connect-btn');
  assert.deepEqual(await mode.locator('option').allTextContents(), ['Access Point (direct)', 'Local Network', 'Remote']);
  assert.equal(await mode.inputValue(), 'AP');
  assert.equal(await ip.inputValue(), '192.168.12.1');
  assert.ok(await ip.isHidden());
  assert.deepEqual(await dog.locator('option').allTextContents(), ['Choose a dog', 'Maple', 'Pepper <Go2>', 'Account or manual key']);
  assert.equal(await dog.inputValue(), 'choose');
  await connect.click();
  assert.equal(await page.evaluate(() => window.connects.length), 0);
  await dog.selectOption('two');
  assert.equal(await mode.inputValue(), 'AP');
  assert.ok(await page.locator('#dog-hint').isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (process.env.GO2_PICKER_SCREENSHOT) await page.screenshot({ path: process.env.GO2_PICKER_SCREENSHOT });
  await mode.selectOption('STA-L');
  assert.equal(await ip.inputValue(), '');
  await page.locator('#scan-btn').click();
  await page.locator('.scan-result-row').last().click();
  await connect.click();
  const current = () => page.evaluate(() => window.connects.at(-1));
  assert.deepEqual(await current(), { dogProfileId: 'two', serialNumber: 'GO2TEST000000002',
    ip: '192.0.2.12', mode: 'STA-L', token: '', email: '', password: '' });
  await page.evaluate(() => { window.validated(); return window.render(); });
  assert.equal(await dog.inputValue(), 'two');
  assert.equal(await mode.inputValue(), 'AP');
  await mode.selectOption('STA-L');
  assert.equal(await ip.inputValue(), '192.0.2.12');
  await dog.selectOption('one');
  assert.equal(await ip.inputValue(), '');
  await page.evaluate(() => { window.fetch = async () => Response.json({ robots: [] }); });
  await page.locator('#scan-btn').click();
  await page.waitForFunction(() => document.querySelector('#ip-input').value === '192.0.2.27');
  assert.deepEqual(await page.evaluate(() => window.lookup), ['one', '192.0.2.25']);
  assert.match(await page.locator('#connection-status').innerText(), /Verified Maple/);
  assert.equal(await page.evaluate(() => localStorage.getItem('go2.dogAddress.one')), null);
  await mode.selectOption('AP');
  const setup = page.locator('#setup-wifi-btn');
  await setup.click();
  assert.equal((await current()).setupHomeWifi, true);
  assert.equal((await current()).dogProfileId, 'one');
  assert.equal((await current()).mode, 'AP');
  await connect.click();
  assert.equal((await current()).setupHomeWifi, undefined);
  assert.equal((await current()).ip, '192.168.12.1');
  assert.equal((await current()).serialNumber, '');
  assert.equal((await current()).dogProfileId, 'one');
  await dog.selectOption('two');
  await mode.selectOption('STA-L');
  assert.ok(await setup.isHidden());
  assert.equal(await ip.inputValue(), '192.0.2.12');
  await mode.selectOption('STA-T');
  assert.ok(await dog.isHidden());
  await connect.click();
  assert.equal((await current()).serialNumber, 'GO2TEST000000009');
  assert.equal((await current()).dogProfileId, undefined);
  await mode.selectOption('STA-L');
  await dog.selectOption('');
  assert.equal(await ip.inputValue(), '192.0.2.99');
  await page.evaluate(() => { window.dogs = []; window.loggedIn = false; return window.render(); });
  assert.ok(await dog.isHidden());
  assert.equal(await mode.inputValue(), 'AP');
  assert.ok(await mode.locator('option[value="STA-T"]').isDisabled());
  await mode.selectOption('STA-L');
  await ip.fill('192.0.2.58');
  await mode.selectOption('AP');
  await mode.selectOption('STA-L');
  assert.equal(await ip.inputValue(), '192.0.2.58');
  assert.deepEqual(await page.evaluate(() => window.reads), ['list', 'list', 'list']);
  console.log('PASS: AP first and default, dog picker, LAN discovery, address isolation, hotspot, remote and manual modes. No credentials or hardware used.');
} finally {
  await browser?.close();
  await server.close();
}
