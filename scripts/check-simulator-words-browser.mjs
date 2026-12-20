// Local test server and fake recognition only; never records a microphone.
import {spawn} from 'node:child_process';
import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
const repo=process.env.GO2_SIM_REPO;
if(!repo) throw new Error('Set GO2_SIM_REPO to the MuJoCo-Go2 checkout');
const child=spawn(`${repo}/.venv/bin/python`, ['-c', "import json,time\nfrom go2 import Go2\nfrom go2.web import serve_background\nwith Go2(viewer=False,url='') as dog:\n    server,frames=serve_background(dog,port=0,width=320,height=180,fps=2)\n    print(json.dumps({'port':server.server_port}),flush=True)\n    try:\n        while True: time.sleep(1)\n    finally:\n        frames.stop();server.shutdown();server.server_close()\n"], {cwd:repo,env:{...process.env,PYTHONPATH:repo,GO2_ALLOW_REAL:'0'},stdio:['ignore','pipe','pipe']});
let browser;
try {
 const port=await new Promise((resolve,reject)=>{
   let data='';const timer=setTimeout(()=>reject(new Error('Test server did not start')),20000);
   child.on('exit',()=>{clearTimeout(timer);reject(new Error('Test server exited'));});
   child.stdout.on('data',chunk=>{data+=chunk;for(const line of data.split('\n')){try{const value=JSON.parse(line);if(value.port){clearTimeout(timer);resolve(value.port);return;}}catch{}}});
 });
 const base=`http://127.0.0.1:${port}`;
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage();
 await page.addInitScript(()=>{
   window.SpeechRecognition=class {
     start(){queueMicrotask(()=>this.onstart?.());}
     stop(){this.onresult?.({results:[[{transcript:'please SIT down'}]]});this.onend?.();}
     abort(){}
   };
 });
 await page.goto(base);
 assert.equal(await page.locator('#words-panel').isVisible(),false);
 const started=Date.now();
 const typedWaiting=fetch(`${base}/words/wait?seconds=3&display_seconds=1`);
 await page.locator('#words-panel').waitFor({state:'visible'});
 await page.locator('#words-mode').selectOption('typed');
 await page.locator('#words-typed').fill('situation');
 const typed=await typedWaiting;
 assert.equal(typed.status,200);assert.equal((await typed.json()).text,'situation');assert.ok(Date.now()-started>=2900);
 assert.equal(await page.locator('#words-title').textContent(),'✓ Done!');
 assert.equal(await page.locator('#words-panel').isVisible(),true);
 await page.locator('#words-panel').waitFor({state:'hidden',timeout:2500});
 // Switch back to microphone before the next request, without opening the box.
 await page.locator('#words-mode').evaluate(el=>{el.value='microphone';el.dispatchEvent(new Event('change'));});
 let completed=false;
 const waiting=fetch(`${base}/words/wait?seconds=3`).then(async r=>{completed=true;return {status:r.status,...await r.json()};});
 await page.locator('#words-record').click();
 await page.waitForTimeout(700);assert.equal(completed,false,'does not return before timed capture ends');
 const spoken=await waiting;assert.equal(spoken.text,'please SIT down');
 assert.equal(await page.locator('#words-record').textContent(),'✓ Done');
 await page.waitForTimeout(1100);
 assert.equal(await page.locator('#words-panel').isVisible(),true,'default Done remains visible beyond one second');
 await page.locator('#words-panel').waitFor({state:'hidden',timeout:5000});
 const cancelled=fetch(`${base}/words/wait?seconds=3`);
 await page.locator('#words-record').click();
 await page.locator('#words-cancel').click();assert.equal((await cancelled).status,400);
 console.log('PASS: actual simulator page returns typed/recognized words after the full duration and rejects cancelled captures (fake microphone)');
} finally {await browser?.close();child.kill('SIGTERM');}
