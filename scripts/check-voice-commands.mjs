import assert from 'node:assert/strict';
import { build } from 'esbuild';
const { outputFiles } = await build({ entryPoints: ['src/ui/voice-command-parser.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { parseVoiceCommand, VOICE_ACTIONS } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
for (const action of Object.keys(VOICE_ACTIONS)) {
  assert.equal(parseVoiceCommand(`Go2, ${action}!`), action);
  assert.equal(parseVoiceCommand(`Go two ${action}.`), action);
  assert.equal(parseVoiceCommand(`GO 2 ${action}`), action);
}
for (const text of ['', 'sit', 'stop', 'go2', 'do not go2 dance', 'Go2 do not sit', 'Go2 sit and dance', 'I said Go2 sit', 'Go2 walk', 'Go2 backflip', 'Go2 sit maybe', 'Go2 sit. Go2 sit.', 'Go2 sit; dance']) {
  assert.equal(parseVoiceCommand(text), null, text);
}
assert.deepEqual(VOICE_ACTIONS, { sit:1009, stand:1004, shake:1016, stretch:1017, dance:1022, stop:1003 });
console.log('PASS: allowed voice commands, wake phrase, negation, unsupported actions, and multi-command rejection');
const { parseTypedCommand } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
for (const word of ['sit', 'stand', 'shake']) assert.equal(parseTypedCommand(word), word);
for (const text of ['', 'sit down', 'stand up', 'shake hands', 'Go2 sit', 'Please stand', 'Can you please shake hands?', 'sit!', 'sit and shake', 'dance', 'stretch', 'stop']) assert.equal(parseTypedCommand(text), null, text);
assert.equal(parseVoiceCommand('sit'), null, 'typed shorthand must not weaken the voice wake phrase');
console.log('PASS: typed input accepts only sit, stand, shake; rejects sentences and all other commands');
