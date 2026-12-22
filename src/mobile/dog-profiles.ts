import { Capacitor, registerPlugin } from '@capacitor/core';
import { fullRobotSerial, validRobotIp, type FoundRobot } from '../connection/auto-discovery';
import { DEFAULT_AP_IP } from '../connection/modes';
import type { Go2Greeting } from '../connection/go2-greeting';
import { homeNetworkIp } from '../connection/network-scan';
import { robotNetwork } from './native-device';

export interface DogProfile { id: string; name: string; device?: string }

const profiles = registerPlugin<{
  list(): Promise<{ dogs: DogProfile[] }>;
  getKey(options: { id: string }): Promise<{ key: string }>;
  findWifi(options: { id: string; phoneIp: string; requestId: string }): Promise<{ ip: string }>;
  cancelWifi(options: { requestId: string }): Promise<void>;
}>('DogProfiles');

function localDesktop(): boolean {
  return import.meta.env?.DEV && Capacitor.getPlatform() === 'web' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
}

function desktopRequest(route: 'list' | 'greeting' | 'find', input: object, signal?: AbortSignal) {
  return fetch('/go2-dogs/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    signal, redirect: 'error', mode: 'same-origin', credentials: 'omit', cache: 'no-store',
  });
}

// Only public metadata goes into the picker. On desktop the project key
// stays inside the local server for the entire connection.
export let dogProfiles: readonly DogProfile[] = [];
export async function loadDogProfiles(): Promise<void> {
  const desktop = localDesktop();
  if (!desktop && Capacitor.getPlatform() !== 'ios') return;
  try {
    const result: { dogs: DogProfile[] } = desktop
      ? await (await desktopRequest('list', {}, AbortSignal.timeout(2500))).json()
      : await profiles.list();
    dogProfiles = result.dogs.map(({ id, name, device }) => ({ id, name, device }));
  } catch {
    dogProfiles = [];
    console.warn(desktop ? 'Could not load local dogs. Check the development server.'
      : 'Could not load saved dogs. Unlock the iPhone and reopen Go2 Pocket.');
  }
}

export function isDesktopDog(id: string): boolean {
  return localDesktop() && dogProfiles.some(dog => dog.id === id);
}

export async function desktopDogGreeting(id: string, ip: string, signal?: AbortSignal): Promise<Go2Greeting | null> {
  if (!isDesktopDog(id)) throw new Error('Select a saved dog first.');
  const response = await desktopRequest('greeting', { id, ip }, signal);
  if (response.status === 504) return null;
  if (response.status === 400) throw new Error('Use a robot address on the same local network as this computer.');
  if (response.status === 409) throw new Error('The saved key didn’t match this Go2. Check the selected dog and address.');
  if (response.status === 422) throw new Error('This Go2 does not request a saved key. Choose “Account or manual key”.');
  if (!response.ok) throw new Error('Could not load this dog. Check the local server and reload Go2 Pocket.');
  const { publicKey, pathEnding } = await response.json();
  if (typeof publicKey !== 'string' || !publicKey || !/^\d{5}$/.test(pathEnding)) throw new Error('Invalid Go2 greeting.');
  return { publicKey, pathEnding };
}

export function desktopAddressHint(): string {
  const ip = localDesktop() ? import.meta.env.VITE_GO2_IP || '' : '';
  return homeNetworkIp(ip) && ip !== DEFAULT_AP_IP ? ip : '';
}

/** A Bluetooth name is a selection hint only. Never use a suffix, a
 * nickname or an advertisement as proof of the robot's identity. */
export function dogForDevice(device: string): DogProfile | undefined {
  const label = device.trim().toLowerCase();
  if (!label) return;
  return dogProfiles.find(dog => dog.device?.toLowerCase() === label);
}

export async function readDogKey(id: string): Promise<string> {
  const { key } = await profiles.getKey({ id });
  if (!/^[a-f0-9]{32}$/i.test(key)) throw new Error('Invalid saved dog key.');
  return key;
}

/** Ask the phone to authenticate the selected dog locally if UDP is silent. */
export async function findDogService(id: string, phoneIp: string, signal: AbortSignal): Promise<string> {
  if (signal.aborted || !id || Capacitor.getPlatform() !== 'ios') return '';
  const requestId = Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-');
  const cancel = () => void profiles.cancelWifi({ requestId }).catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const { ip } = await profiles.findWifi({ id, phoneIp, requestId });
    return signal.aborted ? '' : ip;
  } finally { signal.removeEventListener('abort', cancel); }
}

/** Local Network can also locate a previously provisioned dog when the
 * setup wizard has been closed and no Bluetooth connection is available. */
export async function findSavedDogIp(id: string, signal: AbortSignal): Promise<string> {
  if (signal.aborted || !id) return '';
  if (isDesktopDog(id)) {
    const response = await desktopRequest('find', { id }, signal);
    if (response.status === 429) throw new Error('Another Go2 search is running. Try again in a moment.');
    if (!response.ok) throw new Error('Could not search Wi-Fi. Reload Go2 Pocket or enter the address directly.');
    const { ip } = await response.json();
    return !signal.aborted && typeof ip === 'string' && homeNetworkIp(ip) && ip !== DEFAULT_AP_IP ? ip : '';
  }
  if (Capacitor.getPlatform() !== 'ios') return '';
  const { ip: before } = await robotNetwork.wifiAddress();
  if (!validRobotIp(before)) throw new Error('Join the same Wi-Fi as your dog first.');
  const ip = await findDogService(id, before, signal);
  if (signal.aborted || !ip || ip === before || ip === DEFAULT_AP_IP || !validRobotIp(ip)) return '';
  return before === (await robotNetwork.wifiAddress()).ip && !signal.aborted ? ip : '';
}

export function preferredDog(): string | null {
  try {
    const last = localStorage.getItem('go2.lastDogId');
    if (last !== null && (last === '' || dogProfiles.some(dog => dog.id === last))) return last;
  } catch { /* Storage is optional. */ }
  return dogProfiles.length === 1 ? dogProfiles[0].id : null;
}

// A nickname is not a serial number. Keep each dog's validated LAN address
// separate from the cloud and manual connection history.
export function dogAddress(id: string): FoundRobot {
  try {
    const address = JSON.parse(localStorage.getItem('go2.dogAddress.' + id) || 'null');
    if (typeof address?.ip === 'string' && validRobotIp(address.ip) && address.ip !== DEFAULT_AP_IP) {
      return { ip: address.ip, sn: typeof address.sn === 'string' && fullRobotSerial(address.sn) ? address.sn : '' };
    }
  } catch { /* Discover again if the record isn't usable. */ }
  return { ip: '', sn: '' };
}

export function rememberDog(id: string, address?: FoundRobot): void {
  try {
    localStorage.setItem('go2.lastDogId', id);
    if (id && address && validRobotIp(address.ip) && address.ip !== DEFAULT_AP_IP) {
      localStorage.setItem('go2.dogAddress.' + id, JSON.stringify({ ip: address.ip, sn: address.sn }));
    }
  } catch { /* A storage error must not interrupt a connection. */ }
}
