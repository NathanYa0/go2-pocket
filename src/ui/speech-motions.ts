import { SPORT_CMD } from '../protocol/topics';

/**
 * LIVE VOICE TO TEXT: map an exact recognized utterance to a motion here.
 * The separate timed-recording button uses timed-voice-commands.ts instead.
 *
 * To add motion X/Y:
 * 1. Add one named entry with explicit whole-utterance aliases and its SPORT_CMD.
 * 2. Keep the standing gate and exact matching; never use substring hits.
 *    The iPhone live-text path intentionally accepts a matching live result,
 *    ends that recording, and runs once. Do not run again on the final callback.
 * 3. Use runner.runFromStanding(entry) for the standing-gated speech panel.
 *    It rechecks fresh stationary standing telemetry before sending the motion.
 *    runner.run(entry) requests standing first for other workflows. Its
 *    allowlisted ordinary actions may assume standing after 3 seconds with a
 *    red warning. That assumption is never written into robot telemetry and
 *    never applies to backflips or runFromStanding. Never publish from speech.
 * 4. Keep cancellation wired to Stop, emergency stop, panel close/background,
 *    navigation, disconnect, and loss of standing. Never resume an old job.
 *
 * SIT EXAMPLE — accepted recognition variants:
 *   sit, set, seat, sit down, set down, seat down.
 * "set" and "seat" are intentional speech-recognition aliases, NOT synonyms.
 * We do not broadly fuzzy-match (e.g. "six", "sick", "stay", "stand", "stop").
 * Whole-utterance matching rejects "don't sit", "sit or stand", "set a timer",
 * and ordinary sentences containing these words. Live matching uses the words
 * available now; it does not wait for later words. Add aliases only after checking
 * real transcripts. These aliases run automatically after recording. Keep the list narrow.
 */
export const SPEECH_MOTIONS = [
  { name: 'sit', aliases: ['sit', 'set', 'seat', 'sit down', 'set down', 'seat down'], apiId: SPORT_CMD.Sit },
] as const;
export type SpeechMotion = (typeof SPEECH_MOTIONS)[number];
export interface MotionDefinition { name: string; apiId: number; parameter?: string }
/**
 * CAMERA ACTION: change name + apiId here to replace the person greeting.
 * Current Hello (1016) is the standard paw/Shake Hand motion on this dog.
 * Example replacement: { name: 'sit', apiId: SPORT_CMD.Sit } makes it stand
 * first, then sit when a person is detected. This does not add a voice command.
 * Use an existing SPORT_CMD confirmed for this model; the app runner sends an
 * empty {} payload by default; set parameter for an action that requires one.
 * Also update greeting labels in app.ts/person-detection-panel.ts and the
 * expected motion in check-speech-motions.mjs. Keep standing/cancel checks.
 */
export const PERSON_GREETING: MotionDefinition = { name: 'shake hand', apiId: SPORT_CMD.Hello };
export function matchSpeechMotion(text: string): SpeechMotion | undefined {
  const normalized = text.toLowerCase().trim().replace(/[.!?,]+$/g, '').trim().replace(/\s+/g, ' ');
  return SPEECH_MOTIONS.find(motion => (motion.aliases as readonly string[]).includes(normalized));
}
export interface StandingTelemetry {
  at: number;
  mode?: number;
  errorCode?: number;
  motionMode?: string;
  velocity?: number[];
  bodyHeight?: number;
}
/** Use explicit standing modes, not the action bar's fallback/optimistic state. */
export function confirmedStanding(state: StandingTelemetry | null, now: number, after: number): boolean {
  if (!state || state.at <= after || state.at > now || now - state.at > 1000) return false;
  const standing = state.motionMode === 'mcf'
    ? state.errorCode === 1002 || state.errorCode === 1013
    : state.mode === 1 || state.mode === 6 || state.mode === 19;
  return standing && !!state.velocity && state.velocity.length === 3
    && state.velocity.every(Number.isFinite) && Math.hypot(...state.velocity) < 0.05
    && Number.isFinite(state.bodyHeight) && state.bodyHeight! >= 0.20;
}
interface Dependencies {
  available(): boolean;
  state(): StandingTelemetry | null;
  send(apiId: number, parameter?: string): void;
  now?(): number;
  sleep?(ms: number): Promise<void>;
  standingWarning?(message: string | null): void;
}
// Ordinary actions may use the user's requested timed fallback. Never extend
// this to flips or new tricks by default. This is an assumption, not telemetry.
const ASSUMED_STANDING_ACTIONS: readonly number[] = [SPORT_CMD.StandUp, SPORT_CMD.Sit, SPORT_CMD.StandDown, SPORT_CMD.Hello];
export const STANDING_ASSUME_AFTER_MS = 3000;
export class StandingMotionRunner {
  private generation = 0;
  private busy = false;
  constructor(private deps: Dependencies) {}
  cancel(): void { this.generation++; this.deps.standingWarning?.(null); }
  /** Speech panel already requires standing: do not issue a redundant StandUp. */
  runFromStanding(motion: MotionDefinition): void {
    if (this.busy) throw new Error('A motion is already running.');
    const now = this.deps.now?.() ?? performance.now();
    if (!this.deps.available() || !confirmedStanding(this.deps.state(), now, -Infinity)) {
      throw new Error('Standing is no longer confirmed. Motion was not sent.');
    }
    this.deps.send(motion.apiId, motion.parameter);
  }
  async run(motion: MotionDefinition, standingDelayMs = 0, options: {
    standOnly?: boolean;
    haltFirst?: boolean;
    skipStandIfAlreadyStanding?: boolean;
    beforeMotion?: () => Promise<void>;
  } = {}): Promise<'confirmed' | 'assumed'> {
    if (this.busy) throw new Error('A speech motion is already running.');
    this.busy = true;
    const epoch = ++this.generation;
    const now = this.deps.now || (() => performance.now());
    const sleep = this.deps.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const check = () => {
      if (epoch !== this.generation || !this.deps.available()) throw new Error('Speech motion cancelled or robot unavailable.');
    };
    try {
      check();
      this.deps.standingWarning?.(null);
      const requestedAt = now();
      const allowAssumption = ASSUMED_STANDING_ACTIONS.includes(motion.apiId);
      if (!options.skipStandIfAlreadyStanding || !confirmedStanding(this.deps.state(), now(), -Infinity)) {
        if (options.haltFirst !== false) this.deps.send(SPORT_CMD.StopMove);
        check();
        this.deps.send(SPORT_CMD.StandUp);
      }
      if (allowAssumption && !confirmedStanding(this.deps.state(), now(), -Infinity)) {
        this.deps.standingWarning?.('Standing not confirmed. Continuing after 3 seconds. Watch the dog; press Stop if it is not standing.');
      }
      let stableAt: number | null = null, lastSample = -Infinity;
      while (now() - requestedAt < 8000) {
        check();
        const state = this.deps.state();
        if (confirmedStanding(state, now(), requestedAt)) {
          if (state!.at !== lastSample) {
            stableAt ??= state!.at;
            lastSample = state!.at;
            if (state!.at - stableAt >= 400) {
              if (standingDelayMs > 0) {
                await sleep(standingDelayMs);
                check();
                if (!confirmedStanding(this.deps.state(), now(), requestedAt)) {
                  throw new Error('Standing confirmation was lost. Motion was not sent.');
                }
              }
              if (options.beforeMotion) {
                await options.beforeMotion();
                check();
                if (!confirmedStanding(this.deps.state(), now(), requestedAt)) {
                  throw new Error('Standing confirmation was lost. Motion was not sent.');
                }
              }
              check();
              if (!options.standOnly) this.deps.send(motion.apiId, motion.parameter);
              this.deps.standingWarning?.(null);
              return 'confirmed';
            }
          }
        } else { stableAt = null; lastSample = -Infinity; }
        await sleep(100);
        if (allowAssumption && now() - requestedAt >= STANDING_ASSUME_AFTER_MS) {
          check();
          this.deps.standingWarning?.('Standing assumed after 3 seconds — not confirmed by the robot. Watch the dog; press Stop if needed.');
          if (standingDelayMs > 0) { await sleep(standingDelayMs); check(); }
          if (options.beforeMotion) { await options.beforeMotion(); check(); }
          if (!options.standOnly) this.deps.send(motion.apiId, motion.parameter);
          return 'assumed';
        }
      }
      throw new Error(`Standing was not confirmed. The ${motion.name} command was not sent.`);
    } catch (error) {
      this.deps.standingWarning?.(null);
      throw error;
    } finally { this.busy = false; }
  }
}
