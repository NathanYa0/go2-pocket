import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const root = new URL('../public/models/person/', import.meta.url);
await mkdir(root, { recursive: true });
// Ship the exact installed runtime alongside the app for robot-hotspot use.
await cp(new URL('../node_modules/@mediapipe/tasks-vision/wasm/', import.meta.url), new URL('wasm/', root), {recursive:true});
const model = new URL('efficientdet_lite0.tflite', root);
const source = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite';
const expectedHash = '0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb';
const verify = bytes => {
  if (createHash('sha256').update(bytes).digest('hex') !== expectedHash) throw Error('Person model checksum mismatch');
};
let bytes;
try { bytes = await readFile(model); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  console.log('Downloading person detector (first build only)…');
  const response = await fetch(source, {signal:AbortSignal.timeout(60000)});
  if (!response.ok) throw Error(`Model download failed: ${response.status}`);
  bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.subarray(4,8).toString() !== 'TFL3') throw Error('Downloaded model is not a TFLite file');
  verify(bytes);
  await writeFile(model, bytes);
}
verify(bytes);
console.log(`Person model ready (${bytes.length} bytes; SHA256 ${createHash('sha256').update(bytes).digest('hex')}).`);
