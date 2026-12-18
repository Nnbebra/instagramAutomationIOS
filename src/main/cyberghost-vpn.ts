import type { ScenarioContext } from './scenarios/context.js';
import { clickDisplayed, delay, firstDisplayedSelector, throwIfAborted } from './scenarios/context.js';
import { ensureActiveProfile, extractHandleFromText, normalizeProfileHandle } from './scenarios/account-switcher.js';
import { instagramSelectors } from './scenarios/instagram-selectors.js';
import { dismissAllPublishDialogs } from './scenarios/publish-dialog-handler.js';
import { activateAppBundle, clearDevicePasteboard, terminateAppBundle } from './target-app-activator.js';
import { withUiWatchdog } from './ui-watchdog.js';
import { withHardTimeout } from './hard-timeout.js';
import { dismissAccountSwitchInterstitials } from './anti-shadowban-shield.js';
import { isRecoverableAutomationError } from './network-recovery.js';
import { DEFAULT_FARM_VPN_MAP } from './session-state.js';
import { defaultFarmGateway } from './gateway/gateway-controller.js';
import { defaultExitProvider } from './gateway/exit-provider.js';
import { verifyExitIpIntegrity, extractIpv4FromText } from './gateway/verification.js';
import { defaultSwapLedger } from './gateway/ledger.js';

export const CYBERGHOST_BUNDLE_ID = 'com.cyberghostsrl.cyberghostvpn';
export const INSTAGRAM_BUNDLE_ID = 'com.burbn.instagram';

export const DEFAULT_US_VPN_SERVER = 'Соединенные Штаты Америки - Washington';

let lastVerifiedExitIpByDevice: Record<string, string> = {};

export function getLastVerifiedVpnIp(deviceModel = 'iphone-7-plus'): string | null {
  return lastVerifiedExitIpByDevice[deviceModel] ?? null;
}

export interface UsCityServerDef {
  id: string;
  label: string;
  keywords: string[];
}

export const US_VPN_SERVERS: UsCityServerDef[] = [
  { id: 'Соединенные Штаты Америки - Washington', label: 'США (Вашингтон / Авто)', keywords: ['Washington', 'Вашингтон', 'District of Columbia'] },
  { id: 'Соединенные Штаты Америки - New York', label: 'США (Нью-Йорк)', keywords: ['New York', 'Нью-Йорк', 'NY'] },
  { id: 'Соединенные Штаты Америки - Miami', label: 'США (Майами)', keywords: ['Miami', 'Майами', 'FL'] },
  { id: 'Соединенные Штаты Америки - Los Angeles', label: 'США (Лос-Анджелес)', keywords: ['Los Angeles', 'Лос-Анджелес', 'LA'] },
  { id: 'Соединенные Штаты Америки - Chicago', label: 'США (Чикаго)', keywords: ['Chicago', 'Чикаго', 'IL'] },
  { id: 'Соединенные Штаты Америки - Dallas', label: 'США (Даллас)', keywords: ['Dallas', 'Даллас', 'TX'] },
  { id: 'Соединенные Штаты Америки - Atlanta', label: 'США (Атланта)', keywords: ['Atlanta', 'Атланта', 'GA'] },
  { id: 'Соединенные Штаты Америки - Seattle', label: 'США (Сиэтл)', keywords: ['Seattle', 'Сиэтл', 'WA'] },
  { id: 'Соединенные Штаты Америки - Las Vegas', label: 'США (Лас-Вегас)', keywords: ['Las Vegas', 'Лас-Вегас', 'NV'] },
  { id: 'Соединенные Штаты Америки - Phoenix', label: 'США (Финикс)', keywords: ['Phoenix', 'Финикс', 'AZ'] },
  { id: 'Соединенные Штаты Америки - San Francisco', label: 'США (Сан-Франциско)', keywords: ['San Francisco', 'Сан-Франциско', 'SF'] },
];

export const DEFAULT_ACCOUNT_VPN_MAP: Record<string, string> = {
  ...DEFAULT_FARM_VPN_MAP,
  wexblood67: 'Соединенные Штаты Америки - Miami',
  wexblood007: 'Соединенные Штаты Америки - New York',
  wexbloodsoftware1: 'Соединенные Штаты Америки - Washington',
  wexblood6767: 'Соединенные Штаты Америки - Atlanta',
  wexblood676767: 'Соединенные Штаты Америки - Atlanta',
};

/**
 * Assign or retrieve persistent US VPN server for a given profile ID (B0.1 unique city isolation)
 */
export function getOrAssignVpnServer(context: ScenarioContext, profileId: string): string {
  const cleanId = normalizeProfileHandle(profileId).toLowerCase();

  // 1. Check explicit configuration from UI settings
  if (context.config.profileVpnServers?.[cleanId]) {
    const assigned = context.config.profileVpnServers[cleanId];
    if (context.sessionStateStore) {
      void context.sessionStateStore.setAssignedVpnServer(cleanId, assigned);
    }
    return assigned;
  }

  // 2. Check persistent state store (auto-upgrading legacy fallback Washington to unique city map if present)
  const existingState = context.sessionStateStore?.get(cleanId);
  const mappedCity = DEFAULT_ACCOUNT_VPN_MAP[cleanId];
  if (
    existingState?.assignedVpnServer &&
    !(existingState.assignedVpnServer === DEFAULT_US_VPN_SERVER && mappedCity && mappedCity !== DEFAULT_US_VPN_SERVER)
  ) {
    return existingState.assignedVpnServer;
  }

  // 3. Check default canonical mapping or deterministic distinct fallback
  const exitDesc = defaultExitProvider.resolveExitForAccount(cleanId, DEFAULT_ACCOUNT_VPN_MAP);
  const assigned = DEFAULT_ACCOUNT_VPN_MAP[cleanId] || exitDesc.serverLabel || DEFAULT_US_VPN_SERVER;
  if (context.sessionStateStore) {
    void context.sessionStateStore.setAssignedVpnServer(cleanId, assigned);
  }

  return assigned;
}

/**
 * Find city keywords for a given assigned VPN server string
 */
export function getCityKeywords(serverName: string): string[] {
  const cleanServer = serverName.trim();

  // 1. Direct exact id match
  const exact = US_VPN_SERVERS.find(
    s => s.id.toLowerCase() === cleanServer.toLowerCase(),
  );
  if (exact) return exact.keywords;

  // 2. Exact match on server name after hyphen (e.g. "Atlanta" in "Соединенные Штаты Америки - Atlanta")
  if (cleanServer.includes('-')) {
    const cityPart = cleanServer.split('-').pop()?.trim().toLowerCase();
    if (cityPart) {
      const cityMatch = US_VPN_SERVERS.find(
        s => s.id.toLowerCase().includes(cityPart) || s.keywords.some(kw => kw.toLowerCase() === cityPart),
      );
      if (cityMatch) return cityMatch.keywords;
    }
  }

  // 3. Fallback word matching
  const matched = US_VPN_SERVERS.find(s => {
    return s.keywords.some(kw => {
      if (kw.length <= 3) {
        return cleanServer.toLowerCase().split(/[\s-]+/u).includes(kw.toLowerCase());
      }
      return cleanServer.toLowerCase().includes(kw.toLowerCase());
    });
  });
  if (matched) return matched.keywords;

  return ['Washington', 'New York', 'Miami', 'Atlanta', 'Chicago'];
}

/**
 * Best-effort check that the Instagram account switcher header currently
 * shows the expected handle. Used to verify the swap-account handoff before
 * any VPN rotation is allowed to run. Retries because the header can lag a
 * few seconds behind the actual account switch.
 */
export async function isInstagramProfileActive(
  context: ScenarioContext,
  profileId: string,
): Promise<boolean> {
  const { driver, signal } = context;
  const cleanTarget = normalizeProfileHandle(profileId).toLowerCase();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      // A blocking sheet (repost settings, Meta Verified promo, drafts…) hides
      // both the profile tab and the account-switcher header — clear it first.
      await dismissAllPublishDialogs(context, 3);
      await dismissAccountSwitchInterstitials(driver, signal);
      // The handle header (user-switch-title-button) is only rendered on the
      // Profile tab — make sure we are there first.
      await clickDisplayed(driver, instagramSelectors.tabs.profile, 2_500).catch(() => {});
      await delay(1_200, signal);
      // Match ONLY the account-switcher title button; a generic "Профиль"
      // label also matches the bottom tab-bar button, which never carries the
      // handle and caused false negatives.
      const headerSelector = await firstDisplayedSelector(driver, [
        '~user-switch-title-button',
        '-ios predicate string:type == "XCUIElementTypeButton" AND name == "user-switch-title-button" AND visible == 1',
        `-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "${cleanTarget}" OR label CONTAINS[c] "${cleanTarget}") AND visible == 1`,
      ]);
      if (headerSelector) {
        const elem = await driver.$(headerSelector);
        const label = ((await elem.getAttribute('label').catch(() => ''))
          ?? (await elem.getAttribute('name').catch(() => ''))) || '';
        // extractHandleFromText understands "Профиль (INSTAGRAM), <handle>"
        // and bare handles; a naive first-word regex does not.
        const handle = extractHandleFromText(label);
        if (handle === cleanTarget || label.toLowerCase().includes(cleanTarget)) {
          return true;
        }
        context.log('info', `[VPN Swap] Шапка пока показывает "${label || '—'}" (ожидаю @${cleanTarget}), попытка ${attempt + 1}/4...`);
      } else {
        // The tab bar is hidden: we are inside a nested screen (draft editor,
        // share sheet, gallery picker…). Leave it via back/close controls.
        context.log('info', `[VPN Swap] Таббар скрыт (вложенный экран) — выхожу назад (попытка ${attempt + 1}/4)...`);
        const exitControl = await firstDisplayedSelector(driver, [
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "close-button" OR label == "Закрыть" OR name == "Закрыть" OR label == "Close" OR name CONTAINS[c] "discard" OR label CONTAINS[c] "Сбросить") AND visible == 1',
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "back-button" OR name == "Назад" OR label == "Назад" OR label == "Back") AND visible == 1',
        ]);
        if (exitControl) {
          await clickDisplayed(driver, exitControl, 3_000).catch(() => {});
          // A discard confirmation may follow — resolve it on the next loop.
          await delay(1_500, signal);
        } else {
          const { width, height } = await driver.getWindowSize();
          await driver.performActions([{
            type: 'pointer', id: 'vpn-swap-back-tap', parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: Math.round(width * 0.06), y: Math.round(height * 0.05) },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 100 },
              { type: 'pointerUp', button: 0 },
            ],
          }]);
          await driver.releaseActions();
          await delay(1_500, signal);
        }
      }
    } catch { /* transient hierarchy rebuild */ }
    await delay(1_500, signal);
  }
  return false;
}

/**
 * VPN rotation through a dedicated swap account.
 *
 * Problem: rotating the VPN while the target account is already active means
 * the target briefly sits on the PREVIOUS account's IP (the connection drops
 * and re-establishes under the new server while Instagram still shows the
 * target profile).
 *
 * Solution: before switching to the next managed account, the runner first
 * switches Instagram to the dedicated swap account (configured via
 * `vpnSwapProfileId` or device-specific swap accounts), rotates the VPN to the TARGET account's pinned server
 * while the swap account is on screen, and only then switches to the real
 * target. The target therefore never appears on a foreign IP.
 *
 * When no swap account is configured the legacy direct rotation is used.
 */
export function resolveEffectiveVpnSwapProfileId(config: Partial<import('../shared/types.js').RunConfig> | null | undefined): string {
  if (!config) return '';
  const isIpad = config.deviceModel === 'ipad-5th-gen';
  if (isIpad) {
    return (config.ipadVpnSwapProfileId?.trim() || config.vpnSwapProfileId?.trim() || '').toLowerCase();
  }
  return (config.iphoneVpnSwapProfileId?.trim() || config.vpnSwapProfileId?.trim() || '').toLowerCase();
}

export async function rotateVpnViaSwapAccount(
  context: ScenarioContext,
  targetProfileId: string,
): Promise<boolean> {
  const swapProfileId = resolveEffectiveVpnSwapProfileId(context.config);
  const cleanTarget = normalizeProfileHandle(targetProfileId).toLowerCase();
  const allowOffline = context.config?.swapSchedule?.allowOfflineAccountSwitch === true;

  // S3 Air-Gapped Direct Rotation: when swap profile is omitted, matches target, or offline switch is enabled
  if (!swapProfileId || swapProfileId === cleanTarget || allowOffline) {
    context.log(
      'info',
      `[Stealth Shield] Air-Gap изоляция (без промежуточного swap-аккаунта): блокировка трафика на шлюзе и холодное завершение Instagram (уничтожение активных сокетов и телеметрии перед сменой IP)...`,
    );
    await clearDevicePasteboard(context.driver);
    await terminateAppBundle(context.driver, INSTAGRAM_BUNDLE_ID);
    await delay(1_500, context.signal);
    return rotateVpnForProfile(context, targetProfileId);
  }

  const targetServer = getOrAssignVpnServer(context, cleanTarget);
  context.log(
    'info',
    `[Stealth Shield] Ротация через swap-аккаунт @${swapProfileId}: парковка рабочего аккаунта, холодное завершение Instagram, затем подключение VPN "${targetServer}" (сервер @${cleanTarget})...`,
  );

  // 1. Switch Instagram to the swap account BEFORE touching the VPN.
  try {
    await dismissAllPublishDialogs(context, 4);
    await dismissAccountSwitchInterstitials(context.driver, context.signal);
    await ensureActiveProfile(context, swapProfileId);
    let verified = await isInstagramProfileActive(context, swapProfileId);
    if (!verified) {
      context.log('warn', `[Stealth Shield] Первая верификация @${swapProfileId} не прошла — закрываю блокирующие диалоги и повторяю переключение...`);
      await dismissAllPublishDialogs(context, 4);
      await dismissAccountSwitchInterstitials(context.driver, context.signal);
      await ensureActiveProfile(context, swapProfileId);
      verified = await isInstagramProfileActive(context, swapProfileId);
    }
    if (!verified) {
      context.log(
        'warn',
        `[Stealth Shield] Верификация не подтвердила активный @${swapProfileId} на экране — свап VPN ОТМЕНЁН, чтобы не засветить чужой IP. Пропускаю ротацию.`,
      );
      return false;
    }
    context.log('info', `[Stealth Shield] Подтверждён активный swap-аккаунт @${swapProfileId} — рабочий аккаунт запаркован 🟢`);
  } catch (error) {
    if (isRecoverableAutomationError(error)) {
      throw error;
    }
    context.log(
      'warn',
      `[Stealth Shield] Не удалось переключиться на swap-аккаунт @${swapProfileId} (${error instanceof Error ? error.message : String(error)}) — свап VPN ОТМЕНЁН для защиты от утечки IP.`,
    );
    return false;
  }

  // 2. STEALTH ISOLATION: Terminate Instagram process completely while swap account is active!
  context.log('info', `[Stealth Shield] Холодное завершение Instagram (уничтожение активных сокетов и телеметрии перед сменой IP)...`);
  await clearDevicePasteboard(context.driver);
  await terminateAppBundle(context.driver, INSTAGRAM_BUNDLE_ID);
  await delay(1_500, context.signal);

  // 3. Rotate the VPN to the TARGET's pinned server while Instagram is 100% DEAD.
  const vpnOk = await rotateVpnForProfile(context, targetProfileId);
  if (!vpnOk) return false;

  context.log(
    'info',
    `[Stealth Shield] VPN "${targetServer}" успешно подключён в изолированном режиме. Instagram запущен холодно под чистым IP. Переключаемся на целевой @${cleanTarget}...`,
  );
  return true;
}

/**
 * Hard restart of CyberGhost VPN application.
 * Called when CyberGhost's UI freezes or fails to display server picker buttons
 * (e.g. after phone runs for extended time and heats up).
 */
export async function restartCyberGhostApp(
  context: ScenarioContext,
  reason: string,
): Promise<boolean> {
  const { driver, signal } = context;
  context.log('warn', `[CyberGhost VPN] Перезапуск приложения CyberGhost: ${reason}`);

  try {
    // 1. Force terminate CyberGhost via Appium
    try {
      if (typeof driver.executeScript === 'function') {
        await driver.executeScript('mobile: terminateApp', [{ bundleId: CYBERGHOST_BUNDLE_ID }]);
      }
    } catch (e) {
      if (isRecoverableAutomationError(e)) throw e;
    }

    // Fallback: tidevice kill on Windows if running in live environment
    try {
      if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
        const { execSync } = await import('node:child_process');
        const tideviceCmd = process.platform === 'win32' ? 'py -m tidevice' : 'tidevice';
        execSync(`${tideviceCmd} -u 28524b0cfd99874281c1f9cc998870c9f4137c2c kill ${CYBERGHOST_BUNDLE_ID}`, {
          windowsHide: true,
          timeout: 8_000,
        });
      }
    } catch {}

    await delay(2_000, signal);

    // 2. Relaunch CyberGhost
    await activateAppBundle(driver, CYBERGHOST_BUNDLE_ID);
    await delay(3_500, signal);
    context.log('info', '[CyberGhost VPN] CyberGhost успешно перезапущен — чистое состояние интерфейса восстановлено 🟢');
    return true;
  } catch (error) {
    if (isRecoverableAutomationError(error)) {
      throw error;
    }
    context.log(
      'warn',
      `[CyberGhost VPN] Ошибка при перезапуске CyberGhost: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

/**
 * Perform CyberGhost VPN region rotation for a given profile before switching accounts.
 * Integrates with FarmGateway (air-gap blackhole + Meta AS32934 leak prevention),
 * dual-source Geo/ASN IP verification, and SwapLedger audit logging.
 */
export async function rotateVpnForProfile(
  context: ScenarioContext,
  profileId: string,
): Promise<boolean> {
  const { driver, signal } = context;
  throwIfAborted(signal);

  const swapStartTimeMs = Date.now();
  const deviceModel = context.config?.deviceModel || 'iphone-7-plus';
  const deviceIp = defaultFarmGateway.resolveDeviceIp(deviceModel);
  const oldAccountId = context.sessionStateStore?.getActive?.()?.profileId ?? null;
  const oldIp = getLastVerifiedVpnIp(deviceModel);

  const cleanProfile = normalizeProfileHandle(profileId).toLowerCase();
  const targetServer = getOrAssignVpnServer(context, cleanProfile);
  const exitDesc = defaultExitProvider.resolveExitForAccount(cleanProfile, DEFAULT_ACCOUNT_VPN_MAP);
  const cityKeywords = getCityKeywords(targetServer);

  context.log(
    'info',
    `[CyberGhost VPN] Starting VPN rotation for @${cleanProfile} -> US City Server: "${targetServer}" (keywords: [${cityKeywords.join(', ')}])...`,
  );

  // Gateway mode must fail closed if the target device cannot be isolated.
  const useGateway = context.config?.vpnBackend === 'gateway';
  let vpnVerified = false;
  if (useGateway) {
    const blocked = await defaultFarmGateway.blackhole(deviceIp, (l, m) => context.log(l, m)).catch(() => false);
    if (!blocked) {
      context.log('error', `[FarmGateway] Не удалось подтвердить сетевую блокировку ${deviceIp}; VPN-свап отменён.`);
      return false;
    }
  }

  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      throwIfAborted(signal);
      try {
        if (attempt > 1) {
          context.log('info', `[CyberGhost VPN] Повторная попытка ротации (${attempt}/2) после перезапуска приложения...`);
        }

        const success = await withHardTimeout(async (operationSignal) => {
          // 0. Ensure Instagram is terminated & clipboard wiped before VPN touches network
          await clearDevicePasteboard(driver);
          await terminateAppBundle(driver, INSTAGRAM_BUNDLE_ID);
          await delay(1_000, operationSignal);

          // Unblock WAN for CyberGhost handshake while Meta AS32934 direct leak drop remains permanently active
          if (useGateway) {
            const opened = await defaultFarmGateway.unblock(deviceIp, (l, m) => context.log(l, m)).catch(() => false);
            if (!opened) throw new Error(`Не удалось разрешить VPN handshake для устройства ${deviceIp}`);
          }

          // 1. Activate CyberGhost VPN
          await activateAppBundle(driver, CYBERGHOST_BUNDLE_ID);
          await delay(2_000, operationSignal);
          const { width: vpnW, height: vpnH } = typeof driver.getWindowSize === 'function'
            ? await driver.getWindowSize().catch(() => ({ width: 414, height: 736 }))
            : { width: 414, height: 736 };

          // Wait for any loading splash/spinner to finish
          for (let waitSp = 0; waitSp < 10; waitSp++) {
            throwIfAborted(operationSignal);
            const spinner = await withUiWatchdog(context, 'cyberghost spinner check', async () =>
              driver.$('-ios predicate string:type == "XCUIElementTypeActivityIndicator" AND visible == 1'));
            const isSpinning = await spinner.isExisting().catch(() => false);
            if (!isSpinning) break;
            context.log('info', '[CyberGhost VPN] Waiting for CyberGhost initialization...');
            await delay(1_000, operationSignal);
          }

          // If left in cities list from previous run (shows < Назад / Back without segment control), tap back to countries list
          const backButton = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Назад" OR label == "Назад" OR name == "Back" OR label == "Back") AND visible == 1');
          const segmentAll = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Все" OR label == "Все" OR name == "All" OR label == "All") AND visible == 1');
          const isSegmentVisible = await segmentAll.isExisting().catch(() => false);

          if (await backButton.isDisplayed().catch(() => false) && !isSegmentVisible) {
            context.log('info', '[CyberGhost VPN] Returning back to countries list...');
            await backButton.click();
            await delay(1_500, operationSignal);
          }

          // 2. Check if currently connected and what location is active
          let isConnected = false;
          let connectedLocation = '';
          let existingVpnIpText = '';

          const statusElem = await firstDisplayedSelector(driver, [
            '-ios predicate string:type == "XCUIElementTypeStaticText" AND (label CONTAINS[c] "Защищено" OR label CONTAINS[c] "Подключено" OR label CONTAINS[c] "Protected" OR label CONTAINS[c] "Connected") AND visible == 1',
          ]);

          if (statusElem) {
            const statusLabel = (await (await driver.$(statusElem)).getText().catch(() => '')) || '';
            const statusLower = statusLabel.toLowerCase();
            isConnected =
              statusLower.includes('защищено') ||
              statusLower.includes('подключено') ||
              statusLower.includes('protected') ||
              statusLower.includes('connected');

            const ipElemPre = await driver.$('-ios predicate string:type == "XCUIElementTypeStaticText" AND (label CONTAINS[c] "IP VPN:" OR label CONTAINS[c] "VPN IP:") AND visible == 1');
            if (await ipElemPre.isExisting().catch(() => false)) {
              existingVpnIpText = await ipElemPre.getText().catch(() => '');
            }

            // Check all visible texts for city keyword matches
            const allTexts = await withUiWatchdog(context, 'cyberghost status texts scan', async () =>
              driver.$$('-ios predicate string:type == "XCUIElementTypeStaticText" AND visible == 1'));
            for (const t of allTexts) {
              const textVal = await t.getText().catch(() => '');
              if (textVal && cityKeywords.some(kw => textVal.toLowerCase().includes(kw.toLowerCase()))) {
                connectedLocation = textVal;
                break;
              }
            }
            if (!connectedLocation) {
              const locElem = await driver.$('-ios predicate string:type == "XCUIElementTypeStaticText" AND (name CONTAINS[c] "Соединенные Штаты" OR name CONTAINS[c] "United States" OR name CONTAINS[c] "США") AND visible == 1');
              if (await locElem.isExisting().catch(() => false)) {
                connectedLocation = await locElem.getText().catch(() => '');
              }
            }
          }

          const matchesAssignedCity = isConnected && cityKeywords.some(kw => connectedLocation.toLowerCase().includes(kw.toLowerCase()));

          if (matchesAssignedCity) {
            const extractedPreIp = extractIpv4FromText(existingVpnIpText);
            if (extractedPreIp) {
              lastVerifiedExitIpByDevice[deviceModel] = extractedPreIp;
              const check = await verifyExitIpIntegrity({
                rawExitIpOrLabel: extractedPreIp,
                previousExitIp: oldIp,
              });
              if (!check.passed) {
                const reasonStr = check.failureReasons.join('; ');
                context.log('error', `[Stealth Shield] ❌ ИП-верификация текущего подключения НЕ ПРОШЛА для @${cleanProfile}: ${reasonStr}`);
                defaultExitProvider.recordExitIncident(exitDesc.exitId, reasonStr);
                return false;
              }
              defaultExitProvider.recordExitVerified(exitDesc.exitId, extractedPreIp, check.asn);
              await defaultSwapLedger.record({
                timestamp: new Date().toISOString(),
                dateKey: new Date().toISOString().slice(0, 10),
                fromProfileId: oldAccountId,
                toProfileId: cleanProfile,
                visitIndex: 1,
                plannedVisitMin: 17,
                vpnBackend: useGateway ? 'gateway' : 'cyberghost-ui',
                assignedServer: targetServer,
                exitId: exitDesc.exitId,
                exitIp: extractedPreIp,
                homeIp: check.homeIp,
                countryCode: check.countryCode,
                city: check.city,
                asn: check.asn,
                org: check.org,
                isHostingOrVpn: check.isHostingOrVpn,
                verified: check.passed,
                airGapped: useGateway,
                offlineSwitchUsed: Boolean(context.config?.swapSchedule?.allowOfflineAccountSwitch),
                swapDurationMs: Date.now() - swapStartTimeMs,
                failureReasons: check.failureReasons,
              }).catch(() => {});
            }
            context.log(
              'info',
              `[CyberGhost VPN] Already connected to assigned US city server ("${connectedLocation}"${extractedPreIp ? `, IP: ${extractedPreIp}` : ''}) for @${cleanProfile}. Verified! Switching back to Instagram...`,
            );
            await driver.executeScript('mobile: activateApp', [{ bundleId: INSTAGRAM_BUNDLE_ID }]);
            await delay(1_500, operationSignal);
            return true;
          }

          if (isConnected) {
            context.log(
              'info',
              `[CyberGhost VPN] Currently connected to different server ("${connectedLocation}"). Disconnecting to connect to assigned US city: "${targetServer}"...`,
            );
            const isTablet = vpnW >= 600 || vpnH >= 900;
            const disX = Math.round(vpnW * (isTablet ? 0.305 : 0.50));
            const disY = Math.round(vpnH * (isTablet ? 0.517 : 0.284));
            const vpnPowerBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "VPN connection" OR label == "VPN connection") AND visible == 1');
            if (await vpnPowerBtn.isExisting().catch(() => false)) {
              await vpnPowerBtn.click().catch(async () => {
                await driver.performActions([{
                  type: 'pointer', id: 'vpn_dis', parameters: { pointerType: 'touch' },
                  actions: [
                    { type: 'pointerMove', duration: 0, x: disX, y: disY },
                    { type: 'pointerDown', button: 0 },
                    { type: 'pause', duration: 100 },
                    { type: 'pointerUp', button: 0 },
                  ],
                }]);
                await driver.releaseActions();
              });
            } else {
              await driver.performActions([{
                type: 'pointer', id: 'vpn_dis', parameters: { pointerType: 'touch' },
                actions: [
                  { type: 'pointerMove', duration: 0, x: disX, y: disY },
                  { type: 'pointerDown', button: 0 },
                  { type: 'pause', duration: 100 },
                  { type: 'pointerUp', button: 0 },
                ],
              }]);
              await driver.releaseActions();
            }
            await delay(3_000, operationSignal);
          }

          // 3. Open Server Picker / Table list if not already open
          const favTabSelector = '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Избранное" OR label == "Избранное" OR name CONTAINS[c] "Favorites" OR label CONTAINS[c] "Favorites" OR name CONTAINS[c] "Favourites" OR label CONTAINS[c] "Favourites") AND visible == 1';
          const allTabSelector = '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Все" OR label == "Все" OR name == "All" OR label == "All") AND visible == 1';
          const favTabElem = await driver.$(favTabSelector);
          const allTabElem = await driver.$(allTabSelector);
          const isFavoritesTabVisible = await favTabElem.isExisting().catch(() => false);
          const isAllTabVisible = await allTabElem.isExisting().catch(() => false);
          let isTableOpen = isFavoritesTabVisible || isAllTabVisible;

          if (!isTableOpen) {
            const isTablet = vpnW >= 600 || vpnH >= 900;
            const clearBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "ic clear white" OR label == "ic clear white") AND visible == 1');
            if (await clearBtn.isExisting().catch(() => false)) {
              context.log('info', '[CyberGhost VPN] Clearing selected location pill with [X]...');
              const clearX = Math.round(vpnW * (isTablet ? 0.855 : 0.874));
              const clearY = Math.round(vpnH * (isTablet ? 0.353 : 0.51));
              await clearBtn.click().catch(async () => {
                await driver.performActions([{
                  type: 'pointer', id: 'vpn_clear', parameters: { pointerType: 'touch' },
                  actions: [
                    { type: 'pointerMove', duration: 0, x: clearX, y: clearY },
                    { type: 'pointerDown', button: 0 },
                    { type: 'pause', duration: 80 },
                    { type: 'pointerUp', button: 0 },
                  ],
                }]);
                await driver.releaseActions();
              });
              await delay(1_200, operationSignal);
            }

            context.log('info', '[CyberGhost VPN] Opening server picker from main screen...');
            const openX = Math.round(vpnW * (isTablet ? 0.696 : 0.526));
            const openY = Math.round(vpnH * (isTablet ? 0.353 : 0.51));
            const locBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Лучшее местоположение" OR label == "Лучшее местоположение" OR name CONTAINS[c] "местоположение" OR label CONTAINS[c] "местоположение" OR name CONTAINS[c] "Штаты" OR label CONTAINS[c] "Штаты" OR name CONTAINS[c] "Best Location" OR label CONTAINS[c] "Best Location" OR name CONTAINS[c] "United States" OR label CONTAINS[c] "United States") AND visible == 1');
            if (await locBtn.isExisting().catch(() => false)) {
              await locBtn.click().catch(() => {});
              await delay(2_000, operationSignal);
            }
            const favMid = await driver.$(favTabSelector);
            const allMid = await driver.$(allTabSelector);
            isTableOpen = (await favMid.isExisting().catch(() => false)) || (await allMid.isExisting().catch(() => false));
            if (!isTableOpen) {
              await driver.performActions([{
                type: 'pointer', id: 'vpn_open_table', parameters: { pointerType: 'touch' },
                actions: [
                  { type: 'pointerMove', duration: 0, x: openX, y: openY },
                  { type: 'pointerDown', button: 0 },
                  { type: 'pause', duration: 100 },
                  { type: 'pointerUp', button: 0 },
                ],
              }]);
              await driver.releaseActions();
              await delay(2_500, operationSignal);
              const favAfter = await driver.$(favTabSelector);
              const allAfter = await driver.$(allTabSelector);
              isTableOpen = (await favAfter.isExisting().catch(() => false)) || (await allAfter.isExisting().catch(() => false));
            }

            if (!isTableOpen) {
              if (attempt === 1) {
                context.log('warn', '[CyberGhost VPN] Кнопка смены сервера или список локаций не отображается (баг UI при нагреве). Выполняю перезапуск CyberGhost...');
                await restartCyberGhostApp(context, 'кнопка смены сервера не открыла список локаций');
                return false;
              }
              context.log('error', '[CyberGhost VPN] Список локаций CyberGhost не открылся после 2 попыток. Ротация VPN прервана.');
              return false;
            }
          }

          // 4. Select "Избранное" / "Favorites" tab (where user added all US servers!)
          context.log('info', '[CyberGhost VPN] Switching to "Избранное" tab...');
          const isTablet = vpnW >= 600 || vpnH >= 900;
          const favX = Math.round(vpnW * (isTablet ? 0.537 : 0.809));
          const favY = Math.round(vpnH * (isTablet ? 0.194 : 0.193));
          const favTab = await driver.$(favTabSelector);
          if (await favTab.isExisting().catch(() => false)) {
            await favTab.click().catch(async () => {
              await driver.performActions([{
                type: 'pointer', id: 'tap_fav_tab', parameters: { pointerType: 'touch' },
                actions: [
                  { type: 'pointerMove', duration: 0, x: favX, y: favY },
                  { type: 'pointerDown', button: 0 },
                  { type: 'pause', duration: 80 },
                  { type: 'pointerUp', button: 0 },
                ],
              }]);
              await driver.releaseActions();
            });
          } else {
            await driver.performActions([{
              type: 'pointer', id: 'tap_fav_tab_fallback', parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: favX, y: favY },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 80 },
                { type: 'pointerUp', button: 0 },
              ],
            }]);
            await driver.releaseActions();
          }
          await delay(1_800, operationSignal);

          // 5. In Favorites List, find and tap target city
          context.log('info', `[CyberGhost VPN] Searching for assigned server "${targetServer}" in Favorites (keywords: [${cityKeywords.join(', ')}])...`);
          let cityTapped = false;

          const searchFavoritesPass = async (): Promise<boolean> => {
            for (let swipe = 0; swipe < 8; swipe++) {
              throwIfAborted(operationSignal);

              for (const kw of cityKeywords) {
                const candidates = await withUiWatchdog(context, `cyberghost favorites scan (${kw})`, async () =>
                  driver.$$(`-ios predicate string:type == "XCUIElementTypeStaticText" AND (name CONTAINS[c] "${kw}" OR label CONTAINS[c] "${kw}") AND visible == 1`));
                for (const cand of candidates) {
                  try {
                    const loc = await cand.getLocation();
                    if (loc && loc.x > 20 && loc.y >= 180 && loc.y <= 660) {
                      const cityName = await cand.getText().catch(() => kw);
                      const cityTapX = Math.round(vpnW * (isTablet ? 0.25 : 0.435));
                      context.log('info', `[CyberGhost VPN] Выбран закреплённый сервер в Избранном: "${cityName}" (y=${loc.y}). Подключение (тап на x: ${cityTapX})...`);
                      await driver.performActions([{
                        type: 'pointer', id: 'tap_city_body', parameters: { pointerType: 'touch' },
                        actions: [
                          { type: 'pointerMove', duration: 0, x: cityTapX, y: Math.round(loc.y + 12) },
                          { type: 'pointerDown', button: 0 },
                          { type: 'pause', duration: 80 },
                          { type: 'pointerUp', button: 0 },
                        ],
                      }]);
                      await driver.releaseActions();
                      return true;
                    }
                  } catch {
                    // ignore stale
                  }
                }
              }

              // Scroll down smoothly inside favorites (responsive center corridor)
              const scrollCorridorX = Math.round(vpnW * (isTablet ? 0.33 : 0.50));
              await driver.performActions([{
                type: 'pointer', id: `scroll_fav_${swipe}`, parameters: { pointerType: 'touch' },
                actions: [
                  { type: 'pointerMove', duration: 0, x: scrollCorridorX, y: Math.round(vpnH * 0.74) },
                  { type: 'pointerDown', button: 0 },
                  { type: 'pause', duration: 40 },
                  { type: 'pointerMove', duration: 350, x: scrollCorridorX, y: Math.round(vpnH * 0.34) },
                  { type: 'pointerUp', button: 0 },
                ],
              }]);
              await driver.releaseActions();
              await delay(900, operationSignal);
            }
            return false;
          };

          cityTapped = await searchFavoritesPass();

          // If not found in first pass, rewind table to top and try second pass
          if (!cityTapped) {
            context.log('info', '[CyberGhost VPN] Сервер не найден в первом проходе. Перемотка списка Избранного вверх и повторный поиск...');
            for (let r = 0; r < 5; r++) {
              await driver.performActions([{
                type: 'pointer', id: `rewind_fav_${r}`, parameters: { pointerType: 'touch' },
                actions: [
                  { type: 'pointerMove', duration: 0, x: Math.round(vpnW * 0.50), y: Math.round(vpnH * 0.33) },
                  { type: 'pointerDown', button: 0 },
                  { type: 'pause', duration: 30 },
                  { type: 'pointerMove', duration: 250, x: Math.round(vpnW * 0.50), y: Math.round(vpnH * 0.74) },
                  { type: 'pointerUp', button: 0 },
                ],
              }]);
              await driver.releaseActions();
              await delay(250, operationSignal);
            }
            await delay(600, operationSignal);
            cityTapped = await searchFavoritesPass();
          }

          if (!cityTapped) {
            if (attempt === 1) {
              context.log('warn', `[CyberGhost VPN] Сервер "${targetServer}" не отобразился в Избранном (возможен баг рендеринга таблицы). Выполняю перезапуск CyberGhost...`);
              await restartCyberGhostApp(context, 'сервер не найден в Избранном');
              return false;
            }
            context.log(
              'error',
              `[CyberGhost VPN] Закреплённый сервер "${targetServer}" НЕ найден в Избранном по ключевым словам [${cityKeywords.join(', ')}]. Подключение к случайному серверу ЗАПРЕЩЕНО — верните сервер в Избранное в CyberGhost или выберите другой город для аккаунта.`,
            );
            defaultExitProvider.recordExitIncident(exitDesc.exitId, 'city not found in Favorites');
            return false;
          }

          // 6. Wait for VPN connection to establish and verify US location
          context.log('info', `[CyberGhost VPN] Ожидание подключения к "${targetServer}"...`);
          let finalLocation = '';
          let finalIp = '';
          let connectedConfirmed = false;

          for (let waitConn = 0; waitConn < 20; waitConn++) {
            throwIfAborted(operationSignal);
            await delay(1_000, operationSignal);

            const isDone = await withUiWatchdog(context, 'cyberghost connect status check', async () =>
              driver.$('-ios predicate string:type == "XCUIElementTypeStaticText" AND (label CONTAINS[c] "Защищено" OR label CONTAINS[c] "Подключено" OR label CONTAINS[c] "Protected" OR label CONTAINS[c] "Connected") AND visible == 1'));
            if (await isDone.isExisting()) {
              connectedConfirmed = true;
              const ipElem = await driver.$('-ios predicate string:type == "XCUIElementTypeStaticText" AND (label CONTAINS[c] "IP VPN:" OR label CONTAINS[c] "VPN IP:") AND visible == 1');
              if (await ipElem.isExisting()) {
                finalIp = await ipElem.getText().catch(() => '');
              }
              const locElem = await driver.$('-ios predicate string:type == "XCUIElementTypeStaticText" AND (name CONTAINS[c] "Соединенные Штаты" OR name CONTAINS[c] "United States" OR name CONTAINS[c] "США" OR name CONTAINS[c] "Washington" OR name CONTAINS[c] "New York" OR name CONTAINS[c] "Miami" OR name CONTAINS[c] "Los Angeles" OR name CONTAINS[c] "Chicago" OR name CONTAINS[c] "Phoenix" OR name CONTAINS[c] "San Francisco" OR name CONTAINS[c] "Seattle" OR name CONTAINS[c] "Dallas" OR name CONTAINS[c] "Atlanta" OR name CONTAINS[c] "Las Vegas") AND visible == 1');
              if (await locElem.isExisting()) {
                finalLocation = await locElem.getText().catch(() => '');
              }
              break;
            }
          }

          if (!connectedConfirmed) {
            context.log('warn', `[CyberGhost VPN] Статус подключения к "${targetServer}" не подтверждён за 20с.`);
            return false;
          }

          // B0.6 / B2.3 Honest Exit IP & Geo/ASN Verification
          const extractedIp = extractIpv4FromText(finalIp);
          if (!extractedIp) {
            context.log('error', `[Stealth Shield] VPN показал connected, но проверяемый IPv4 отсутствует. Запуск Instagram отменён.`);
            return false;
          }
          {
            const verification = await verifyExitIpIntegrity({
              rawExitIpOrLabel: extractedIp,
              previousExitIp: oldIp,
            });
            if (!verification.passed) {
              const reasonStr = verification.failureReasons.join('; ');
              context.log('error', `[Stealth Shield] ❌ ИП-верификация НЕ ПРОШЛА для @${cleanProfile}: ${reasonStr}`);
              defaultExitProvider.recordExitIncident(exitDesc.exitId, reasonStr);
              await defaultSwapLedger.record({
                timestamp: new Date().toISOString(),
                dateKey: new Date().toISOString().slice(0, 10),
                fromProfileId: oldAccountId,
                toProfileId: cleanProfile,
                visitIndex: 1,
                plannedVisitMin: 17,
                vpnBackend: useGateway ? 'gateway' : 'cyberghost-ui',
                assignedServer: targetServer,
                exitId: exitDesc.exitId,
                exitIp: extractedIp,
                homeIp: verification.homeIp,
                countryCode: verification.countryCode,
                city: verification.city,
                asn: verification.asn,
                org: verification.org,
                isHostingOrVpn: verification.isHostingOrVpn,
                verified: false,
                airGapped: useGateway,
                offlineSwitchUsed: Boolean(context.config?.swapSchedule?.allowOfflineAccountSwitch),
                swapDurationMs: Date.now() - swapStartTimeMs,
                failureReasons: verification.failureReasons,
              }).catch(() => {});
              return false;
            }
            lastVerifiedExitIpByDevice[deviceModel] = extractedIp;
            defaultExitProvider.recordExitVerified(exitDesc.exitId, extractedIp, verification.asn);
            await defaultSwapLedger.record({
              timestamp: new Date().toISOString(),
              dateKey: new Date().toISOString().slice(0, 10),
              fromProfileId: oldAccountId,
              toProfileId: cleanProfile,
              visitIndex: 1,
              plannedVisitMin: 17,
              vpnBackend: useGateway ? 'gateway' : 'cyberghost-ui',
              assignedServer: targetServer,
              exitId: exitDesc.exitId,
              exitIp: extractedIp,
              homeIp: verification.homeIp,
              countryCode: verification.countryCode,
              city: verification.city,
              asn: verification.asn,
              org: verification.org,
              isHostingOrVpn: verification.isHostingOrVpn,
              verified: true,
              airGapped: useGateway,
              offlineSwitchUsed: Boolean(context.config?.swapSchedule?.allowOfflineAccountSwitch),
              swapDurationMs: Date.now() - swapStartTimeMs,
              failureReasons: verification.failureReasons,
            }).catch(() => {});
            context.log(
              'info',
              `[Stealth Shield] 🌐 IP верифицирован: ${extractedIp} (${verification.countryCode}/${verification.city}, ASN: ${verification.asn || 'VPN'})`,
            );
          }

          context.log(
            'info',
            `[CyberGhost VPN] УСПЕШНО ПОДКЛЮЧЕНО! Локация: "${finalLocation || targetServer}", ${finalIp || 'IP получен'} 🟢`,
          );

          // 7. Network Stabilization Air-Lock & Stealth Cold Launch
          context.log('info', '[Stealth Shield] Стабилизация сетевого шлюза и системного DNS (Air-Lock 3.5s)...');
          await delay(3_500, operationSignal);
          context.log('info', '[Stealth Shield] Холодный запуск Instagram в изолированном сетевом окружении...');
          try {
            await activateAppBundle(driver, INSTAGRAM_BUNDLE_ID);
            await delay(4_500, operationSignal);
            for (let w = 0; w < 4; w++) {
              const tab = await driver.$('~profile-tab');
              const ready = typeof tab?.isExisting === 'function' ? await tab.isExisting().catch(() => false) : false;
              if (ready) break;
              await delay(1_000, operationSignal);
            }
          } catch {
            // Cold launch ready check is best-effort
          }
          return true;
        }, 120_000, false, undefined, 'reject');

        if (success) {
          vpnVerified = true;
          return true;
        }

        if (attempt === 1) {
          context.log('warn', '[CyberGhost VPN] Сбой или таймаут ротации (>120с) на попытке 1. Перезапускаю CyberGhost...');
          await restartCyberGhostApp(context, 'таймаут шагов подключения (>120с) или сбой UI');
          continue;
        }
        return false;
      } catch (error) {
        if (isRecoverableAutomationError(error)) {
          throw error;
        }
        if (attempt === 1) {
          context.log('warn', `[CyberGhost VPN] Сбой ротации на попытке 1 (${error instanceof Error ? error.message : String(error)}). Перезапускаю CyberGhost...`);
          await restartCyberGhostApp(context, 'ошибка во время шагов ротации');
          continue;
        }
        context.log('warn', `[CyberGhost VPN] Notice during VPN rotation: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    }

    return false;
  } finally {
    if (useGateway && !vpnVerified) {
      const reblocked = await defaultFarmGateway.blackhole(deviceIp, (l, m) => context.log(l, m)).catch(() => false);
      if (!reblocked) {
        context.log('error', `[FarmGateway] Не удалось подтвердить повторную блокировку ${deviceIp} после неудачного свапа.`);
      }
    }
  }
}

