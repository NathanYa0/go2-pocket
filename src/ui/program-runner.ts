/** Portable data only: never eval Python/JavaScript from an uploaded file. */
export type ProgramStep = { action: string; seconds?: number; contains?: string; compact?: boolean; then?: ProgramStep[]; otherwise?: ProgramStep[] };
export interface PocketProgram { format: 'go2-pocket-program'; version: 1; name: string; steps: ProgramStep[] }
const motions = ['stand','sit','shake','laydown','backflip','walk_forward','walk_backward'];
export function parseProgram(text: string): PocketProgram {
  if (text.length > 65536) throw new Error('Program must be smaller than 64 KB.');
  const p = JSON.parse(text);
  if (!p || p.format !== 'go2-pocket-program' || p.version !== 1 || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 100)
    throw new Error('Choose a file made by Download for Go2 Pocket.');
  let count = 0, walking = 0, duration = 0;
  const visit = (steps: unknown, depth: number) => {
    if (!Array.isArray(steps) || depth > 4) throw new Error('Invalid or deeply nested steps.');
    for (const s of steps) {
      if (!s || typeof s !== 'object' || ++count > 64) throw new Error('Use at most 64 steps.');
      const a = s.action;
      let keys = ['action'];
      if (['wait','walk_forward','walk_backward','words','person'].includes(a)) {
        keys.push('seconds');
        const max = a === 'person' ? 30 : a === 'words' ? 15 : a === 'wait' ? 10 : 3;
        if (typeof s.seconds !== 'number' || !Number.isFinite(s.seconds) || s.seconds < .1 || s.seconds > max || (a === 'words' && !Number.isInteger(s.seconds)))
          throw new Error(`Invalid duration for ${a} (maximum ${max}s).`);
        duration += s.seconds;
        if (a.startsWith('walk_')) walking += s.seconds;
      } else if (![...motions, 'stop', 'if_words'].includes(a)) throw new Error(`Unsupported action: ${String(a)}`);
      if (a === 'if_words') {
        keys.push('contains','compact','then','otherwise');
        if (typeof s.contains !== 'string' || !s.contains.trim() || s.contains.length > 80 || (s.compact !== undefined && typeof s.compact !== 'boolean')) throw new Error('Invalid word match.');
        visit(s.then, depth + 1); visit(s.otherwise ?? [], depth + 1);
      }
      if (a === 'person') { keys.push('then'); visit(s.then, depth + 1); }
      if (Object.keys(s).some(k => !keys.includes(k))) throw new Error(`Unexpected fields in ${a}.`);
      if (motions.includes(a)) duration += 8; // Allow for standing and trick settling.
    }
  };
  visit(p.steps, 0);
  if (!count || walking > 15 || duration > 180) throw new Error('Program too long: maximum 15 seconds of walking and 180 seconds overall.');
  return p;
}
export function hasBackflip(steps: ProgramStep[]): boolean {
  return steps.some(s => s.action === 'backflip' || hasBackflip(s.then ?? []) || hasBackflip(s.otherwise ?? []));
}
export interface ProgramOptions {
  available(): boolean;
  motion(action: string, seconds?: number): Promise<string | void>;
  person(seconds: number, signal: AbortSignal): Promise<boolean>;
  cancel(): void;
  stop(): void;
  progress(text: string): void;
}
export class ProgramRunner {
  private controller: AbortController | null = null;
  constructor(private options: ProgramOptions) {}
  cancel() { this.controller?.abort(); }
  async run(program: PocketProgram, preview = false, sampleWords = 'please sit down', samplePerson = true): Promise<void> {
    if (this.controller) throw new Error('A program is already running.');
    // Re-validate even if invoked by code, not the file picker.
    program = parseProgram(JSON.stringify(program));
    const controller = this.controller = new AbortController();
    const signal = controller.signal;
    let words = '', number = 0;
    const check = () => {
      if (signal.aborted) throw new Error('Program cancelled.');
      if (!preview && !this.options.available()) throw new Error('Robot disconnected or controls stopped.');
    };
    const abortHardware = () => { if (!preview) { try { this.options.cancel(); } finally { this.options.stop(); } } };
    signal.addEventListener('abort', abortHardware, { once: true });
    const watchdog = setInterval(() => { if (!preview && !this.options.available()) controller.abort(); }, 100);
    const deadline = setTimeout(() => controller.abort(), 180000);
    const wait = (ms: number) => new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new Error('Program cancelled.')); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
    const visit = async (steps: ProgramStep[]): Promise<boolean> => {
      for (const s of steps) {
        check();
        this.options.progress(`${preview ? 'TEST' : 'RUN'} step ${++number}: ${s.action}${s.seconds ? ` (${s.seconds}s)` : ''}`);
        if (s.action === 'stop') return false;
        if (s.action === 'if_words') {
          const text = s.compact ? words.toLowerCase().replace(/ /g, '') : words.toLowerCase();
          if (!await visit(text.includes(s.contains!.toLowerCase()) ? s.then! : s.otherwise ?? [])) return false;
        } else if (s.action === 'person') {
          this.options.progress('Sit before looking for a person.');
          if (!preview) { await this.options.motion('sit'); check(); }
          this.options.progress(preview ? 'TEST: pretend person detection.' : 'Sitting confirmed. Looking for a person…');
          const found = preview ? samplePerson : await this.options.person(s.seconds!, signal);
          check();
          this.options.progress(found
            ? (preview ? 'TEST: pretend person detected — running response.' : 'PERSON DETECTED — running response now.')
            : 'NO PERSON DETECTED — skipping the person response.');
          if (!found && !preview) {
            this.options.progress('Person wait ended. Stand requested.');
            await this.options.motion('stand'); check();
          }
          if (found && !await visit(s.then!)) return false;
        } else if (s.action === 'words') {
          words = preview ? sampleWords : String(await this.options.motion('wait_for_words', s.seconds) ?? '');
          check(); this.options.progress(`Heard: ${words || '(no words)'}`);
        } else if (s.action === 'wait') {
          await wait(preview ? 40 : s.seconds! * 1000);
        } else if (preview) {
          await wait(40);
        } else {
          await this.options.motion(s.action, s.seconds); check();
        }
      }
      return true;
    };
    let rejectCancelled = () => {};
    const cancelled = new Promise<never>((_resolve, reject) => {
      rejectCancelled = () => reject(new Error('Program cancelled.'));
      signal.addEventListener('abort', rejectCancelled, { once: true });
    });
    try { check(); await Promise.race([visit(program.steps), cancelled]); check(); }
    finally {
      clearInterval(watchdog); clearTimeout(deadline);
      signal.removeEventListener('abort', abortHardware);
      signal.removeEventListener('abort', rejectCancelled);
      if (!preview && !signal.aborted) abortHardware();
      this.controller = null;
    }
  }
}
