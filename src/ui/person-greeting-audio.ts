import { communicationClips } from './communication';
import { parseAudioList, parsePlayMode, type LoopMode } from './components/audio-player';

interface Options {
  available(): boolean;
  selectedNice(): string | undefined;
  request(api: number, payload: string): Promise<unknown>;
}
/** Reuses Communication's saved Nice slot/selection and single-play audio sequence. */
export class PersonGreetingAudio {
  private cancelled = false;
  private touched = false;
  private previousLoop: LoopMode | null = null;
  private task: Promise<boolean> = Promise.resolve(false);
  private cleanup: Promise<void> | null = null;
  constructor(private options: Options) {}
  private check(): void {
    if (this.cancelled || !this.options.available()) throw new Error('Greeting audio cancelled or disconnected.');
  }
  private async request(api: number, payload = '{}'): Promise<unknown> {
    this.check();
    const result = await this.options.request(api, payload);
    this.check(); return result;
  }
  play(): Promise<boolean> {
    this.task = this.playOnce();
    return this.task;
  }
  private async playOnce(): Promise<boolean> {
    const files = parseAudioList(await this.request(1001));
    const selected = this.options.selectedNice();
    const clip = selected ? files.find(file => file.UNIQUE_ID === selected) : communicationClips(files).nice;
    if (!clip) return false; // Still offer the standard paw if no saved voice exists.
    this.touched = true;
    await this.request(1003); // AUDIO pause only; never sport StopMove.
    this.previousLoop = parsePlayMode(await this.request(1010));
    if (!this.previousLoop) throw new Error('Could not read the audio repeat setting.');
    await this.request(1007, JSON.stringify({play_mode:'no_cycle'}));
    await this.request(1002, JSON.stringify({unique_id:clip.UNIQUE_ID}));
    return true;
  }
  close(): Promise<void> {
    if (this.cleanup) return this.cleanup;
    this.cancelled = true;
    this.cleanup = (async () => {
      await this.task.catch(()=>{});
      if (this.touched) {
        try { await this.options.request(1003, '{}'); } catch { /* disconnected */ }
      }
      if (this.previousLoop) {
        try { await this.options.request(1007, JSON.stringify({play_mode:this.previousLoop})); } catch { /* disconnected */ }
      }
    })();
    return this.cleanup;
  }
}
