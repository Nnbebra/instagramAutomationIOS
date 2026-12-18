import { useState } from 'react';
import { getLocalDevicePreset, normalizeLocalDeviceKey, type LocalDeviceKey } from '../../shared/local-iphone-profiles';
import type { AppSnapshot, DailyCounters, MediaQueueItem, OperationMode, RunConfig, SessionState } from '../../shared/types';
import { DeviceScreenMirror } from './DeviceScreenMirror';
import { getMediaPreflightBanner } from './media-preflight-view-model';
import { createLocalPublicationOnlyRunConfig } from './local-publication-launch';
import avatar from './assets/application-avatar.webp';
import './local-dashboard.css';

const themeKey = 'instagram-flow-local-theme';
const healthLabels = {
  healthy: 'Стабильный', moderate: 'Средний', degraded: 'Нужен прогрев', 'insufficient-data': 'Мало данных',
};

interface ProfileProgress {
  profileId: string;
  state?: SessionState;
  elapsed: number;
  targetSeconds: number;
  percent: number;
  isStaleSession: boolean;
}

interface LocalDashboardProps {
  snapshot: AppSnapshot;
  config: RunConfig;
  profiles: ProfileProgress[];
  queue: MediaQueueItem[];
  currentProfile: string;
  phase: string;
  action: string;
  counters?: DailyCounters;
  breakLabel?: string;
  busy: boolean;
  running: boolean;
  ready: boolean;
  canStart: boolean;
  error: string;
  exclusion: { value: string; changed: boolean; valid: boolean; hint: string };
  onExclusionChange: (value: string) => void;
  onSaveExclusion: () => Promise<void>;
  onLocalDeviceChange: (device: LocalDeviceKey) => Promise<void>;
  onRun: () => Promise<void>;
  onPublishOnly: () => Promise<void>;
  onCheckConnection: () => Promise<void>;
  onDiscoverAccounts: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onModeChange: (mode: OperationMode) => Promise<void>;
  onMediaChange: (path: string) => Promise<void>;
  onOpenMedia: () => Promise<unknown>;
}

export function LocalDashboard(props: LocalDashboardProps): React.JSX.Element {
  const { snapshot, config, profiles, queue, running, busy, ready, exclusion } = props;
  const [theme, setTheme] = useState(() => localStorage.getItem(themeKey) === 'mono' ? 'mono' : 'winter');
  const [showScreen, setShowScreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const mode = config.iphoneOperationMode ?? config.operationMode;
  const localDeviceKey = normalizeLocalDeviceKey(config.localDeviceTarget);
  const devicePreset = getLocalDevicePreset(localDeviceKey);
  const active = profiles.find(profile => profile.profileId === props.currentProfile);
  const thresholdPercent = Math.round((active?.state?.localWarmupPlan?.publishThresholdRatio ?? 0.6) * 100);
  const activeProgress = active?.percent ?? 0;
  const editingLocked = busy || running;
  const mediaPreflight = getMediaPreflightBanner(snapshot.mediaPreflight);
  const actions = [
    ['Лайки', props.counters?.likesCount ?? 0],
    ['Подписки', props.counters?.followsCount ?? 0],
    ['Репосты', props.counters?.repostsCount ?? 0],
    ['Комментарии открыты', props.counters?.commentsOpenedCount ?? 0],
    ['Поиски', props.counters?.searchesDoneCount ?? 0],
    ['Публикации', props.counters?.videosPublishedCount ?? 0],
  ] as const;
  const largestCount = Math.max(1, ...actions.map(([, count]) => count));

  function chooseTheme(next: 'winter' | 'mono'): void {
    setTheme(next);
    localStorage.setItem(themeKey, next);
  }

  return (
    <main className="local-dashboard" data-theme={theme} data-testid="app-shell">
      <div className="local-wallpaper" aria-hidden="true" />
      <div className="local-frame">
        <header className="local-header">
          <div className="local-brand">
            <img src={avatar} alt="" width="44" height="44" />
            <div><h1>Instagram Flow</h1><p>{devicePreset.label} · iOS {config.deviceIosVersion || devicePreset.defaultIosVersion} · USB</p></div>
          </div>
          <div className="local-header-tools">
            <div className="local-themes" role="group" aria-label="Устройство">
              <button
                type="button"
                disabled={editingLocked}
                aria-pressed={localDeviceKey === 'iphone-11-pro-max'}
                onClick={() => void props.onLocalDeviceChange('iphone-11-pro-max')}
              >11 Pro Max</button>
              <button
                type="button"
                disabled={editingLocked}
                aria-pressed={localDeviceKey === 'iphone-7-plus'}
                onClick={() => void props.onLocalDeviceChange('iphone-7-plus')}
              >7 Plus</button>
            </div>
            <span className="local-connection" data-ready={ready}>{ready ? 'Устройство готово' : 'Нет связи'}</span>
            <button type="button" className="local-button" disabled={editingLocked} onClick={() => void props.onCheckConnection()}>Проверить USB</button>
            <div className="local-themes" role="group" aria-label="Тема оформления">
              <button type="button" aria-pressed={theme === 'winter'} onClick={() => chooseTheme('winter')}>Зима ’21</button>
              <button type="button" aria-pressed={theme === 'mono'} onClick={() => chooseTheme('mono')}>Моно</button>
            </div>
          </div>
        </header>

        {props.error && <p className="local-alert" role="alert">{props.error}</p>}

        <div className={showScreen ? 'local-workspace has-screen' : 'local-workspace'}>
          <div className="local-stack">
            <section className="local-card local-run" data-testid="control-bar" aria-labelledby="local-run-title">
              <div className="local-card-head">
                <h2 id="local-run-title" data-testid="profile-mode">Ротация профилей</h2>
                <span className="local-subtle">{profiles.length} в контуре</span>
              </div>
              <div className="local-run-grid">
                <div>
                  <p className="local-subtle">{props.currentProfile ? `@${props.currentProfile}` : 'Аккаунт не выбран'}</p>
                  <div className="local-phase" role="status">{props.breakLabel ? 'Пауза для телефона' : props.phase}</div>
                  {props.breakLabel ? <strong className="local-break" data-testid="warmup-break">{props.breakLabel}</strong>
                    : <p className="local-subtle" data-testid="current-action">{props.action}</p>}
                </div>
                <div className="local-run-controls">
                  <label className="local-field">
                    <span>Режим работы</span>
                    <select data-testid="operation-mode" value={mode} disabled={editingLocked} onChange={event => void props.onModeChange(event.target.value as OperationMode)}>
                      <option value="warmup-publish">Прогрев и публикация</option>
                      <option value="pure-warmup">Только прогрев</option>
                    </select>
                  </label>
                  <button type="button" className="local-button local-primary" data-testid="start-pause"
                    disabled={busy || snapshot.engineState === 'stopping' || (!running && !props.canStart)} onClick={() => void props.onRun()}>
                    <span aria-hidden="true">{running ? 'Ⅱ' : '▶'}</span> {running ? 'Пауза' : 'Запустить ротацию'}
                  </button>
                  {createLocalPublicationOnlyRunConfig(config, props.currentProfile) && (
                    <button type="button" className="local-button" data-testid="publish-only"
                      disabled={busy || running || !ready}
                      title="Проверить публикацию выбранного тестового ролика без запуска прогрева"
                      onClick={() => void props.onPublishOnly()}>
                      Тест публикации
                    </button>
                  )}
                </div>
              </div>
              <div className="local-run-progress">
                <div className="local-progress-label"><span>Прогрев текущего профиля</span><strong>{activeProgress}%</strong></div>
                <Bar value={activeProgress} label="Прогрев текущего профиля" publicationMarker={mode === 'warmup-publish' ? thresholdPercent : undefined} />
                <div className="local-progress-label local-progress-scale">
                  <span>{formatClock(active?.elapsed ?? 0)} / {active ? formatClock(active.targetSeconds) : '—'}</span>
                  {mode === 'warmup-publish' && (
                    <span className="local-publish-marker" style={{ left: `${thresholdPercent}%` }}>
                      {thresholdPercent}% · порог публикации
                    </span>
                  )}
                  <span>100%</span>
                </div>
              </div>
            </section>

            <div className="local-main-grid">
              <section className="local-card" data-testid="accounts-progress" aria-labelledby="local-health-title">
                <div className="local-card-head"><h2 id="local-health-title">Здоровье аккаунтов</h2><span className="local-subtle">КПД · прогрев</span></div>
                <ul className="local-profiles" data-testid="rotation-profiles">
                  {profiles.map(({ profileId, state, percent, isStaleSession }) => {
                    const tier = state?.localWarmupPlan?.tier ?? state?.kpdMetrics?.tier;
                    const score = tier === 'insufficient-data' ? undefined : state?.kpdMetrics?.score;
                    const mem = state?.accountMemory;
                    const memWarmup = mem ? formatMemoryDuration(mem.totalWarmupSeconds) : formatMemoryDuration(state?.totalLifetimeWarmupSeconds ?? 0);
                    const memWall = mem ? formatMemoryDuration(mem.totalWallClockSeconds) : memWarmup;
                    const memVideos = mem?.totalVideosPublished ?? 0;
                    return <li className="local-profile" key={profileId} data-active={running && profileId === active?.profileId}>
                      <div className="local-profile-name"><strong>@{profileId}</strong><span>{state?.quarantined ? 'Ограничен' : tier ? healthLabels[tier] : 'Мало данных'}</span></div>
                      <div className="local-profile-metrics">
                        <div><Bar value={score} label={`КПД @${profileId}`} tone={tier} /><small>{score === undefined ? '—' : `${score}%`}</small></div>
                        <div><Bar value={percent} label={`Прогрев @${profileId}`} /><small>{percent}%</small></div>
                      </div>
                      <small className="local-subtle" data-testid={`account-memory-${profileId}`}>
                        Прогрев: {memWarmup} · Видео: {memVideos} · Всего: {memWall}
                      </small>
                      {mode === 'warmup-publish' && !isStaleSession && !state?.publishDoneToday && (state?.localPublishFailuresToday ?? 0) > 0 &&
                        <small className="local-done" style={{ color: 'var(--warn, #c98532)' }}>Публикация не подтверждена</small>}
                      {state?.publishDoneToday && !isStaleSession && <small className="local-done">Ролик опубликован</small>}
                    </li>;
                  })}
                </ul>
                {profiles.length === 0 && <p className="local-subtle">Считайте профили с iPhone в настройках ротации.</p>}
              </section>

              <section className="local-card" aria-labelledby="local-action-title">
                <div className="local-card-head"><h2 id="local-action-title">Действия за день</h2><span className="local-subtle">{props.currentProfile ? `@${props.currentProfile}` : '—'}</span></div>
                <ul className="local-actions" data-testid="daily-action-counters">
                  {actions.map(([label, count]) => <li key={label}>
                    <span>{label}</span><div className="local-bar" aria-hidden="true"><span style={{ width: `${count / largestCount * 100}%` }} /></div><strong>{count}</strong>
                  </li>)}
                </ul>
                {snapshot.plannedAction && <div className="local-next" data-testid="planned-action"><span>Следующее действие</span><strong>{snapshot.plannedAction}</strong></div>}
              </section>
            </div>

            <div className="local-main-grid local-secondary-grid">
              <section className="local-card" aria-labelledby="local-queue-title">
                <div className="local-card-head">
                  <h2 id="local-queue-title">Очередь видео <small>{queue.length}</small></h2>
                  <div className="local-header-tools">
                    <button className="local-button" type="button" onClick={() => void props.onRefresh()}>Обновить</button>
                    <button className="local-button" type="button" onClick={() => void props.onOpenMedia()}>Открыть папку</button>
                  </div>
                </div>
                <label className="local-field">
                  <span>Приоритетный ролик</span>
                  <select value={config.mediaPath} disabled={editingLocked} onChange={event => void props.onMediaChange(event.target.value)}>
                    <option value="">Автовыбор</option>
                    {config.mediaPath && !queue.some(video => video.path === config.mediaPath) && <option value={config.mediaPath} disabled>{config.mediaPath.split(/[\\/]/u).at(-1)} · вне очереди</option>}
                    {queue.map(video => <option value={video.path} key={video.path}>{video.name}</option>)}
                  </select>
                </label>
                {queue.length === 0 && <p className="local-subtle local-queue-note">Добавьте видео в папку очереди, чтобы запланировать публикацию.</p>}
                {mediaPreflight && <p className="local-queue-note" data-preflight={mediaPreflight.state}>{mediaPreflight.text}</p>}
              </section>

              <section className="local-card" aria-labelledby="local-log-title">
                <div className="local-card-head"><h2 id="local-log-title">Последние события</h2></div>
                <ol className="local-events">
                  {snapshot.logs.filter(entry => entry.level !== 'debug').slice(-5).reverse().map(entry => <li key={entry.id} data-level={entry.level}>
                    <time dateTime={entry.timestamp}>{new Date(entry.timestamp).toLocaleTimeString('ru-RU')}</time>
                    <span>{entry.message.replace(/\u001B\[[0-9;]*[a-zA-Z]/gu, '').trim()}</span>
                  </li>)}
                </ol>
                {snapshot.logs.every(entry => entry.level === 'debug') && <p className="local-subtle">События появятся после запуска.</p>}
              </section>
            </div>

            <details className="local-card local-settings" data-testid="advanced-settings" open={(devicePreset.requiresMainExclusion && !config.localMainProfileId) || profiles.length === 0 || undefined}>
              <summary>Настройки ротации</summary>
              <div className="local-settings-controls">
                <form onSubmit={event => { event.preventDefault(); void props.onSaveExclusion(); }}>
                  <label className="local-field">
                    <span>Основной аккаунт вне ротации</span>
                    <input data-testid="main-profile" value={exclusion.value} placeholder="@имя_пользователя" maxLength={31}
                      autoComplete="off" spellCheck={false} disabled={editingLocked} aria-describedby="local-rotation-hint"
                      aria-invalid={exclusion.changed && !exclusion.valid} onChange={event => props.onExclusionChange(event.target.value)} />
                  </label>
                  {exclusion.changed && <button className="local-button" type="submit" disabled={editingLocked || !exclusion.valid}>Сохранить</button>}
                </form>
                <button className="local-button" type="button" disabled={editingLocked} onClick={() => void props.onDiscoverAccounts()}>Считать профили</button>
                <button className="local-button" type="button" aria-pressed={showScreen} onClick={() => setShowScreen(!showScreen)}>{showScreen ? 'Скрыть экран' : 'Экран iPhone'}</button>
              </div>
              <p className="local-subtle" id="local-rotation-hint">{exclusion.hint}</p>
            </details>
          </div>
          {showScreen && <aside className="local-screen" aria-label="Экран iPhone">
            <DeviceScreenMirror onClose={() => setShowScreen(false)} isExpanded={expanded} onToggleExpand={() => setExpanded(!expanded)} deviceModel={config.deviceModel} iphoneWdaUrl={config.iphoneWdaUrl} />
          </aside>}
        </div>
      </div>
    </main>
  );
}

function formatMemoryDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  if (hours > 0) return `${hours}ч ${minutes}м`;
  if (minutes > 0) return `${minutes}м`;
  return safe > 0 ? '<1м' : '0м';
}

function Bar({ value, label, tone, publicationMarker }: {
  value?: number;
  label: string;
  tone?: string;
  publicationMarker?: number;
}): React.JSX.Element {
  const percent = value === undefined ? undefined : Math.max(0, Math.min(100, value));
  return <div className="local-bar" data-tone={tone} role={percent === undefined ? 'img' : 'meter'}
    aria-label={percent === undefined ? `${label}: мало данных` : label} aria-valuemin={percent === undefined ? undefined : 0}
    aria-valuemax={percent === undefined ? undefined : 100} aria-valuenow={percent}>
    <span style={{ width: `${percent ?? 0}%` }} />
    {publicationMarker !== undefined && <i aria-hidden="true" style={{ left: `${publicationMarker}%` }} />}
  </div>;
}

function formatClock(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}
