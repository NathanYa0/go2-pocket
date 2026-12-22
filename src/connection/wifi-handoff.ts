import { robotNetwork } from '../mobile/native-device';
import { fullRobotSerial, validRobotIp, type FoundRobot } from './auto-discovery';
import { DEFAULT_AP_IP } from './modes';
import { scanForRobots } from './network-scan';

// Reject link-local addresses assigned while DHCP is pending, and noncanonical
// spellings that could bypass the hotspot and self-address checks.
function usable(ip: string): boolean {
  if (!validRobotIp(ip) || ip.startsWith('169.254.')) return false;
  const octets = ip.split('.').map(Number);
  return octets.join('.') === ip && octets[0] > 0 && octets[0] !== 127 && octets[0] < 224;
}

interface WifiSearch {
  manual?: boolean;
  findService?: (phoneIp: string, signal: AbortSignal) => Promise<string>;
}

/** Find only the dog being moved from its hotspot. Never open a drive session. */
export async function findDogOnWifi(
  sn: string,
  signal: AbortSignal,
  onStatus: (message: string) => void,
  { manual = false, findService }: WifiSearch = {},
): Promise<FoundRobot> {
  const cancelled = () => new DOMException('Wi-Fi search cancelled', 'AbortError');
  if (signal.aborted) throw cancelled();
  if (!fullRobotSerial(sn)) throw new Error('A full robot serial number is required to find this dog.');

  const deadline = Date.now() + (manual && !findService ? 15_000 : 45_000);
  let onWifi = false;
  let phoneIp = '';
  let serviceNetwork = '';
  const failed = () => new Error(onWifi
    ? `Dog not found from iPhone ${phoneIp}. Check your router’s connected devices. If Go2 is listed, enter its IP below. Avoid guest Wi-Fi or client isolation.`
    : 'Join the same Wi-Fi as your dog in iPhone Settings, then try again.');

  // Native requests can finish after the view disappears. Stop waiting
  // immediately and discard late results, including a scan crossing networks.
  async function step<T>(start: () => Promise<T>): Promise<T> {
    if (signal.aborted) throw cancelled();
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw failed();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel!: () => void;
    const stop = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(failed()), remaining);
      cancel = () => reject(cancelled());
      signal.addEventListener('abort', cancel, { once: true });
    });
    try {
      const result = await Promise.race([stop, start()]);
      if (signal.aborted) throw cancelled();
      if (Date.now() >= deadline) throw failed();
      return result;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  const address = () => step(() => robotNetwork.wifiAddress().then(wifi => wifi.ip, () => ''));
  const allowed = (ip: string) => usable(ip) && (manual || !ip.startsWith('192.168.12.'));
  const maxScans = manual ? 2 : 9;
  let scans = 0;
  while (scans < maxScans) {
    const before = phoneIp = await address();
    onWifi = allowed(before);
    if (!onWifi) {
      onStatus('Waiting for your iPhone to join the same Wi-Fi as your dog…');
    } else {
      onStatus(`Looking for your dog on Wi-Fi… iPhone IP ${before}`);
      scans++;
      const robots = await step(() => scanForRobots('Go2', undefined, sn, true));
      const after = await address();
      if (signal.aborted) throw cancelled();
      onWifi = allowed(after);
      if (before === after) {
        const ips = new Set(robots.filter(r => r.sn === sn && allowed(r.ip)
          && r.ip !== DEFAULT_AP_IP && r.ip !== before).map(r => r.ip));
        if (ips.size > 1 || robots.some(r => r.sn !== sn && ips.has(r.ip))) {
          throw new Error('Conflicting robot addresses found. Check your Wi-Fi and try again.');
        }
        const [ip] = ips;
        if (ip) return { ip, sn };
        // Some home routers suppress the robot's UDP reply. Ask for the
        // authenticated Go2 greeting once per Wi-Fi address, including when
        // the user explicitly retries. No network configuration writes.
        if (findService && serviceNetwork !== before) {
          serviceNetwork = before;
          onStatus(`No discovery reply yet. Checking for your dog’s connection service on Wi-Fi… iPhone IP ${before}`);
          const service = new AbortController();
          const stop = () => service.abort();
          signal.addEventListener('abort', stop, { once: true });
          try {
            const candidate = await step(() => findService(before, service.signal));
            const current = await address();
            onWifi = allowed(current);
            if (before === current && candidate && allowed(candidate) && candidate !== before &&
                candidate !== DEFAULT_AP_IP && !robots.some(r => r.ip === candidate && r.sn !== sn)) {
              return { ip: candidate, sn };
            }
          } finally {
            signal.removeEventListener('abort', stop);
            service.abort();
          }
        }
      }
    }
    if (scans < maxScans) await step(() => new Promise<void>(resolve => setTimeout(resolve, 1000)));
  }
  throw failed();
}
