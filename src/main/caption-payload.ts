export const defaultCaptionTags = [
  '#cs2',
  '#counterstrike2',
  '#cs2clips',
  '#cs2guide',
  '#cs2highlights',
  '#cs2montage',
  '#cs2funny',
  '#gaming',
  '#esports',
  '#cs2skins',
  '#donk',
  '#s1mple',
  '#monesy',
  '#cs2tips',
  '#cs2smoke',
  '#counterstrike',
  '#hltv',
  '#clutch',
] as const;

export const defaultBioHooks = [
  'APP IN BIO',
  'APP AND FULL INFO IN LINK',
  'FULL INFO & APP IN LINK',
  'Check bio for full details',
  'Link in bio for more',
  'Download in bio',
] as const;

export function generateTestCaption(
  random: () => number = Math.random,
  tags: readonly string[] = defaultCaptionTags,
  baseText = 'APP IN BIO',
): string {
  if (tags.length < 2) {
    throw new Error('Caption tag pool must contain at least two tags');
  }

  const tagCount = 3 + Math.floor(random() * 4); // 3, 4, 5, or 6 tags
  const count = Math.min(tagCount, tags.length);
  const shuffled = [...tags];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex]!, shuffled[index]!];
  }
  return `${baseText} ${shuffled.slice(0, count).join(' ')}`;
}
