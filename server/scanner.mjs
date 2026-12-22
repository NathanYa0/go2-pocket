/**
 * UDP Multicast Scanner for Unitree robots (Go2 + G1).
 *
 * Wire protocol — same on both, only the multicast group(s) differ:
 *   - Send query to port 10131: {"name":"unitree_dapengche"[,"sn":"..."]}
 *   - Receive responses on port 10134: {"sn":"<serial>","ip":"<ip>"}
 *
 * Multicast groups per family:
 *   - Go2: 231.1.1.1
 *   - G1:  231.1.1.2 + 239.255.1.1   (matches multicast_responder.py on
 *          /unitree/.../webrtc_dds_bridge/ in G1 firmware 1.5.1)
 *
 * G1 firmware ≥ 1.5.1 added an SN filter: the robot drops queries whose
 * `sn` field doesn't match its own. Pass `sn` here to embed it.
 *
 * Exposes a tiny HTTP API on port 3001:
 *   GET /scan?family=Go2|G1     → scans and returns JSON array of found robots
 *   GET /scan?sn=B42D...        → SN-targeted scan (required for G1 ≥ 1.5.1)
 *   GET /scan?timeout=5000      → custom timeout in ms (default 3000)
 */

import http from 'node:http';
import { DEFAULT_SCAN_TIMEOUT, scanForRobots } from './robot-scanner.ts';

const HTTP_PORT = parseInt(process.env.SCANNER_PORT || '3001', 10);

// ── HTTP Server ──

const server = http.createServer(async (req, res) => {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', `http://localhost:${HTTP_PORT}`);

  if (url.pathname === '/scan' && req.method === 'GET') {
    const timeout = parseInt(url.searchParams.get('timeout') || String(DEFAULT_SCAN_TIMEOUT), 10);
    const family = url.searchParams.get('family') || 'Go2';
    const sn = url.searchParams.get('sn') || undefined;
    console.log(`[scanner] Scan requested (family=${family}, timeout=${timeout}ms${sn ? `, sn=${sn}` : ''})`);

    try {
      const robots = await scanForRobots(family, timeout, sn);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ robots }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(HTTP_PORT, () => {
  console.log(`[scanner] UDP multicast scanner listening on http://localhost:${HTTP_PORT}`);
  console.log(`[scanner] GET /scan to discover Go2 robots on the network`);
});
