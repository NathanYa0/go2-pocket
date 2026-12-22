import { Capacitor } from '@capacitor/core';
import { nativeBle } from './native-ble';

async function request(route: string, data: object, signal?: AbortSignal): Promise<any> {
  const response = await fetch('/go2-dogs/bt-' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    signal, redirect: 'error', mode: 'same-origin', credentials: 'omit', cache: 'no-store',
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Bluetooth setup failed.');
  return result;
}

export function setupBluetooth(id: string) {
  if (Capacitor.isNativePlatform()) return nativeBle;
  return {
    scanDogs: async (signal: AbortSignal) => (await request('scan', { id }, signal)).robots as { address: string; name: string; rssi: number | null }[],
    identifyDog: async (address: string, _id: string, signal: AbortSignal) =>
      (await request('identify', { id, address }, signal)).sn as string,
    joinDogWifi: async (details: { address: string; dogProfileId: string; sn: string; ssid: string; password: string; country: string }, signal: AbortSignal) => {
      await request('join', { ...details, id }, signal);
    },
    releaseDog: async (_address: string) => { await request('release', { id }); },
  };
}
