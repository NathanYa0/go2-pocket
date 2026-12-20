import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const programs=JSON.parse(await readFile(join(tmpdir(),'go2-exported-programs.json'),'utf8'));
const server=await createServer({configFile:false,root:process.cwd(),server:{host:'127.0.0.1',port:0}});
server.middlewares.use('/program-test',(_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Program Test</title>');});
let browser;
try{
 await server.listen();const origin=`http://127.0.0.1:${server.httpServer.address().port}`;
 browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:852,height:393}});
 // The actual Jupyter context-menu download is covered by
 // check-notebook-export-menu.mjs; exercise Pocket's file picker here.
 const downloadedBytes=Buffer.from(JSON.stringify(programs[1]));
 await page.goto(origin+'/program-test');await page.addStyleTag({url:origin+'/src/mobile/mobile.css'});
 await page.evaluate(async()=>{
  const {openProgramPanel}=await import('/src/ui/components/program-panel.ts');
  window.fake={calls:[],stops:0,cancels:0,available:true,hang:false};
  window.closeProgram=openProgramPanel({available:()=>window.fake.available,stream:()=>null,
   motion:async(a,s)=>{window.fake.calls.push([a,s]);if(window.fake.hang)return new Promise(()=>{});return '';},
   cancel:()=>window.fake.cancels++,stop:()=>window.fake.stops++});
 });
 await page.evaluate(()=>{
  window.closeProgram(true); // Native app background callback while picking.
  Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});
  document.dispatchEvent(new Event('visibilitychange'));
  delete document.hidden;
 });
 assert.equal(await page.locator('.program-panel').count(),1,'idle file picker must survive background callbacks');
 assert.equal(await page.locator('[data-file]').getAttribute('accept'),null,'custom program files must remain selectable in iOS Files');
 for(const p of programs){
  await page.locator('[data-file]').setInputFiles({name:'test.go2program',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(p))});
  await page.getByRole('status').filter({hasText:'Loaded.'}).waitFor();
  await page.getByRole('button',{name:'Test (no movement)',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Test done'}).waitFor();
 }
 await page.locator('[data-file]').setInputFiles({name:'Movement.go2program',mimeType:'application/json',buffer:downloadedBytes});
 await page.getByRole('status').filter({hasText:'Loaded.'}).waitFor();
 assert.equal(await page.locator('[data-name]').textContent(),'Movement');
 // Restore optional flip for its separate opt-in check below.
 await page.locator('[data-file]').setInputFiles({name:'flip.go2program',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(programs.at(-1)))});
 await page.getByRole('status').filter({hasText:'Loaded.'}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.fake.calls),[]);assert.equal(await page.evaluate(()=>window.fake.stops),0);
 await page.locator('[data-ready]').check();assert.equal(await page.locator('[data-run]').isDisabled(),true,'Backflip requires a separate opt-in');
 const p={format:'go2-pocket-program',version:1,name:'Walking test',steps:[{action:'walk_forward',seconds:1},{action:'shake'}]};
 await page.locator('[data-file]').setInputFiles({name:'walk.go2program',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(p))});
 await page.getByRole('status').filter({hasText:'Loaded.'}).waitFor();
 assert.equal(await page.locator('[data-run]').isDisabled(),true);
 await page.evaluate(()=>window.fake.hang=true);await page.locator('[data-ready]').check();await page.locator('[data-run]').click();
 await page.waitForFunction(()=>window.fake.calls.length===1);
 await page.getByRole('button',{name:'STOP PROGRAM',exact:true}).click();
 await page.waitForFunction(()=>window.fake.stops>0);
 assert.equal(await page.evaluate(()=>window.fake.calls.length),1);
 await page.waitForTimeout(200);assert.equal(await page.evaluate(()=>window.fake.calls.length),1,'No resumed commands after Stop');
 await page.locator('[data-file]').setInputFiles({name:'bad.go2program',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({...p,steps:[{action:'arbitrary_code'}]}))});
 await page.getByRole('status').filter({hasText:'Unsupported action'}).waitFor();assert.equal(await page.locator('[data-run]').isDisabled(),true);
 await page.locator('[data-file]').setInputFiles({name:'walk.go2program',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(p))});
 await page.getByRole('status').filter({hasText:'Loaded.'}).waitFor();
 await page.locator('[data-ready]').check();await page.locator('[data-run]').click();
 await page.waitForFunction(()=>window.fake.calls.length===2);
 const stopsBefore=await page.evaluate(()=>window.fake.stops);
 await page.evaluate(()=>window.closeProgram(true));
 await page.waitForFunction(n=>window.fake.stops>n,stopsBefore);
 assert.equal(await page.locator('.program-panel').count(),0,'active run must close and stop on background');
 assert.equal(await page.evaluate(()=>window.fake.calls.length),2,'background cannot start the next motion');
 // Exercise the person-wait lifecycle with fake frames/worker output. Never
 // access a camera or load a model during this browser test.
 const personResult=await page.evaluate(async()=>{
  const {waitForProgramPerson}=await import('/src/ui/program-person.ts');
  const create=document.createElement.bind(document), WorkerClass=window.Worker, bitmap=window.createImageBitmap;
  let terminated=0,clock=0,people=1;
  const proto=HTMLMediaElement.prototype;
  const properties=['srcObject','readyState','currentTime','play','pause'];
  const saved=Object.fromEntries(properties.map(key=>[key,Object.getOwnPropertyDescriptor(proto,key)]));
  Object.defineProperties(proto,{
   srcObject:{configurable:true,get(){return this._stream},set(value){this._stream=value}},
   readyState:{configurable:true,get:()=>2},currentTime:{configurable:true,get:()=>++clock},
   play:{configurable:true,value:async function(){assertAttached(this)}},pause:{configurable:true,value:()=>{}}
  });
  function assertAttached(node){if(!node.isConnected)throw new Error('video must be attached')}
  window.createImageBitmap=async()=>({close:()=>{}});
  window.Worker=class {postMessage(data){queueMicrotask(()=>this.onmessage?.({data:data.type==='load'?{type:'ready'}:{type:'result',id:data.id,people}}));}terminate(){terminated++;}};
  try{
   const stream={getVideoTracks:()=>[{readyState:'live',enabled:true,muted:false}]};
   const seen=await waitForProgramPerson(stream,3,new AbortController().signal);
   people=0;
   const timeout=await waitForProgramPerson(stream,.4,new AbortController().signal);
   const controller=new AbortController();const cancelled=waitForProgramPerson(stream,3,controller.signal);controller.abort();
   let rejected=false;try{await cancelled;}catch{rejected=true;}
   return {seen,timeout,rejected,terminated};
  }finally{for(const key of properties){if(saved[key])Object.defineProperty(proto,key,saved[key]);else delete proto[key];}document.createElement=create;window.Worker=WorkerClass;window.createImageBitmap=bitmap;}
 });
 assert.deepEqual(personResult,{seen:true,timeout:false,rejected:true,terminated:2});
 console.log('PASS: browser opens all six exported files, previews without robot calls, requires backflip/readiness opt-in, blocks invalid files, and cancels an active program.');
}finally{await browser?.close();await server.close();}
