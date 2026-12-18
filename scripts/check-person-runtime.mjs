// Headless computational smoke test of the bundled worker/model; no robot connection.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,readdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
const root=resolve('dist');
const workerName=(await readdir(root+'/assets')).find(name=>name.startsWith('person-worker-')&&name.endsWith('.js'));
assert.ok(workerName,'run npm run build first');
const server=createServer(async(req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Person worker test</title>');return;}
  const path=resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
  if(!path.startsWith(root+'/')){res.writeHead(403);res.end();return;}
  try{const bytes=await readFile(path);res.setHeader('Content-Type',({'.js':'text/javascript','.wasm':'application/wasm','.tflite':'application/octet-stream'})[extname(path)]||'application/octet-stream');res.end(bytes);}
  catch{res.writeHead(404);res.end();}
});
await new Promise((done,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',done);});
let browser;
try{
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const result=await page.evaluate(async name=>{
    const worker=new Worker('/assets/'+name,{type:'module'});
    try{return await new Promise((done,fail)=>{
      const timeout=setTimeout(()=>fail(Error('Worker smoke test timed out')),60000);
      worker.onerror=e=>{clearTimeout(timeout);fail(Error(e.message));};
      worker.onmessage=async({data})=>{
        if(data.type==='error'){clearTimeout(timeout);fail(Error(data.message));}
        if(data.type==='ready'){
          const canvas=new OffscreenCanvas(640,480);
          const context=canvas.getContext('2d');context.fillStyle='white';context.fillRect(0,0,640,480);
          const frame=canvas.transferToImageBitmap();worker.postMessage({type:'frame',id:1,frame},[frame]);
        }
        if(data.type==='result'){clearTimeout(timeout);done(data);}
      };
      worker.postMessage({type:'load',wasmRoot:location.origin+'/models/person/wasm',modelUrl:location.origin+'/models/person/efficientdet_lite0.tflite'});
    });}finally{worker.terminate();}
  },workerName);
  assert.equal(result.people,0,'blank image must not detect a person');
  assert.equal(result.id,1);
  console.log('PASS: bundled module worker loads local WASM/model and runs real inference on a blank frame');
}finally{await browser?.close();await new Promise(done=>server.close(done));}
