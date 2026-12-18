import { FilesetResolver, ObjectDetector } from '@mediapipe/tasks-vision';

let detector: ObjectDetector | null = null;
self.onmessage = async ({ data }) => {
  const frame = data.frame as ImageBitmap | undefined;
  try {
    if (data.type === 'load') {
      const vision = await FilesetResolver.forVisionTasks(data.wasmRoot, true);
      detector = await ObjectDetector.createFromOptions(vision, {
        baseOptions: { modelAssetPath: data.modelUrl, delegate: 'CPU' },
        runningMode: 'IMAGE', scoreThreshold: 0.65,
        categoryAllowlist: ['person'], maxResults: 5,
      });
      self.postMessage({ type: 'ready' });
    } else if (data.type === 'frame' && detector && frame) {
      const result = detector.detect(frame);
      const people = result.detections.filter(d => d.categories.some(c => c.categoryName === 'person' && c.score >= 0.65)).length;
      self.postMessage({ type: 'result', id: data.id, people });
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error) });
  } finally { frame?.close(); }
};
