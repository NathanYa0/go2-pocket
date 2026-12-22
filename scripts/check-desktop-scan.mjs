import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { isIPv4 } from 'node:net';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

// Exercise both HTTP handlers with fake adapters, UDP, HTTP and timers only.
const lan = '192.168.4.10', wired = '10.0.0.2', stale = '172.16.0.2';
const dog = { sn: 'BTEST00000000001', ip: '192.168.4.46' };
const other = { sn: 'BTEST00000000002', ip: '192.168.4.20' };
const explorer = { sn: 'ETEST00000000001', ip: '192.168.4.30' };
const adapter = address => [{ address, internal: false }];
const excluded = {
  lo0: [{ address: '10.2.3.4', internal: true }], en5: adapter('169.254.0.2'),
  en6: adapter('203.0.113.4'), en7: adapter('fe80::1'), utun0: adapter('10.1.0.1'),
  docker0: adapter('172.17.0.1'), bridge100: adapter('192.168.64.1'), wg0: adapter('10.9.0.1'),
};

for (const entry of ['src/proxy-plugin.ts', 'server/scanner.mjs']) {
  let handler, failBind = false;
  let adapters = { ...excluded, en3: adapter(wired), en2: adapter(stale), en0: adapter(lan), en8: adapter(lan) };
  const sockets = [], timers = new Map();
  class Socket extends EventEmitter {
    sends = [];
    joins = [];
    bind(port, ready) {
      this.port = port;
      if (failBind) this.emit('error', new Error('busy'));
      else ready();
    }
    setMulticastInterface(address) {
      if (address === stale) throw Error('Adapter disappeared');
      this.route = address;
    }
    addMembership(group, address) {
      this.joins.push([group, address]);
      if (address === lan) throw Error('Unicast replies only');
    }
    send(data, port, group, done) {
      // Node may defer the actual send. Check the route at completion.
      queueMicrotask(() => {
        assert.equal(this.closed, undefined);
        this.sends.push({ route: this.route, group, port, payload: JSON.parse(data.toString()) });
        if (this.route === wired) return done(Error('No route'));
        this.emit('message', Buffer.from('bad JSON'));
        for (const robot of [dog, other, explorer, dog]) {
          this.emit('message', Buffer.from(JSON.stringify(robot)));
        }
        done(null);
      });
    }
    close() { this.closed = (this.closed ?? 0) + 1; }
  }
  const mocks = {
    'node:os': { networkInterfaces: () => adapters },
    'node:net': { isIPv4 },
    'node:dgram': { createSocket() { const s = new Socket(); sockets.push(s); return s; } },
    'node:http': { createServer(fn) { handler = fn; return { listen() {} }; } },
    'node:https': {},
  };
  const module = {};
  const { outputFiles } = await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', write: false });
  runInNewContext(outputFiles[0].text, {
    module, require: name => mocks[name], process: { env: {} }, URL, Buffer,
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  module.exports?.robotProxyPlugin().configureServer({
    printUrls() {}, middlewares: { use(fn) { handler = fn; } },
  });
  function request(query) {
    return new Promise(resolve => handler({ method: 'GET', url: '/scan?' + query }, {
      statusCode: 200, setHeader() {}, writeHead(status) { this.statusCode = status; },
      end(body) { resolve({ status: this.statusCode, ...JSON.parse(body) }); },
    }));
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  async function advance(delay) {
    const [fn, ms] = [...timers].sort((a, b) => a[1] - b[1])[0];
    assert.equal(ms, delay);
    timers.delete(fn);
    fn();
    await flush();
  }

  const first = request('family=Go2&sn=' + dog.sn);
  const second = request('family=R1&timeout=10');
  await flush();
  assert.equal(sockets.length, 1, 'scans share the reply port and must serialize');
  await advance(200);
  await advance(200);
  adapters = excluded;
  await advance(3000);
  assert.deepEqual(await first, { status: 200, robots: [dog] });
  const socket = sockets[0];
  assert.deepEqual(socket.joins, [['231.1.1.1', wired], ['231.1.1.1', lan]]);
  assert.deepEqual(socket.sends, [wired, lan, wired, lan, wired, lan].map(route => ({
    route, port: 10131, group: '231.1.1.1', payload: { name: 'unitree_dapengche', sn: dog.sn },
  })));
  await advance(10);
  assert.deepEqual(await second, { status: 200, robots: [explorer] });
  assert.deepEqual(sockets[1].sends, ['231.1.1.2', '239.255.1.1'].map(group => ({
    route: undefined, group, port: 10131, payload: { name: 'unitree_dapengche' },
  })), 'no eligible LAN uses one default route and both Explorer groups');

  failBind = true;
  assert.equal((await request('')).status, 500);
  failBind = false;
  const recovered = request('timeout=5');
  await flush();
  await advance(5);
  assert.deepEqual(await recovered, { status: 200, robots: [dog, other] });
  assert.ok(sockets.every(s => s.port === 10134 && s.closed === 1));
  assert.equal(timers.size, 0, 'no pending retries or deadlines');
}
console.log('PASS: desktop discovery on multiple LANs, default route, filters, queue and cleanup. Mock sockets only.');
