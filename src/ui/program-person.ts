import { openPersonDetectionPanel } from './components/person-detection-panel';

/** Program adapter for the same detector used by the Person detection button.
 * The caller confirms Sit first. No second camera/model implementation here.
 * seconds comes from the program file and limits watching, not response time.
 */
export function waitForProgramPerson(stream: MediaStream | null, seconds: number, signal: AbortSignal,
  sitting: () => boolean = () => true,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let done = false, closePanel = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watching = false;
    const finish = (found: boolean, error?: string) => {
      if (done) return;
      done = true; clearTimeout(timer); signal.removeEventListener('abort', abort);
      if (error) reject(new Error(error)); else resolve(found);
      // Handle startup failures before the panel factory returns its closer.
      queueMicrotask(() => closePanel());
    };
    const abort = () => finish(false, 'Person detection cancelled.');
    signal.addEventListener('abort', abort, {once:true});
    if (signal.aborted) { abort(); return; }
    closePanel = openPersonDetectionPanel({
      stream: () => stream,
      available: () => !signal.aborted,
      sitting,
      stand: () => {}, prepare: async () => {}, greet: async () => {}, cancelPrepare: () => {},
      program: {
        detected: () => finish(true),
        failed: message => finish(false, message),
        closed: () => finish(false, 'Person detection cancelled.'),
        ready: () => {
          if (done || watching) return;
          watching = true;
          timer = setTimeout(() => finish(false), seconds * 1000);
        },
      },
    });
  });
}
