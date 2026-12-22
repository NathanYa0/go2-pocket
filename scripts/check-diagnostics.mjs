import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import { build } from 'esbuild';

const original = process.cwd(), dir = await mkdtemp(join(tmpdir(), 'go2-diagnostics-'));
try {
  const entry = resolve('server/diagnostics.ts'), bundle = join(dir, 'diagnostics.mjs');
  await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
  process.chdir(dir);
  const { diagnosticsPlugin, transportFailure } = await import(pathToFileURL(bundle).href);
  let middleware;
  diagnosticsPlugin().configureServer({ middlewares: { use(fn) { middleware = fn; } } });
  const response = new EventEmitter(); response.statusCode = 502;
  middleware({ url: '/robot-api/con_notify?token=SECRET_SENTINEL',
    headers: { authorization: 'SECRET_SENTINEL' }, body: 'SECRET_SENTINEL' }, response, () => {});
  response.emit('finish'); response.emit('close');
  transportFailure('192.168.4.46', 9991, { code: 'EHOSTUNREACH', message: 'SECRET_SENTINEL' });
  const cancelled = new EventEmitter();
  middleware({ url: '/go2-dogs/find' }, cancelled, () => {}); cancelled.emit('close');
  const logDir = join(dir, 'output', 'diagnostics');
  const raw = await readFile(join(logDir, (await readdir(logDir))[0]), 'utf8');
  assert(!raw.includes('SECRET_SENTINEL'));
  const records = raw.trim().split('\n').map(line => JSON.parse(line));
  assert(records.some(r => r.event === 'robot_transport_error' && r.code === 'EHOSTUNREACH'));
  assert.equal(records.filter(r => r.event === 'request_finish' && r.status === 502).length, 1);
  assert.equal(records.filter(r => r.event === 'request_cancelled').length, 1);
  console.log('PASS: saved request outcomes, cancellation, transport codes; excluded bodies, headers, queries and error messages.');
} finally {
  process.chdir(original);
  await rm(dir, { recursive: true, force: true });
}
