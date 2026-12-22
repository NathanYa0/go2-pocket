import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseDogs, provisionDogs } from './provision-ios-dogs.mjs';

const key = 'aB'.repeat(16);
const bluetooth = 'Go2_54321';
const dogs = parseDogs(`
  DOG2_NAME="  Coco  "
  DOG2_AES_KEY=${key}
  DOG2_DEVICE=" ${bluetooth} "
  UNRELATED=ignored
  DOG_NAME=Buddy
  DOG_AES_KEY=${'c'.repeat(32)}
`);
assert.deepEqual(dogs, [{ name: 'Coco', key, device: bluetooth }, { name: 'Buddy', key: 'c'.repeat(32) }]);
assert.equal(parseDogs(`DOG_DEVICE=Go2_A1b2C\nDOG_NAME=Coco\nDOG_AES_KEY=${key}`)[0].device, 'Go2_A1b2C');
for (const text of [
  '', 'DOG2_NAME=Coco', `DOG3_AES_KEY=${key}`,
  'DOG2_NAME=Coco\nDOG2_AES_KEY=invalid',
  `DOG_NAME="${'a'.repeat(81)}"\nDOG_AES_KEY=${key}`,
  `DOG1_NAME=Coco\nDOG2_NAME=cOCo\nDOG1_AES_KEY=${key}\nDOG2_AES_KEY=${key}`,
  `DOG3_DEVICE=${bluetooth}`,
  `DOG1_NAME=Coco\nDOG2_NAME=Buddy\nDOG1_AES_KEY=${key}\nDOG2_AES_KEY=${key}\nDOG1_DEVICE=Go2_AB12\nDOG2_DEVICE=Go2_ab12`,
  ...['', 'Go2_', 'Go2_bad device', 'Unitree_remote', 'Go2_../etc', 'Go2_' + '1'.repeat(28)]
    .map(value => `DOG2_NAME=Coco\nDOG2_AES_KEY=${key}\nDOG2_DEVICE="${value}"`),
]) assert.throws(() => parseDogs(text), error =>
  ![key, 'Coco', bluetooth].some(value => error.message.includes(value)));

const device = 'fixture-device', bundle = 'fixture.app';
const option = (args, flag) => args[args.indexOf(flag) + 1];
let payload, path, attempts = 0;
await provisionDogs(dogs, device, bundle, args => {
  assert.equal(option(args, '--device'), device);
  assert.ok(!args.join(' ').includes(key));
  assert.ok(!args.join(' ').includes('Coco'));
  assert.ok(!args.join(' ').includes(bluetooth));
  if (args[0] === 'process') {
    assert.deepEqual(args, ['process', 'launch', '--device', device, '--terminate-existing', bundle]);
    assert.equal(existsSync(path), false);
    return true;
  }
  assert.equal(option(args, '--domain-type'), 'appDataContainer');
  assert.equal(option(args, '--domain-identifier'), bundle);
  if (args[1] === 'to') {
    path = option(args, '--source');
    assert.equal(option(args, '--destination'), 'tmp/go2-dogs.json');
    assert.equal(statSync(path).mode & 0o777, 0o600);
    payload = JSON.parse(readFileSync(path, 'utf8'));
    assert.deepEqual(payload.dogs, dogs);
  } else {
    assert.equal(option(args, '--source'), 'tmp/go2-dogs-receipt.json');
    const requestId = ++attempts === 1 ? 'stale' : payload.requestId.toUpperCase();
    // Reject both a legacy receipt without device support and a wrong mapping count.
    const deviceCount = [1, undefined, 2, 1][attempts - 1];
    writeFileSync(option(args, '--destination'), JSON.stringify({ requestId, count: dogs.length, deviceCount }));
  }
  return true;
});
assert.equal(attempts, 4);
assert.equal(existsSync(dirname(path)), false);
let queued = 0;
await provisionDogs(dogs, device, bundle, args => {
  queued++;
  assert.deepEqual(args.slice(0,2), ['copy', 'to']);
  path = option(args, '--source');
  const staged = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(staged.devicesOnly, true);
  assert.deepEqual(staged.dogs, [{ name: 'Coco', device: bluetooth }, { name: 'Buddy' }]);
  assert.ok(!JSON.stringify(staged).includes(key));
  return true;
}, true);
assert.equal(queued, 1);
assert.equal(existsSync(dirname(path)), false);
// A name/key-only transfer still works with an older build.
await provisionDogs([dogs[1]], device, bundle, args => {
  if (args[1] === 'to') payload = JSON.parse(readFileSync(option(args, '--source'), 'utf8'));
  if (args[1] === 'from') writeFileSync(option(args, '--destination'), JSON.stringify({ requestId: payload.requestId, count: 1 }));
  return true;
});
await assert.rejects(provisionDogs(dogs, device, bundle, args => {
  path = option(args, '--source');
  return false;
}), /Transfer failed/);
assert.equal(existsSync(dirname(path)), false);
console.log('PASS: named profiles, optional Bluetooth mappings, private staging, cleanup and verified import counts. No phone used.');
