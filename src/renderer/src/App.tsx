import { useEffect, useMemo, useState } from 'react';
import type {
  AppSnapshot,
  EngineEvent,
  ExecutionStage,
  MediaQueueItem,
  OperationMode,
  RunConfig,
  ServiceStatus,
  AccountsReachAnalysisResult,
  MediaPreflightStatus,
  DuplicateGateAuditSummary,
} from '../../shared/types';
import { PURE_WARMUP_TARGET_SECONDS } from '../../shared/types';
import { profilesToSelectors, selectorsToProfiles, validProfiles } from '../../shared/profile-utils';
import {
  getLocalAccountPolicy,
  getLocalDevicePreset,
  localIphoneRotationProfiles,
  normalizeInstagramHandle,
} from '../../shared/local-iphone-profiles';
import { DeviceScreenMirror } from './DeviceScreenMirror';
import { LocalDashboard } from './LocalDashboard';
import { createLocalPublicationOnlyRunConfig } from './local-publication-launch';
import { formatDuplicateGateAuditSummary, getMediaPreflightBanner } from './media-preflight-view-model';

const emptyStatus: ServiceStatus = { reachable: false, ready: false, message: 'Не проверено' };
const emptySnapshot: AppSnapshot = {
  engineState: 'idle',
  activeRunId: null,
  currentStage: 'idle',
  currentAction: 'Ожидание запуска',
  currentActionStartedAt: null,
  currentActionTotalSeconds: null,
  runStartedAt: null,
  sessionState: null,
  sessionStates: [],
  externalIp: null,
  externalIpMessage: 'IP ещё не проверен',
  interactionMode: 'live-engagement',
  wda: { ...emptyStatus },
  appium: { ...emptyStatus },
  stats: { total: 0, passed: 0, failed: 0, stopped: 0 },
  genericExecutionSuccessCount: 0,
  recentRuns: [],
  logs: [],
  mediaPreflight: [],
};

export default function App(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState(emptySnapshot);
  const [config, setConfig] = useState<RunConfig | null>(null);
  const [accountsText, setAccountsText] = useState('');
  const [mainProfileDraft, setMainProfileDraft] = useState<string | null>(null);
  const [ipadAccountsText, setIpadAccountsText] = useState('');
  const [deviceTab, setDeviceTab] = useState<'all' | 'iphone' | 'ipad'>('all');
  const [selectorsText, setSelectorsText] = useState('');
  const [keywordsText, setKeywordsText] = useState('');
  const [mediaQueue, setMediaQueue] = useState<MediaQueueItem[]>([]);
  const [mediaQueueDirectory, setMediaQueueDirectory] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [showScreen, setShowScreen] = useState(true);
  const [isScreenExpanded, setIsScreenExpanded] = useState(false);
  const [reachAnalysis, setReachAnalysis] = useState<AccountsReachAnalysisResult | null>(null);
  const [showReachModal, setShowReachModal] = useState(false);
  const [isAnalyzingReach, setIsAnalyzingReach] = useState(false);
  const [showDuplicateAudit, setShowDuplicateAudit] = useState(false);
  const [duplicateAuditLoading, setDuplicateAuditLoading] = useState(false);
  const [duplicateAuditError, setDuplicateAuditError] = useState('');
  const [duplicateAuditRows, setDuplicateAuditRows] = useState<DuplicateGateAuditSummary[]>([]);

  useEffect(() => {
    let mounted = true;
    Promise.all([
      window.testStand.snapshot(),
      window.testStand.getSettings(),
      window.testStand.getMediaQueue(),
      window.testStand.getMediaQueueDirectory(),
    ]).then(([nextSnapshot, settings, queue, directory]) => {
      if (!mounted) return;
      const profiles = selectorsToProfiles(settings.profileSelectors);
      const ipadProfiles = selectorsToProfiles(settings.ipadProfileSelectors || []);
      setSnapshot(nextSnapshot);
      if (nextSnapshot.reachAnalysis) {
        setReachAnalysis(nextSnapshot.reachAnalysis);
      }
      setConfig({
        ...settings,
        scenario: 'master-pipeline',
        activeProfileId: settings.activeProfileId || profiles[0] || '',
        ipadActiveProfileId: settings.ipadActiveProfileId || '',
      });
      setAccountsText(profiles.join('\n'));
      setIpadAccountsText(ipadProfiles.join('\n'));
      setSelectorsText(settings.allowedClickSelectors.join('\n'));
      setKeywordsText(settings.testKeywords.join(', '));
      setMediaQueue(queue);
      setMediaQueueDirectory(directory);
    }).catch(reason => setError(messageOf(reason)));

    const unsubscribe = window.testStand.onEvent((event: EngineEvent) => {
      if (event.type === 'snapshot') {
        setSnapshot(event.snapshot);
        if (event.snapshot.reachAnalysis) {
          setReachAnalysis(event.snapshot.reachAnalysis);
        }
      }
      if (event.type === 'log') {
        setSnapshot(current => ({ ...current, logs: [...current.logs, event.entry].slice(-300) }));
      }
      if (event.type === 'run-finished') {
        void (async () => {
          const saved = await window.testStand.getSettings();
          const normalized = saved.validationSessionSeconds > 0
            ? await window.testStand.saveSettings({ ...saved, validationSessionSeconds: 0 })
            : saved;
          setConfig(normalized);
          await refresh();
        })().catch(reason => setError(messageOf(reason)));
      }
    });
    return () => { mounted = false; unsubscribe(); };
  }, []);

  const warmupBreak = snapshot.sessionStates
    .map(item => ({ profileId: item.profileId, endsAt: Date.parse(item.localWarmupBreak?.endsAt ?? '') }))
    .filter(item => Number.isFinite(item.endsAt))
    .sort((a, b) => b.endsAt - a.endsAt)[0];
  const breakEndsAt = warmupBreak?.endsAt ?? 0;

  useEffect(() => {
    if (breakEndsAt <= Date.now() && !['connecting', 'running', 'stopping'].includes(snapshot.engineState)) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [snapshot.engineState, breakEndsAt]);

  const localDevicePreset = getLocalDevicePreset(config?.localDeviceTarget);
  const localAccountPolicy = getLocalAccountPolicy(config?.localDeviceTarget);
  const requiresMainExclusion = localDevicePreset.requiresMainExclusion;
  const savedMainProfile = normalizeInstagramHandle(config?.localMainProfileId ?? '');
  const mainProfileValue = mainProfileDraft ?? savedMainProfile;
  const mainProfileChanged = normalizeInstagramHandle(mainProfileValue) !== savedMainProfile;
  const mainProfileValid = requiresMainExclusion
    ? /^@?[a-zA-Z0-9._]{1,30}$/u.test(mainProfileValue.trim())
    : (mainProfileValue.trim() === '' || /^@?[a-zA-Z0-9._]{1,30}$/u.test(mainProfileValue.trim()));
  const configuredIphoneProfiles = useMemo(() => selectorsToProfiles(config?.profileSelectors ?? []), [config?.profileSelectors]);
  const iphoneProfiles = useMemo(
    () => localIphoneRotationProfiles(configuredIphoneProfiles, savedMainProfile, localAccountPolicy),
    [configuredIphoneProfiles, savedMainProfile, localAccountPolicy],
  );
  const ipadProfiles = useMemo(() => validProfiles(ipadAccountsText), [ipadAccountsText]);
  const activeDeviceModel = config?.deviceModel || 'iphone-7-plus';
  const profiles = useMemo(() => {
    if (activeDeviceModel === 'ipad-5th-gen') return ipadProfiles;
    return iphoneProfiles;
  }, [activeDeviceModel, iphoneProfiles, ipadProfiles]);

  const queuedMedia = useMemo(() => mediaQueue.filter(item => item.status === 'queued'), [mediaQueue]);
  const isRunning = ['connecting', 'running', 'stopping'].includes(snapshot.engineState);
  const ready = snapshot.wda.ready && snapshot.appium.ready;
  const selectedIphoneProfile = iphoneProfiles.find(id => id === normalizeInstagramHandle(config?.activeProfileId ?? ''))
    ?? iphoneProfiles[0];
  const state = profiles.includes(snapshot.sessionState?.profileId ?? '')
    ? snapshot.sessionState
    : snapshot.sessionStates.find(item => item.profileId === selectedIphoneProfile) ?? null;
  const activeTargetSeconds = state?.warmupTargetSeconds || PURE_WARMUP_TARGET_SECONDS;
  const breakSeconds = Math.max(0, Math.ceil((breakEndsAt - now) / 1000));
  const counters = state?.dailyCounters ?? {
    likesCount: 0,
    repostsCount: 0,
    commentsOpenedCount: 0,
    searchesDoneCount: 0,
    videosPublishedCount: 0,
  };
  const actionElapsedSeconds = snapshot.currentActionStartedAt
    ? Math.max(0, Math.floor((now - Date.parse(snapshot.currentActionStartedAt)) / 1_000))
    : 0;
  const todayKey = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();
  const activeLastActionMs = state?.lastWarmupFinishedAt || state?.lastActionTimestamp
    ? Date.parse(state.lastWarmupFinishedAt || state.lastActionTimestamp!)
    : NaN;
  const isActiveRecentOvernight = !Number.isNaN(activeLastActionMs) && (now - activeLastActionMs) < 10 * 3600 * 1000;
  const isActiveStale = Boolean(state?.date && state.date !== todayKey && !isActiveRecentOvernight);

  // Only backend-persisted seconds count toward progress. The action timer is
  // informative and must not manufacture unsaved progress in the dashboard.
  // Stale progress from yesterday without recent overnight activity is suppressed to 0.
  const displayedAccumulated = state && !isActiveStale
    ? Math.min(activeTargetSeconds, state.warmupSecondsAccumulated)
    : 0;
  const progress = state && activeTargetSeconds > 0
    ? Math.min(100, Math.round(displayedAccumulated / activeTargetSeconds * 100))
    : 0;
  // Cooldown display: 6h production window (2026-09-08)
  const COOLDOWN_WINDOW_MS = 6 * 3600 * 1000;
  const isCooldown = Boolean(
    state?.lastPublishedAt
    && (now - Date.parse(state.lastPublishedAt)) < COOLDOWN_WINDOW_MS,
  );
  const cooldownRemHours = isCooldown && state?.lastPublishedAt
    ? Math.ceil((COOLDOWN_WINDOW_MS - (now - Date.parse(state.lastPublishedAt))) / 3600000)
    : 0;

  const isPublishDoneToday = Boolean(state?.publishDoneToday && !isActiveStale);
  const isPublishLimitReached = Boolean((state?.localPublishFailuresToday ?? 0) >= 2 && !isPublishDoneToday && !isActiveStale);
  const isPublishDeferred = Boolean((state?.localPublishFailuresToday ?? 0) === 1 && !isPublishDoneToday && !isActiveStale);
  const publishDisplay = config?.operationMode === 'pure-warmup'
    ? 'Выключена'
    : isPublishDoneToday
      ? 'Подтверждена'
      : isCooldown
        ? `КД 6ч (~${cooldownRemHours}ч)`
        : isPublishLimitReached
          ? '0 / 1 (Лимит попыток)'
          : isPublishDeferred
            ? '0 / 1 (Отложена)'
            : 'Ожидает прогрева';
  const actionDisplay = snapshot.currentActionTotalSeconds
    ? `${snapshot.currentAction} [${Math.min(actionElapsedSeconds, snapshot.currentActionTotalSeconds)}/${snapshot.currentActionTotalSeconds}с]`
    : snapshot.currentAction;
  const remainingWarmupSeconds = state
    ? Math.max(0, activeTargetSeconds - displayedAccumulated)
    : 0;
  const nextSwipeSeconds = snapshot.currentActionTotalSeconds
    ? Math.max(0, snapshot.currentActionTotalSeconds - actionElapsedSeconds)
    : 0;
  const currentProfileId = state?.profileId ?? selectedIphoneProfile ?? '';
  const currentProfileIndex = profiles.findIndex(profile => profile.toLocaleLowerCase() === currentProfileId.toLocaleLowerCase());
  const nextProfileId = currentProfileIndex >= 0 && currentProfileIndex < profiles.length - 1
    ? profiles[currentProfileIndex + 1] ?? null
    : null;

  const computeProgressList = (
    accountList: string[],
    opMode: OperationMode,
    activeHandle: string,
  ) => {
    return accountList.map(profileId => {
      const profileState = snapshot.sessionStates.find(item => item.profileId.toLocaleLowerCase() === profileId.toLocaleLowerCase());
      const isCurrent = profileId.toLocaleLowerCase() === activeHandle.toLocaleLowerCase();
      const targetSeconds = profileState?.localWarmupPlan?.mode === opMode
        ? profileState.localWarmupPlan.targetSeconds
        : profileState?.warmupTargetSeconds || PURE_WARMUP_TARGET_SECONDS;
      const lastActionMs = profileState?.lastWarmupFinishedAt || profileState?.lastActionTimestamp
        ? Date.parse(profileState.lastWarmupFinishedAt || profileState.lastActionTimestamp!)
        : NaN;
      const isRecentOvernight = !Number.isNaN(lastActionMs) && (now - lastActionMs) < 10 * 3600 * 1000;
      const isStaleSession = Boolean(profileState?.date && profileState.date !== todayKey && !isRecentOvernight);
      const elapsed = profileState && !isStaleSession
        ? Math.min(targetSeconds, profileState.warmupSecondsAccumulated)
        : 0;
      const percent = targetSeconds > 0
        ? Math.min(100, Math.round(elapsed / targetSeconds * 100))
        : 0;
      return { profileId, state: profileState, elapsed, targetSeconds, percent, isCurrent, isStaleSession };
    });
  };

  const iphoneProgress = useMemo(() => computeProgressList(
    iphoneProfiles,
    config?.iphoneOperationMode ?? config?.operationMode ?? 'pure-warmup',
    currentProfileId,
  ), [iphoneProfiles, config?.iphoneOperationMode, config?.operationMode, currentProfileId, snapshot.sessionStates, now]);

  const ipadProgress = useMemo(() => computeProgressList(
    ipadProfiles,
    config?.ipadOperationMode ?? config?.operationMode ?? 'pure-warmup',
    config?.ipadActiveProfileId ?? ipadProfiles[0] ?? '',
  ), [ipadProfiles, config?.ipadOperationMode, config?.operationMode, config?.ipadActiveProfileId, snapshot.sessionStates, now]);

  const profileProgress = config?.deviceModel === 'ipad-5th-gen' ? ipadProgress : iphoneProgress;

  const activeOpMode = config?.deviceModel === 'ipad-5th-gen'
    ? (config?.ipadOperationMode ?? config?.operationMode ?? 'pure-warmup')
    : (config?.operationMode ?? 'pure-warmup');
  const allProfilesComplete = profileProgress.length > 0 && profileProgress.every(item =>
    item.percent === 100 && (
      activeOpMode === 'pure-warmup'
      || Boolean(item.state?.publishDoneToday)
      || Boolean(item.state?.quarantined)
      || (item.state?.localPublishFailuresToday ?? 0) >= 2
      || Boolean(item.state?.lastPublishedAt && (now - Date.parse(item.state.lastPublishedAt)) < COOLDOWN_WINDOW_MS)
    ),
  );
  const accountSwitchCopy = allProfilesComplete
    ? 'Контур завершён · Старт создаст новый прогон'
    : !isRunning
      ? 'Ожидание запуска'
      : nextProfileId
        ? `@${nextProfileId} через ${formatClock(remainingWarmupSeconds)}`
        : currentProfileIndex === profiles.length - 1 && profiles.length > 1
          ? `Финиш контура через ${formatClock(remainingWarmupSeconds)}`
          : 'Ожидание запуска';
  const rotationHint = !mainProfileValid && mainProfileChanged
    ? 'Введите имя пользователя Instagram.'
    : mainProfileChanged
      ? 'Сохраните основной аккаунт, чтобы обновить контур.'
      : requiresMainExclusion && !savedMainProfile
        ? 'Укажите основной аккаунт. Он будет исключён из ротации.'
        : iphoneProfiles.length === 0
          ? `В контуре пока нет профилей. Считайте аккаунты с ${localDevicePreset.label}.`
          : savedMainProfile
            ? `@${savedMainProfile} исключён из ротации.`
            : 'Все найденные аккаунты участвуют в ротации.';

  async function saveMainProfile(): Promise<void> {
    if (!config || !mainProfileValid || !mainProfileChanged || busy || isRunning) return;
    setBusy(true);
    setError('');
    try {
      const excluded = normalizeInstagramHandle(mainProfileValue);
      const queue = localIphoneRotationProfiles(configuredIphoneProfiles, excluded, localAccountPolicy);
      const next = await window.testStand.saveSettings({
        ...config,
        scenario: 'master-pipeline',
        profileMode: 'rotate-all',
        activeProfileId: queue.includes(config.activeProfileId) ? config.activeProfileId : queue[0] ?? config.activeProfileId,
        localMainProfileId: excluded,
      });
      setConfig(next);
      setMainProfileDraft(null);
    } catch (reason) { setError(messageOf(reason)); } finally { setBusy(false); }
  }

  async function update<K extends keyof RunConfig>(key: K, value: RunConfig[K]): Promise<void> {
    await updateConfig({ [key]: value } as Pick<RunConfig, K>);
  }

  async function updateConfig(patch: Partial<RunConfig>): Promise<void> {
    if (!config) return;
    const updated = { ...config, ...patch };
    setConfig(updated);
    try {
      const saved = await window.testStand.saveSettings(updated);
      setConfig(saved);
    } catch (reason) { setError(messageOf(reason)); }
  }

  async function refresh(): Promise<void> {
    try {
      const [next, queue] = await Promise.all([
        window.testStand.refresh(),
        window.testStand.getMediaQueue(),
      ]);
      setSnapshot(next);
      setMediaQueue(queue);
    } catch (reason) { setError(messageOf(reason)); }
  }

  async function toggleDuplicateAudit(): Promise<void> {
    const opening = !showDuplicateAudit;
    setShowDuplicateAudit(opening);
    if (!opening || duplicateAuditRows.length > 0 || duplicateAuditLoading) return;
    setDuplicateAuditLoading(true);
    setDuplicateAuditError('');
    try {
      setDuplicateAuditRows(await window.testStand.getRecentDuplicateGateAudits(20));
    } catch (reason) {
      setDuplicateAuditError(messageOf(reason));
    } finally {
      setDuplicateAuditLoading(false);
    }
  }

  const [checkingIphone, setCheckingIphone] = useState(false);
  const [checkingIpad, setCheckingIpad] = useState(false);

  async function handleCheckDevice(target: 'iphone' | 'ipad'): Promise<void> {
    if (target === 'iphone') setCheckingIphone(true);
    else setCheckingIpad(true);
    setError('');
    try {
      const next = await window.testStand.checkDevice(target);
      setSnapshot(next);
    } catch (reason) {
      setError(`Ошибка проверки связи с ${target === 'iphone' ? 'iPhone (USB)' : 'iPad (Wi-Fi)'}: ${messageOf(reason)}`);
    } finally {
      if (target === 'iphone') setCheckingIphone(false);
      else setCheckingIpad(false);
    }
  }

  async function healthCheck(): Promise<void> {
    setBusy(true);
    setError('');
    try { setSnapshot(await window.testStand.healthCheck()); }
    catch { setError('Проверьте USB-подключение iPhone.'); }
    finally { setBusy(false); }
  }

  async function discoverAccounts(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const discovered = await window.testStand.discoverAccounts();
      if (discovered.length > 0) {
        const nextSettings = await window.testStand.getSettings();
        const profiles = selectorsToProfiles(nextSettings.profileSelectors);
        const ipadProfiles = selectorsToProfiles(nextSettings.ipadProfileSelectors || []);
        setAccountsText(profiles.join('\n'));
        setIpadAccountsText(ipadProfiles.join('\n'));
        setConfig(nextSettings);
      } else {
        setError('На подключённых устройствах не найдены открытые профили Instagram.');
      }
    } catch (reason) {
      setError(`Ошибка сканирования профилей: ${messageOf(reason)}`);
    } finally {
      setBusy(false);
    }
  }

  async function switchLocalDevice(target: 'iphone-11-pro-max' | 'iphone-7-plus'): Promise<void> {
    if (!config || busy || isRunning || (config.localDeviceTarget ?? 'iphone-11-pro-max') === target) return;
    setBusy(true);
    setError('');
    setMainProfileDraft(null);
    try {
      const saved = await window.testStand.saveSettings({ ...config, localDeviceTarget: target });
      setConfig(saved);
      await refresh();
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  }

  async function toggleRun(): Promise<void> {
    if (!config || (!isRunning && ((requiresMainExclusion && !savedMainProfile) || mainProfileChanged || iphoneProfiles.length === 0))) return;
    setError('');
    try {
      setBusy(true);
      if (isRunning) {
        await window.testStand.stopRun();
      } else {
        await window.testStand.startRun({ ...config, scenario: 'master-pipeline', profileMode: 'rotate-all' });
      }
    } catch (reason) { setError(messageOf(reason)); } finally { setBusy(false); }
  }

  async function startPublicationOnly(): Promise<void> {
    if (!config || isRunning || busy) return;
    const publicationConfig = createLocalPublicationOnlyRunConfig(config, currentProfileId);
    if (!publicationConfig) {
      setError('Прямой тест доступен только для подтверждённого local-publication-test.mp4 на iPhone 7 Plus.');
      return;
    }
    setError('');
    setBusy(true);
    try { await window.testStand.startRun(publicationConfig); }
    catch (reason) { setError(messageOf(reason)); }
    finally { setBusy(false); }
  }

  async function beginNewQaRun(): Promise<void> {
    if (isRunning || !window.confirm('Архивировать текущие результаты и начать новый локальный QA-прогон?')) return;
    setBusy(true);
    setError('');
    try { setSnapshot(await window.testStand.beginNewQaRun()); }
    catch (reason) { setError(messageOf(reason)); }
    finally { setBusy(false); }
  }

  async function handleAnalyzeReach(): Promise<void> {
    setIsAnalyzingReach(true);
    setError('');
    try {
      const result = await window.testStand.analyzeAccountsReach();
      setReachAnalysis(result);
      setShowReachModal(true);
      await refresh();
    } catch (reason) {
      setError(`Ошибка анализа охватов: ${messageOf(reason)}`);
    } finally {
      setIsAnalyzingReach(false);
    }
  }

  if (!config) return <div className="loading">Открываем Control Center…</div>;

  if (activeDeviceModel === 'iphone-7-plus') {
    return <LocalDashboard
      snapshot={snapshot}
      config={config}
      profiles={iphoneProgress}
      queue={queuedMedia}
      currentProfile={currentProfileId}
      phase={stageLabel(snapshot.currentStage)}
      action={actionDisplay}
      counters={state?.date === todayKey ? counters : undefined}
      breakLabel={breakSeconds > 0 ? `После @${warmupBreak?.profileId} · ${formatClock(breakSeconds)}` : undefined}
      busy={busy}
      running={isRunning}
      ready={ready}
      canStart={Boolean((!requiresMainExclusion || savedMainProfile) && !mainProfileChanged && iphoneProfiles.length > 0 && breakSeconds === 0)}
      error={error}
      exclusion={{ value: mainProfileValue, changed: mainProfileChanged, valid: mainProfileValid, hint: rotationHint }}
      onExclusionChange={setMainProfileDraft}
      onSaveExclusion={saveMainProfile}
      onLocalDeviceChange={switchLocalDevice}
      onRun={toggleRun}
      onPublishOnly={startPublicationOnly}
      onCheckConnection={healthCheck}
      onDiscoverAccounts={discoverAccounts}
      onRefresh={refresh}
      onModeChange={mode => updateConfig({ iphoneOperationMode: mode, operationMode: mode, ...(mode === 'warmup-publish' ? { iphonePublishConfirmed: true } : {}) })}
      onMediaChange={mediaPath => update('mediaPath', mediaPath)}
      onOpenMedia={() => window.testStand.openMediaQueueDirectory()}
    />;
  }

  return (
    <main className="app-shell" data-testid="app-shell">
      <header className="top-bar">
        <div className="brand">
          <div className="brand-badge">IF</div>
          <div>
            <h1>Instagram Flow</h1>
            <p>iPhone 11 Pro Max · USB</p>
          </div>
        </div>
        <div className="header-chips">
          <StatusDot label={ready ? 'iPhone готов' : 'iPhone не готов'} ready={ready} />
          <button className="secondary" disabled={busy || isRunning} onClick={() => void healthCheck()}>Проверить связь</button>
          <button
            className="secondary"
            disabled={busy || isRunning}
            onClick={() => void discoverAccounts()}
          >
            Считать профили
          </button>
          <button
            type="button"
            className="secondary reach-analysis-trigger"
            disabled={busy || isRunning || isAnalyzingReach}
            title="Глубокий анализ охватов, просмотров, лайков и видео на всех аккаунтах для авто-приоритизации очереди и прогрева"
            onClick={() => void handleAnalyzeReach()}
          >
            {isAnalyzingReach ? '⏳ Анализ…' : '📊 Анализ охватов'}
          </button>
          <button
            type="button"
            className={`secondary screen-header-toggle ${showScreen ? 'active' : ''}`}
            onClick={() => setShowScreen(!showScreen)}
            title={showScreen ? `Скрыть экран ${config?.deviceModel === 'ipad-5th-gen' ? 'iPad' : 'iPhone'}` : `Показать живой экран ${config?.deviceModel === 'ipad-5th-gen' ? 'iPad' : 'iPhone'}`}
          >
            {showScreen ? 'Скрыть экран' : 'Показать экран'}
          </button>
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <div className={`workspace-layout ${showScreen ? 'with-screen' : ''} ${isScreenExpanded ? 'screen-expanded' : ''}`}>
        <div className="workspace-main-column">
          <section className="control-bar rotation-panel" data-testid="control-bar" aria-labelledby="rotation-heading">
            <div className="rotation-overview">
              <h2 id="rotation-heading" data-testid="profile-mode">Ротация профилей</h2>
              {iphoneProfiles.length > 0 && (
                <ul className="rotation-profiles" aria-label="Профили в контуре" data-testid="rotation-profiles">
                  {iphoneProfiles.map(id => <li key={id}>@{id}</li>)}
                </ul>
              )}
            </div>
            <div className="rotation-controls">
              <div className="rotation-exclusion">
                <label htmlFor="main-profile">Основной аккаунт</label>
                <div className="rotation-input">
                  <input
                    id="main-profile"
                    data-testid="main-profile"
                    list="main-profile-options"
                    value={mainProfileValue}
                    placeholder="@имя_пользователя"
                    maxLength={31}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy || isRunning}
                    aria-describedby="rotation-hint"
                    aria-invalid={mainProfileChanged && !mainProfileValid}
                    onChange={event => setMainProfileDraft(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') void saveMainProfile();
                    }}
                  />
                  <datalist id="main-profile-options">
                    {configuredIphoneProfiles.map(id => <option key={id} value={id} />)}
                  </datalist>
                  {mainProfileChanged && (
                    <button className="secondary" disabled={busy || isRunning || !mainProfileValid} onClick={() => void saveMainProfile()}>
                      Сохранить
                    </button>
                  )}
                </div>
              </div>
              <label>
                <span>Режим работы</span>
                <select
                  data-testid="operation-mode"
                  value={config.iphoneOperationMode ?? config.operationMode}
                  disabled={busy || isRunning}
                  onChange={event => {
                    const newMode = event.target.value as RunConfig['operationMode'];
                    void updateConfig({
                      iphoneOperationMode: newMode,
                      operationMode: newMode,
                      ...(newMode === 'warmup-publish' ? { iphonePublishConfirmed: true } : {}),
                    });
                  }}
                >
                  <option value="warmup-publish">Прогрев и публикация</option>
                  <option value="pure-warmup">Только прогрев</option>
                </select>
              </label>
              <button
                className={`primary compact-start ${isRunning ? 'pause' : ''}`}
                data-testid="start-pause"
                onClick={() => void toggleRun()}
                disabled={busy || snapshot.engineState === 'stopping' || (!isRunning && (
                  !savedMainProfile || mainProfileChanged || iphoneProfiles.length === 0 || breakSeconds > 0
                ))}
              >
                <span aria-hidden="true">{isRunning ? 'Ⅱ' : '▶'}</span>{isRunning ? 'Пауза' : 'Запустить ротацию'}
              </button>
            </div>
            <p className="rotation-hint" id="rotation-hint">{rotationHint}</p>
          </section>

          {config.deviceModel === 'both-devices' && (
            <div className="dual-device-panels" data-testid="dual-device-panels">
              <div className="device-control-panel iphone">
                <div className="device-panel-header">
                  <div className="device-panel-title">
                    <span className="device-icon">📱</span>
                    <div>
                      <div className="device-title-row">
                        <strong>iPhone 11 Pro Max</strong>
                        <span className="hybrid-badge usb">🔌 USB-кабель</span>
                      </div>
                      <small>{config.iphoneWdaUrl || 'http://127.0.0.1:8100'}</small>
                    </div>
                  </div>
                  <div className="device-header-actions">
                    <button
                      type="button"
                      className={`btn-ping-device top-card ${checkingIphone ? 'spinning' : ''}`}
                      disabled={checkingIphone || isRunning}
                      onClick={() => void handleCheckDevice('iphone')}
                      title="Перепроверить связь с iPhone по USB (127.0.0.1:8100)"
                    >
                      {checkingIphone ? '⏳...' : '🔄 Проверить'}
                    </button>
                    <span className={`device-status-pill ${snapshot.iphoneStatus ? (snapshot.iphoneStatus.ready ? 'ready' : 'offline') : (snapshot.wda.ready ? 'ready' : 'offline')}`}>
                      {snapshot.iphoneStatus ? (snapshot.iphoneStatus.ready ? '🟢 USB готов' : '🔴 Не подключен') : (snapshot.wda.ready ? '🟢 USB готов' : '🔴 Не подключен')}
                    </span>
                  </div>
                </div>
                <div className="device-panel-controls">
                  <label>
                    <span>РЕЖИМ IPHONE</span>
                    <select
                      data-testid="operation-mode"
                      value={config.iphoneOperationMode ?? config.operationMode}
                      disabled={isRunning}
                      onChange={e => {
                        const newMode = e.target.value as RunConfig['operationMode'];
                        void updateConfig({
                          iphoneOperationMode: newMode,
                          ...(newMode === 'warmup-publish' ? { iphonePublishConfirmed: true } : {}),
                        });
                      }}
                    >
                      <option value="warmup-publish">Прогрев + Публикация 1 ролика</option>
                      <option value="pure-warmup">Глухой прогрев · 30 минут</option>
                    </select>
                  </label>
                  <label>
                    <span>АКТИВНЫЙ ПРОФИЛЬ</span>
                    <select
                      data-testid="active-profile"
                      value={config.activeProfileId}
                      disabled={isRunning}
                      onChange={e => void updateConfig({ activeProfileId: e.target.value })}
                    >
                      {iphoneProfiles.map(id => <option key={id} value={id}>@{id}</option>)}
                    </select>
                  </label>
                </div>
                {(config.iphoneOperationMode ?? config.operationMode) === 'warmup-publish' && (
                  <label className="device-publish-toggle">
                    <input
                      type="checkbox"
                      checked={Boolean(config.iphonePublishConfirmed ?? config.publishConfirmed)}
                      disabled={isRunning}
                      onChange={e => void updateConfig({ iphonePublishConfirmed: e.target.checked })}
                    />
                    <span>Разрешить публикацию на iPhone</span>
                  </label>
                )}
              </div>

              <div className="device-control-panel ipad">
                <div className="device-panel-header">
                  <div className="device-panel-title">
                    <span className="device-icon">📟</span>
                    <div>
                      <div className="device-title-row">
                        <strong>iPad 5th Gen (9.7")</strong>
                        <span className="hybrid-badge wifi">📶 Wi-Fi Онлайн</span>
                      </div>
                      <small>{config.ipadWdaUrl || 'http://192.168.1.39:8100'}</small>
                    </div>
                  </div>
                  <div className="device-header-actions">
                    <button
                      type="button"
                      className={`btn-ping-device top-card ${checkingIpad ? 'spinning' : ''}`}
                      disabled={checkingIpad || isRunning}
                      onClick={() => void handleCheckDevice('ipad')}
                      title="Перепроверить связь с iPad по Wi-Fi (192.168.1.39:8100)"
                    >
                      {checkingIpad ? '⏳...' : '🔄 Проверить'}
                    </button>
                    <span className={`device-status-pill ${snapshot.ipadStatus?.ready ? 'ready' : 'offline'}`}>
                      {snapshot.ipadStatus?.ready ? '🟢 Wi-Fi готов' : '🔴 Не подключен'}
                    </span>
                  </div>
                </div>
                <div className="device-panel-controls">
                  <label>
                    <span>РЕЖИМ IPAD</span>
                    <select
                      value={config.ipadOperationMode ?? config.operationMode}
                      disabled={isRunning}
                      onChange={e => {
                        const newMode = e.target.value as RunConfig['operationMode'];
                        void updateConfig({
                          ipadOperationMode: newMode,
                          ...(newMode === 'warmup-publish' ? { ipadPublishConfirmed: true } : {}),
                        });
                      }}
                    >
                      <option value="pure-warmup">Глухой прогрев · 30 минут</option>
                      <option value="warmup-publish">Прогрев + Публикация 1 ролика</option>
                    </select>
                  </label>
                  <label>
                    <span>АКТИВНЫЙ ПРОФИЛЬ</span>
                    <select
                      value={config.ipadActiveProfileId || ipadProfiles[0]}
                      disabled={isRunning}
                      onChange={e => void updateConfig({ ipadActiveProfileId: e.target.value })}
                    >
                      {ipadProfiles.map(id => <option key={id} value={id}>@{id}</option>)}
                    </select>
                  </label>
                </div>
                {(config.ipadOperationMode ?? config.operationMode) === 'warmup-publish' && (
                  <label className="device-publish-toggle">
                    <input
                      type="checkbox"
                      checked={Boolean(config.ipadPublishConfirmed ?? config.publishConfirmed)}
                      disabled={isRunning}
                      onChange={e => void updateConfig({ ipadPublishConfirmed: e.target.checked })}
                    />
                    <span>Разрешить публикацию на iPad</span>
                  </label>
                )}
              </div>
            </div>
          )}

          {config.deviceModel !== 'both-devices' && (config.deviceModel === 'ipad-5th-gen' ? (config.ipadOperationMode ?? config.operationMode) : (config.iphoneOperationMode ?? config.operationMode)) === 'warmup-publish' && (
            <label className="confirm-row compact-confirm" data-testid="publish-confirm-row">
              <input
                type="checkbox"
                data-testid="publish-confirm-toggle"
                checked={Boolean(config.deviceModel === 'ipad-5th-gen' ? (config.ipadPublishConfirmed ?? config.publishConfirmed) : (config.iphonePublishConfirmed ?? config.publishConfirmed))}
                disabled={isRunning}
                onChange={event => {
                  if (config.deviceModel === 'ipad-5th-gen') {
                    void updateConfig({
                      ipadPublishConfirmed: event.target.checked,
                      publishConfirmed: event.target.checked,
                      enableShareConfirm: event.target.checked,
                    });
                  } else {
                    void updateConfig({
                      iphonePublishConfirmed: event.target.checked,
                      publishConfirmed: event.target.checked,
                      enableShareConfirm: event.target.checked,
                    });
                  }
                }}
              />
              <span>
                <strong>Разрешить публикацию видео из базы</strong>
                <small>Ролик из очереди будет опубликован на 60% прогрева, если аккаунт готов.</small>
              </span>
            </label>
          )}

      <section className="dashboard-grid">
        <article className="progress-card">
          <div className="status-head"><div><div className="eyebrow">СЕГОДНЯ</div><h2>{allProfilesComplete && !isRunning ? 'Готов к новому прогону' : stageLabel(snapshot.currentStage)}</h2></div><span className={`live-chip ${isRunning ? 'on' : ''}`}>{isRunning ? 'LIVE' : 'IDLE'}</span></div>
          <div className="progress-ring" style={{ '--progress': `${progress * 3.6}deg` } as React.CSSProperties}>
            <div><strong>{progress}%</strong><small>выполнено</small></div>
          </div>
          <div className="metric-grid">
            <Metric label="Пройдено" value={formatClock(displayedAccumulated)} />
            <Metric label="Осталось прогрева" value={state ? formatDuration(remainingWarmupSeconds) : '—'} accent />
            <Metric label="До свайпа" value={nextSwipeSeconds > 0 ? `${nextSwipeSeconds} сек` : '—'} />
            <Metric label="Цель профиля" value={formatDuration(activeTargetSeconds)} />
            <Metric label="Публикация" value={publishDisplay} accent={state?.publishDoneToday} />
            <Metric label="КПД аккаунта" value={state?.kpdMetrics ? `${state.kpdMetrics.score}% (${state.kpdMetrics.tier === 'healthy' ? '🟢' : state.kpdMetrics.tier === 'moderate' ? '🟡' : '🔴'})` : '—'} />

          </div>
        </article>

        <article className="telemetry-card">
          <div className="eyebrow">ДЕЙСТВИЯ</div>
          <div className={`current-action ${isRunning ? 'active' : ''}`} data-testid="current-action">
            <span>Текущее действие на устройстве</span>
            <strong>{actionDisplay}</strong>
          </div>
          {snapshot.plannedAction && (
            <div className="planned-action" data-testid="planned-action">
              <span>План / Следующее действие</span>
              <strong>{snapshot.plannedAction}</strong>
            </div>
          )}
          {snapshot.activeCheckpoint && (
            <div className="checkpoint-badge" data-testid="active-checkpoint">
              <span>💾 Чекпоинт: @{snapshot.activeCheckpoint.profileId} ({snapshot.activeCheckpoint.workflow} / {snapshot.activeCheckpoint.step})</span>
            </div>
          )}
          <div className="counter-grid" data-testid="daily-action-counters">
            <CounterWidget label="Лайки" value={counters.likesCount} icon="♥" />
            <CounterWidget label="Репосты" value={counters.repostsCount} icon="↗" />
            <CounterWidget label="Комментарии" value={counters.commentsOpenedCount} icon="◌" />
            <CounterWidget label="Поиск / Ниша" value={counters.searchesDoneCount} icon="🔍" />
            <CounterWidget label="Публикации" value={counters.videosPublishedCount} icon="▶" />
            <CounterWidget label="События" value={state?.actionHistoryLog.length ?? 0} icon="≡" />
          </div>
          <div className="status-line">
            {config?.deviceModel === 'both-devices' ? (
              <>
                <span><StatusDot label="iPhone" ready={snapshot.iphoneStatus ? snapshot.iphoneStatus.ready : snapshot.wda.ready} /></span>
                <span><StatusDot label="iPad" ready={snapshot.ipadStatus ? snapshot.ipadStatus.ready : false} /></span>
              </>
            ) : (
              <span><StatusDot label={config?.deviceModel === 'ipad-5th-gen' ? 'iPad' : 'iPhone'} ready={snapshot.wda.ready} /></span>
            )}
            <span><StatusDot label="WDA" ready={snapshot.wda.ready} /></span>
            <span><StatusDot label="Appium" ready={snapshot.appium.ready} /></span>
            <span className="ip-status">IP <strong>{snapshot.externalIp ?? '—'}</strong></span>
          </div>
          <div className="resume-note">
            <span>{currentProfileId ? `@${currentProfileId}` : 'Сессия ещё не начата'}</span>
            {breakSeconds > 0 && <small role="status">Телефон свободен после @{warmupBreak?.profileId} ещё <strong>{Math.floor(breakSeconds / 60)}:{String(breakSeconds % 60).padStart(2, '0')}</strong></small>}
            {state?.localWarmupPlan && <small>Оценка готовности: <strong>{{
              healthy: 'стабильная', moderate: 'средняя', degraded: 'нужен дополнительный прогрев', 'insufficient-data': 'мало данных',
            }[state.localWarmupPlan.tier]}</strong></small>}
            {state?.localWarmupPlan?.mode === 'warmup-publish' && <small>Публикация на 60% при готовности аккаунта.</small>}
            {state?.lastActionTimestamp && <small>Обновлено {formatTimestamp(state.lastActionTimestamp)}</small>}
            <small className={ready ? 'ready-copy' : 'offline-copy'}>{ready ? 'Устройство готово к запуску' : 'Подключите USB и проверьте WDA'}</small>
          </div>
        </article>
      </section>

      {snapshot.mediaPreflight.length > 0 && (
        <section className="media-preflight-card" data-testid="media-preflight">
          <div className="section-title">
            <div>
              <div className="eyebrow">ПРОВЕРКА ИСТОЧНИКОВ</div>
              <h3>Сверка видео перед публикацией</h3>
            </div>
            {(() => {
              const banner = getMediaPreflightBanner(snapshot.mediaPreflight);
              return banner ? <span className={`media-preflight-${banner.state}`}>{banner.text}</span> : null;
            })()}
          </div>
          <div className="media-preflight-list">
            {snapshot.mediaPreflight.map((item: MediaPreflightStatus) => {
              const photosLabel = item.photosCoverage === 'complete' ? 'полная' : item.photosCoverage === 'in-progress' ? 'в процессе' : item.photosCoverage === 'partial' ? 'частичная' : item.photosCoverage === 'failed' ? 'ошибка' : 'не начата';
              const instagramLabel = item.instagramCoverage === 'complete' ? 'полная' : item.instagramCoverage === 'in-progress' ? 'в процессе' : item.instagramCoverage === 'partial' ? 'частичная' : item.instagramCoverage === 'failed' ? 'ошибка' : 'не начата';
              const duplicateLabel = item.duplicateVerdict === 'clear' ? 'дубль не найден' : item.duplicateVerdict === 'duplicate' ? 'дубль найден' : item.duplicateVerdict === 'blocked' ? 'проверка заблокирована' : item.duplicateVerdict === 'unknown' ? 'неизвестно' : 'ожидается';
              const photosCount = item.photosTotal === null ? `${item.photosProcessed} обработано` : `${item.photosProcessed}/${item.photosTotal}`;
              const instagramCount = item.instagramTotal === null ? `${item.instagramProcessed} публикаций` : `${item.instagramProcessed}/${item.instagramTotal}`;
              const deviceLabel = item.deviceModel === 'both-devices' ? 'iPhone + iPad' : item.deviceModel === 'ipad-5th-gen' ? 'iPad' : 'iPhone';
              const selectedScope = item.deviceModel === 'ipad-5th-gen' ? config?.ipadPhotosInventoryScope : config?.iphonePhotosInventoryScope;
              return (
                <article className="media-preflight-row" key={`${item.deviceId}:${item.profileId ?? 'device'}`}>
                  <div className="media-preflight-heading"><strong>{deviceLabel}{item.profileId ? ` · @${item.profileId}` : ''}</strong><small>{new Date(item.updatedAt).toLocaleTimeString()}</small></div>
                  <div className="media-preflight-metrics">
                    <span>Photos: <b>{photosLabel}</b> <small>{photosCount}</small></span>
                    <span>Область: <b>{item.photosScope?.kind === 'album' ? item.photosScope.title : item.photosScope?.kind === 'recent-videos' ? `последние ${item.photosScope.count} видео` : 'вся библиотека'}</b></span>
                    <span>Instagram: <b>{instagramLabel}</b> <small>{instagramCount}</small></span>
                    <span>Дубликат: <b>{duplicateLabel}</b></span>
                  </div>
                  {item.photosScope && item.deviceModel !== 'both-devices' && (
                    <label className="field">
                      <span>Область публикации на {deviceLabel}</span>
                      <select
                        value={selectedScope?.kind === 'recent-videos' ? 'recent-20' : selectedScope?.kind === 'album' ? selectedScope.localIdentifier : ''}
                        disabled={snapshot.engineState !== 'idle'}
                        onChange={event => {
                          const album = item.availableAlbums?.find(entry => entry.localIdentifier === event.target.value);
                          const scope: RunConfig['photosInventoryScope'] = event.target.value === 'recent-20'
                            ? { kind: 'recent-videos', count: 20 }
                            : album ? { kind: 'album', localIdentifier: album.localIdentifier, title: album.title } : { kind: 'full-library' };
                          void update(item.deviceModel === 'ipad-5th-gen' ? 'ipadPhotosInventoryScope' : 'iphonePhotosInventoryScope', scope);
                        }}
                      >
                        <option value="">Вся библиотека Photos</option>
                        <option value="recent-20">Последние 20 видео</option>
                        {(item.availableAlbums ?? []).map(album => {
                          const duplicateTitle = item.availableAlbums!.filter(other => other.title === album.title).length !== 1;
                          return <option key={album.localIdentifier} value={album.localIdentifier} disabled={duplicateTitle}>
                            {album.title} · {album.videoCount} видео{duplicateTitle ? ' · название не уникально' : ''}
                          </option>;
                        })}
                      </select>
                    </label>
                  )}
                  {item.reason && <p>{item.reason}</p>}
                </article>
              );
            })}
          </div>
          <div className="duplicate-audit-disclosure" data-testid="duplicate-audit-disclosure">
            <button type="button" className="secondary" aria-expanded={showDuplicateAudit} onClick={() => void toggleDuplicateAudit()}>
              {showDuplicateAudit ? 'Скрыть историю проверок' : 'Показать последние проверки дублей'}
            </button>
            {showDuplicateAudit && (
              <div className="duplicate-audit-list" aria-live="polite">
                {duplicateAuditLoading && <p>Загрузка истории проверок…</p>}
                {duplicateAuditError && <p className="duplicate-audit-error">Не удалось загрузить историю: {duplicateAuditError}</p>}
                {!duplicateAuditLoading && !duplicateAuditError && duplicateAuditRows.length === 0 && <p>Сохранённых проверок пока нет.</p>}
                {duplicateAuditRows.map(audit => (
                  <article key={audit.gateId} className="duplicate-audit-row">
                    <div className="duplicate-audit-heading">
                      <strong>@{audit.profileId} · {audit.phase === 'pre-share' ? 'перед Share' : 'кандидат'}</strong>
                      <span>{audit.verdict === 'clear' ? 'дубль не найден' : audit.verdict === 'duplicate' ? 'дубль найден' : audit.verdict === 'blocked' ? 'заблокировано' : 'неизвестный результат'}</span>
                      <small>{new Date(audit.recordedAt).toLocaleString()}</small>
                    </div>
                    <div className="duplicate-audit-meta">Алгоритм: {audit.algorithmVersion} · устройство: {audit.deviceId}{audit.attemptId ? ` · попытка: ${audit.attemptId}` : ''}</div>
                    <div className="duplicate-audit-evidence">Сопоставление: {formatDuplicateGateAuditSummary(audit)}{audit.matchedIdentifier ? ` · совпавший пост: ${audit.matchedIdentifier}` : ''}</div>
                    <p>{audit.reason}</p>
                  </article>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      <section className="accounts-progress-card" data-testid="accounts-progress">
        <div className="section-title account-progress-title">
          <div>
            <div className="eyebrow">ПРОГРЕВ АККАУНТОВ</div>
            <h3>Дневной прогресс <span className="smart-queue-badge" title="Наименее прогретый аккаунт запускается в первую очередь">✨ Умная очередь</span></h3>
          </div>
          <div className="account-progress-actions">
            <button
              type="button"
              className="secondary reach-btn"
              disabled={busy || isRunning || isAnalyzingReach}
              title="Анализировать статистику по охватам видео на всех аккаунтах"
              onClick={() => void handleAnalyzeReach()}
            >
              {isAnalyzingReach ? '⏳ Анализ…' : '📊 Анализ охватов'}
            </button>
            <button data-testid="reset-qa-run" className="secondary new-run" disabled={busy || isRunning} onClick={() => void beginNewQaRun()}>Новый QA-прогон</button>
            <div className="next-account-swap"><span>Следующее переключение</span><strong>{accountSwitchCopy}</strong></div>
          </div>
        </div>

        {config.deviceModel === 'both-devices' ? (
          <>
            <div className="device-hub-tabs">
              <button
                type="button"
                className={`device-hub-tab ${deviceTab === 'all' ? 'active' : ''}`}
                onClick={() => setDeviceTab('all')}
              >
                ⚡ Все устройства ({iphoneProfiles.length + ipadProfiles.length})
              </button>
              <button
                type="button"
                className={`device-hub-tab ${deviceTab === 'iphone' ? 'active' : ''}`}
                onClick={() => setDeviceTab('iphone')}
              >
                📱 iPhone 11 Pro Max ({iphoneProfiles.length})
              </button>
              <button
                type="button"
                className={`device-hub-tab ${deviceTab === 'ipad' ? 'active' : ''}`}
                onClick={() => setDeviceTab('ipad')}
              >
                📟 iPad 5th Gen ({ipadProfiles.length})
              </button>
            </div>

            {(deviceTab === 'all' || deviceTab === 'iphone') && (
              <div className="device-sub-section">
                <div className="device-sub-header">
                  <div className="device-sub-header-title">
                    <span>📱</span>
                    <strong>iPhone 11 Pro Max ({iphoneProfiles.length} акк.)</strong>
                    <span className="hybrid-chip usb">🔌 USB (127.0.0.1)</span>
                    <span className={`device-mode-chip ${(config?.iphoneOperationMode ?? config?.operationMode) === 'warmup-publish' ? 'publish' : 'warmup'}`}>
                      {(config?.iphoneOperationMode ?? config?.operationMode) === 'pure-warmup' ? 'Глухой прогрев' : 'Прогрев + Публикация'}
                    </span>
                  </div>
                  <div className="device-sub-header-meta">
                    <span>{snapshot.iphoneStatus ? (snapshot.iphoneStatus.ready ? '🟢 USB готов' : '🔴 Офлайн') : (snapshot.wda.ready ? '🟢 USB готов' : '🔴 Офлайн')}</span>
                    <button
                      type="button"
                      className={`btn-ping-device ${checkingIphone ? 'spinning' : ''}`}
                      disabled={checkingIphone || isRunning}
                      onClick={() => void handleCheckDevice('iphone')}
                      title="Перепроверить WDA связь с iPhone (USB)"
                    >
                      {checkingIphone ? '⏳...' : '🔄 Проверить связь'}
                    </button>
                  </div>
                </div>
                <div className="account-progress-list">
                  {iphoneProgress.map(item => {
                    const lifetimeMin = Math.round((item.state?.totalLifetimeWarmupSeconds ?? item.elapsed) / 60);
                    const isSwapAccount = (config.iphoneVpnSwapProfileId || config.vpnSwapProfileId)?.trim().toLowerCase() === item.profileId.replace(/^@+/u, '').toLowerCase();
                    const targetMode = config?.iphoneOperationMode ?? config?.operationMode ?? 'pure-warmup';
                    return (
                      <div
                        className={`account-progress-row ${item.isCurrent ? 'active' : ''} ${isSwapAccount ? 'swap' : ''}`}
                        key={item.profileId}
                        onClick={() => void updateConfig({ activeProfileId: item.profileId })}
                        title="Нажмите, чтобы сделать активным аккаунтом на iPhone"
                        style={{ cursor: 'pointer' }}
                      >
                        <div className="account-progress-identity">
                          <span className="account-avatar">{item.profileId.slice(0, 2).toUpperCase()}</span>
                          <div>
                            <strong>@{item.profileId}</strong>
                            {isSwapAccount && <span className="swap-chip">🔁 VPN SWAP</span>}
                            {item.state?.kpdMetrics && (
                              <span
                                className={`kpd-chip ${item.state.kpdMetrics.tier}`}
                                title={`КПД аккаунта: ${item.state.kpdMetrics.score}%\nНишевый индекс: ${item.state.kpdMetrics.nicheAffinityScore}%\n${item.state.kpdMetrics.recommendation}`}
                              >
                                ⚡ {item.state.kpdMetrics.score}%
                              </span>
                            )}
                            {item.state?.reachMetrics && (
                              <span
                                className={`reach-badge ${item.state.reachMetrics.needsBoost ? 'boost' : 'normal'}`}
                                title={item.state.reachMetrics.boostReason || `Балл эффективности: ${item.state.reachMetrics.performanceScorePercent}%`}
                                onClick={(e) => { e.stopPropagation(); setShowReachModal(true); }}
                              >
                                {item.state.reachMetrics.needsBoost
                                  ? `🚀 Разгон ${Math.round(item.state.reachMetrics.recommendedWarmupMultiplier * 100)}%`
                                  : `📈 ${item.state.reachMetrics.performanceScorePercent}%`}
                              </span>
                            )}
                            <small>
                              {item.isCurrent ? 'Текущий профиль' : item.state ? 'Данные сохранены' : 'Ещё не запускался'}
                              {targetMode === 'warmup-publish' ? (
                                (item.state?.publishDoneToday && !item.isStaleSession)
                                  ? ' · 🎬 1/1'
                                  : (item.state?.lastPublishedAt && (now - Date.parse(item.state.lastPublishedAt)) < 12 * 3600 * 1000)
                                    ? ' · ⏳ КД 12ч'
                                    : ` · ⏳ План: ~${item.state?.plannedPublishMinute ?? 20}м`
                              ) : null}
                              {` · Всего: ${lifetimeMin} мин`}
                            </small>
                          </div>
                        </div>
                        <div className="account-progress-track" aria-label={`Прогрев ${item.profileId}: ${item.percent}%`}>
                          <i style={{ width: `${item.percent}%` }} />
                        </div>

                        <strong className="account-progress-percent">{item.percent}%</strong>
                        <span className="account-progress-time">
                          {item.state ? `${formatClock(item.elapsed)} / ${formatClock(item.targetSeconds)}` : `00:00 / ${formatClock(item.targetSeconds)}`}
                        </span>
                        <span className={`account-publish-state ${item.state?.publishDoneToday ? 'done' : ''}`}>
                          {item.state?.publishDoneToday
                            ? 'Опубликовано'
                            : targetMode === 'pure-warmup'
                              ? 'Только прогрев'
                              : 'Ожидает публикации'}
                        </span>
                      </div>
                    );
                  })}
                  {iphoneProgress.length === 0 && <p className="empty">Добавьте профили iPhone в расширенных настройках.</p>}
                </div>
              </div>
            )}

            {(deviceTab === 'all' || deviceTab === 'ipad') && (
              <div className="device-sub-section">
                <div className="device-sub-header">
                  <div className="device-sub-header-title">
                    <span>📟</span>
                    <strong>iPad 5th Gen (9.7") ({ipadProfiles.length} акк.)</strong>
                    <span className="hybrid-chip wifi">📶 Wi-Fi (192.168.1.39)</span>
                    <span className={`device-mode-chip ${(config?.ipadOperationMode ?? config?.operationMode) === 'warmup-publish' ? 'publish' : 'warmup'}`}>
                      {(config?.ipadOperationMode ?? config?.operationMode) === 'pure-warmup' ? 'Глухой прогрев' : 'Прогрев + Публикация'}
                    </span>
                  </div>
                  <div className="device-sub-header-meta">
                    <span>{snapshot.ipadStatus ? (snapshot.ipadStatus.ready ? '🟢 Wi-Fi готов' : '🔴 Офлайн') : '🔴 Офлайн'}</span>
                    <button
                      type="button"
                      className={`btn-ping-device ${checkingIpad ? 'spinning' : ''}`}
                      disabled={checkingIpad || isRunning}
                      onClick={() => void handleCheckDevice('ipad')}
                      title="Перепроверить WDA связь с iPad (Wi-Fi)"
                    >
                      {checkingIpad ? '⏳...' : '🔄 Проверить связь'}
                    </button>
                  </div>
                </div>
                <div className="account-progress-list">
                  {ipadProgress.map(item => {
                    const lifetimeMin = Math.round((item.state?.totalLifetimeWarmupSeconds ?? item.elapsed) / 60);
                    const isSwapAccount = config.ipadVpnSwapProfileId?.trim().toLowerCase() === item.profileId.replace(/^@+/u, '').toLowerCase();
                    const targetMode = config?.ipadOperationMode ?? config?.operationMode ?? 'pure-warmup';
                    return (
                      <div
                        className={`account-progress-row ${item.isCurrent ? 'active' : ''} ${isSwapAccount ? 'swap' : ''}`}
                        key={item.profileId}
                        onClick={() => void updateConfig({ ipadActiveProfileId: item.profileId })}
                        title="Нажмите, чтобы сделать активным аккаунтом на iPad"
                        style={{ cursor: 'pointer' }}
                      >
                        <div className="account-progress-identity">
                          <span className="account-avatar">{item.profileId.slice(0, 2).toUpperCase()}</span>
                          <div>
                            <strong>@{item.profileId}</strong>
                            {isSwapAccount && <span className="swap-chip">🔁 VPN SWAP</span>}
                            {item.state?.kpdMetrics && (
                              <span
                                className={`kpd-chip ${item.state.kpdMetrics.tier}`}
                                title={`КПД аккаунта: ${item.state.kpdMetrics.score}%\nНишевый индекс: ${item.state.kpdMetrics.nicheAffinityScore}%\n${item.state.kpdMetrics.recommendation}`}
                              >
                                ⚡ {item.state.kpdMetrics.score}%
                              </span>
                            )}
                            {item.state?.reachMetrics && (
                              <span
                                className={`reach-badge ${item.state.reachMetrics.needsBoost ? 'boost' : 'normal'}`}
                                title={item.state.reachMetrics.boostReason || `Балл эффективности: ${item.state.reachMetrics.performanceScorePercent}%`}
                                onClick={(e) => { e.stopPropagation(); setShowReachModal(true); }}
                              >
                                {item.state.reachMetrics.needsBoost
                                  ? `🚀 Разгон ${Math.round(item.state.reachMetrics.recommendedWarmupMultiplier * 100)}%`
                                  : `📈 ${item.state.reachMetrics.performanceScorePercent}%`}
                              </span>
                            )}
                            <small>
                              {item.isCurrent ? 'Текущий профиль' : item.state ? 'Данные сохранены' : 'Ещё не запускался'}
                              {targetMode === 'warmup-publish' ? (
                                (item.state?.publishDoneToday && !item.isStaleSession)
                                  ? ' · 🎬 1/1'
                                  : (item.state?.lastPublishedAt && (now - Date.parse(item.state.lastPublishedAt)) < 12 * 3600 * 1000)
                                    ? ' · ⏳ КД 12ч'
                                    : ` · ⏳ План: ~${item.state?.plannedPublishMinute ?? 20}м`
                              ) : null}
                              {` · Всего: ${lifetimeMin} мин`}
                            </small>
                          </div>
                        </div>
                        <div className="account-progress-track" aria-label={`Прогрев ${item.profileId}: ${item.percent}%`}>
                          <i style={{ width: `${item.percent}%` }} />
                        </div>

                        <strong className="account-progress-percent">{item.percent}%</strong>
                        <span className="account-progress-time">
                          {item.state ? `${formatClock(item.elapsed)} / ${formatClock(item.targetSeconds)}` : `00:00 / ${formatClock(item.targetSeconds)}`}
                        </span>
                        <span className={`account-publish-state ${item.state?.publishDoneToday ? 'done' : ''}`}>
                          {item.state?.publishDoneToday
                            ? 'Опубликовано'
                            : targetMode === 'pure-warmup'
                              ? 'Только прогрев'
                              : 'Ожидает публикации'}
                        </span>
                      </div>
                    );
                  })}
                  {ipadProgress.length === 0 && <p className="empty">Добавьте профили iPad в расширенных настройках.</p>}
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="account-progress-list">
            {profileProgress.map(item => {
              const lifetimeMin = Math.round((item.state?.totalLifetimeWarmupSeconds ?? item.elapsed) / 60);
              const isSwapAccount = config.vpnSwapProfileId?.trim().toLowerCase() === item.profileId.replace(/^@+/u, '').toLowerCase();
              return (
                <div className={`account-progress-row ${item.isCurrent ? 'active' : ''} ${isSwapAccount ? 'swap' : ''}`} key={item.profileId}>
                  <div className="account-progress-identity">
                    <span className="account-avatar">{item.profileId.slice(0, 2).toUpperCase()}</span>
                    <div>
                      <strong>@{item.profileId}</strong>
                      {isSwapAccount && <span className="swap-chip">🔁 VPN SWAP</span>}
                      {item.state?.kpdMetrics && (
                        <span
                          className={`kpd-chip ${item.state.kpdMetrics.tier}`}
                          title={`КПД аккаунта: ${item.state.kpdMetrics.score}%\nНишевый индекс: ${item.state.kpdMetrics.nicheAffinityScore}%\n${item.state.kpdMetrics.recommendation}`}
                        >
                          ⚡ {item.state.kpdMetrics.score}%
                        </span>
                      )}
                      {item.state?.reachMetrics && (
                        <span
                          className={`reach-badge ${item.state.reachMetrics.needsBoost ? 'boost' : 'normal'}`}
                          title={item.state.reachMetrics.boostReason || `Балл эффективности: ${item.state.reachMetrics.performanceScorePercent}%`}
                          onClick={(e) => { e.stopPropagation(); setShowReachModal(true); }}
                        >
                          {item.state.reachMetrics.needsBoost
                            ? `🚀 Разгон ${Math.round(item.state.reachMetrics.recommendedWarmupMultiplier * 100)}%`
                            : `📈 ${item.state.reachMetrics.performanceScorePercent}%`}
                        </span>
                      )}
                      <small>
                        {item.isCurrent ? 'Текущий профиль' : item.state ? 'Данные сохранены' : 'Ещё не запускался'}
                        {config?.operationMode === 'warmup-publish' ? (
                          (item.state?.publishDoneToday && !item.isStaleSession)
                            ? ' · 🎬 1/1'
                            : (item.state?.lastPublishedAt && (now - Date.parse(item.state.lastPublishedAt)) < 12 * 3600 * 1000)
                              ? ' · ⏳ КД 12ч'
                              : ` · ⏳ План: ~${item.state?.plannedPublishMinute ?? 20}м`
                        ) : null}
                        {` · Всего: ${lifetimeMin} мин`}
                      </small>
                    </div>
                  </div>
                  <div className="account-progress-track" aria-label={`Прогрев ${item.profileId}: ${item.percent}%`}>
                    <i style={{ width: `${item.percent}%` }} />
                  </div>

                  <strong className="account-progress-percent">{item.percent}%</strong>
                  <span className="account-progress-time">
                    {item.state ? `${formatClock(item.elapsed)} / ${formatClock(item.targetSeconds)}` : `00:00 / ${formatClock(item.targetSeconds)}`}
                  </span>
                  <span className={`account-publish-state ${item.state?.publishDoneToday ? 'done' : ''}`}>
                    {(() => {
                      if (item.state?.publishDoneToday && item.state?.lastPublishedAt) {
                        const elapsedMs = Date.now() - Date.parse(item.state.lastPublishedAt);
                        const cooldownRemainingMs = (12 * 3600 * 1000) - elapsedMs;
                        if (cooldownRemainingMs > 0) {
                          const remainingHours = Math.ceil(cooldownRemainingMs / (3600 * 1000));
                          return `Опубликовано · Кулдаун ${remainingHours}ч`;
                        }
                        return 'Опубликовано · Готов к загрузке';
                      }
                      if (item.state?.publishDoneToday) {
                        return 'Опубликовано';
                      }
                      if (item.state?.lastPublishedAt) {
                        const elapsedMs = Date.now() - Date.parse(item.state.lastPublishedAt);
                        const cooldownRemainingMs = (12 * 3600 * 1000) - elapsedMs;
                        if (cooldownRemainingMs > 0) {
                          const remainingHours = Math.ceil(cooldownRemainingMs / (3600 * 1000));
                          return `Кулдаун ${remainingHours}ч (Ожидание)`;
                        }
                      }
                      if (config.operationMode === 'pure-warmup') {
                        return 'Только прогрев';
                      }
                      if ((item.state?.localPublishFailuresToday ?? 0) >= 2) {
                        return 'Лимит попыток';
                      }
                      if ((item.state?.localPublishFailuresToday ?? 0) === 1) {
                        return 'Отложена (повтор)';
                      }
                      if (item.state?.plannedPublishMinute !== null && item.state?.plannedPublishMinute !== undefined) {
                        return `В очереди (${item.state.plannedPublishMinute}-я мин)`;
                      }
                      return 'Ожидает публикации';
                    })()}
                  </span>
                </div>
              );
            })}
            {profileProgress.length === 0 && <p className="empty">Добавьте профили в расширенных настройках.</p>}
          </div>
        )}
      </section>

      <section className="lower-grid">
        <article className="timeline-card terminal-card">
          <div className="section-title"><div><div className="eyebrow">АКТИВНОСТЬ</div><h3>Последние события</h3></div><button className="icon" onClick={() => void refresh()}>↻</button></div>
          <div className="log-list">
            {snapshot.logs.slice(-15).reverse().map(entry => {
              const cleanMessage = entry.message.replace(/\u001B\[[0-9;]*[a-zA-Z]/gu, '').trim();
              return (
                <div key={entry.id}>
                  <i className={entry.level} />
                  <time>{new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
                  <span>{cleanMessage}</span>
                </div>
              );
            })}
            {snapshot.logs.length === 0 && <p className="empty">События появятся после запуска.</p>}
          </div>
        </article>

        <article className="queue-card">
          <div className="section-title"><div><div className="eyebrow">МЕДИА</div><h3>Очередь публикации</h3></div><span className="count">{queuedMedia.length}</span></div>
          <div className="queue-list">
            {mediaQueue.slice(0, 4).map(item => (
              <button key={item.path} className={config.mediaPath === item.path ? 'selected' : ''} disabled={item.status === 'published'} onClick={() => update('mediaPath', item.path)}>
                <span>▶</span><div><strong>{item.name}</strong><small>{item.status === 'published' ? 'Опубликован' : formatBytes(item.sizeBytes)}</small></div><i>{config.mediaPath === item.path ? '✓' : '›'}</i>
              </button>
            ))}
            {mediaQueue.length === 0 && <p className="empty">Папка video-queue пуста.</p>}
          </div>
          <button className="folder" onClick={() => void window.testStand.openMediaQueueDirectory()}>Открыть папку видео</button>
        </article>
      </section>

      <details className="advanced" data-testid="advanced-settings">
        <summary><span><strong>Расширенные настройки</strong><small>Профили, keywords и технические селекторы</small></span><i>⌄</i></summary>
        <div className="advanced-grid">
          <label className="field"><span>📱 Аккаунты iPhone, по одному в строке</span><textarea data-testid="test-accounts" value={accountsText} onChange={event => setAccountsText(event.target.value)} onBlur={event => void update('profileSelectors', profilesToSelectors(validProfiles(event.currentTarget.value)))} /></label>

          <label className="field"><span>Ключевые слова для read-only анализа</span><textarea value={keywordsText} onChange={event => setKeywordsText(event.target.value)} onBlur={event => void update('testKeywords', splitValues(event.currentTarget.value))} /></label>
          <label className="field full"><span>Разрешённые QA-селекторы</span><textarea value={selectorsText} onChange={event => setSelectorsText(event.target.value)} onBlur={event => void update('allowedClickSelectors', lines(event.currentTarget.value))} /></label>
          <label className="field"><span>Bundle ID</span><input value={config.bundleId} onChange={event => update('bundleId', event.target.value)} /></label>
          <label className="field"><span>Папка очереди</span><input value={mediaQueueDirectory} readOnly /></label>
          <label className="field"><span>Окно поиска ниши (кол-во Reels)</span><input type="number" min="3" max="30" value={config.nicheSearchWindowSize ?? 10} onChange={event => update('nicheSearchWindowSize', Number(event.target.value))} /></label>
          <label className="field"><span>Поиск ниши после N видео без Приоритета #1</span><input data-testid="search-trigger-threshold" type="number" min="3" max="50" value={config.searchTriggerAfterNonPriority1 ?? 10} onChange={event => update('searchTriggerAfterNonPriority1', Number(event.target.value))} /></label>


          <label className="field">
            <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>iPhone WDA URL (🔌 USB-релей)</span>
              <button
                type="button"
                className={`btn-ping-device ${checkingIphone ? 'spinning' : ''}`}
                disabled={checkingIphone}
                onClick={() => void handleCheckDevice('iphone')}
                title="Перепроверить связь с iPhone"
              >
                {checkingIphone ? '⏳...' : '🔄 Проверить'}
              </button>
            </span>
            <input value={config.iphoneWdaUrl ?? 'http://127.0.0.1:8100'} onChange={event => update('iphoneWdaUrl', event.target.value)} />
          </label>

          <label className="field"><span>Короткая QA-сессия, сек (0 = дневной план)</span><input data-testid="validation-seconds" type="number" min="0" max="900" value={config.validationSessionSeconds} onChange={event => update('validationSessionSeconds', Number(event.target.value))} /></label>
          <label className="check"><input type="checkbox" checked={config.enableCommentLiking ?? true} onChange={event => update('enableCommentLiking', event.target.checked)} />Лайкать топовые комментарии</label>
          <label className="check"><input type="checkbox" checked={config.manageAppium} onChange={event => update('manageAppium', event.target.checked)} />Автоматически запускать Appium</label>
          <label className="check"><input type="checkbox" checked={config.useExistingPhotoLibraryMedia} onChange={event => update('useExistingPhotoLibraryMedia', event.target.checked)} />Видео уже в Photo Library</label>

          <label className="field"><span>Публикационные видео iPhone</span><select
            value={config.iphonePhotosInventoryScope?.kind === 'recent-videos' ? 'recent-20' : config.iphonePhotosInventoryScope?.kind === 'album' ? 'album' : 'all'}
            onChange={event => void update('iphonePhotosInventoryScope', event.target.value === 'recent-20' ? { kind: 'recent-videos', count: 20 } : { kind: 'full-library' })}
          ><option value="all">Вся библиотека Photos</option><option value="recent-20">Последние 20 видео</option>{config.iphonePhotosInventoryScope?.kind === 'album' && <option value="album" disabled>Альбом: {config.iphonePhotosInventoryScope.title}</option>}</select></label>
        </div>
      </details>
        </div>

        {showScreen && (
          <aside className="workspace-screen-sidebar">
            <DeviceScreenMirror
              onClose={() => setShowScreen(false)}
              isExpanded={isScreenExpanded}
              onToggleExpand={() => setIsScreenExpanded(!isScreenExpanded)}
              deviceModel={config.deviceModel}
              ipadWdaUrl={config.ipadWdaUrl}
              iphoneWdaUrl={config.iphoneWdaUrl}
            />
          </aside>
        )}
      </div>

      {showReachModal && (
        <div className="reach-modal-overlay" onClick={() => setShowReachModal(false)}>
          <div className="reach-modal-dialog" onClick={e => e.stopPropagation()}>
            <div className="reach-modal-header">
              <div className="reach-modal-title">
                <span className="reach-icon-badge">📊</span>
                <div>
                  <h3>Анализ охватов и приоритизация видео</h3>
                  <p>Глубокая статистика по видео, просмотрам, ER% и адаптивная балансировка очереди</p>
                </div>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setShowReachModal(false)}
                title="Закрыть"
              >
                ✕
              </button>
            </div>

            <div className="reach-modal-body">
              {!reachAnalysis ? (
                <div className="reach-empty-state">
                  <span className="reach-empty-icon">📈</span>
                  <h4>Аналитика охватов пока не сформирована</h4>
                  <p>Нажмите кнопку ниже, чтобы собрать статистику по видео, просмотрам, лайкам и сбалансировать очередь публикации.</p>
                  <button
                    type="button"
                    className="primary reach-cta-btn"
                    disabled={isAnalyzingReach}
                    onClick={() => void handleAnalyzeReach()}
                  >
                    {isAnalyzingReach ? '⏳ Сканирование аккаунтов…' : '🚀 Запустить анализ охватов'}
                  </button>
                </div>
              ) : (
                <>
                  <div className="reach-summary-grid">
                    <div className="reach-summary-card">
                      <span className="summary-label">ВСЕГО АККАУНТОВ</span>
                      <strong className="summary-value">{reachAnalysis.totalAccounts}</strong>
                      <small className="summary-hint">В контуре ротации</small>
                    </div>
                    <div className={`reach-summary-card ${reachAnalysis.underperformingCount > 0 ? 'accent-warn' : 'accent-ok'}`}>
                      <span className="summary-label">ТРЕБУЮТ РАЗГОНА</span>
                      <strong className="summary-value">
                        {reachAnalysis.underperformingCount} / {reachAnalysis.totalAccounts}
                      </strong>
                      <small className="summary-hint">
                        {reachAnalysis.underperformingCount > 0 ? 'Отстают по охватам/видео' : 'Все аккаунты в норме'}
                      </small>
                    </div>
                    <div className="reach-summary-card accent-primary">
                      <span className="summary-label">СРЕДНИЙ БАЛЛ ОХВАТА</span>
                      <strong className="summary-value">{reachAnalysis.averagePerformanceScore}%</strong>
                      <small className="summary-hint">Интегральный КПД когорты</small>
                    </div>
                    <div className="reach-summary-card">
                      <span className="summary-label">РЕЖИМ ДОГРЕВА</span>
                      <strong className="summary-value highlight">1.35x – 1.50x</strong>
                      <small className="summary-hint">Усиленный прогрев для нагона</small>
                    </div>
                  </div>

                  <div className="priority-queue-section">
                    <div className="priority-queue-header">
                      <span>✨ Адаптивный порядок очереди публикаций и прогрева (отстающие в начале):</span>
                    </div>
                    <div className="priority-queue-chips">
                      {reachAnalysis.prioritizedQueueOrder.map((handle, idx) => {
                        const acc = reachAnalysis.accounts.find(a => a.profileId.toLowerCase() === handle.toLowerCase());
                        const isBoost = acc?.needsBoost;
                        return (
                          <div key={handle} className={`priority-queue-chip ${isBoost ? 'boost' : ''}`}>
                            <span className="queue-rank">#{idx + 1}</span>
                            <span className="queue-handle">@{handle}</span>
                            {isBoost && (
                              <span className="queue-multiplier">
                                🚀 {Math.round((acc?.recommendedWarmupMultiplier || 1.35) * 100)}%
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="reach-table-wrapper">
                    <table className="reach-table">
                      <thead>
                        <tr>
                          <th>АККАУНТ</th>
                          <th>ОЧЕРЕДЬ</th>
                          <th>ВИДЕО</th>
                          <th>ПРОСМОТРЫ</th>
                          <th>ЛАЙКИ</th>
                          <th>ER%</th>
                          <th>ОХВАТ %</th>
                          <th>БАЛЛ</th>
                          <th>ДОГРЕВ</th>
                          <th>СТАТУС И ПРИЧИНА</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reachAnalysis.accounts.map(account => (
                          <tr key={account.profileId} className={account.needsBoost ? 'row-boost' : ''}>
                            <td className="account-cell">
                              <span className="account-avatar-mini">{account.profileId.slice(0, 2).toUpperCase()}</span>
                              <strong>@{account.profileId}</strong>
                            </td>
                            <td>
                              <span className={`priority-rank-badge ${account.queuePriorityRank <= 2 ? 'top' : ''}`}>
                                #{account.queuePriorityRank}
                              </span>
                            </td>
                            <td>
                              <strong>{account.totalPostsCount}</strong>
                              <small className="cell-sub">{account.publishedViaStandCount} стенд</small>
                            </td>
                            <td>
                              <strong>{account.totalViews.toLocaleString('ru-RU')}</strong>
                              <small className="cell-sub">ср. {account.avgViews.toLocaleString('ru-RU')}</small>
                            </td>
                            <td>
                              <strong>{account.totalLikes.toLocaleString('ru-RU')}</strong>
                              <small className="cell-sub">ср. {account.avgLikes.toLocaleString('ru-RU')}</small>
                            </td>
                            <td>
                              <span className={`er-chip ${account.engagementRatePercent >= 6 ? 'high' : 'normal'}`}>
                                {account.engagementRatePercent.toFixed(1)}%
                              </span>
                            </td>
                            <td>
                              <span className="reach-growth-cell">{account.reachGrowthPercent}%</span>
                            </td>
                            <td>
                              <div className="score-pill-box">
                                <span className={`score-badge ${account.performanceScorePercent < 50 ? 'low' : account.performanceScorePercent >= 75 ? 'high' : 'mid'}`}>
                                  {account.performanceScorePercent}%
                                </span>
                              </div>
                            </td>
                            <td>
                              <span className={`warmup-multiplier-badge ${account.needsBoost ? 'boost' : 'normal'}`}>
                                {account.needsBoost ? `${account.recommendedWarmupMultiplier}x` : '1.0x'}
                              </span>
                            </td>
                            <td className="reason-cell">
                              {account.needsBoost ? (
                                <span className="boost-pill" title={account.boostReason}>
                                  🚀 {account.boostReason || 'Требуется разгон'}
                                </span>
                              ) : (
                                <span className="ok-pill">🟢 Оптимально</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>

            <div className="reach-modal-footer">
              <div className="reach-footer-info">
                {reachAnalysis && (
                  <span>
                    Обновлено: {new Date(reachAnalysis.analyzedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </span>
                )}
              </div>
              <div className="reach-footer-actions">
                <button
                  type="button"
                  className="secondary refresh-reach-btn"
                  disabled={isAnalyzingReach}
                  onClick={() => void handleAnalyzeReach()}
                >
                  {isAnalyzingReach ? '⏳ Анализ…' : '🔄 Пересчитать охваты'}
                </button>
                <button
                  type="button"
                  className="primary modal-done-btn"
                  onClick={() => setShowReachModal(false)}
                >
                  Готово
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

function StatusDot({ label, ready }: { label: string; ready: boolean }): React.JSX.Element {
  return <span className={`status-dot ${ready ? 'ready' : ''}`}><i />{label}</span>;
}

function Metric({ label, value, accent, compact }: { label: string; value: string; accent?: boolean; compact?: boolean }): React.JSX.Element {
  return <div className={accent ? 'accent' : ''}><span>{label}</span><strong className={compact ? 'compact' : ''}>{value}</strong></div>;
}

function CounterWidget({ label, value, icon }: { label: string; value: number; icon: string }): React.JSX.Element {
  return <div><i>{icon}</i><span>{label}</span><strong>{value}</strong></div>;
}

function stageLabel(stage: ExecutionStage): string {
  const labels: Record<ExecutionStage, string> = {
    idle: 'Готов к запуску', connecting: 'Подключение', warmup: 'Прогрев', publishing: 'Публикация',
    'switching-profile': 'Смена профиля', paused: 'Пауза', complete: 'Дневная цель выполнена',
    running: 'Выполнение', resurrecting: 'Восстановление связи',
  };
  return labels[stage] ?? 'Ожидание запуска';
}

function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? `${hours} ч ${String(minutes).padStart(2, '0')} мин` : `${minutes} мин`;
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3_600);
  const minutes = Math.floor((safe % 3_600) / 60);
  const remainder = safe % 60;
  return hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

function formatTimestamp(value?: string): string {
  if (!value) return '—';
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '—';
}

function lines(value: string): string[] { return value.split(/\r?\n/u).map(item => item.trim()).filter(Boolean); }
function splitValues(value: string): string[] { return [...new Set(value.split(/[,\r\n]+/u).map(item => item.trim()).filter(Boolean))]; }
function formatBytes(bytes: number): string { return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1_000))} KB`; }
function messageOf(value: unknown): string { return value instanceof Error ? value.message : String(value); }
