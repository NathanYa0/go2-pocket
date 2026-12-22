import { parseEnv } from 'node:util';

export class ProvisionError extends Error {}

export function parseDogs(text: string) {
  const env = parseEnv(text);
  const slots = new Set<string>();
  for (const variable of Object.keys(env)) {
    const match = /^(DOG\d*)_(?:NAME|AES_KEY|DEVICE)$/.exec(variable);
    if (match) slots.add(match[1]);
  }
  if (!slots.size) throw new ProvisionError('Add DOG2_NAME and DOG2_AES_KEY to the project .env.');
  const names = new Set<string>();
  const devices = new Set<string>();
  return [...slots].map(slot => {
    const name = env[`${slot}_NAME`]?.trim() ?? '';
    const key = env[`${slot}_AES_KEY`]?.trim() ?? '';
    if (!name || [...name].length > 80 || !/^[0-9a-f]{32}$/i.test(key)) {
      throw new ProvisionError(`Check ${slot}_NAME (1–80 characters) and ${slot}_AES_KEY (32 hex digits).`);
    }
    const label = name.normalize().toLowerCase();
    if (names.has(label)) throw new ProvisionError('Give each dog a distinct name in .env.');
    names.add(label);
    const device = env[`${slot}_DEVICE`]?.trim();
    if (device === undefined) return { name, key };
    if (!/^Go2_[A-Za-z0-9]{1,27}$/.test(device)) {
      throw new ProvisionError(`Check ${slot}_DEVICE. Use the Bluetooth name, for example Go2_12345.`);
    }
    if (devices.has(device.toLowerCase())) throw new ProvisionError('Give each dog a distinct Bluetooth device in .env.');
    devices.add(device.toLowerCase());
    return { name, key, device };
  });
}
