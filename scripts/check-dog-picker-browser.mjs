import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

// Emulate the native metadata bridge. The picker must never fetch a key.
const server = await createServer({ appType: 'custom', configFile: false, envDir: false,
  define: { 'import.meta.env.VITE_GO2_IP': JSON.stringify('192.168.10.21') },
  server: { host: '127.0.0.1', port: 0 } });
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

  // A desktop with no iPhone profiles can check the address shown by the
  // iPhone without requiring a UDP reply, asking for a key or starting SDP.
  await page.goto(origin + '/picker');
  await page.evaluate(async () => {
    localStorage.clear();
    const { ConnectionPanel } = await import('/src/ui/connection-panel.ts');
    window.calls = [];
    window.fetch = async (url, opts) => {
      window.calls.push([url, opts.headers?.['X-Robot-Host']]);
      if (url.startsWith('/scan?')) return Response.json({ robots: [] });
      if (url !== '/robot-api/con_notify' || opts.method !== 'POST') throw Error('Unexpected request');
      if (window.hold) await new Promise(ok => { window.release = ok; });
      return new Response(window.invalid ? 'not a greeting' : btoa(JSON.stringify({ data1: 'fixture', data2: 3 })));
    };
    window.connects = [];
    new ConnectionPanel(document.querySelector('.connection-modal'), c => window.connects.push(c), () => {}, () => {});
  });
  await mode.selectOption('STA-L');
  assert.equal(await ip.inputValue(), '192.168.10.21');
  const find = page.locator('#scan-btn'), status = page.locator('#connection-status');
  await find.click();
  await page.locator('#scan-btn:enabled').waitFor();
  assert.match(await status.innerText(), /responded at 192\.168\.10\.21/);
  assert.deepEqual(await page.evaluate(() => window.calls), [['/robot-api/con_notify', '192.168.10.21:9991']]);
  assert.deepEqual(await page.evaluate(() => window.connects), []);
  assert.equal(await page.evaluate(() => localStorage.getItem('unitree_last_ip_go2')), null);
  await page.evaluate(() => { window.hold = true; });
  await find.click();
  await page.waitForFunction(() => !!window.release);
  await ip.fill('192.168.10.22');
  await page.evaluate(() => { window.release(); window.invalid = true; window.hold = false; });
  assert.equal(await status.innerText(), '');
  assert.equal(await ip.inputValue(), '192.168.10.22');
  await find.click();
  await page.locator('#scan-btn:enabled').waitFor();
  assert.match(await status.innerText(), /No Go2 reply/);
  assert.ok(await page.evaluate(() => window.calls.at(-1)[0].startsWith('/scan?')));
  await ip.fill('');
  await page.evaluate(() => { window.calls = []; });
  await find.click();
  await page.locator('#scan-btn:enabled').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.map(([url]) => url.split('?')[0])), ['/scan']);
  await ip.fill('192.168.10.23');
  await connect.click();
  assert.equal((await current()).ip, '192.168.10.23');
  await checkWebPreview(browser, origin);
  console.log('PASS: AP first and default, dog picker, LAN discovery, address isolation, hotspot, remote, manual and preview-to-live modes. No credentials or hardware used.');
} finally {
  await browser?.close();
  await server.close();
}

// Start with fresh storage and the real desktop iPhone frame. Only serve local
// assets and mock endpoints, with no dev proxy or project environment.
async function checkWebPreview(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10000);
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const dog = { id: 'mac-one', name: 'Test dog', device: 'Go2_12345' };
  const ip = '192.168.10.52';
  const calls = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => { errors.push('Unexpected dialog'); return dialog.dismiss(); });
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) {
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: index });
      if (url.pathname === '/go2-dogs/list') {
        calls.push([req.method(), url.pathname + url.search]);
        return route.fulfill({ json: { dogs: [dog] } });
      }
      if (url.pathname === '/go2-dogs/greeting') {
        calls.push([req.method(), url.pathname + url.search, req.postDataJSON()]);
        if (req.postDataJSON().ip !== ip) return route.fulfill({ status: 409, json: {} });
        return route.fulfill({ json: { publicKey: 'fixture', pathEnding: '12345' } });
      }
      if (url.pathname === '/scan') {
        calls.push([req.method(), url.pathname]);
        return route.fulfill({ json: { robots: [] } });
      }
      if (url.pathname === '/go2-dogs/find') {
        calls.push([req.method(), url.pathname, req.postDataJSON()]);
        return route.fulfill({ json: { ip } });
      }
      if (req.method() === 'GET' && !/^\/(?:go2-dogs|robot-api|unitree-api|ble-api|scan)\b/.test(url.pathname)) {
        return route.continue();
      }
    }
    errors.push('Unexpected network request blocked');
    return route.abort();
  });

  await page.goto(origin + '/?preview=1');
  const phone = page.frameLocator('iframe[name="go2-iphone-preview"]');
  const live = phone.locator('[data-go="connection"]');
  assert.match(await live.innerText(), /Connect Go2/i);
  await phone.locator('[data-go="control"]').click();
  await phone.locator('body[data-screen="control"] .back-btn').click();
  assert.equal(page.url(), origin + '/?preview=1');
  assert.deepEqual(errors, []);
  assert.deepEqual(calls, [], 'Demo controls must not load live profiles or contact a dog');

  await live.click();
  await page.waitForURL(origin + '/?connect=1');
  const mode = phone.locator('#mode-select');
  assert.equal(await mode.inputValue(), 'AP');
  assert.equal(await mode.locator('option').first().getAttribute('value'), 'AP');
  assert.ok(await phone.locator('#setup-wifi-btn').isHidden());
  assert.ok(await phone.locator('.pocket-preview-banner').isHidden());
  assert.deepEqual(calls, [['POST', '/go2-dogs/list']]);
  await mode.selectOption('STA-L');
  await phone.locator('#dog-select').selectOption({ label: dog.name });
  assert.equal(await phone.locator('#ip-input').inputValue(), '192.168.10.21');
  await phone.locator('#ip-input').fill(ip);
  assert.equal(calls.length, 1, 'Editing an address must not contact the dog');
  await phone.getByRole('button', { name: 'Find Go2' }).click();
  await phone.locator('#scan-btn:enabled').waitFor();
  assert.deepEqual(calls, [['POST', '/go2-dogs/list'], ['POST', '/go2-dogs/greeting', { id: dog.id, ip }]]);
  const status = phone.locator('#connection-status.status-success');
  assert.ok((await status.innerText()).includes('Verified ' + dog.name + ' at ' + ip));
  await phone.locator('#ip-input').fill('192.168.10.53');
  await phone.locator('#scan-btn').click();
  assert.match(await phone.locator('#connection-status.status-error').innerText(), /didn’t match/);
  assert.equal(calls.length, 3, 'Do not try another profile or start an offer on mismatch');
  await phone.locator('#ip-input').fill('');
  await phone.locator('#scan-btn').click();
  await phone.locator('#scan-btn:enabled').waitFor();
  assert.deepEqual(calls.slice(3), [['GET', '/scan'], ['POST', '/go2-dogs/find', { id: dog.id }]]);
  assert.equal(await phone.locator('#ip-input').inputValue(), ip);
  assert.ok((await status.innerText()).includes('Verified ' + dog.name + ' at ' + ip));
  assert.equal(await phone.locator('input[placeholder="32 hex chars"]').count(), 0);
  assert.deepEqual(errors, []);
}
