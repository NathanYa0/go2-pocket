import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { readdir,readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const dir=new URL('../examples/command-tests/',import.meta.url);
const names=(await readdir(dir)).filter(f=>f.endsWith('.go2program')).sort();
assert.equal(names.length,7);
const files=await Promise.all(names.map(n=>readFile(new URL(n,dir),'utf8')));
const server=await createServer({configFile:false,server:{host:'127.0.0.1',port:0}});
server.middlewares.use('/fixture',(_,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Offline device tests</title>');});
let browser;
try {
  await server.listen();
  browser=await chromium.launch({headless:true,args:['--autoplay-policy=no-user-gesture-required']});
  const page=await browser.newPage();
  await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/fixture');
  await page.evaluate(async()=>{
    const {openProgramPanel}=await import('/src/ui/components/program-panel.ts');
    window.calls=[];
    openProgramPanel({available:()=>true,stream:()=>null,motion:async a=>window.calls.push(a),cancel:()=>window.calls.push('cancel'),stop:()=>window.calls.push('stop')});
  });
  for(const [i,file] of files.entries()) {
    await page.locator('[data-file]').setInputFiles({name:names[i],mimeType:'application/json',buffer:Buffer.from(file)});
    await page.getByText(JSON.parse(file).name,{exact:true}).waitFor({timeout:2500});
    await page.locator('[data-test]').click();
    await page.getByText('Test done — no robot commands sent.').waitFor({timeout:2500});
  }
  await page.locator('[data-ready]').check();
  await page.locator('[data-flip]').check();
  assert.equal(await page.locator('[data-run]').isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.calls),[]);
  console.log('PASS: all 7 file previews, zero hardware calls and flip file locked.');
  const results=await page.evaluate(async files=>{
    const {ProgramRunner,parseProgram}=await import('/src/ui/program-runner.ts');
    const {programDevice}=await import('/src/ui/program-device.ts');
    const canvas=document.createElement('canvas');
    const video=canvas.captureStream(10);
    const tick=setInterval(()=>canvas.getContext('2d').fillRect(0,0,30,30),60);
    const ctx=new AudioContext(),osc=ctx.createOscillator(),dest=ctx.createMediaStreamDestination();
    osc.connect(dest);osc.start();
    let person=true,words="SIT",x=0,online=true,cloud=true,clip='',calls=[],log=[];
    const io={
      available:()=>online,stand:async()=>calls.push('stand'),halt:()=>calls.push('halt'),
      turn:async(yaw,seconds)=>{calls.push(["turn",yaw,seconds],"halt");},
      move:(vx,vy,wz)=>{calls.push([vx,vy,wz]);x+=vx*.05;},
      sample:()=>({at:performance.now(),position:[x,0,0],velocity:[0,0,0],yaw:0}),
      video:()=>video,audio:()=>dest.stream,
      cloud:()=>cloud?{at:performance.now(),points:[10,10]}:null,
      upload:async(data,name)=>{if(data.byteLength<44)throw Error('No WAV');clip=name;calls.push('upload');},
      request:async code=>{calls.push(code);return {audio_list:[{CUSTOM_NAME:clip,UNIQUE_ID:'one'},{CUSTOM_NAME:'dog_song.mp3',UNIQUE_ID:'two'}]};},
    };
    const adapter=programDevice(io);
    const runner=new ProgramRunner({...adapter,available:io.available,progress:m=>log.push(m),person:async seconds=>{calls.push("detect "+seconds);return person;},
      motion:async a=>{calls.push(a);return words;},stop:()=>calls.push('stop')});
    const results=[];
    const run=async p=>{
      calls=[];log=[];x=0;let error='';
      try { await runner.run(p); } catch(e){error=e.message;}
      results.push({error,calls,log});
    };
    for(const file of files) await run(parseProgram(file));
    person=false;words='';await run(parseProgram(files[2]));
    cloud=false;await run(parseProgram(files[0]));
    setTimeout(()=>runner.cancel(),120);await run(parseProgram(files[4]));
    setTimeout(()=>{online=false;},120);await run(parseProgram(files[4]));
    online=true;
    for(const step of [{action:'automap',seconds:3},{action:'move',seconds:1,vx:1,vy:0,wz:2},{action:'move',seconds:0.1,vx:null,vy:0,wz:0},{action:'listen',seconds:0.5},{action:'say',clip:'../bad'},{action:'reset',speed:1}]){
      let rejected=false;
      try{parseProgram(JSON.stringify({...JSON.parse(files[0]),steps:[step]}));}catch{rejected=true;}
      if(!rejected) throw Error('accepted invalid '+step.action);
    }
    clearInterval(tick);osc.stop();await ctx.close();video.getTracks().forEach(t=>t.stop());
    return results;
  },files);
  const [sensors,poses,visitor,sound,move,walk,flip,empty,noCloud,cancelled,offline]=results;
  for(const r of [sensors,poses,visitor,sound,walk,empty])assert.equal(r.error,'');
  for(const r of results)if(r!==flip)assert.equal(r.calls.at(-1),'stop');
  assert.deepEqual(sensors.calls,['stop']);
  for(const name of ['capabilities','pose','velocity','camera','lidar','close'])
    assert(sensors.log.some(line=>line.endsWith(': '+name)),name);
  assert.deepEqual(poses.calls,['halt','stand','stand','shake','sit','laydown','stop']);
  assert.deepEqual(visitor.calls,['stand','wait_for_words','sit','stand','sit','detect 1','stand','sit','detect 20','shake','stop']);
  assert.deepEqual(empty.calls,['stand','wait_for_words','stand','sit','detect 1','stand','sit','detect 20','stand','stop']);
  assert.deepEqual(sound.calls,['upload',1001,1002,1003,1001,1002,1003,'stop']);
  assert.deepEqual(walk.calls,['walk_forward','walk_backward','stop']);
  const axes=move.calls.filter(Array.isArray).map(a=>a.join(','));
  assert.deepEqual([...new Set(axes)],['0.3,0,0','turn,0.5,0.6','0,0.25,0']);
  assert.equal(move.calls.filter(a=>a==='halt').length,4);
  assert.match(move.error,/Return manually/);
  assert.match(flip.error,/Preview only/);assert.deepEqual(flip.calls,[]);
  assert.match(noCloud.error,/LiDAR/);
  for(const r of [cancelled,offline])assert.match(r.error,/cancelled|disconnected/);
  console.log('PASS: mocked device runs, synthetic microphone/video, reset away, missing LiDAR, cancellation, lost connection and invalid arguments.');
} finally {await browser?.close();await server.close();}
