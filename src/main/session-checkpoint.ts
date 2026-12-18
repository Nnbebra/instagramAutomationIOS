import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SessionCheckpoint } from '../shared/types.js';
import type { InstagramScreenKind } from './screen-classifier.js';

interface CheckpointFileDocument {
  version: 1;
  checkpoints: Record<string, SessionCheckpoint>;
}

export type ResumeStrategy =
  | 'continue-caption-and-share'
  | 'verify-published-and-complete'
  | 'recover-to-reels-and-warmup'
  | 'restart-publishing-flow'
  | 'fresh-start';

export interface ResumeAssessment {
  strategy: ResumeStrategy;
  reason: string;
  recommendedScreen: InstagramScreenKind;
}

function cleanKey(profileId: string): string {
  if (!profileId) return '';
  return profileId.replace(/^@+/u, '').trim().toLowerCase();
}

export class SessionCheckpointStore {
  private document: CheckpointFileDocument = {
    version: 1,
    checkpoints: {},
  };
  private readonly temporaryPath: string;
  private flushQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string = path.resolve(process.cwd(), 'data', 'session-checkpoints.json'),
  ) {
    this.temporaryPath = `${this.filePath}.tmp`;
  }

  async initialize(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const contents = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(contents) as Partial<CheckpointFileDocument>;
      if (parsed && typeof parsed.checkpoints === 'object') {
        this.document = {
          version: 1,
          checkpoints: Object.fromEntries(
            Object.entries(parsed.checkpoints).map(([key, value]) => [cleanKey(key), value]),
          ),
        };
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }

  get(profileId: string): SessionCheckpoint | null {
    const key = cleanKey(profileId);
    return this.document.checkpoints[key] ? structuredClone(this.document.checkpoints[key]) : null;
  }

  list(): SessionCheckpoint[] {
    return Object.values(this.document.checkpoints).map((c) => structuredClone(c));
  }

  async save(checkpoint: SessionCheckpoint): Promise<void> {
    const key = cleanKey(checkpoint.profileId);
    this.document.checkpoints[key] = structuredClone(checkpoint);
    await this.flush();
  }

  async clear(profileId: string): Promise<void> {
    const key = cleanKey(profileId);
    if (this.document.checkpoints[key]) {
      delete this.document.checkpoints[key];
      await this.flush();
    }
  }

  /**
   * Evaluates an existing checkpoint against the active on-device screen (from ASHS v2)
   * to determine the optimal lossless resumption strategy.
   */
  assessResume(
    checkpoint: SessionCheckpoint | null,
    currentScreen: InstagramScreenKind,
  ): ResumeAssessment {
    if (!checkpoint) {
      return {
        strategy: 'fresh-start',
        reason: 'Чекпоинт отсутствует: запуск с чистого листа',
        recommendedScreen: 'reels-player',
      };
    }

    if (checkpoint.workflow === 'publishing') {
      if (checkpoint.step === 'caption_input' || checkpoint.step === 'sharing_pending') {
        if (currentScreen === 'camera-story') {
          return {
            strategy: 'continue-caption-and-share',
            reason: 'Устройство находится на экране ввода описания публикации — завершение отправки без повторного выбора файла',
            recommendedScreen: 'camera-story',
          };
        }
        if (currentScreen === 'reels-player') {
          return {
            strategy: 'verify-published-and-complete',
            reason: 'Приложение уже вернулось в ленту Reels после отправки — проверка успешности загрузки',
            recommendedScreen: 'reels-player',
          };
        }
      }

      return {
        strategy: 'restart-publishing-flow',
        reason: `Публикация была прервана на шаге [${checkpoint.step}], экран [${currentScreen}] не соответствует редактору — мягкий перезапуск потока публикации`,
        recommendedScreen: 'reels-player',
      };
    }

    if (checkpoint.workflow === 'warmup') {
      if (currentScreen === 'reels-player') {
        return {
          strategy: 'recover-to-reels-and-warmup',
          reason: 'Устройство уже в Reels-плеере — мгновенное продолжение прогрева',
          recommendedScreen: 'reels-player',
        };
      }

      return {
        strategy: 'recover-to-reels-and-warmup',
        reason: `Прогрев был прерван на шаге [${checkpoint.step}], текущий экран [${currentScreen}] — возврат в Reels через ASHS v2`,
        recommendedScreen: 'reels-player',
      };
    }

    return {
      strategy: 'fresh-start',
      reason: 'Стандартный запуск рабочего цикла',
      recommendedScreen: 'reels-player',
    };
  }

  private async flush(): Promise<void> {
    const contents = JSON.stringify(this.document, null, 2);
    this.flushQueue = this.flushQueue.catch(() => {}).then(async () => {
      try {
        await writeFile(this.temporaryPath, contents, 'utf8');
        try {
          await rename(this.temporaryPath, this.filePath);
        } catch {
          await writeFile(this.filePath, contents, 'utf8');
        }
      } catch {
        try {
          await writeFile(this.filePath, contents, 'utf8');
        } catch {
          // ignore transient filesystem write failure so flushQueue remains alive
        }
      }
    });
    return this.flushQueue;
  }
}

export function assessResume(
  checkpoint: SessionCheckpoint | null | undefined,
  currentScreen?: InstagramScreenKind | null,
): ResumeAssessment {
  const store = new SessionCheckpointStore();
  return store.assessResume(checkpoint ?? null, currentScreen ?? 'unknown' as any);
}
