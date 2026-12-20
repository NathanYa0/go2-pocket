import { SPORT_CMD } from '../protocol/topics';
import type { MotionDefinition } from './speech-motions';

export const DEFAULT_RECORD_SECONDS = 3;
export const MAX_RECORD_SECONDS = 60;

export interface TimedVoiceCommand extends MotionDefinition {
  contains: readonly string[];
}

/**
 * TIMED VOICE COMMANDS — edit this list to add your own reactions.
 *
 * After the whole recording is transcribed, the first matching entry runs ONCE.
 * Matching deliberately means text.toLowerCase().includes(word): "please sit",
 * "sitting", "situation", and "don't sit" all contain "sit". This is the
 * requested simple contains rule, not the old live panel's exact-word rule.
 *
 * Example additions (uncomment only the motions you want):
 *   { name: 'shake', contains: ['shake'], apiId: SPORT_CMD.Hello },
 *   { name: 'laydown', contains: ['lie down', 'lay down'], apiId: SPORT_CMD.StandDown },
 *
 * To accept recognition variants, change ['sit'] to ['sit', 'set', 'seat'].
 * Those aliases are optional; they also match longer phrases containing them.
 * Put more specific rules first when phrases overlap. An empty list matches
 * nothing. Keep the panel's Stop/cancellation and standing checks: never send
 * robot requests directly from this matcher. The app runner handles them.
 */
export const TIMED_VOICE_COMMANDS: readonly TimedVoiceCommand[] = [
  { name: 'sit', contains: ['sit'], apiId: SPORT_CMD.Sit },
];

export function matchTimedVoiceCommand(
  text: string, commands: readonly TimedVoiceCommand[] = TIMED_VOICE_COMMANDS,
): TimedVoiceCommand | undefined {
  const normalized = text.toLowerCase();
  return commands.find(command => command.contains.some(word =>
    word.trim().length > 0 && normalized.includes(word.toLowerCase().trim())));
}

export function recordingSeconds(value: string): number {
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_RECORD_SECONDS) {
    throw new Error(`Enter a recording time from 1 to ${MAX_RECORD_SECONDS} seconds.`);
  }
  return seconds;
}
