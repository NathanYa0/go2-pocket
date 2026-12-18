import { env, pipeline } from '@huggingface/transformers';
env.allowLocalModels = false;
// A single WASM thread also works in non-cross-origin-isolated Capacitor views.
env.backends.onnx.wasm!.numThreads = 1;
let transcriber: any;
self.onmessage = async ({ data }) => {
  try {
    transcriber ??= await pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny.en', {
      device: 'wasm', dtype: 'q8',
      progress_callback: (progress: any) => self.postMessage({ type: 'progress', status: progress.status }),
    });
    if (data.type === 'load') { self.postMessage({ type: 'ready' }); return; }
    const result = await transcriber(data.audio, { return_timestamps: false, chunk_length_s: 20, stride_length_s: 3 });
    self.postMessage({ type: 'text', text: result.text });
  } catch (error) {
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
