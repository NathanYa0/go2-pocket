import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
interface SpeechResult { session: string; text?: string; final?: boolean; error?: string }
const plugin = registerPlugin<{
  status(): Promise<{supported:boolean}>;
  start(options:{session:string}): Promise<void>;
  append(options:{session:string;pcm:string}): Promise<void>;
  finish(options:{session:string}): Promise<void>;
  cancel(options:{session:string}): Promise<void>;
  addListener(event:'result', callback:(result:SpeechResult)=>void): Promise<PluginListenerHandle>;
}>('RobotSpeech');
export async function nativeSpeechSupported(): Promise<boolean> {
  if (Capacitor.getPlatform() !== 'ios') return false;
  try { return (await plugin.status()).supported; } catch { return false; }
}
export class NativeSpeechSession {
  private id = crypto.randomUUID();
  private listener: PluginListenerHandle | null = null;
  private pending: number[] = [];
  private chain = Promise.resolve();
  private queued = 0;
  private cancelled = false;
  private final: string | null = null;
  private failure: Error | null = null;
  private resolve: ((text:string)=>void) | null = null;
  private reject: ((error:Error)=>void) | null = null;
  constructor(private onText:(text:string)=>void, private onError:(error:Error)=>void, private onFinal:()=>void) {}
  async start(): Promise<void> {
    const handle = await plugin.addListener('result', data => {
      if (this.cancelled || data.session !== this.id) return;
      if (data.error) { this.failed(new Error(data.error)); return; }
      if (data.text !== undefined) this.onText(data.text);
      if (data.final) { this.final = data.text || ''; this.resolve?.(this.final); this.onFinal(); }
    });
    if (this.cancelled) { await handle.remove(); return; }
    this.listener = handle;
    await plugin.start({session:this.id});
    if (this.cancelled) await plugin.cancel({session:this.id});
  }
  private failed(error:Error): void {
    if (this.cancelled || this.failure) return;
    this.failure = error; this.reject?.(error); this.onError(error);
  }
  push(samples:Int16Array): void {
    if (this.cancelled || this.failure || this.final !== null) return;
    for (const value of samples) this.pending.push(value);
    while (this.pending.length >= 1600) this.enqueue(this.pending.splice(0,1600));
  }
  private enqueue(samples:number[]): void {
    if (!samples.length) return;
    if (++this.queued > 20) { this.failed(new Error('Speech processing is falling behind. Try recording again.')); return; }
    let bytes = '';
    for (const value of samples) bytes += String.fromCharCode(value & 255, (value >> 8) & 255);
    const pcm = btoa(bytes);
    this.chain = this.chain.then(async () => {
      if (!this.cancelled && !this.failure && this.final === null) await plugin.append({session:this.id,pcm});
    }).catch(error => this.failed(error instanceof Error ? error : new Error(String(error)))).finally(() => { this.queued--; });
  }
  /** Feed an entire timed recording after capture, without overflowing the
   * live stream's queue. Recognition sees the complete clip, not an early
   * partial result. Stop/cancel interrupts between chunks. */
  async pushRecording(samples: Int16Array): Promise<void> {
    for (let offset = 0; offset < samples.length; offset += 1600) {
      if (this.cancelled) throw new Error('Recording cancelled.');
      if (this.failure) throw this.failure;
      if (this.final !== null) throw new Error('Speech recognition ended before the whole recording was processed. Please retry.');
      this.push(samples.subarray(offset, offset + 1600));
      await this.chain;
    }
    if (this.failure) throw this.failure;
  }
  async finish(): Promise<string> {
    this.enqueue(this.pending.splice(0));
    await this.chain;
    if (this.cancelled) throw new Error('Recording cancelled.');
    if (this.failure) throw this.failure;
    if (this.final !== null) return this.final;
    const result = new Promise<string>((resolve,reject) => { this.resolve=resolve; this.reject=reject; });
    // Attach immediately: finish may fail before the result is awaited by the caller.
    void result.catch(()=>{});
    try { await plugin.finish({session:this.id}); }
    catch (error) { this.failed(error instanceof Error ? error : new Error(String(error))); }
    return result;
  }
  cancel(): void {
    if (this.cancelled) return;
    this.cancelled=true;this.pending=[];
    this.reject?.(new Error('Recording cancelled.'));this.resolve=this.reject=null;
    void this.listener?.remove();this.listener=null;
    void plugin.cancel({session:this.id}).catch(()=>{});
  }
}
