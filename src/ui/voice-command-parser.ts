/** Exact utterances only: never execute commands embedded in conversation. */
export const VOICE_ACTIONS = {
  sit: 1009, stand: 1004, shake: 1016, stretch: 1017, dance: 1022, stop: 1003,
} as const;
export type VoiceAction = keyof typeof VOICE_ACTIONS;
export function parseVoiceCommand(text: string): VoiceAction | null {
  const normalized = text.toLowerCase().replace(/[.,!?]/g, '').replace(/\s+/g, ' ').trim();
  const match = /^(?:go2|go 2|go two) (sit|stand|shake|stretch|dance|stop)$/.exec(normalized);
  return match ? match[1] as VoiceAction : null;
}

/** Typed tests accept exactly one of these three words. */
export function parseTypedCommand(text: string): VoiceAction | null {
  const word = text.trim().toLowerCase();
  return word === 'sit' || word === 'stand' || word === 'shake' ? word : null;
}
