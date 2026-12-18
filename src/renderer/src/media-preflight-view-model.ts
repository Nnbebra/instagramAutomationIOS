import type { DuplicateGateAuditSummary, MediaPreflightStatus } from '../../shared/types';

export interface MediaPreflightBanner {
  state: 'pending' | 'blocked' | 'verified';
  text: string;
}

/** Summarize per-device preflight without implying that Share is already authorized. */
export function getMediaPreflightBanner(statuses: readonly MediaPreflightStatus[]): MediaPreflightBanner | null {
  if (statuses.length === 0) return null;
  if (statuses.some(status => status.duplicateVerdict === 'duplicate')) {
    return { state: 'blocked', text: 'Найден дубль — публикация заблокирована' };
  }
  const verified = statuses.every(status => status.stage === 'ready'
    && status.photosCoverage === 'complete'
    && status.instagramCoverage === 'complete'
    && status.duplicateVerdict === 'clear');
  if (verified) {
    return { state: 'verified', text: 'Сверка пройдена; разрешение проверяется повторно перед Share' };
  }
  const terminalFailure = statuses.some(status => status.stage === 'blocked' || status.stage === 'failed'
    || status.photosCoverage === 'partial' || status.photosCoverage === 'failed'
    || status.instagramCoverage === 'partial' || status.instagramCoverage === 'failed'
    || status.duplicateVerdict === 'unknown' || status.duplicateVerdict === 'blocked');
  if (terminalFailure) {
    return { state: 'blocked', text: 'Публикация заблокирована: сверка неполная или неоднозначная' };
  }
  return { state: 'pending', text: 'Публикация закрыта до завершения сверки' };
}

export function formatDuplicateGateAuditSummary(audit: DuplicateGateAuditSummary): string {
  const parts = [
    `${audit.matcher.comparedItems} сравнений`,
    `${audit.matcher.matches} совпадений`,
    `${audit.matcher.different} различий`,
  ];
  if (Number.isSafeInteger(audit.matcher.candidateFrames)) {
    parts.push(`кадр-кандидат: ${audit.matcher.informativeCandidateFrames ?? 0}/${audit.matcher.candidateFrames} информативных`);
  }
  if (audit.matcher.unavailable || audit.matcher.ambiguous) {
    parts.push(`${audit.matcher.unavailable} без данных`, `${audit.matcher.ambiguous} неоднозначных`);
  }
  if (audit.matcher.inventoryCoverage) {
    parts.push(`история Instagram: ${audit.matcher.inventoryCoverage}${Number.isSafeInteger(audit.matcher.inventoryObservedItems)
      ? ` (${audit.matcher.inventoryObservedItems} видео)` : ''}`);
  }
  return parts.join(' · ');
}
