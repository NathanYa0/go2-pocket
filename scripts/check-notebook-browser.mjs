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
  const page = await browser.newPage();
  await page.goto(`${origin}/notebook-test`);
  await page.evaluate(async () => {
    const { openNotebookPanel } = await import('/src/ui/components/notebook-panel.ts');
    window.fake = { motions: [], seconds: [], stops: 0, cancelled: false };
    openNotebookPanel({ available: () => true, standing: () => true, stream: () => null,
      motion: async (action, seconds) => { window.fake.motions.push(action); window.fake.seconds.push(seconds); },
      cancel: () => { window.fake.cancelled = true; }, stop: () => { window.fake.stops++; } });
  });
  assert.equal(await page.locator('[data-backflip]').isChecked(),false);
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
  console.log('PASS: actual browser enable, authenticated HTTP commands, Stop cancellation, no stale session reuse, origin and credential rejection (fake robot only)');
} finally {
  await browser?.close(); await server.close();
  await rm(temp, { recursive: true, force: true });
}
