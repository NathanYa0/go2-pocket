import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', port: 0, open: false } });
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const dog = { id: 'mock-dog', name: 'Test Dog', device: 'Go2_test' };
  const sn = '1234567890ABCDEF';
  let joined = false, joins = 0, scans = 0;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const reply = value => route.fulfill({ json: value });
    if (url.pathname === '/go2-dogs/list') return reply({ dogs: [dog] });
    if (url.pathname === '/scan') { scans++; return reply({ robots: [] }); }
    if (url.pathname === '/go2-dogs/find') return reply({ ip: joined ? '192.168.4.46' : '' });
    if (url.pathname === '/go2-dogs/bt-scan') return reply({ robots: [{ name: dog.device, address: 'test-address' }] });
    if (url.pathname === '/go2-dogs/bt-identify') return reply({ sn });
    if (url.pathname === '/go2-dogs/bt-release') return reply({});
    if (url.pathname === '/go2-dogs/bt-join') {
      const body = route.request().postDataJSON();
      assert.equal(body.ssid, 'test-wifi'); assert.equal(body.password, 'test-pass');
      joins++; joined = true; return reply({ success: true });
    }
    // No real robot requests, including after the automatic reconnect.
    if (url.pathname.startsWith('/robot-api/') || url.pathname.startsWith('/ble-api/') || url.pathname.startsWith('/unitree-api/'))
      return route.fulfill({ status: 503, body: 'Mock: no robot' });
    return route.continue();
  });
  await page.goto(origin + '/?connect=1');
  const phone = page.frameLocator('iframe');
  await phone.locator('#dog-select').selectOption(dog.id);
  await phone.locator('#mode-select').selectOption('STA-L');
  await phone.locator('#connect-btn').click();
  await phone.locator('[data-verified]').waitFor({ state: 'visible', timeout: 20000 });
  assert.match(await phone.locator('[data-verified]').innerText(), /Verified over Bluetooth/);
  assert(scans > 0); assert.equal(joins, 0);
  await phone.locator('[data-already]').click();
  await phone.getByText('Dog not found yet.', { exact: false }).waitFor({ timeout: 10000 });
  assert.equal(joins, 0);
  // Start the wizard again and explicitly submit the desired Wi-Fi.
  await phone.locator('[data-cancel]').click();
  // Back returns without automatically reconfiguring anything.
  assert.equal(joins, 0);
  await page.goto(origin + '/?connect=1');
  await phone.locator('#dog-select').selectOption(dog.id);
  await phone.locator('#mode-select').selectOption('STA-L');
  await phone.locator('#connect-btn').click();
  await phone.locator('[data-verified]').waitFor({ state: 'visible', timeout: 20000 });
  await phone.locator('[name=ssid]').fill('test-wifi');
  await phone.locator('[name=password]').fill('test-pass');
  await phone.locator('button[type=submit]').click();
  await phone.locator('#ip-input').waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(joins, 1);
  assert.equal(await phone.locator('#ip-input').inputValue(), '192.168.4.46');
  console.log('PASS: LAN discovery failure → Bluetooth verification → no-change retry or explicit Wi-Fi setup → discovered IP → connection screen. Mock hardware only.');
} finally { await browser?.close(); await server.close(); }
