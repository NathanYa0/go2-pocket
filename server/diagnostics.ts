import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { Plugin } from 'vite';

const directory = join(process.cwd(), 'output', 'diagnostics');
const session = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
const file = join(directory, `${session}.jsonl`);
let sequence = 0;

// Only explicit metadata belongs here: never bodies, headers, URLs with
// queries, credentials, SDP, audio, or arbitrary error messages.
export function diagnostic(event: string, metadata: Record<string, string | number | boolean> = {}): void {
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), event, ...metadata }) + '\n', { mode: 0o600 });
  } catch { /* Diagnostics must never break a connection. */ }
}

export function transportFailure(host: string, port: number, error: unknown): void {
  const code = (error as NodeJS.ErrnoException)?.code;
  diagnostic('robot_transport_error', {
    host: isIPv4(host) ? host : 'redacted', port: Number.isFinite(port) ? port : 0,
    code: typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : 'UNKNOWN',
  });
}

export function diagnosticsPlugin(): Plugin {
  return {
    name: 'go2-diagnostics',
    configureServer(server) {
      diagnostic('server_start', { node: process.version, executable: process.execPath,
        pid: process.pid, parentPid: process.ppid, mode: 'development' });
      for (const [name, addresses] of Object.entries(networkInterfaces())) {
        for (const address of addresses ?? []) {
          if (address.family === 'IPv4' && !address.internal)
            diagnostic('network_interface', { name, address: address.address, netmask: address.netmask });
        }
      }
      console.info(`[Go2 diagnostics] ${file}`);
      server.middlewares.use((req, res, next) => {
        const path = (req.url || '').split('?')[0];
        const route = path === '/scan' ? 'discovery'
          : /^\/go2-dogs\/(list|find|greeting|bt-scan|bt-identify|bt-join|bt-release)$/.test(path) ? path.slice(1)
          : path.startsWith('/robot-api/') ? (path === '/robot-api/con_notify' ? 'robot/greeting' : 'robot/request') : '';
        if (!route) return next();
        const request = ++sequence, start = Date.now();
        diagnostic('request_start', { request, route });
        let completed = false;
        res.once('finish', () => {
          completed = true;
          diagnostic('request_finish', { request, route, status: res.statusCode, elapsedMs: Date.now() - start });
        });
        res.once('close', () => {
          if (!completed) diagnostic('request_cancelled', { request, route, elapsedMs: Date.now() - start });
        });
        next();
      });
    },
  };
}
