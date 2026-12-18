import assert from 'node:assert/strict';
import {build} from 'esbuild';
const {outputFiles}=await build({entryPoints:['src/ui/person-greeting-audio.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {PersonGreetingAudio}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
const files=[{UNIQUE_ID:'nice',CUSTOM_NAME:'Comm nice 1700000000000-abcdef.wav'},{UNIQUE_ID:'chosen',CUSTOM_NAME:'User greeting'}];
function fixture(selected,library=files,hook=async()=>{}){
 const calls=[];
 const audio=new PersonGreetingAudio({available:()=>true,selectedNice:()=>selected,request:async(api,payload)=>{
  calls.push([api,JSON.parse(payload)]);await hook(api);
  return api===1001?{audio_list:library}:api===1010?{play_mode:'list_loop'}:{};
 }});return{audio,calls};
}
let f=fixture();assert.equal(await f.audio.play(),true);assert.deepEqual(f.calls.map(x=>x[0]),[1001,1003,1010,1007,1002]);assert.equal(f.calls.at(-1)[1].unique_id,'nice');
assert.equal(f.calls.filter(x=>x[0]===1003).length,1,'successful playback is not immediately paused');await f.audio.close();assert.deepEqual(f.calls.at(-1),[1007,{play_mode:'list_loop'}]);
f=fixture('chosen');await f.audio.play();assert.equal(f.calls.at(-1)[1].unique_id,'chosen');await f.audio.close();
f=fixture(undefined,[]);assert.equal(await f.audio.play(),false);await f.audio.close();assert.deepEqual(f.calls.map(x=>x[0]),[1001]);
let release;f=fixture(undefined,files,api=>api===1001?new Promise(resolve=>{release=resolve;}):Promise.resolve());const pending=f.audio.play();const closing=f.audio.close();release();await assert.rejects(pending,/cancelled/);await closing;assert.equal(f.calls.some(x=>x[0]===1002),false);
console.log('PASS: same saved/selected Nice voice, single playback, loop restoration, no-voice fallback and cancellation before playback');
