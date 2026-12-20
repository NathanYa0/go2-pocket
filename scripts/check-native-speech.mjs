import assert from 'node:assert/strict';
import { build } from 'esbuild';
let listener, session, removed=0;
const packets=[], cancelled=[], partial=[];
globalThis.speechPlugin={
 status:async()=>({supported:true}),
 addListener:async(_,callback)=>{listener=callback;return{remove:async()=>{removed++;}};},
 start:async(options)=>{session=options.session;},
 append:async(options)=>{packets.push(options);},
 finish:async()=>{listener({session,text:'hello robot',final:true});},
 cancel:async(options)=>{cancelled.push(options.session);},
};
const {outputFiles}=await build({entryPoints:['src/ui/native-speech.ts'],bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'capacitor',setup(b){b.onResolve({filter:/^@capacitor\/core$/},()=>({path:'cap',namespace:'fake'}));b.onLoad({filter:/.*/,namespace:'fake'},()=>({contents:'export const Capacitor={getPlatform:()=>"ios"};export const registerPlugin=()=>globalThis.speechPlugin;',loader:'js'}));}}]});
const {NativeSpeechSession,nativeSpeechSupported}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
assert.equal(await nativeSpeechSupported(),true);
const errors=[];
let done=0;
const speech=new NativeSpeechSession(text=>partial.push(text),error=>errors.push(error),()=>done++);
await speech.start();
listener({session:'wrong',text:'ignore'});assert.deepEqual(partial,[]);
listener({session,text:'hello'});assert.deepEqual(partial,['hello']);
const samples=new Int16Array(1733);samples[0]=-32768;samples[1]=32767;samples[1732]=-42;
speech.push(samples);
assert.equal(await speech.finish(),'hello robot');
const pcm=Buffer.concat(packets.map(packet=>Buffer.from(packet.pcm,'base64')));
assert.equal(pcm.length,1733*2);assert.equal(pcm.readInt16LE(0),-32768);assert.equal(pcm.readInt16LE(2),32767);assert.equal(pcm.readInt16LE(3464),-42);
assert.equal(done,1);assert.deepEqual(errors,[]);
speech.cancel();listener({session,text:'late'});assert.equal(partial.at(-1),'hello robot');assert.equal(removed,1);assert.ok(cancelled.includes(session));
const failing=new NativeSpeechSession(()=>{},error=>errors.push(error),()=>{});
await failing.start();listener({session,error:'permission failed'});
await assert.rejects(failing.finish(),/permission failed/);failing.cancel();
console.log('PASS: native PCM preserves first/last samples, flushes in order, shows partial/final text, ignores stale sessions and handles cancellation/errors');

const batch=new NativeSpeechSession(()=>{},error=>errors.push(error),()=>{});
await batch.start();const before=packets.length;
const clip=new Int16Array(48000);clip[0]=12;clip[clip.length-1]=-321;
await batch.pushRecording(clip);assert.equal(await batch.finish(),'hello robot');
const batchPCM=Buffer.concat(packets.slice(before).map(p=>Buffer.from(p.pcm,'base64')));
assert.equal(batchPCM.length,96000);assert.equal(batchPCM.readInt16LE(0),12);assert.equal(batchPCM.readInt16LE(95998),-321);batch.cancel();
console.log('PASS: full 3-second recordings feed native recognition in order without overflowing the live PCM queue');
