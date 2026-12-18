import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { IsolatedDispatchFlags, IsolatedDispatchReport, SessionState } from '../shared/types.js';

export interface IsolatedDispatchAdapter {
  findAndClick(selector: string): Promise<void>;
  capture(label: string): Promise<string>;
}

interface IsolatedDispatchOptions {
  profileId: string;
  artifactsDirectory: string;
  flags: IsolatedDispatchFlags;
  random?: () => number;
  adapter: IsolatedDispatchAdapter;
  recordAction(action: 'LIKE' | 'PUBLISH', targetId: string): Promise<SessionState>;
  onState?(state: SessionState): void;
  onLog?(message: string): void;
}

export async function runIsolatedEventDispatch(
  options: IsolatedDispatchOptions,
): Promise<IsolatedDispatchReport> {
  const flags = { ...options.flags };
  const dispatched: string[] = [];
  const artifacts: string[] = [];
  let state: SessionState | null = null;
  await mkdir(options.artifactsDirectory, { recursive: true });
  const logPath = path.join(options.artifactsDirectory, 'event-dispatcher.log');

  const log = async (message: string): Promise<void> => {
    const line = `${new Date().toISOString()} ${message}`;
    await appendFile(logPath, `${line}\n`, 'utf8');
    options.onLog?.(message);
  };

  try {
    await log(`flags armed ${JSON.stringify(flags)}`);
    if (!flags.eventDispatchEnabled) throw new Error('eventDispatchEnabled must be true');
    if ((options.random?.() ?? 0) > flags.clickProbabilityOverride) {
      throw new Error('Click probability gate did not open');
    }

    await log('find -> ~isolated-like-button');
    await options.adapter.findAndClick('~isolated-like-button');
    await log('click -> ~isolated-like-button');
    artifacts.push(await options.adapter.capture('01_like_dispatched'));
    state = await options.recordAction('LIKE', 'isolated-like-button');
    options.onState?.(state);
    dispatched.push('LIKE');
    await log(`counter likesCount=${state.dailyCounters.likesCount}`);

    if (flags.allowMediaDispatchConfirm && flags.autoCommitDispatch) {
      await log('find -> ~isolated-media-confirm');
      await options.adapter.findAndClick('~isolated-media-confirm');
      await log('click -> ~isolated-media-confirm');
      artifacts.push(await options.adapter.capture('02_media_dispatch_confirmed'));
      state = await options.recordAction('PUBLISH', 'isolated-media-payload');
      options.onState?.(state);
      dispatched.push('MEDIA_DISPATCH');
      await log(`counter videosPublishedCount=${state.dailyCounters.videosPublishedCount}`);
    }

    await log('isolated event pipeline passed');
  } finally {
    flags.eventDispatchEnabled = false;
    flags.allowMediaDispatchConfirm = false;
    flags.autoCommitDispatch = false;
    flags.clickProbabilityOverride = 0;
    await log(`flags reset ${JSON.stringify(flags)}`);
  }

  if (!state) throw new Error('Isolated event pipeline finished without state');
  const report: IsolatedDispatchReport = {
    passed: true,
    profileId: options.profileId,
    dispatched,
    artifacts,
    counters: state.dailyCounters,
    finalFlags: flags,
  };
  await writeFile(
    path.join(options.artifactsDirectory, 'event-dispatch-report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  );
  return report;
}

export function createSvgDispatchAdapter(
  artifactsDirectory: string,
): IsolatedDispatchAdapter & { clicks: string[] } {
  const clicks: string[] = [];
  return {
    clicks,
    async findAndClick(selector): Promise<void> {
      if (!['~isolated-like-button', '~isolated-media-confirm'].includes(selector)) {
        throw new Error(`Isolated selector is not registered: ${selector}`);
      }
      clicks.push(selector);
    },
    async capture(label): Promise<string> {
      const safeLabel = label.replace(/[^a-z0-9_-]+/giu, '_');
      const filePath = path.join(artifactsDirectory, `${safeLabel}.svg`);
      const lastClick = clicks.at(-1) ?? 'none';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="520" viewBox="0 0 900 520">
  <rect width="900" height="520" fill="#080c13"/>
  <rect x="55" y="55" width="790" height="410" rx="28" fill="#111923" stroke="#7569ed"/>
  <text x="95" y="130" fill="#8b80ff" font-family="Segoe UI, sans-serif" font-size="22" font-weight="700">ISOLATED CLIENT</text>
  <text x="95" y="205" fill="#eef2f8" font-family="Segoe UI, sans-serif" font-size="38" font-weight="700">${escapeXml(safeLabel)}</text>
  <text x="95" y="280" fill="#9aa7b8" font-family="Consolas, monospace" font-size="24">click: ${escapeXml(lastClick)}</text>
  <text x="95" y="340" fill="#54d8a5" font-family="Segoe UI, sans-serif" font-size="22">No external service action was sent</text>
  <text x="95" y="405" fill="#697588" font-family="Consolas, monospace" font-size="16">${new Date().toISOString()}</text>
</svg>`;
      await writeFile(filePath, svg, 'utf8');
      return filePath;
    },
  };
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
