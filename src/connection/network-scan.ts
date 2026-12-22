/**
 * Network scanner for auto-detecting Unitree robots.
 *
 * Uses the /scan endpoint served by the Vite dev server plugin (proxy-plugin.ts)
 * which performs UDP multicast on the family-specific groups:
 *   * Go2: 231.1.1.1
 *   * G1:  231.1.1.2 + 239.255.1.1
 * Both families use the same query port (10131) and reply port (10134).
 */

import type { RobotFamily } from '../api/unitree-cloud';
import { validRobotIp } from './auto-discovery';
import { LOCAL_PORT } from './modes';

export interface ScanResult {
  sn: string;
  ip: string;
}

export function homeNetworkIp(ip: string): boolean {
  return validRobotIp(ip) && ip.split('.').map(Number).join('.') === ip &&
    /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
}

/** Check one known LAN address. A greeting identifies the service only.
 * Leave credential checks, SDP and the driving session to Connect. */
export async function checkGo2Address(ip: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || !homeNetworkIp(ip)) return false;
  const request = new AbortController();
  const cancel = () => request.abort();
  const timeout = setTimeout(cancel, 4000);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const response = await fetch('/robot-api/con_notify', {
      method: 'POST', headers: { 'X-Robot-Host': `${ip}:${LOCAL_PORT}` },
      signal: request.signal, redirect: 'error',
    });
    if (!response.ok) return false;
    const body = await response.text();
    if (request.signal.aborted || body.length > 16384) return false;
    const greeting = JSON.parse(atob(body));
    return typeof greeting?.data1 === 'string' && greeting.data1.length > 0 &&
      [1, 2, 3].includes(greeting.data2);
  } catch { return false; }
  finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}

/** Scan for robots of the given family via the built-in UDP multicast scanner.
 *  Pass `sn` to target a single robot by serial number — required for G1
 *  firmware ≥ 1.5.1, which silently drops untargeted multicast queries
 *  (see docs / multicast_responder.py). Without `sn`, only broadcast-
 *  responsive firmwares (Go2 + G1 < 1.5.1) reply. */
export async function scanForRobots(
  family: RobotFamily,
  onProgress?: (msg: string) => void,
  sn?: string,
  reportErrors = false,
): Promise<ScanResult[]> {
  onProgress?.(sn
    ? `Starting UDP multicast scan for ${family} (SN ${sn})...`
    : `Starting UDP multicast scan for ${family}...`);

  try {
    const params = new URLSearchParams({ family, timeout: '4000' });
    if (sn) params.set('sn', sn);
    const resp = await fetch(`/scan?${params.toString()}`, {
      signal: AbortSignal.timeout(12000),
    });

    if (!resp.ok) {
      throw new Error(`Scanner returned ${resp.status}`);
    }

    const data = await resp.json() as { robots: ScanResult[] };

    if (data.robots.length > 0) {
      onProgress?.(`Found ${data.robots.length} robot(s)`);
      return data.robots;
    }

    onProgress?.('No robots found on network');
    return [];
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown';
    if (reportErrors) throw new Error(msg === 'unknown' ? 'Wi-Fi discovery failed. Check Local Network access.' : msg);
    if (msg.includes('Failed to fetch') || msg.includes('NetworkError')) {
      onProgress?.('Scanner service not running. Start with: node server/scanner.mjs');
    } else {
      onProgress?.(`Scan failed: ${msg}`);
    }
    return [];
  }
}
