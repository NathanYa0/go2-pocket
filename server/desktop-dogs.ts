import { execFile } from 'node:child_process';
import { diagnostic } from './diagnostics';
import { desktopBluetooth } from './desktop-bluetooth';
import { createHash, createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Plugin } from 'vite';
import { parseDogs } from './dog-config';
import { publicGreeting, type Go2Greeting } from '../src/connection/go2-greeting';
import { DEFAULT_AP_IP, LOCAL_PORT } from '../src/connection/modes';
import { homeNetworkIp } from '../src/connection/network-scan';
import { aesGcmDecrypt, hexToBytes } from '../src/crypto/aes';
import { lanAdapters } from './robot-scanner';

const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function sameOrigin(req: IncomingMessage): boolean {
  const { localAddress, remoteAddress, localPort } = req.socket;
  const { host, origin, 'sec-fetch-site': site } = req.headers;
  return loopback.has(localAddress || '') && loopback.has(remoteAddress || '') &&
    ['localhost', '127.0.0.1', '[::1]'].some(name => host === `${name}:${localPort}`) &&
    (origin === `http://${host}` || origin === `https://${host}`) &&
    (!site || site === 'same-origin') && req.headers['content-type'] === 'application/json';
}

function ipv4(ip: string): number {
  return ip.split('.').reduce((n, octet) => (n << 8) | Number(octet), 0);
}

function localRobot(ip: string): boolean {
  if (typeof ip !== 'string' || !homeNetworkIp(ip)) return false;
  const adapters = lanAdapters();
  if (adapters.has(ip)) return false;
  const target = ipv4(ip);
  for (const [address, netmask] of adapters) {
    if (!isIPv4(netmask)) continue;
    const mask = ipv4(netmask);
    const network = ipv4(address) & mask;
    if (mask && (target & mask) === network && target !== network && target !== (network | ~mask)) return true;
  }
  return false;
}

// Only ask the robot for its normal empty greeting. Neither the client nor
// the robot gets the saved key, and callers cannot supply a payload to open.
async function readGreeting(ip: string, signal: AbortSignal): Promise<{ data1: string; data2: number }> {
  const response = await fetch(`http://${ip}:${LOCAL_PORT}/con_notify`, {
    method: 'POST', redirect: 'error', signal,
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw Error();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((length += value.length) > 16384) throw Error();
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  const greeting = JSON.parse(atob(Buffer.concat(chunks).toString('utf8')));
  if (typeof greeting?.data1 !== 'string' || !greeting.data1 || ![1, 2, 3].includes(greeting.data2)) throw Error();
  return greeting;
}

async function verifyDog(ip: string, savedKey: string, signal: AbortSignal): Promise<{ status: number; greeting?: Go2Greeting }> {
  const greeting = await readGreeting(ip, signal).catch(() => null);
  if (!greeting) return { status: 504 };
  if (greeting.data2 !== 3) return { status: 422 };
  try {
    const plain = await aesGcmDecrypt(greeting.data1, hexToBytes(savedKey));
    const { publicKey, pathEnding } = publicGreeting(plain);
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'rsa' || !/^\d{5}$/.test(pathEnding)) return { status: 409 };
    return { status: 200, greeting: { publicKey: key.export({ format: 'der', type: 'spki' }).toString('base64'), pathEnding } };
  } catch { return { status: 409 }; }
}

// A Mac can have Ethernet and Wi-Fi connected at the same time. Never guess
// which adapter is Wi-Fi or accept a subnet from the browser.
async function macWifi(signal: AbortSignal): Promise<string> {
  if (process.platform !== 'darwin') return '';
  const { stdout } = await promisify(execFile)('/usr/sbin/networksetup', ['-listallhardwareports'], {
    signal, timeout: 2000, encoding: 'utf8',
  });
  return /^Hardware Port: (?:Wi-Fi|AirPort)\s+Device: (en\d+)$/m.exec(stdout)?.[1] ?? '';
}

/** Mirror the iPhone's private Wi-Fi fallback when Unitree multicast is
 * silent. Limit it to the current /24 or smaller, and return one match. */
export async function findWifiDog(interfaceName: string, signal: AbortSignal,
    matches: (ip: string, signal: AbortSignal) => Promise<boolean>): Promise<string> {
  if (!interfaceName || signal.aborted) return '';
  const current = () => networkInterfaces()[interfaceName]?.find(a => !a.internal && isIPv4(a.address));
  const wifi = current();
  if (!wifi || !homeNetworkIp(wifi.address) || !isIPv4(wifi.netmask)) return '';
  const mask = ipv4(wifi.netmask) | 0xffffff00;
  const network = ipv4(wifi.address) & mask;
  const broadcast = network | ~mask;
  const stopped = new AbortController();
  const cancel = AbortSignal.any([signal, stopped.signal, AbortSignal.timeout(30000)]);
  const sameWifi = () => {
    const now = current();
    return now?.address === wifi.address && now.netmask === wifi.netmask;
  };
  const own = lanAdapters();
  let next = network + 1, found = '';
  const worker = async () => {
    while (next < broadcast && !cancel.aborted) {
      if (!sameWifi()) return stopped.abort();
      const target = next++;
      const ip = [24, 16, 8, 0].map(n => (target >>> n) & 255).join('.');
      if (own.has(ip) || ip === DEFAULT_AP_IP) continue;
      const request = AbortSignal.any([cancel, AbortSignal.timeout(1600)]);
      if (await matches(ip, request) && !request.aborted && sameWifi()) {
        found = ip;
        stopped.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
  return !signal.aborted && sameWifi() ? found : '';
}

async function configuredDogs(root: string) {
  const dogs = parseDogs(await readFile(join(root, '.env'), 'utf8'));
  return dogs.map(({ name, key, device }) => ({
    id: 'mac-' + createHash('sha256').update(name.normalize().toLowerCase()).digest('hex').slice(0, 24),
    name, device, key,
  }));
}

export function desktopDogsPlugin(): Plugin {
  return {
    name: 'go2-local-dogs',
    apply: 'serve',
    configureServer(server) {
      let finding = false;
      const bluetooth = desktopBluetooth();
      server.middlewares.use('/go2-dogs', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json');
        const send = (status: number, body: object = {}) => {
          res.statusCode = status;
          res.end(JSON.stringify(body));
        };
        if (req.method !== 'POST' || !sameOrigin(req)) return send(403);
        if (!['/list', '/greeting', '/find', '/bt-scan', '/bt-identify', '/bt-join', '/bt-release'].includes(req.url ?? '')) return send(404);
        let input;
        try {
          let raw = '';
          for await (const chunk of req) {
            raw += chunk;
            if (raw.length > 512) return send(413);
          }
          input = JSON.parse(raw);
        } catch { return send(400); }

        const dogs = await configuredDogs(server.config.root).catch(() => {
          diagnostic('dog_configuration_error', { reason: 'missing_or_invalid_configuration' });
          return [];
        });
        if (req.url === '/list') diagnostic('dog_profiles_loaded', { count: dogs.length });
        if (req.url === '/list') return send(200, { dogs: dogs.map(({ id, name, device }) => ({ id, name, device })) });
        const dog = dogs.find(d => d.id === input?.id);
        if (!dog) return send(404);
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        if (req.url?.startsWith('/bt-')) {
          const result = await bluetooth(req.url, input, dog, () => controller.signal.aborted);
          return send(result.status, result.body);
        }
        if (req.url === '/find') {
          if (finding) return send(429);
          finding = true;
          try {
            const wifi = await macWifi(controller.signal);
            const ip = await findWifiDog(wifi, controller.signal, async (ip, signal) =>
              (await verifyDog(ip, dog.key, signal)).status === 200);
            diagnostic('discovery_result', { found: !!ip, cancelled: controller.signal.aborted });
            return send(200, { ip });
          } catch {
            diagnostic('discovery_failed', { cancelled: controller.signal.aborted });
            return send(200, { ip: '' });
          }
          finally { finding = false; }
        }
        if (!localRobot(input.ip)) return send(400);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3500)]);
        const result = await verifyDog(input.ip, dog.key, signal);
        return send(result.status, result.greeting);
      });
    },
  };
}
