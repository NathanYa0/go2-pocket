import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { parseDogs, ProvisionError } from '../server/dog-config.ts';

export { parseDogs };

function runDeviceCtl(args) {
  const result = spawnSync('xcrun', ['devicectl', 'device', ...args], {
    stdio: 'ignore', timeout: 15_000,
  });
  return result.status === 0;
}

export async function provisionDogs(dogs, device, bundle, run = runDeviceCtl, stageDevices = false) {
  const requestId = randomUUID();
  const deviceCount = dogs.filter(dog => dog.device !== undefined).length;
  const container = ['--device', device, '--domain-type', 'appDataContainer', '--domain-identifier', bundle];
  const dir = mkdtempSync(join(tmpdir(), 'go2-dogs-'));
  try {
    const file = join(dir, 'go2-dogs.json');
    const payload = stageDevices
      ? { requestId, devicesOnly: true, dogs: dogs.map(({ name, device }) => ({ name, device })) }
      : { requestId, dogs };
    writeFileSync(file, JSON.stringify(payload), { flag: 'wx', mode: 0o600 });
    const copied = run(['copy', 'to', ...container, '--source', file, '--destination', 'tmp/go2-dogs.json']);
    unlinkSync(file);
    if (!copied) throw new ProvisionError('Transfer failed. Check the installed app ID and unlock the connected phone, then retry.');
    if (stageDevices) return;
    if (!run(['process', 'launch', '--device', device, '--terminate-existing', bundle])) {
      throw new ProvisionError('The setup file reached the phone, but the app could not launch. Unlock the phone and check developer trust in Settings → General → VPN & Device Management. Open Go2 Pocket to import the file, or rerun this command to verify the import.');
    }

    // An old receipt can still be present while the WebView starts up.
    for (let i = 0; i < 8; i++) {
      await delay(750);
      const receipt = join(dir, `receipt-${i}.json`);
      if (!run(['copy', 'from', ...container, '--source', 'tmp/go2-dogs-receipt.json', '--destination', receipt])) continue;
      try {
        const result = JSON.parse(readFileSync(receipt, 'utf8'));
        if (result.requestId?.toLowerCase() === requestId && result.count === dogs.length &&
            (result.deviceCount ?? 0) === deviceCount) return;
      } catch { /* Retry a missing or incomplete receipt without printing its contents. */ }
    }
    throw new ProvisionError('Could not confirm Keychain import. Check the installed build and rerun with the phone unlocked.');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const usage = 'Usage: node scripts/provision-ios-dogs.mjs --device <UDID> --bundle-id <app ID> [--stage-devices]';
    let args;
    try {
      args = parseArgs({ options: { device: { type: 'string' }, 'bundle-id': { type: 'string' }, 'stage-devices': { type: 'boolean' } } }).values;
    } catch { throw new ProvisionError(usage); }
    const { device, 'bundle-id': bundle } = args;
    if (!device || !bundle || device.startsWith('-') || bundle.startsWith('-')) throw new ProvisionError(usage);
    const dogs = parseDogs(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
    const queued = args['stage-devices'];
    await provisionDogs(dogs, device, bundle, runDeviceCtl, queued);
    if (queued) console.log('Queued Bluetooth mappings for next launch. No keys were transferred.');
    else console.log(`Verified ${dogs.length} dog profile(s) and ${dogs.filter(dog => dog.device).length} Bluetooth mapping(s) in the iPhone Keychain.`);
  } catch (error) {
    console.error(error instanceof ProvisionError ? error.message : 'Unable to read .env or stage the iOS dog profiles.');
    process.exitCode = 1;
  }
}
