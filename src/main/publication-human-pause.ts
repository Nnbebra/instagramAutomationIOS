export type PublicationPausePhase = 'beforeTap' | 'afterTransition' | 'beforeShare' | 'captionTyping';

const PHASE_RANGE: Record<PublicationPausePhase, readonly [number, number]> = {
  beforeTap: [350, 700],
  afterTransition: [900, 1_400],
  beforeShare: [1_000, 1_800],
  captionTyping: [45, 110],
};

export function humanPauseMs(phase: PublicationPausePhase, random = Math.random): number {
  const [min, max] = PHASE_RANGE[phase];
  const sample = Math.min(0.999_999, Math.max(0, random()));
  return Math.round(min + sample * (max - min));
}

export function captionTypingChunks(caption: string): string[] {
  return caption.match(/\s*\S+/gu) ?? [];
}
