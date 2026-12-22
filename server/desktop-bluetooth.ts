import { diagnostic } from './diagnostics';

interface Dog { id: string; key: string; device?: string }
type Reply = { status: number; body: Record<string, unknown> };
type Bridge = (path: string, body?: object, post?: boolean) => Promise<any>;

async function bridge(path: string, body?: object, post = false): Promise<any> {
  try {
    const response = await fetch('http://127.0.0.1:5051' + path, {
      method: post ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(45000),
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw Error();
    return await response.json();
  } catch {
    throw new Error('Bluetooth service unavailable or operation failed. Start scripts/open-go2.sh in iTerm, allow Bluetooth, and retry.');
  }
}

/** Reuse the existing BLE service and saved credentials. Never expose keys
 * to the browser or send Wi-Fi settings before a fresh identity check. */
export function desktopBluetooth(call: Bridge = bridge) {
  let busy = false;
  let verified: { id: string; address: string; sn: string } | undefined;
  async function release() {
    const owned = verified; verified = undefined;
    if (!owned) return;
    const state = await call('/status');
    if (state.address === owned.address) await call('/disconnect', undefined, true);
  }
  async function identify(dog: Dog, address: string): Promise<string> {
    if (!dog.device) throw new Error('Add this dog’s Bluetooth DEVICE name to .env before automatic setup.');
    const state = await call('/status');
    if (state.connected && state.address !== address) throw new Error('Another Bluetooth device is connected. Disconnect it first.');
    const scan = await call('/scan?timeout=4');
    if (!scan.robots?.some((r: any) => r.address === address && r.name?.toLowerCase() === dog.device!.toLowerCase()))
      throw new Error('The Bluetooth device does not match the selected dog. Scan again.');
    try {
      await call('/connect?address=' + encodeURIComponent(address), undefined, true);
      const result = await call('/v3/aes-key?key=' + encodeURIComponent(dog.key), undefined, true);
      if (!result.armed) throw Error();
      const info = await call('/info');
      if (info.address !== address || !/^[A-Za-z0-9]{16}$/.test(info.sn_gcm ?? '')) throw Error();
      return info.sn_gcm;
    } catch {
      await call('/disconnect', undefined, true).catch(() => {});
      throw new Error('Could not verify the selected dog over Bluetooth. Check its saved profile and try again.');
    }
  }
  return async (route: string, input: any, dog: Dog, cancelled: () => boolean): Promise<Reply> => {
    if (busy) return { status: 409, body: { error: 'Bluetooth setup is busy. Wait for it to finish, then retry.' } };
    busy = true;
    try {
      if (cancelled()) throw new Error('Bluetooth setup cancelled.');
      if (route === '/bt-scan') {
        await release();
        if (!dog.device) throw new Error('Add this dog’s Bluetooth DEVICE name to .env first.');
        const result = await call('/scan?timeout=4');
        const robots = (result.robots ?? []).filter((r: any) => r.name?.toLowerCase() === dog.device!.toLowerCase())
          .map((r: any) => ({ address: r.address, name: r.name, rssi: r.rssi ?? null }));
        return { status: 200, body: { robots } };
      }
      if (route === '/bt-identify') {
        await release();
        if (typeof input.address !== 'string' || input.address.length > 100) throw new Error('Choose a Bluetooth device.');
        const sn = await identify(dog, input.address);
        verified = { id: dog.id, address: input.address, sn };
        if (cancelled()) { await release(); throw new Error('Bluetooth setup cancelled.'); }
        return { status: 200, body: { sn } };
      }
      if (route === '/bt-release') {
        if (verified?.id === dog.id) await release();
        return { status: 200, body: {} };
      }
      const session = verified;
      if (!session || session.id !== dog.id || session.address !== input.address || session.sn !== input.sn)
        throw new Error('Verify this dog over Bluetooth again before changing Wi-Fi.');
      const { ssid, password, country } = input;
      if (typeof ssid !== 'string' || !ssid.trim() || Buffer.byteLength(ssid) > 32 || typeof password !== 'string'
        || Buffer.byteLength(password) < 8 || Buffer.byteLength(password) > 63 || /[\0\r\n]/.test(ssid + password)
        || typeof country !== 'string' || !/^[A-Z]{2}$/.test(country)) throw new Error('Check the Wi-Fi name, password, and country.');
      const state = await call('/status');
      const info = await call('/info');
      if (!state.connected || state.address !== session.address || info.sn_gcm !== session.sn)
        throw new Error('Bluetooth connection changed. Verify your dog again.');
      if (cancelled()) throw new Error('Bluetooth setup cancelled.');
      const result = await call('/wifi', { ssid, password, country, ap_mode: false }, true);
      if (result.success !== true || result.error) throw new Error('Go2 did not confirm joining Wi-Fi. Check the details and retry.');
      await release().catch(() => {});
      return { status: 200, body: { success: true } };
    } catch (error) {
      // All errors above are controlled messages; bridge never returns raw errors.
      return { status: 400, body: { error: error instanceof Error ? error.message : 'Bluetooth setup failed.' } };
    } finally {
      diagnostic('bluetooth_setup_finished', { operation: route.slice(1), cancelled: cancelled() });
      busy = false;
    }
  };
}
