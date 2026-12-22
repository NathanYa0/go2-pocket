import dgram from 'node:dgram';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

export const DEFAULT_SCAN_TIMEOUT = 3000;
const QUERY_PORT = 10131;
const REPLY_PORT = 10134;
type Robot = { sn: string; ip: string };

// Read the adapters for each scan so plugging in Ethernet or changing Wi-Fi
// doesn't leave a stale route. Prefer private LANs over tunnels and VM bridges.
export function lanAdapters() {
  const adaptersByAddress = new Map<string, string>();
  const virtual = /^(?:utun|tun|tap|wg|ppp|ipsec|tailscale|zt|docker|br[-\d]|virbr|veth|vmnet|vbox|awdl|llw)|vpn|tunnel|wireguard|bridge|virtual|vmware/i;
  for (const [name, adapters] of Object.entries(networkInterfaces())) {
    if (virtual.test(name)) continue;
    for (const { address, internal, netmask } of adapters ?? []) {
      if (!internal && isIPv4(address) && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(address)) {
        adaptersByAddress.set(address, netmask);
      }
    }
  }
  return adaptersByAddress;
}

// Targeted and broad scans must take turns on the shared UDP reply port.
let queue = Promise.resolve();
export function scanForRobots(family = 'Go2', timeoutMs = DEFAULT_SCAN_TIMEOUT, sn?: string): Promise<Robot[]> {
  const next = queue.then(() => performScan(family, timeoutMs, sn));
  queue = next.then(() => {}, () => {});
  return next;
}

function performScan(family: string, timeoutMs: number, sn?: string): Promise<Robot[]> {
  // G1 and R1 share the Explorer groups. New G1 firmware requires a targeted SN.
  const explorer = family === 'G1' || family === 'R1';
  const groups = explorer ? ['231.1.1.2', '239.255.1.1'] : ['231.1.1.1'];
  const payload = Buffer.from(JSON.stringify({ name: 'unitree_dapengche', sn: sn || undefined }));
  // Preserve the OS default route if no eligible adapter can be identified.
  const adapters = lanAdapters();
  const addresses = adapters.size ? [...adapters.keys()] : [undefined];
  const robots = new Map<string, Robot>();
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let finished = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const deadline = setTimeout(() => finish(), timeoutMs);

    function finish(error?: Error) {
      if (finished) return;
      finished = true;
      clearTimeout(retry);
      clearTimeout(deadline);
      try { socket.close(); } catch { /* bind failed before opening */ }
      if (error) reject(error);
      else resolve([...robots.values()]);
    }

    socket.on('error', finish);
    socket.on('message', message => {
      try {
        const data = JSON.parse(message.toString());
        if (typeof data?.sn !== 'string' || !data.sn || !isIPv4(data.ip)) return;
        if ((sn && sn !== data.sn) || robots.has(data.sn)) return;
        // Drop cross-family announcements on the shared port. R1 and future
        // serial prefixes may be unknown, so only reject known mismatches.
        const prefix = data.sn[0].toUpperCase();
        if (explorer ? prefix === 'B' : prefix === 'E') return;
        robots.set(data.sn, { sn: data.sn, ip: data.ip });
      } catch { /* Ignore unrelated UDP traffic. */ }
    });

    // Send from the reply socket so both fixed-port and source-port replies
    // arrive here. Wait for each UDP send before switching its multicast route.
    let sent = false;
    async function query(round: number) {
      for (const address of addresses) {
        if (finished) return;
        if (address) {
          try { socket.setMulticastInterface(address); }
          catch { continue; } // This adapter disappeared. Never reuse its predecessor.
        }
        for (const group of groups) {
          if (finished) return;
          if (round === 0) {
            try { socket.addMembership(group, address); } catch { /* Still accept unicast replies. */ }
          }
          try {
            await new Promise<void>((ok, fail) => {
              socket.send(payload, QUERY_PORT, group, err => err ? fail(err) : ok());
            });
            sent = true;
          } catch { /* One unreachable adapter must not prevent Wi-Fi discovery. */ }
        }
      }
      if (finished) return;
      if (round < 2) retry = setTimeout(() => void query(round + 1), 200);
      else if (!sent) finish(new Error('Could not send robot discovery requests. Check your network connection.'));
    }

    try { socket.bind(REPLY_PORT, () => void query(0)); }
    catch (error) { finish(error as Error); }
  });
}
