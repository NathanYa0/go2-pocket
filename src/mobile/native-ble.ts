/** Native iOS / Android Bluetooth transport behind the UI's API contract.
 * No Mac, Python server or localhost WebSocket is used on either phone.
 */
import { BleClient, type ScanResult } from '@capacitor-community/bluetooth-le';
import { fullRobotSerial } from '../connection/auto-discovery';
import { dogForDevice, dogProfiles, readDogKey } from './dog-profiles';
import { android } from './native-device';
import { MAGIC, encode, decode, inner, cfb, probe, gcm, decryptGcm, parseRemote } from './ble-protocol';

const FFE = { service: '0000ffe0-0000-1000-8000-00805f9b34fb',
  write: '0000ffe2-0000-1000-8000-00805f9b34fb', notify: '0000ffe1-0000-1000-8000-00805f9b34fb' };
const NUS = { service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
  write: '6e400002-b5a3-f393-e0a9-e50e24dcca9e', notify: '6e400003-b5a3-f393-e0a9-e50e24dcca9e' };
type Topic = 'status' | 'adapters' | 'remote_state';
type DogSession = { address: string; dogProfileId: string; sn: string };
type DogWifi = DogSession & { ssid: string; password: string; country: string };
type ScanDevice = { address: string; name: string; rssi: number | null };
class WifiSetupError extends Error {}
class BluetoothVerificationError extends Error {}
function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Bluetooth setup cancelled.', 'AbortError');
}
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const dataview = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export class NativeBle {
  private initialized = false;
  private devices = new Map<string, ScanResult>();
  private listeners = new Map<Topic, Set<(data: any) => void>>();
  private robot = { connected: false, address: '', protocol: '' };
  private remote = { connected: false, address: '', name: '' };
  private transport = FFE;
  private writeWithoutResponse = false;
  private key = '';
  private keyArmed = false;
  private unreadableReply = false;
  private version: number | null = null;
  private serial = '';
  private f1Serial = '';
  private keyBlob = '';
  private chunks = new Map<number, Map<number, Uint8Array>>();
  private replies = new Map<number, { sequence: number; raw: Uint8Array }>();
  private sequence = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private operationSignal?: AbortSignal;
  private connectionId = 0;
  private verifiedDog?: DogSession;
  private lastRemote = 0;
  private remoteState: ReturnType<typeof parseRemote> | null = null;

  constructor(private client = BleClient, monitor = true, private getDogKey = readDogKey) {
    if (!monitor || typeof window === 'undefined') return;
    setInterval(() => {
      if (this.remote.connected && Date.now()-this.lastRemote > 1000) {
        this.remote.connected = false;
        this.remoteState = null;
        window.dispatchEvent(new Event('go2-remote-lost'));
        void this.client.disconnect(this.remote.address).catch(() => {});
        this.emit('status', this.status());
      }
    }, 250);
  }

  // Scans, setup and the existing API share a single BLE notification channel.
  private enqueue<T>(action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const pending = this.queue.then(async () => {
      this.operationSignal = signal;
      try { return await action(); }
      finally { this.operationSignal = undefined; }
    });
    this.queue = pending.catch(() => {});
    return pending;
  }

  scanDogs(signal: AbortSignal): Promise<ScanDevice[]> {
    return this.enqueue(async () => {
      checkAbort(signal);
      // A connected Go2 may no longer advertise. Only offer that device
      // until the user disconnects it in Bluetooth & Wi-Fi.
      if (this.robot.connected) {
        const { address } = this.robot;
        const seen = this.devices.get(address);
        return [{ address, name: seen?.localName || seen?.device.name || 'Go2', rssi: seen?.rssi ?? null }];
      }
      const { robots } = await this.scan(4000, signal);
      return robots.map(({ address, name, rssi }) => ({ address, name, rssi }));
    }, signal);
  }

  identifyDog(address: string, dogProfileId: string, signal: AbortSignal): Promise<string> {
    return this.enqueue(async () => {
      checkAbort(signal);
      if (!address || !dogProfileId) throw new Error('Choose a dog and its Bluetooth device first.');
      if (this.robot.connected && this.robot.address !== address) {
        throw new Error('Disconnect the current Bluetooth robot before selecting another Go2.');
      }
      // Enforce the selection here as well as in the UI. Never try another
      // saved key if the advertisement belongs to a different dog.
      const selected = dogProfiles.find(dog => dog.id === dogProfileId);
      const seen = this.devices.get(address);
      const matched = dogForDevice(seen?.localName || seen?.device.name || '');
      if ((selected?.device || matched) && matched?.id !== dogProfileId) {
        throw new Error('This Bluetooth device does not match the selected dog. Scan again.');
      }
      let message = 'Could not connect to Go2 over Bluetooth. Move closer and try again.';
      let connected = false;
      try {
        // Even the same device must prove its identity in a fresh session.
        await this.connectRobot(address);
        connected = true;
        message = 'Go2 did not confirm V3 Bluetooth support. Reconnect and try again.';
        if (this.version === null) {
          await this.write(probe(0xf1));
          await this.wait(() => this.version !== null, 2500);
        }
        checkAbort(signal);
        message = 'Could not load the saved key. Unlock the iPhone and try again.';
        const key = await this.getDogKey(dogProfileId);
        message = 'Bluetooth verification could not start. Disconnect other controllers and scan again.';
        await this.setKey(key);
        // GET_SN after authentication yields sn_gcm. Never use the partial F1 ID.
        message = 'Go2 did not confirm its full serial number. Reconnect and try again.';
        await this.command(2);
        checkAbort(signal);
        if (!this.keyArmed || this.robot.address !== address || !fullRobotSerial(this.serial)) throw new Error();
        this.verifiedDog = { address, dogProfileId, sn: this.serial };
        return this.serial;
      } catch (error) {
        const lost = connected && !this.robot.connected;
        if (connected && this.robot.address === address) await this.closeDog(address);
        checkAbort(signal);
        if (lost) throw new Error('Go2 disconnected during verification. Move closer and scan again.');
        if (error instanceof BluetoothVerificationError) throw error;
        throw new Error(message);
      }
    }, signal);
  }

  joinDogWifi({ address, dogProfileId, sn, ssid, password, country }: DogWifi, signal: AbortSignal): Promise<void> {
    const session = this.verifiedDog;
    return this.enqueue(async () => {
      if (!session || session !== this.verifiedDog || session.address !== address ||
          session.dogProfileId !== dogProfileId || session.sn !== sn || this.serial !== sn ||
          this.robot.address !== address || !this.robot.connected || !this.keyArmed || this.version === null) {
        checkAbort(signal);
        throw new Error('Verify the selected dog over Bluetooth again before sending Wi-Fi settings.');
      }
      try {
        checkAbort(signal);
        const result = await this.wifi({ ssid, password, country, ap_mode: false });
        checkAbort(signal);
        if (!result.success || !result.details.ready) {
          throw new WifiSetupError(result.error || 'Go2 could not join Wi-Fi. Check the network name and password.');
        }
      } catch (error) {
        if (this.verifiedDog === session && (signal.aborted || !(error instanceof WifiSetupError))) {
          await this.closeDog(address);
        }
        checkAbort(signal);
        if (error instanceof WifiSetupError) throw error;
        // Native errors may include packet data. Keep these out of UI and logs.
        throw new Error('Bluetooth could not confirm the Wi-Fi change. Check Go2’s connection before retrying.');
      }
    }, signal);
  }

  releaseDog(address: string): Promise<void> {
    const session = this.verifiedDog;
    return this.enqueue(async () => {
      if (session?.address === address && session === this.verifiedDog) await this.closeDog(address);
    });
  }

  private async closeDog(address: string) {
    this.resetRobot();
    await this.client.disconnect(address).catch(() => {});
  }

  subscribe(topic: Topic, cb: (data: any) => void): () => void {
    const set = this.listeners.get(topic) || new Set(); this.listeners.set(topic, set); set.add(cb);
    queueMicrotask(() => {
      if (!set.has(cb)) return;
      if (topic === 'status') cb(this.status());
      if (topic === 'adapters') cb(this.adapters());
    });
    return () => { set.delete(cb); };
  }
  private emit(topic: Topic, data: unknown): void { this.listeners.get(topic)?.forEach(cb => cb(data)); }
  private status() { return { robot: { ...this.robot }, remote: { ...this.remote } }; }
  private adapters() {
    const name = android ? 'android' : 'iphone';
    return { current: name, adapters: [{ name, address: android ? 'Android Bluetooth' : 'CoreBluetooth', up: true, powered: true }] };
  }
  private async init() {
    if (this.initialized) return;
    await this.client.initialize({ androidNeverForLocation: true }); this.initialized = true;
  }
  private async scan(timeout: number, signal?: AbortSignal) {
    await this.init();
    checkAbort(signal);
    const devices = this.devices = new Map<string, ScanResult>();
    await this.client.requestLEScan({}, r => {
      const name = r.localName || r.device.name || '';
      if (/^(Go2_|Unitree)/.test(name)) devices.set(r.device.deviceId, r);
    });
    try {
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, Math.min(15_000, Math.max(1000, timeout)));
        if (signal?.aborted) done();
        else signal?.addEventListener('abort', done, { once: true });
      });
    }
    finally { await this.client.stopLEScan(); }
    checkAbort(signal);
    const robots: ScanDevice[] = [], remotes: ScanDevice[] = [];
    devices.forEach((r, address) => {
      const name = r.localName || r.device.name || '';
      const uuids = (r.device.uuids || []).map(v => v.toLowerCase());
      const item = { name, address, rssi: r.rssi ?? null,
        protocol: uuids.includes(NUS.service) ? 'nus' : 'ffe0' };
      (name.startsWith('Unitree') ? remotes : robots).push(item);
    });
    return { robots, remotes };
  }
  private resetRobot() {
    this.connectionId++;
    this.verifiedDog = undefined;
    this.robot = { connected: false, address: '', protocol: '' };
    this.key = ''; this.version = null; this.serial = ''; this.f1Serial = ''; this.keyBlob = '';
    this.keyArmed = false; this.unreadableReply = false;
    this.chunks.clear(); this.replies.clear(); this.emit('status', this.status());
  }
  private async connectRobot(address: string) {
    await this.init();
    checkAbort(this.operationSignal);
    if (this.robot.connected) await this.client.disconnect(this.robot.address);
    this.resetRobot();
    checkAbort(this.operationSignal);
    const connection = this.connectionId;
    await this.client.connect(address, () => {
      if (connection === this.connectionId) this.resetRobot();
    });
    try {
      checkAbort(this.operationSignal);
      // Android starts at MTU 23; encrypted V3 setup packets need more space.
      // Android 14+ requests 517 for the first MTU exchange (plugin defaults).
      if (android && await this.client.getMtu(address) < 104) {
        throw new Error('Bluetooth packet size is too small. Disconnect and reconnect Go2.');
      }
      const services = await this.client.getServices(address);
      checkAbort(this.operationSignal);
      if (connection !== this.connectionId) throw new Error('Bluetooth disconnected.');
      const transport = [NUS, FFE].find(candidate => {
        const chars = services.find(s => s.uuid.toLowerCase() === candidate.service)?.characteristics ?? [];
        return chars.some(c => c.uuid.toLowerCase() === candidate.write && (c.properties.write || c.properties.writeWithoutResponse))
          && chars.some(c => c.uuid.toLowerCase() === candidate.notify && (c.properties.notify || c.properties.indicate));
      });
      if (!transport) throw new Error('No usable Unitree Bluetooth service was found.');
      this.transport = transport;
      const characteristic = services.find(s => s.uuid.toLowerCase() === transport.service)!.characteristics.find(c => c.uuid.toLowerCase() === transport.write)!;
      this.writeWithoutResponse = !characteristic.properties.write;
      this.robot = { connected: true, address, protocol: this.transport === NUS ? 'nus' : 'ffe0' };
      await this.client.startNotifications(address, this.transport.service, this.transport.notify, value => {
        if (connection !== this.connectionId || this.operationSignal?.aborted) return;
        this.notify(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      });
      const seq = this.sequence;
      await this.write(cfb(inner(1, encode('unitree'), [1,1])));
      try { await this.wait(() => this.version !== null || this.hasReply(1, seq), 5000); }
      catch { await this.write(probe(0xf1)); await this.wait(() => this.version !== null, 2500); }
      this.emit('status', this.status()); return { ...this.robot };
    } catch (error) { await this.client.disconnect(address).catch(() => {}); this.resetRobot(); throw error; }
  }
  private async write(packet: Uint8Array) {
    const connection = this.connectionId;
    const signal = this.operationSignal;
    checkAbort(signal);
    if (!this.robot.connected) throw new Error('Connect to your robot over Bluetooth first.');
    const mtu = await this.client.getMtu(this.robot.address);
    checkAbort(signal);
    if (connection !== this.connectionId || (this.verifiedDog && this.verifiedDog.sn !== this.serial)) {
      throw new Error('Bluetooth connection changed.');
    }
    if (packet.length > mtu-3) throw new BluetoothVerificationError('The Bluetooth connection cannot carry a full setup packet. Disconnect and scan again.');
    if (this.writeWithoutResponse) await this.client.writeWithoutResponse(this.robot.address, this.transport.service, this.transport.write, dataview(packet));
    else await this.client.write(this.robot.address, this.transport.service, this.transport.write, dataview(packet));
  }
  private hasReply(op: number, after: number) { return (this.replies.get(op)?.sequence || 0) > after; }
  private async wait(predicate: () => boolean, timeout = 5000) {
    const deadline = Date.now()+timeout;
    for (;;) {
      checkAbort(this.operationSignal);
      if (!this.robot.connected) throw new Error('Bluetooth disconnected.');
      if (predicate()) return;
      if (Date.now() >= deadline) throw new Error('The robot did not reply over Bluetooth. Please try again.');
      await sleep(20);
    }
  }
  private storeChunk(op: number, index: number, total: number, data: Uint8Array): Uint8Array | null {
    if (index < 1 || total < 1 || index > total || total > 100) return null;
    const bucket = this.chunks.get(op) || new Map(); this.chunks.set(op, bucket); bucket.set(index, data);
    if (bucket.size !== total || !Array.from({length: total}, (_,i) => bucket.has(i+1)).every(Boolean)) return null;
    const joined = Uint8Array.from(Array.from({length: total}, (_,i) => [...bucket.get(i+1)!]).flat());
    this.chunks.delete(op); return joined;
  }
  private notify(raw: Uint8Array) {
    if (raw.length >= 7 && MAGIC.every((b,i) => raw[i] === b)) {
      if (raw[5] === 0xf1) {
        this.version = raw[6];
        if (raw.length > 13) this.f1Serial = decode(raw.slice(13, Math.min(raw.length-1, 13+raw[12])));
      } else if (raw[5] === 0xf2 && raw.length >= 9) {
        const full = this.storeChunk(0xf2, raw[6], raw[7], raw.slice(8, -1));
        if (full) this.keyBlob = decode(full);
      }
      return;
    }
    const plain = this.key && this.version !== null ? decryptGcm(raw, this.key) : cfb(raw, true);
    if (!plain && this.key && raw[0] === 12) this.unreadableReply = true;
    if (!plain || plain.length < 4 || ![0x51,0x52].includes(plain[0])) return;
    if (plain[1] < 4 || plain[1] > plain.length) return;
    const op = plain[2];
    // Empty command echoes and copies of the outgoing timestamp are not
    // replies. Do not let one complete a wait before the robot responds.
    if (this.key) {
      if (op === 0x0b && plain[1] < 12) return;
      if (op === 0x0c && (plain[1] < 5 || (plain[0] === 0x52 && plain[1] !== 5))) return;
      if (op === 2 && plain[1] <= 4) return;
    }
    this.replies.set(op, { sequence: ++this.sequence, raw: plain });
    if (op === 2) {
      if (this.version !== null && this.key) this.serial = decode(plain.slice(3, plain[1]-1));
      else if (plain.length >= 6) {
        const full = this.storeChunk(2, plain[3], plain[4], plain.slice(5, plain[1]-1));
        if (full) this.serial = decode(full);
      }
    }
  }
  private async command(op: number, payload: Uint8Array = new Uint8Array(), chunk?: [number, number], timeout = 8000) {
    if (this.version !== null && !this.keyArmed) throw new Error('Unlock Wi-Fi setup with your linked Unitree account first.');
    const seq = this.sequence;
    const packet = inner(op, payload, chunk);
    await this.write(this.version !== null ? gcm(packet, this.key) : cfb(packet));
    await this.wait(() => this.hasReply(op, seq), timeout);
    return this.replies.get(op)!.raw;
  }
  private async info() {
    if (this.version === null || this.keyArmed) {
      this.serial = '';
      try {
        const seq = this.sequence; await this.command(2);
        await this.wait(() => !!this.serial && this.hasReply(2,seq));
      } catch { /* F1 serial remains available before a key is loaded */ }
    }
    let mac: string | null = null;
    if (this.version === null || this.keyArmed) {
      try { const reply = await this.command(7); const b = reply.slice(3, reply[1]-1);
        if (b.length === 6) mac = [...b].map(n => n.toString(16).padStart(2,'0')).join(':').toUpperCase();
      } catch { /* optional on firmware without AP MAC response */ }
    }
    return { serial_number: this.serial || this.f1Serial || null, ap_mac: mac, ...this.robot,
      f1_sn_partial: this.f1Serial, sn_gcm: this.key ? this.serial : null,
      sn_v1v2: this.version === null ? this.serial : null };
  }
  private async setKey(key: string) {
    if (!/^[a-f0-9]{32}$/i.test(key)) throw new Error('The device AES key must contain 32 hexadecimal characters.');
    await this.wait(() => this.version !== null);
    this.key = key; this.serial = ''; this.keyArmed = false; this.unreadableReply = false;
    const seq = this.sequence;
    let message = 'Could not send the Bluetooth verification request. Disconnect other controllers and scan again.';
    try {
      await this.write(gcm(inner(0x0b), key));
      message = 'Go2 did not answer the Bluetooth verification request. Check the saved key and disconnect other controllers.';
      await this.wait(() => this.hasReply(0x0b, seq));
      const timestamp = this.replies.get(0x0b)!.raw;
      const time = new DataView(timestamp.buffer, timestamp.byteOffset, timestamp.byteLength).getBigUint64(3, false);
      const reply = new Uint8Array(8);
      new DataView(reply.buffer).setBigUint64(0, time + 1n, false);
      const sentAfter = this.sequence;
      message = 'Could not send the Bluetooth verification reply. Move closer and scan again.';
      await this.write(gcm(inner(0x0c, reply), key));
      message = 'Go2 answered but did not confirm Bluetooth verification. Disconnect other controllers and scan again.';
      await this.wait(() => this.hasReply(0x0c, sentAfter));
      this.keyArmed = this.replies.get(0x0c)!.raw[3] === 1;
      if (!this.keyArmed) throw new BluetoothVerificationError('Go2 rejected Bluetooth verification. Check this dog’s saved key.');
      return { ok: true, armed: true, key_bytes: 16 };
    } catch (error) {
      this.key = ''; this.keyArmed = false;
      if (error instanceof BluetoothVerificationError) throw error;
      if (this.unreadableReply) message = 'The saved key could not verify the Bluetooth reply. Check the key for this dog.';
      throw new BluetoothVerificationError(message);
    }
  }
  private async wifi(body: { ssid: string; password: string; ap_mode?: boolean; country?: string }) {
    const ssid = encode(body.ssid), password = encode(body.password);
    if (ssid.length < 1 || ssid.length > 32 || password.length > 63 || /[\0\r\n]/.test(body.ssid+body.password)) throw new WifiSetupError('Check the Wi-Fi name and password length.');
    if (body.ap_mode && !/^[\x20-\x7e]{8,63}$/.test(body.password)) throw new Error('Use a hotspot password with 8–63 English letters, numbers or symbols.');
    const country = (body.country || 'CN').toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) throw new WifiSetupError('Enter a two-letter country code.');
    const details: Record<string, boolean> = {};
    let readyAfter = this.sequence;
    for (const [label, op, payload, chunked] of [
      ['mode', 3, Uint8Array.of(body.ap_mode ? 1 : 2), false],
      ['ssid', 4, ssid, true], ['password', 5, password, true],
      ['country', 6, this.version !== null ? Uint8Array.from([...encode(country), body.ap_mode ? 2 : 1])
        : Uint8Array.from([1,...encode(country),0]), false],
    ] as [string, number, Uint8Array, boolean][]) {
      let reply: Uint8Array;
      if (chunked && this.version === null) {
        const count = Math.max(1, Math.ceil(payload.length/14));
        const seq = this.sequence;
        for (let i=0;i<count;i++) {
          await this.write(cfb(inner(op,payload.slice(i*14,(i+1)*14),[i+1,count]))); await sleep(100);
        }
        await this.wait(() => this.hasReply(op,seq), 15000); reply = this.replies.get(op)!.raw;
      } else reply = await this.command(op, payload, chunked ? [1,1] : undefined, 15000);
      details[label] = reply[3] === 1;
      if (!details[label]) return { success: false, details, error: `The robot rejected ${label}.` };
      // READY from an earlier attempt cannot confirm a new network change.
      if (op === 6 && this.verifiedDog) readyAfter = this.replies.get(6)!.sequence;
    }
    if (this.version !== null) {
      try { await this.wait(() => this.hasReply(8,readyAfter), 40000); details.ready = this.replies.get(8)!.raw[3] === 1; }
      catch { return { success: false, details, error: 'Settings were sent, but the robot did not confirm within 40 seconds. Check its connection.' }; }
    }
    return { success: Object.values(details).every(Boolean), details, error: null };
  }
  private async connectRemote(address: string) {
    await this.init(); if (this.remote.connected) await this.client.disconnect(this.remote.address);
    const name = this.devices.get(address)?.localName || this.devices.get(address)?.device.name || 'Unitree';
    const lost = () => { this.remote.connected = false; this.remoteState = null;
      this.emit('status', this.status()); window.dispatchEvent(new Event('go2-remote-lost')); };
    await this.client.connect(address, lost);
    try {
      this.remote = { connected: true, address, name }; this.lastRemote = Date.now();
      await this.client.startNotifications(address, FFE.service, FFE.notify, value => {
        try { this.remoteState = parseRemote(new Uint8Array(value.buffer,value.byteOffset,value.byteLength));
          this.lastRemote = Date.now(); this.emit('remote_state', this.remoteState);
        } catch { /* corrupt frames are never forwarded */ }
      });
      await this.client.writeWithoutResponse(address, FFE.service, FFE.write, dataview(encode('59532b32')));
      this.emit('status', this.status()); return { ...this.remote };
    } catch (error) { await this.client.disconnect(address).catch(() => {}); lost(); throw error; }
  }
  async handle(url: URL, request: Request): Promise<Response> {
    const path = url.pathname.replace('/ble-api','');
    if (path === '/adapters') return Response.json(this.adapters());
    if (path === '/status') return Response.json(this.robot);
    if (path === '/remote/status') return Response.json(this.remote);
    if (path === '/remote/state') return Response.json(this.remoteState || {});
    const action = async () => {
      const address = url.searchParams.get('address') || '';
      if (this.verifiedDog && ['/connect', '/info', '/wifi', '/v3/aes-key', '/v3/version', '/v3/gcm-key'].includes(path)) {
        throw new Error('Finish the current Wi-Fi setup or disconnect Go2 first.');
      }
      if (path === '/scan') return this.scan(Number(url.searchParams.get('timeout') || 8)*1000);
      if (path === '/adapter') return { current: android ? 'android' : 'iphone' };
      if (path === '/connect') return this.connectRobot(address);
      if (path === '/disconnect') { if (this.robot.address) await this.client.disconnect(this.robot.address); this.resetRobot(); return { connected: false }; }
      if (path === '/info') return this.info();
      if (path === '/v3/aes-key') return this.setKey(url.searchParams.get('key') || '');
      if (path === '/v3/version') {
        if (this.version === null) { await this.write(probe(0xf1)); try { await this.wait(() => this.version !== null,2500); } catch { /* legacy */ } }
        return { version: this.version === null ? null : String(this.version), supported: this.version !== null };
      }
      if (path === '/v3/gcm-key') {
        this.keyBlob = ''; this.chunks.delete(0xf2); await this.write(probe(0xf2));
        try { await this.wait(() => !!this.keyBlob, 4000); } catch { /* legacy */ }
        return { key: this.keyBlob || null, supported: !!this.keyBlob };
      }
      if (path === '/wifi') return this.wifi(await request.json());
      if (path === '/remote/connect') return this.connectRemote(address);
      if (path === '/remote/disconnect') { if (this.remote.address) await this.client.disconnect(this.remote.address);
        this.remote = { connected: false, address: '', name: '' }; this.remoteState = null; this.emit('status',this.status());
        window.dispatchEvent(new Event('go2-remote-lost')); return { connected: false }; }
      throw new Error(`Unsupported Bluetooth operation: ${path}`);
    };
    try { return Response.json(await this.enqueue(action)); }
    catch (error) { return Response.json({ detail: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
  }
}
export const nativeBle = new NativeBle();
