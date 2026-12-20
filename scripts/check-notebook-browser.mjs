// End-to-end browser/HTTP bridge check. All motion handlers are fake.
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { notebookPlugin } from './notebook-broker.mjs';
const temp = await mkdtemp(join(tmpdir(), 'go2-notebook-test-'));
const configFile = join(temp, 'bridge.json');
process.env.GO2_NOTEBOOK_BRIDGE = '1';
const server = await createServer({ configFile: false, root: process.cwd(),
  plugins: [notebookPlugin({ configFile })], server: { host: '127.0.0.1', port: 0 } });
server.middlewares.use('/notebook-test', (_req, res) => {
  res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Fake robot test</title>');
});
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  const post = async (path, body) => {
    const r = await fetch(`${config.url}/${path}`, { method: 'POST',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  assert.equal((await fetch(`${config.url}/bootstrap`)).status, 403);
  assert.equal((await fetch(`${config.url}/claim`, { method: 'POST' })).status, 403);
  assert.equal((await fetch(`${config.url}/claim`, { method: 'POST', headers: {
    Authorization: `Bearer ${config.token}`, Origin: 'https://example.org' }, body: '{}' })).status, 403);
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 852, height: 393 } });
  await page.goto(`${origin}/notebook-test`);
  await page.addStyleTag({ url: `${origin}/src/mobile/mobile.css` });
  await page.evaluate(async () => {
    document.body.insertAdjacentHTML('afterbegin', '<div id="app"></div>');
    const { installShell } = await import('/src/mobile/shell.ts');
    window.suspends = 0;
    installShell({ mobileScreen: 'home', mobileTab: 'home', mobileSuspend: () => { window.suspends++; }, mobileNavigate: () => {} });
    const { openNotebookPanel } = await import('/src/ui/components/notebook-panel.ts');
    window.fake = { motions: [], seconds: [], stops: 0, cancelled: false };
    openNotebookPanel({ available: () => true, standing: () => true, stream: () => null,
      motion: async (action, seconds) => { window.fake.motions.push(action); window.fake.seconds.push(seconds); },
      cancel: () => { window.fake.cancelled = true; }, stop: () => { window.fake.stops++; } });
  });
  for (const selector of ['[data-enable]', '[data-stop]']) {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 393, `${selector} visible without scrolling`);
  }
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await page.evaluate(() => window.suspends), 0, 'Visible desktop notebook survives Terminal focus');
  assert.equal(await page.locator('dialog[open]').count(), 1);
  assert.equal(await page.locator('[data-backflip]').isChecked(),false);
  await page.locator('summary').click();
  await page.locator('[data-backflip]').check();
  await page.getByRole('button', { name: 'Enable notebook control' }).click();
  await page.getByRole('status').filter({ hasText: 'Enabled.' }).waitFor();
  const { data: owner, status } = await post('claim', {});
  assert.equal(status, 200);
  assert.ok(owner.capabilities.includes('backflip'));
  assert.equal(await page.locator('[data-backflip]').isDisabled(),true);
  const timer = setInterval(() => { void post('heartbeat', owner); }, 300);
  try {
    const sit = await post('command', { ...owner, action: 'sit' });
    assert.equal(sit.data.ok, true);
    assert.deepEqual(await page.evaluate(() => window.fake.motions), ['sit']);
    assert.equal((await post('command', { ...owner, action: 'backflip' })).data.ok,true);
    assert.deepEqual(await page.evaluate(() => window.fake.motions), ['sit','backflip']);
    for (const action of ['walk_forward','walk_backward']) {
      assert.equal((await post('command', { ...owner, action, seconds: 1 })).data.ok,true);
    }
    assert.deepEqual(await page.evaluate(() => window.fake.motions.slice(-2)),['walk_forward','walk_backward']);
    assert.deepEqual(await page.evaluate(() => window.fake.seconds.slice(-2)),[1,1]);
    const stopped = await post('command', { ...owner, action: 'stop' });
    assert.equal(stopped.data.ok, true);
    await page.waitForFunction(() => window.fake.stops === 1);
    assert.equal(await page.evaluate(() => window.fake.cancelled), true);
    assert.equal((await post('command', { ...owner, action: 'shake' })).status, 400);
  } finally { clearInterval(timer); }
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await page.locator('dialog[open]').count(), 0, 'Hidden page still closes notebook');
  assert.ok(await page.evaluate(() => window.suspends > 0));
  // Stop an in-flight walk, then keep submitting commands as a runaway loop
  // would. Use the actual walk runner, with fake controller output only.
  await page.evaluate(async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    const { openNotebookPanel } = await import('/src/ui/components/notebook-panel.ts');
    const { NotebookWalkRunner } = await import('/src/ui/notebook-walk.ts');
    window.killTest = { moves: 0, halts: 0, stops: 0 };
    const walker = new NotebookWalkRunner({ available: () => true,
      stand: async () => {}, freeWalk: () => {},
      send: () => { window.killTest.moves++; }, halt: () => { window.killTest.halts++; } });
    openNotebookPanel({ available: () => true, standing: () => true, stream: () => null,
      motion: (action, seconds) => walker.run('forward', seconds),
      cancel: () => walker.cancel(), stop: () => { window.killTest.stops++; } });
  });
  await page.getByRole('button', { name: 'Enable notebook control' }).click();
  await page.getByRole('status').filter({ hasText: 'Enabled.' }).waitFor();
  const { data: runaway } = await post('claim', {});
  const walking = post('command', { ...runaway, action: 'walk_forward', seconds: 3 });
  await page.waitForFunction(() => window.killTest.moves > 0);
  await page.getByRole('button', { name: 'STOP PROGRAM', exact: true }).click();
  assert.equal((await walking).data.ok, false, 'Pending walking command is rejected on Stop');
  const stoppedMoves = await page.evaluate(() => window.killTest.moves);
  for (let i = 0; i < 10; i++) {
    assert.equal((await post('command', { ...runaway, action: 'walk_forward', seconds: 1 })).status, 400);
  }
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.killTest.moves), stoppedMoves, 'No motion after Stop');
  assert.equal(await page.evaluate(() => window.killTest.halts), 1);
  assert.equal(await page.evaluate(() => window.killTest.stops), 1);
  assert.equal((await post('claim', {})).status, 400, 'Script cannot re-enable itself');
  for (const key of ['Space', 'Escape']) {
    await page.evaluate(async () => {
      const { openNotebookPanel } = await import('/src/ui/components/notebook-panel.ts');
      openNotebookPanel({ available: () => true, standing: () => true, stream: () => null,
        motion: async () => {}, cancel: () => {}, stop: () => { window.killTest.stops++; } });
    });
    await page.keyboard.press(key);
    assert.equal(await page.locator('dialog[open]').count(), 0);
  }
  assert.equal(await page.evaluate(() => window.killTest.stops), 3, 'Keyboard stops work and listeners are cleaned up');
  console.log('PASS: STOP PROGRAM cancels active walking and rejects runaway-loop commands; Space/Escape stop; fake robot only');
  console.log('PASS: actual browser enable, authenticated HTTP commands, Stop cancellation, no stale session reuse, origin and credential rejection (fake robot only)');
} finally {
  await browser?.close(); await server.close();
  await rm(temp, { recursive: true, force: true });
}
