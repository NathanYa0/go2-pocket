import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookBroker } from './notebook-broker.mjs';

test('mentor enable, exclusive ownership, commands and explicit unsupported actions', async () => {
  const b = new NotebookBroker();
  assert.throws(() => b.call('claim', {}, 'notebook'), /mentor/);
  const { epoch } = b.call('enable', {}, 'browser');
  const owner = b.call('claim', {}, 'notebook');
  assert.throws(() => b.call('claim', {}, 'notebook'), /Another notebook/);
  assert.throws(() => b.call('command', { ...owner, action: 'backflip' }, 'notebook'), /Unsupported/);
  const result = b.call('command', { ...owner, action: 'sit' }, 'notebook');
  const { command } = b.call('poll', { epoch, person: true, detectorReady: true }, 'browser');
  assert.equal(command.action, 'sit');
  assert.equal(b.call('poll', { epoch }, 'browser').command, null, 'no duplicated delivery');
  b.call('poll', { epoch, result: { id: command.id, ok: true } }, 'browser');
  assert.equal((await result).ok, true);
});

test('Stop cancels pending motion, invalidates late acknowledgments and old notebooks', async () => {
  const b = new NotebookBroker();
  const { epoch } = b.call('enable', {}, 'browser');
  const owner = b.call('claim', {}, 'notebook');
  const motion = b.call('command', { ...owner, action: 'shake' }, 'notebook');
  b.call('command', { ...owner, action: 'stop' }, 'notebook');
  assert.equal((await motion).ok, false);
  assert.equal(b.call('poll', { epoch }, 'browser').enabled, false);
  b.call('enable', {}, 'browser');
  assert.throws(() => b.call('command', { ...owner, action: 'sit' }, 'notebook'), /stopped or replaced/);
});

test('lost notebook, lost browser and timeout fail closed', async () => {
  for (const failure of ['notebook', 'browser', 'timeout']) {
    let now = 100;
    const b = new NotebookBroker(() => now);
    const { epoch } = b.call('enable', {}, 'browser');
    const owner = b.call('claim', {}, 'notebook');
    const pending = b.call('command', { ...owner, action: 'stand' }, 'notebook');
    for (let i = 0; i < 110; i++) {
      now += 100;
      if (failure !== 'browser') b.call('poll', { epoch }, 'browser');
      b.check();
      if (failure !== 'notebook' && b.enabled) b.call('heartbeat', owner, 'notebook');
      b.check();
    }
    assert.equal(b.enabled, false);
    assert.equal((await pending).ok, false);
  }
});

test('notebook timed recording validates duration and returns words without selecting a motion', async () => {
  const b=new NotebookBroker();const {epoch}=b.call('enable',{},'browser');const owner=b.call('claim',{},'notebook');
  for(const seconds of [0,61,1.5,null]) assert.throws(()=>b.call('command',{...owner,action:'wait_for_words',seconds},'notebook'),/1–60/);
  const pending=b.call('command',{...owner,action:'wait_for_words',seconds:3},'notebook');
  const {command}=b.call('poll',{epoch},'browser');assert.equal(command.seconds,3);
  b.call('poll',{epoch,result:{id:command.id,ok:true,text:'please sit down'}},'browser');
  assert.equal((await pending).text,'please sit down');assert.equal(b.pending,null);
});

test('backflip requires browser session opt-in and Stop clears it', async () => {
  const b = new NotebookBroker();
  let {epoch} = b.call('enable',{},'browser');
  let owner = b.call('claim',{},'notebook');
  assert.ok(!owner.capabilities.includes('backflip'));
  assert.throws(()=>b.call('command',{...owner,action:'backflip',allowBackflip:true},'notebook'),/Unsupported/);
  b.call('disable',{epoch},'browser');
  ({epoch}=b.call('enable',{allowBackflip:true},'browser'));
  owner=b.call('claim',{},'notebook');
  assert.ok(owner.capabilities.includes('backflip'));
  const pending=b.call('command',{...owner,action:'backflip'},'notebook');
  assert.equal(b.call('poll',{epoch},'browser').command.action,'backflip');
  b.call('command',{...owner,action:'stop'},'notebook');
  assert.equal((await pending).ok,false);
  b.call('enable',{},'browser');
  assert.ok(!b.call('claim',{},'notebook').capabilities.includes('backflip'));
});

test('only bounded forward/backward walking is allowed and Stop cancels it', async () => {
 const b=new NotebookBroker();const {epoch}=b.call('enable',{},'browser');const owner=b.call('claim',{},'notebook');
 assert.ok(owner.capabilities.includes('walk_forward'));assert.ok(owner.capabilities.includes('walk_backward'));
 for(const seconds of [null,0,-1,3.1,NaN,Infinity]) assert.throws(()=>b.call('command',{...owner,action:'walk_forward',seconds},'notebook'),/0.1–3/);
 assert.throws(()=>b.call('command',{...owner,action:'move',vx:1},'notebook'),/Unsupported/);
 const pending=b.call('command',{...owner,action:'walk_backward',seconds:1},'notebook');
 const {command}=b.call('poll',{epoch},'browser');assert.equal(command.action,'walk_backward');assert.equal(command.seconds,1);
 b.call('command',{...owner,action:'stop'},'notebook');assert.equal((await pending).ok,false);
});
