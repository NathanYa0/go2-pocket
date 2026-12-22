import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

// Real wizard and styles, isolated from project env, iOS services and robots.
const server = await createServer({ appType: 'custom', configFile: false, envDir: false, server: { host: '127.0.0.1', port: 0 } });
server.middlewares.use('/autofill', (_req, res) => {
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
  page.on('dialog', dialog => dialog.accept());
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin + '/autofill');
  for (const path of ['ui/styles', 'mobile/mobile', 'mobile/phone-layout']) {
    await page.addStyleTag({ url: origin + '/src/' + path + '.css' });
  }
  const home = { ssid: 'Maple House', password: 'fixture-home' };
  const guest = { ssid: 'Guest Wi-Fi', password: 'fixture-guest' };
  const connected = { connected: true, ssid: home.ssid, canReadName: true };
  const offline = { connected: false, ssid: '', canReadName: false };
  await page.evaluate(async () => {
    const blank = { ssid: '', password: '' };
    const s = window.state = { joins: [], saves: [], forgotten: [], leaks: [], code: blank, screenshot: [] };
    // Catch even transient storage writes that the wizard might later remove.
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (String(value).includes('fixture-')) s.leaks.push(key);
      return setItem.call(this, key, value);
    };
    window.CapacitorCustomPlatform = { name: 'ios' };
    window.Capacitor = {
      PluginHeaders: Object.entries({
        HomeWifi: ['current', 'saved', 'list', 'save', 'forget'], WifiCode: ['choose', 'networks'], RobotDiscovery: ['wifiAddress'],
      }).map(([name, methods]) => ({ name, methods: methods.map(name => ({ name, rtype: 'promise' })) })),
      nativePromise: async (plugin, method, args = {}) => {
        switch (plugin + '.' + method) {
          case 'HomeWifi.current': return s.current;
          case 'HomeWifi.list': return { ssids: [s.saved, ...s.extra].map(entry => entry.ssid).filter(Boolean) };
          case 'HomeWifi.saved':
            if (s.holdLookup) {
              s.holdLookup = false;
              await new Promise(resolve => { window.releaseLookup = resolve; });
            }
            if (!args.ssid) return s.saved;
            return [s.saved, ...s.extra].find(entry => entry.ssid === args.ssid) ?? blank;
          case 'HomeWifi.save':
            s.saved = { ssid: args.ssid, password: args.password };
            s.saves.push(s.saved);
            return;
          case 'HomeWifi.forget':
            s.forgotten.push(args.ssid);
            if (args.ssid === s.saved.ssid) s.saved = blank;
            s.extra = s.extra.filter(entry => entry.ssid !== args.ssid);
            return;
          case 'WifiCode.choose': return s.code;
          case 'WifiCode.networks': return { ssids: s.screenshot };
          case 'RobotDiscovery.wifiAddress': return { ip: '' };
          default: throw Error('Unexpected native request');
        }
      },
    };
    const { nativeBle } = await import('/src/mobile/native-ble.ts');
    const { HomeWifiSetup } = await import('/src/ui/components/home-wifi-setup.ts');
    nativeBle.scanDogs = async () => [{ name: 'Go2_Test', address: 'mock' }];
    nativeBle.identifyDog = async () => 'GO2TEST000000001';
    nativeBle.releaseDog = async () => {};
    nativeBle.joinDogWifi = async ({ ssid, password }) => {
      s.joins.push({ ssid, password });
      await new Promise((resolve, reject) => {
        window.ack = ok => ok ? resolve() : reject(Error('Fixture rejected the network'));
      });
    };
    window.fetch = async () => { throw Error('Unexpected network request'); };
    let wizard;
    window.render = ({ current, saved, extra }) => {
      wizard?.destroy();
      s.current = current;
      s.saved = saved ?? blank;
      s.extra = extra;
      wizard = new HomeWifiSetup(document.querySelector('#app'), { id: 'maple', name: 'Maple' }, () => wizard.destroy());
    };
  });

  const state = () => page.evaluate(() => window.state);
  const ssid = page.locator('[name=ssid]'), pw = page.locator('[name=password]');
  const remember = page.locator('[name=remember]'), note = page.locator('[data-wifi-note]');
  const submit = page.locator('[type=submit]'), qr = page.locator('[data-wifi-import]');
  async function open(current, saved, extra = []) {
    await page.evaluate(options => window.render(options), { current, saved, extra });
    await pw.waitFor();
    assert.ok(await remember.isChecked());
  }
  async function expectFields(name, password) {
    assert.equal(await ssid.inputValue(), name);
    assert.equal(await pw.inputValue(), password);
    assert.equal(await pw.getAttribute('type'), 'password');
    assert.ok(!await page.locator('[name=reveal]').isChecked());
  }
  async function resume(current) {
    await page.evaluate(current => {
      window.dispatchEvent(new Event('go2-suspend'));
      window.state.current = current;
      window.dispatchEvent(new Event('go2-resume'));
    }, current);
  }

  await open(connected, home);
  await expectFields(home.ssid, home.password);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: 'output/wifi-autofill.png' });
  assert.ok(await submit.evaluate(button => {
    button.scrollIntoView({ block: 'center', behavior: 'instant' });
    const rect = button.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= document.querySelector('#app').getBoundingClientRect().bottom;
  }), 'Submit button must scroll fully into view');
  await ssid.fill('Different Wi-Fi');
  await expectFields('Different Wi-Fi', '');
  await resume(offline);
  await expectFields('Different Wi-Fi', '');
  await pw.fill('fixture-partial');
  await page.locator('[name=reveal]').check();
  assert.equal(await pw.getAttribute('type'), 'text');
  await resume(connected);
  await expectFields('Different Wi-Fi', 'fixture-partial');

  // A delayed Keychain answer must not undo a password the user began typing.
  await page.evaluate(() => { window.state.holdLookup = true; });
  await open(connected, home);
  await page.waitForFunction(() => !!window.releaseLookup);
  await pw.fill('fixture-started');
  await page.evaluate(() => window.releaseLookup());
  await expectFields(home.ssid, 'fixture-started');
  await resume({ ...connected, ssid: guest.ssid });
  await expectFields(home.ssid, 'fixture-started');

  await open(offline);
  assert.match(await note.innerText(), /not connected to Wi-Fi/i);
  await expectFields('', '');
  await resume(connected);
  await expectFields(home.ssid, '');
  await open({ ...connected, ssid: 'Unsaved Wi-Fi' }, home);
  await expectFields('Unsaved Wi-Fi', '');
  await open({ ...connected, ssid: '', canReadName: false }, home);
  await expectFields(home.ssid, home.password);
  assert.match(await note.innerText(), /last saved/i);
  await page.locator('[data-wifi-forget]').click();
  assert.deepEqual((await state()).forgotten, [home.ssid]);
  assert.equal(await pw.inputValue(), '');
  assert.ok(!await remember.isChecked());

  // The list combines the current network, names on file and a user-supplied
  // screenshot. No live Wi-Fi scan or secret should be presented in the list.
  const list = page.locator('[data-wifi-list]'), panel = page.locator('[data-wifi-options]');
  const choices = panel.locator('[data-wifi-choice]'), importNames = panel.locator('[data-wifi-screenshot]');
  const currentName = 'Tea Room', literal = 'Cafe <b>West</b> & Co';
  async function expectChoices(names) {
    await panel.waitFor();
    assert.deepEqual(await choices.allTextContents(), names);
    assert.doesNotMatch(await panel.innerHTML(), /fixture-|Go2_/i);
    assert.doesNotMatch(await panel.innerText(), /scanning (for |nearby )|live scan in progress|scan complete|nearby networks found/i);
  }
  await open({ ...connected, ssid: currentName }, home, [guest, { ssid: 'Go2_Test', password: 'fixture-hotspot' }]);
  const initial = [currentName, home.ssid, guest.ssid];
  await expectFields(currentName, '');
  assert.ok(await panel.isHidden());
  await list.click();
  await expectChoices(initial);
  assert.match(await panel.innerText(), /Current Wi-Fi/);
  assert.match(await panel.innerText(), /Saved in Go2 Pocket/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: 'output/wifi-choices.png' });
  await list.click();
  assert.ok(await panel.isHidden());
  await list.click();
  await choices.filter({ hasText: guest.ssid }).click();
  await expectFields(guest.ssid, guest.password);
  assert.ok(await panel.isHidden());
  await list.click();
  await importNames.click(); // photo picker cancelled
  await expectFields(guest.ssid, guest.password);
  if (await panel.isHidden()) await list.click();
  await expectChoices(initial);
  await page.evaluate(names => { window.state.screenshot = names; }, [literal, 'Studio', 'Go2_54321', home.ssid]);
  await importNames.click();
  await expectChoices([currentName, literal, 'Studio', home.ssid, guest.ssid]);
  assert.match(await panel.innerText(), /From screenshot/);
  assert.equal(await choices.locator('b').count(), 0, 'SSID markup must render as text');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await choices.filter({ hasText: literal }).click();
  await expectFields(literal, '');
  assert.ok(await ssid.isEditable());
  await ssid.fill('My edited Wi-Fi');
  await expectFields('My edited Wi-Fi', '');
  await list.click();
  await choices.filter({ hasText: home.ssid }).click();
  await expectFields(home.ssid, home.password);
  await ssid.fill('A different name');
  await expectFields('A different name', '');
  assert.deepEqual((await state()).joins, []);
  assert.deepEqual((await state()).saves, []);

  // Cancel leaves the fields intact. Import only fills the form, without joining.
  await open(connected, home);
  await qr.click();
  await expectFields(home.ssid, home.password);
  await page.evaluate(code => { window.state.code = code; }, guest);
  await qr.click();
  await expectFields(guest.ssid, guest.password);
  assert.deepEqual((await state()).joins, []);
  await submit.click();
  assert.deepEqual((await state()).joins, [guest]);
  assert.deepEqual((await state()).saves, []);
  assert.equal(await pw.inputValue(), '');
  await page.evaluate(() => window.ack(true));
  await page.locator('[data-step="3"]').waitFor();
  assert.deepEqual((await state()).saves, [guest]);

  // A failed attempt and an explicit opt-out must both leave the keychain alone.
  for (const ok of [false, true]) {
    await open(connected);
    await pw.fill('fixture-manual');
    if (ok) await remember.uncheck();
    await submit.click();
    assert.equal((await state()).joins.at(-1).password, 'fixture-manual');
    await page.evaluate(ok => window.ack(ok), ok);
    await page.locator(ok ? '[data-step="3"]' : '[data-recheck]').waitFor();
    assert.deepEqual((await state()).saves, [guest]);
  }

  // The manual Bluetooth page reuses its inputs when switching to a robot
  // hotspot. It must never copy or save the home password in hotspot mode.
  await page.locator('[data-cancel]').click();
  await page.evaluate(async ({ home, connected }) => {
    const { BtPage } = await import('/src/ui/components/bt-page.ts');
    const { nativeBle } = await import('/src/mobile/native-ble.ts');
    window.state.saved = home;
    window.state.current = connected;
    nativeBle.robot = { connected: true, address: 'manual-fixture', protocol: 'nus' };
    window.fetch = async (path, options) => {
      if (path === '/ble-api/info') return Response.json({ protocol: 'nus' });
      if (path !== '/ble-api/wifi') throw Error('Unexpected BLE request');
      const { ssid, password, ap_mode } = JSON.parse(options.body);
      window.state.manual = { ssid, password, ap_mode };
      return Response.json({ success: true });
    };
    window.btPage = new BtPage(document.querySelector('#app'), () => {});
  }, { home, connected });
  const fields = page.locator('form input.bt-field');
  await page.locator('[data-wifi-forget]').waitFor();
  assert.equal(await fields.nth(0).inputValue(), home.ssid);
  assert.equal(await fields.nth(1).inputValue(), home.password);
  await page.getByLabel('Show Wi-Fi password').check();
  await page.getByRole('button', { name: 'Go2 hotspot', exact: true }).click();
  assert.ok(await remember.isHidden());
  assert.ok(await qr.isHidden());
  assert.equal(await fields.nth(1).getAttribute('type'), 'password');
  const hotspotPassword = await fields.nth(1).inputValue();
  assert.notEqual(hotspotPassword, home.password);
  assert.equal(hotspotPassword.length, 16);
  await page.getByLabel(/Allow Go2 to leave/).check();
  await page.getByRole('button', { name: 'Enable hotspot', exact: true }).click();
  assert.equal((await state()).manual.password, hotspotPassword);
  assert.equal((await state()).manual.ap_mode, true);
  assert.deepEqual((await state()).saves, [guest]);
  await page.getByRole('button', { name: 'Home Wi-Fi', exact: true }).click();
  await page.locator('[data-wifi-forget]').waitFor();
  assert.equal(await fields.nth(1).inputValue(), home.password);
  assert.equal(await fields.nth(1).getAttribute('type'), 'password');
  await page.getByRole('button', { name: 'Connect Go2 to Wi-Fi', exact: true }).click();
  await page.getByText(/Home Wi-Fi configured/).waitFor();
  assert.deepEqual((await state()).manual, { ...home, ap_mode: false });
  assert.deepEqual((await state()).saves, [guest, home]);
  assert.equal(await fields.nth(1).inputValue(), '');
  await page.evaluate(() => window.btPage.destroy());
  assert.deepEqual((await state()).leaks, []);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /fixture-/);
  assert.deepEqual(errors, []);
  console.log('PASS: Wi-Fi autofill, current, saved and screenshot choices, manual edits, offline reminders, QR import, forgetting, masking and save after BLE confirmation. Mock iOS only.');
} finally {
  await browser?.close();
  await server.close();
}
