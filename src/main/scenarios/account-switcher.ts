import { hasExactOwnProfileIdentity, readExactOwnProfileIdentity, readSelectedAccountFromDrawer } from '../local-account-identity.js';
import { getLocalAccountPolicy } from '../../shared/local-iphone-profiles.js';
import { isLocalIphoneAccountAllowed } from '../local-iphone-account-scope.js';
import { isRecoverableAutomationError } from '../network-recovery.js';
import {
  activateTargetApp,
  clickDisplayed,
  delay,
  firstDisplayedSelector,
  getCachedPageSource,
  randomDelay,
  tapIndexedNode,
  tapPoint,
  throwIfAborted,
  type ScenarioContext,
} from './context.js';
import { dismissPartialModalSheet } from '../screen-classifier.js';
import { parseXmlNodes } from '../dom/fast-xml-index.js';
import { readInstagramReelPlayer } from '../instagram-reel-player.js';
import { instagramSelectors } from './instagram-selectors.js';
import { nextCyclicIndex } from '../account-schedule.js';
import { saveVisualQaScreenshot } from '../visual-qa.js';
import { withUiWatchdog } from '../ui-watchdog.js';
import { extractProfileFromSelector } from '../../shared/profile-utils.js';
import { getDeviceProfile, calculateResponsiveCoords } from '../device-profile.js';
import { ensureDeviceUnlocked, isDeviceLocked } from '../device-unlock.js';
import { restartInstagramApp } from '../instagram-recovery.js';
import { dismissAnyActiveOverlay } from './publish-dialog-handler.js';
import {
  dismissAccountSwitchInterstitials,
  detectInAppRestrictions,
  performOrganicSafeLanding,
  isAccountQuarantined,
} from '../anti-shadowban-shield.js';

export function normalizeProfileHandle(profileId: string): string {
  return profileId.replace(/^@+/u, '').trim();
}

/** Only dismiss an unambiguous Reel insights screen, never a generic modal. */
export function localReelInsightsBack(xml: string) {
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  if (nodes.filter(node => node.type === 'XCUIElementTypeStaticText' && ['Reel insights', 'Статистика Reels'].includes(node.name)).length !== 1
      || nodes.some(node => node.type === 'XCUIElementTypeAlert')) return null;
  const buttons = nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.enabled
    && node.name === 'BackButton' && node.label === 'Back' && node.width > 0 && node.height > 0);
  return buttons.length === 1 ? buttons[0]! : null;
}

export function canDismissInstagramAccountPopover(
  xml: string,
  screen: { width: number; height: number },
): boolean {
  const nodes = parseXmlNodes(xml);
  const popoverVisible = nodes.some(node => node.name === 'PopoverDismissRegion' && node.visible);
  const accountTitle = nodes.some(node => node.name === 'user-switch-title-button' && Boolean(node.label.trim()));
  const sheet = nodes.find(node => node.type === 'XCUIElementTypeTable'
    && node.visible
    && node.width >= screen.width * 0.7
    && node.height >= 70
    && node.y >= screen.height * 0.5
    && node.y + node.height <= screen.height + 20);
  return Boolean(popoverVisible && accountTitle && sheet);
}

export async function dismissInstagramAccountPopover(
  context: ScenarioContext,
): Promise<boolean> {
  const { driver, signal } = context;
  const size = await getSafeWindowSize(driver);
  const xml = await driver.getPageSource().catch(() => '');
  if (!canDismissInstagramAccountPopover(xml, size)) return false;
  throwIfAborted(signal);
  context.log('info', '[Account Switcher] Closing observed iPad account popover through its explicit accessibility dismiss control.');
  const dismissControl = await driver.$('~PopoverDismissRegion');
  if (!await dismissControl.isDisplayed().catch(() => false)) return false;
  await dismissControl.click();
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    throwIfAborted(signal);
    const after = parseXmlNodes(await driver.getPageSource().catch(() => ''));
    const stillOpen = after.some(node => node.name === 'PopoverDismissRegion' && node.visible);
    const profileTabVisible = after.some(node => node.name === 'profile-tab' && node.visible);
    if (!stillOpen && profileTabVisible) return true;
    await delay(250, signal);
  }
  context.log('warn', '[Account Switcher] iPad account popover remained open after the observed-sheet swipe.');
  return false;
}

async function dismissOpenAccountDrawerSafely(context: ScenarioContext): Promise<void> {
  const { driver, signal } = context;
  const size = await getSafeWindowSize(driver);
  const drawerXml = await driver.getPageSource().catch(() => '');
  const visibleNodes = parseXmlNodes(drawerXml).filter(node => node.visible);
  const backdrop = visibleNodes.find(node =>
    (node.name === 'bottom_sheet_background' || node.name === 'PopoverDismissRegion')
    && node.width > 0 && node.height > 0);
  if (backdrop) {
    const tapX = Math.round(backdrop.x + backdrop.width / 2);
    const tapY = Math.max(40, Math.min(Math.round(size.height * 0.18), Math.round(backdrop.y + Math.min(backdrop.height * 0.25, 110))));
    await driver.performActions([{
      type: 'pointer', id: 'dismiss_drawer_backdrop', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: tapX, y: tapY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]).catch(() => {});
    await driver.releaseActions().catch(() => {});
  } else {
    await driver.performActions([{
      type: 'pointer', id: 'dismiss_drawer_top', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(size.width * 0.50), y: Math.round(size.height * 0.12) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]).catch(() => {});
    await driver.releaseActions().catch(() => {});
  }
  await driver.waitUntil(async () => !parseXmlNodes(await driver.getPageSource().catch(() => ''))
    .some(node => node.visible && (node.name === 'bottom_sheet_background' || node.name === 'PopoverDismissRegion')), {
    timeout: 5_000, interval: 250, timeoutMsg: 'Account drawer did not close',
  }).catch(() => {});
  await delay(500, signal);
}

async function getSafeWindowSize(driver: any): Promise<{ width: number; height: number }> {
  if (typeof driver?.getWindowSize === 'function') {
    return driver.getWindowSize().catch(() => ({ width: 414, height: 736 }));
  }
  return { width: 414, height: 736 };
}

/**
 * Lognormal humanized pause for account-switching UI steps (B0.4).
 * Replaces robotic fixed 1000ms/1500ms/1800ms delays.
 */
async function humanSwitchPause(
  minMs: number,
  medianMs: number,
  maxMs: number,
  signal: AbortSignal,
): Promise<void> {
  const u1 = Math.max(1e-9, Math.random());
  const u2 = Math.max(1e-9, Math.random());
  const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  const spread = Math.max(50, medianMs - minMs);
  const raw = minMs + spread * Math.exp(0.45 * z);
  const clamped = Math.round(Math.max(minMs, Math.min(maxMs, raw)));
  await delay(clamped, signal);
}

export async function openAccountSwitcherSheet(context: ScenarioContext): Promise<boolean> {
  const { driver, signal } = context;
  throwIfAborted(signal);

  // 0. Pre-sweep any interstitial modals before tapping header
  await dismissAccountSwitchInterstitials(driver, signal, (lvl, msg) => context.log(lvl, msg));

  const tryHeaderTap = async (): Promise<boolean> => {
    const headerSelector = await firstDisplayedSelector(driver, process.env.LOCAL_IPHONE_EDITION === '1' ? [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "user-switch-title-button" AND visible == 1',
    ] : [
      instagramSelectors.account.switcher,
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "user-switch-title-button" OR name CONTAINS[c] "switch" OR label CONTAINS[c] "switch" OR label CONTAINS[c] "Профиль") AND visible == 1',
      '-ios class chain:**/XCUIElementTypeNavigationBar/**/XCUIElementTypeButton[`visible == 1`][1]',
    ]);
    if (headerSelector) {
      try {
        await clickDisplayed(driver, headerSelector, 2_500);
        await humanSwitchPause(1_100, 1_550, 2_400, signal);
        return await isAccountSheetVisible(context);
      } catch {
        return false;
      }
    }
    if (process.env.LOCAL_IPHONE_EDITION === '1') {
      // iOS 15.8.5 WDA marks nav-bar user-switch-title-button as visible="false" despite valid on-screen bounds.
      try {
        const headerEl = await driver.$('~user-switch-title-button');
        if (await headerEl.isExisting().catch(() => false)) {
          const loc = await headerEl.getLocation().catch(() => null);
          const sz = await headerEl.getSize().catch(() => null);
          if (loc && sz && sz.width > 0 && sz.height > 0 && loc.y >= 0 && loc.y < 140) {
            await driver.performActions([{
              type: 'pointer', id: 'finger_header_tap', parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: Math.round(loc.x + sz.width / 2), y: Math.round(loc.y + sz.height / 2) },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 60 },
                { type: 'pointerUp', button: 0 },
              ],
            }]);
            await driver.releaseActions();
            await humanSwitchPause(1_100, 1_550, 2_400, signal);
            return await isAccountSheetVisible(context);
          }
        }
      } catch {
        return false;
      }
    }
    return false;
  };

  const tryProfileTabLongPress = async (): Promise<boolean> => {
    try {
      const size = await getSafeWindowSize(driver);
      const devProfile = getDeviceProfile(context.config?.deviceModel, size);
      const coords = calculateResponsiveCoords(devProfile, size);
      const profileTab = await driver.$(instagramSelectors.tabs.profile);
      if (process.env.LOCAL_IPHONE_EDITION === '1' && !await profileTab.isDisplayed().catch(() => false)) return false;
      context.log('info', '[Account Switcher] Performing long-press on profile tab to summon account switcher');
      let targetX = coords.profileTabFallback.x;
      let targetY = coords.profileTabFallback.y;

      if (await profileTab.isExisting().catch(() => false)) {
        const loc = await profileTab.getLocation().catch(() => null);
        const tabSize = await profileTab.getSize().catch(() => null);
        if (loc && tabSize && tabSize.width > 0 && tabSize.height > 0) {
          targetX = Math.round(loc.x + tabSize.width / 2) + Math.round((Math.random() - 0.5) * 6);
          targetY = Math.round(loc.y + tabSize.height / 2) + Math.round((Math.random() - 0.5) * 6);
        } else if (process.env.LOCAL_IPHONE_EDITION === '1') return false;
      }

      const holdMs = Math.round(980 + Math.random() * 420);
      await driver.performActions([
        {
          type: 'pointer',
          id: 'finger_long_press',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: targetX, y: targetY },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: holdMs },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ]);
      await driver.releaseActions();
      await humanSwitchPause(1_150, 1_600, 2_500, signal);
      return await isAccountSheetVisible(context);
    } catch (error) {
      context.log('warn', `[Account Switcher] Long-press fallback error: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };

  const size = await getSafeWindowSize(driver);
  const devProfile = getDeviceProfile(context.config?.deviceModel, size);
  const isTablet = devProfile.type === 'ipad' || size.width >= 600 || size.height >= 900;

  const preferLongPressFirst = !isTablet && !process.env.VITEST && Math.random() < 0.5;
  if (preferLongPressFirst) {
    if (await tryProfileTabLongPress()) return true;
    return await tryHeaderTap();
  }

  if (await tryHeaderTap()) return true;
  if (await tryProfileTabLongPress()) return true;

  // Retry after re-focusing Profile tab (essential on iPad after cold start)
  await clickDisplayed(driver, instagramSelectors.tabs.profile, 2_000).catch(() => {});
  await humanSwitchPause(1_000, 1_400, 2_000, signal);
  if (await tryHeaderTap()) return true;
  return await tryProfileTabLongPress();
}

async function isAccountSheetVisible(context: ScenarioContext): Promise<boolean> {
  const { driver } = context;
  const sheetSelector = '-ios predicate string:(type == "XCUIElementTypeSheet" OR type == "XCUIElementTypeTable" OR type == "XCUIElementTypeOther") AND (name CONTAINS[c] "account_switcher" OR label CONTAINS[c] "Аккаунты" OR name CONTAINS[c] "user_row" OR name == "bottom_sheet_background" OR name == "feed-controls-menu-drag-handle") AND visible == 1';
  const element = await driver.$(sheetSelector);
  if ((await element.isExisting().catch(() => false)) && (await element.isDisplayed().catch(() => false))) return true;

  // Check if actual drawer profile rows or Add account button are displayed on screen (strictly excluding bottom tab bar ~profile-tab and header title button)
  const profileRow = await driver.$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND name != "profile-tab" AND name != "user-switch-title-button" AND (name BEGINSWITH "Профиль (INSTAGRAM)" OR label BEGINSWITH "Профиль (INSTAGRAM)" OR name BEGINSWITH "Профиль INSTAGRAM" OR label BEGINSWITH "Профиль INSTAGRAM" OR name BEGINSWITH "Profile (INSTAGRAM)" OR label BEGINSWITH "Profile (INSTAGRAM)" OR name BEGINSWITH "INSTAGRAM profile" OR label BEGINSWITH "INSTAGRAM profile" OR name == "user_row" OR name CONTAINS[c] "Добавить аккаунт" OR label CONTAINS[c] "Добавить аккаунт" OR name CONTAINS[c] "Add Instagram" OR label CONTAINS[c] "Add Instagram" OR name CONTAINS[c] "Meta Account" OR label CONTAINS[c] "Meta Account" OR name CONTAINS[c] "INSTAGRAM" OR label CONTAINS[c] "INSTAGRAM") AND visible == 1');
  return (await profileRow.isExisting().catch(() => false)) && (await profileRow.isDisplayed().catch(() => false));
}

export async function runAccountSwitcherScenario(context: ScenarioContext): Promise<number> {
  const { driver, config, signal } = context;
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    const accountPolicy = getLocalAccountPolicy(config.localDeviceTarget);
    const previous = await detectActiveInstagramProfile(context);
    if (!previous || !isLocalIphoneAccountAllowed(previous, accountPolicy)) {
      throw new Error('The active local iPhone account could not be verified against the allowlist.');
    }
    const profiles = [...new Set(config.profileSelectors.map(selector =>
      (extractProfileFromSelector(selector) ?? '').toLowerCase()).filter(profile => isLocalIphoneAccountAllowed(profile, accountPolicy)))];
    const target = profiles[nextCyclicIndex(profiles.indexOf(previous), profiles.length)];
    if (!target || target === previous) throw new Error('No other allowed local iPhone account is configured.');
    const steps = await ensureActiveProfile(context, target, { skipSafeLanding: true });
    const observed = await detectActiveInstagramProfile(context, target);
    if (observed !== target) throw new Error(`Account switch expected @${target}, observed @${observed || 'unknown'}.`);
    await saveVisualQaScreenshot(context, 'account_switched', `switch_${Date.now()}`);
    context.log('info', `Account switch verified without VPN: @${previous} → @${target}`);
    return steps;
  }
  let steps = 0;

  await activateTargetApp(context);
  await clickDisplayed(driver, instagramSelectors.tabs.profile);
  steps += 1;
  await randomDelay(context);

  throwIfAborted(signal);
  const title = await driver.$(instagramSelectors.account.switcher);
  await title.waitForDisplayed({ timeout: 10_000 }).catch(() => {});
  const previousUsername = normalizeProfileHandle((await title.getAttribute('label')) ?? (await title.getAttribute('name')) ?? '');

  const sheetOpened = await openAccountSwitcherSheet(context);
  if (!sheetOpened) {
    context.log('warn', '[Account Switcher] Could not summon account switcher sheet');
  }
  steps += 1;
  await randomDelay(context);

  const target = await findNextAccount(context, previousUsername);
  if (!target) throw new Error('No non-selected account matched the configured profile selectors');

  const targetLabel = (await target.getAttribute('label')) ?? (await target.getAttribute('name')) ?? '';
  const expectedUsername = extractUsername(targetLabel) ?? normalizeProfileHandle(targetLabel);
  await target.click();
  steps += 1;

  await driver.waitUntil(async () => {
    const currentTitle = await driver.$(instagramSelectors.account.switcher);
    if (!(await currentTitle.isExisting()) || !(await currentTitle.isDisplayed())) return false;
    const actual = normalizeProfileHandle((await currentTitle.getAttribute('label')) ?? (await currentTitle.getAttribute('name')) ?? '');
    return expectedUsername ? actual.toLowerCase() === expectedUsername.toLowerCase() : actual !== previousUsername;
  }, {
    timeout: 20_000,
    timeoutMsg: `Profile title did not change from ${previousUsername}`,
  });

  const verifiedTitle = await driver.$(instagramSelectors.account.switcher);
  const verifiedUsername = normalizeProfileHandle((await verifiedTitle.getAttribute('label')) ?? (await verifiedTitle.getAttribute('name')) ?? 'unknown');
  if (expectedUsername && verifiedUsername.toLowerCase() !== expectedUsername.toLowerCase()) {
    throw new Error(`Account switch expected @${expectedUsername}, observed @${verifiedUsername}.`);
  }
  await saveVisualQaScreenshot(
    context,
    'account_switched',
    `switch_${Date.now()}`,
  );
  context.log('info', `Account switch verified: ${previousUsername} → ${verifiedUsername}`);
  return steps;
}

export function extractHandleFromText(text: string): string {
  if (!text) return '';
  const extracted = extractProfileFromSelector(text);
  if (extracted) return extracted;
  return '';
}

export function extractConfiguredHandles(context: ScenarioContext): string[] {
  const handles = new Set<string>();
  if (context.config.activeProfileId) {
    const clean = extractProfileFromSelector(context.config.activeProfileId)
      || context.config.activeProfileId.toLowerCase().replace(/^@+/u, '').trim();
    if (clean) handles.add(clean);
  }
  if (context.config.vpnSwapProfileId) {
    const clean = extractProfileFromSelector(context.config.vpnSwapProfileId)
      || context.config.vpnSwapProfileId.toLowerCase().replace(/^@+/u, '').trim();
    if (clean) handles.add(clean);
  }
  if (context.config.iphoneVpnSwapProfileId) {
    const clean = extractProfileFromSelector(context.config.iphoneVpnSwapProfileId)
      || context.config.iphoneVpnSwapProfileId.toLowerCase().replace(/^@+/u, '').trim();
    if (clean) handles.add(clean);
  }
  if (context.config.ipadVpnSwapProfileId) {
    const clean = extractProfileFromSelector(context.config.ipadVpnSwapProfileId)
      || context.config.ipadVpnSwapProfileId.toLowerCase().replace(/^@+/u, '').trim();
    if (clean) handles.add(clean);
  }
  for (const selector of context.config.profileSelectors || []) {
    const clean = extractProfileFromSelector(selector);
    if (clean) handles.add(clean);
  }
  return [...handles];
}

/**
 * Inspect device Instagram state at cycle start to determine which account is currently active.
 */
export function shouldRecordDetectedProfile(observed: string, expected?: string): boolean {
  return !expected || normalizeProfileHandle(observed).toLowerCase() === normalizeProfileHandle(expected).toLowerCase();
}

export async function detectActiveInstagramProfile(context: ScenarioContext, expectedProfileId?: string): Promise<string | null> {
  const { driver, signal } = context;
  throwIfAborted(signal);

  try {
    context.log('info', '[Инициализация] Проверка текущего активного профиля в Instagram на устройстве...');
    await activateTargetApp(context);
    await delay(1_500, signal);

    // 1. Dismiss any ad/announcement overlay if present
    const dismissBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Dismiss" OR name == "cancel-button" OR name == "Напомнить позже" OR name == "Закрыть" OR name == "Не сейчас" OR label == "Не сейчас" OR label == "Отмена") AND visible == 1');
    if (await dismissBtn.isExisting().catch(() => false)) {
      await dismissBtn.click().catch(() => {});
      await delay(800, signal);
    }

    // Instagram can restore a Reel insights page after foreground recovery.
    // Its bottom navigation is absent, so a coordinate fallback can tap
    // unrelated content. Dismiss only its uniquely identified Back control.
    if (process.env.LOCAL_IPHONE_EDITION === '1') {
      const back = localReelInsightsBack(await driver.getPageSource().catch(() => ''));
      if (back) {
        await driver.execute('mobile: tap', { x: back.x + Math.floor(back.width / 2), y: back.y + Math.floor(back.height / 2), duration: 0.15 });
        await delay(1_000, signal);
      }
      const after = await driver.getPageSource().catch(() => '');
      if (readInstagramReelPlayer(after)) {
        const buttons = parseXmlNodes(after).filter(node => node.visible && node.enabled && node.type === 'XCUIElementTypeButton'
          && ['back-button', 'BackButton'].includes(node.name) && node.width > 0 && node.height > 0);
        if (buttons.length !== 1) return null;
        const button = buttons[0]!;
        await driver.execute('mobile: tap', { x: button.x + Math.floor(button.width / 2), y: button.y + Math.floor(button.height / 2), duration: 0.15 });
        await delay(1_000, signal);
      }
    }
    // 2. Navigate to profile tab
    const profileTab = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "profile-tab" OR name == "Профиль" OR label == "Профиль") AND visible == 1');
    let profileTabExists = await profileTab.isExisting().catch(() => false);
    if (process.env.LOCAL_IPHONE_EDITION === '1' && !profileTabExists) {
      // iOS notification banners temporarily hide Instagram accessibility
      // nodes. Wait for the real tab; never tap through the overlay.
      for (let attempt = 0; attempt < 8 && !profileTabExists; attempt += 1) {
        await delay(1_000, signal);
        profileTabExists = await profileTab.isExisting().catch(() => false);
      }
    }
    if (profileTabExists) {
      await profileTab.click().catch(() => {});
    } else if (process.env.LOCAL_IPHONE_EDITION === '1') {
      context.log('warn', '[Инициализация] Кнопка профиля не найдена; координатное нажатие отменено.');
      return null;
    } else {
      const size = await getSafeWindowSize(driver);
      const devProfile = getDeviceProfile(context.config?.deviceModel, size);
      const coords = calculateResponsiveCoords(devProfile, size);
      await driver.performActions([{
        type: 'pointer', id: 'tap_profile_tab_detect', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: coords.profileTabFallback.x, y: coords.profileTabFallback.y },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await delay(1_500, signal);

    // In the local iPhone edition the title can be a display name. Read the
    // exact username from the independently verified own-profile header.
    if (process.env.LOCAL_IPHONE_EDITION === '1') {
      const exact = readExactOwnProfileIdentity(await driver.getPageSource().catch(() => ''));
      if (exact) {
        context.log('info', `[Инициализация] Точный логин собственного профиля: @${exact}`);
        context.setCurrentAction?.(`Активный аккаунт на устройстве: @${exact}`);
        if (context.sessionStateStore && shouldRecordDetectedProfile(exact, expectedProfileId)) {
          context.sessionStateStore.setActiveProfileId(exact);
          const activeState = context.sessionStateStore.get(exact);
          if (activeState) context.onSessionState?.(activeState);
        }
        return exact;
      }
    }

    // Method A: Direct inspection of profile header bar (legacy edition).
    const knownHandles = extractConfiguredHandles(context);
    const navText = await driver.$('-ios predicate string:(name == "user-switch-title-button" OR name CONTAINS[c] "user-switch" OR name CONTAINS[c] "Профиль" OR label CONTAINS[c] "Профиль") AND visible == 1');
    if (process.env.LOCAL_IPHONE_EDITION !== '1' && await navText.isExisting().catch(() => false)) {
      const headerLabel = (await navText.getAttribute('label').catch(() => '')) || (await navText.getAttribute('name').catch(() => '')) || '';
      const extracted = extractHandleFromText(headerLabel);
      const matched = knownHandles.find(h => extracted && h.toLowerCase() === extracted.toLowerCase());
      const IGNORED = ['профиль', 'instagram', 'feed', 'reels', 'лента', 'главная'];
      if (matched || (extracted && extracted.length >= 3 && !IGNORED.includes(extracted))) {
        const detectedHandle = matched ?? extracted;
        context.log('info', `[Инициализация] Обнаружен текущий активный профиль в Instagram (по заголовку): @${detectedHandle}`);
        context.setCurrentAction?.(`Активный аккаунт на устройстве: @${detectedHandle}`);
        if (context.sessionStateStore && shouldRecordDetectedProfile(detectedHandle, expectedProfileId)) {
          context.sessionStateStore.setActiveProfileId(detectedHandle);
          const activeState = context.sessionStateStore.get(detectedHandle);
          if (activeState) context.onSessionState?.(activeState);
        }
        return detectedHandle;
      }
    }

    // Method B: Open account switcher drawer to inspect active checked account (value == "1")
    context.log('info', '[Инициализация] Проверка через шторку аккаунтов (поиск активной галочки value="1")...');
    const sheetOpened = await openAccountSwitcherSheet(context);
    if (sheetOpened) {
      try {
        await delay(1_200, signal);
        if (process.env.LOCAL_IPHONE_EDITION === '1') {
          const selected = readSelectedAccountFromDrawer(await driver.getPageSource().catch(() => ''));
          if (selected) {
            context.log('info', `[Инициализация] Точный активный аккаунт в переключателе: @${selected}`);
            if (context.sessionStateStore && shouldRecordDetectedProfile(selected, expectedProfileId)) {
              context.sessionStateStore.setActiveProfileId(selected);
              const state = context.sessionStateStore.get(selected);
              if (state) context.onSessionState?.(state);
            }
          }
          return selected;
        }
        // Watchdog: $$ on a dead WDA relay hangs forever (hard lesson 2026-09-04).
        const allRows = await withUiWatchdog(context, 'account drawer active-check scan', async () =>
          driver.$$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "Профиль" OR label CONTAINS[c] "Профиль" OR name CONTAINS[c] "Profile" OR label CONTAINS[c] "Profile" OR name CONTAINS[c] "INSTAGRAM" OR label CONTAINS[c] "INSTAGRAM")'));
        for (const row of allRows) {
          const val = await row.getAttribute('value').catch(() => null);
          const rawLabel = (await row.getAttribute('label').catch(() => '')) ?? '';
          const rawName = (await row.getAttribute('name').catch(() => '')) ?? '';
          const raw = String(rawLabel || rawName || '');
          const isChecked = val === '1' || val === 'true';
          if (isChecked) {
            const extracted = extractHandleFromText(raw);
            const matched = knownHandles.find(h => extracted && h.toLowerCase() === extracted.toLowerCase());
            const handle = matched ?? extracted;
            if (handle) {
              context.log('info', `[Инициализация] Обнаружен активный профиль в шторке (с синей галочкой): @${handle}`);
              context.setCurrentAction?.(`Активный аккаунт на устройстве: @${handle}`);
              if (context.sessionStateStore && shouldRecordDetectedProfile(handle, expectedProfileId)) {
                context.sessionStateStore.setActiveProfileId(handle);
                const activeState = context.sessionStateStore.get(handle);
                if (activeState) context.onSessionState?.(activeState);
              }
              return handle;
            }
          }
        }
      } finally {
        // Close drawer: On iPad it's a popover/sheet, dismiss via downward drag; on iPhone tap outside (top 15%)
        const size = await getSafeWindowSize(driver);
        const devProfile = getDeviceProfile(context.config?.deviceModel, size);
        const isTablet = devProfile.type === 'ipad' || size.width >= 600 || size.height >= 900;
        if (process.env.LOCAL_IPHONE_EDITION === '1') {
          await dismissOpenAccountDrawerSafely(context);
        } else if (isTablet) {
          const drawerXml = await driver.getPageSource().catch(() => '');
          const hasVisiblePopoverDismissRegion = parseXmlNodes(drawerXml)
            .some(node => node.visible && node.name === 'PopoverDismissRegion');
          if (hasVisiblePopoverDismissRegion) {
            // Instagram's iPad account switcher is a bottom popover. A drag
            // starting above the sheet is ignored; tap the observed dimmed
            // backdrop instead, then verify that this exact popover closed.
            await driver.performActions([{
              type: 'pointer', id: 'dismiss_account_popover', parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: Math.round(size.width * 0.50), y: Math.round(size.height / 12) },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 80 },
                { type: 'pointerUp', button: 0 },
              ],
            }]).catch(() => {});
            await driver.releaseActions().catch(() => {});
            await driver.waitUntil(async () => !parseXmlNodes(await driver.getPageSource())
              .some(node => node.visible && node.name === 'PopoverDismissRegion'), {
              timeout: 5_000,
              interval: 250,
              timeoutMsg: 'Instagram account popover remained open after tapping its observed backdrop.',
            }).catch(() => {});
          } else {
            await driver.performActions([{
              type: 'pointer', id: 'close_drawer_tablet', parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: Math.round(size.width * 0.50), y: Math.round(size.height * 0.67) },
                { type: 'pointerDown', button: 0 },
                { type: 'pointerMove', duration: 250, x: Math.round(size.width * 0.50), y: Math.round(size.height * 0.95) },
                { type: 'pointerUp', button: 0 },
              ],
            }]).catch(() => {});
            await driver.releaseActions().catch(() => {});
          }
        } else {
          await driver.performActions([{
            type: 'pointer', id: 'close_drawer', parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: Math.round(size.width * 0.50), y: Math.round(size.height * 0.15) },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 80 },
              { type: 'pointerUp', button: 0 },
            ],
          }]).catch(() => {});
        }
        await driver.releaseActions().catch(() => {});
        await delay(1_000, signal);
      }
    }
  } catch (error) {
    if (process.env.LOCAL_IPHONE_EDITION === '1' && isRecoverableAutomationError(error)) throw error;
    context.log('warn', `[Инициализация] Определение текущего профиля: ${error instanceof Error ? error.message : String(error)}`);
  }
  return null;
}

export async function dismissCheckpointScreenAndLogout(
  driver: any,
  signal?: AbortSignal,
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void,
): Promise<boolean> {
  if (!driver) return false;
  try {
    log?.('warn', '[Checkpoint Recovery] Попытка корректного выхода из заблокированного аккаунта через меню...');
    const menuBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Menu" OR label == "Menu" OR name == "menu-button" OR label CONTAINS[c] "Меню") AND visible == 1');
    if (await menuBtn.isExisting().catch(() => false)) {
      log?.('info', '[Checkpoint Recovery] Нажатие кнопки Menu...');
      await menuBtn.click().catch(() => {});
      await delay(1_200, signal);
    }

    const logoutMenuBtn = await driver.$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "Выйти" OR label CONTAINS[c] "Выйти" OR name CONTAINS[c] "Log out" OR label CONTAINS[c] "Log Out") AND visible == 1');
    if (await logoutMenuBtn.isExisting().catch(() => false)) {
      log?.('info', '[Checkpoint Recovery] Нажатие пункта выхода...');
      await logoutMenuBtn.click().catch(() => {});
      await delay(1_200, signal);
    }

    const confirmLogoutBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Выйти" OR label == "Выйти" OR name == "Log Out" OR label == "Log Out") AND visible == 1');
    if (await confirmLogoutBtn.isExisting().catch(() => false)) {
      log?.('info', '[Checkpoint Recovery] Подтверждение выхода во всплывающем диалоге...');
      await confirmLogoutBtn.click().catch(() => {});
      await delay(2_000, signal);
      log?.('info', '[Checkpoint Recovery] ✅ Сессия заблокированного аккаунта успешно отвязана.');
      return true;
    }
  } catch (err) {
    log?.('warn', `[Checkpoint Recovery] Не удалось автоматически разлогинить чекпоинт: ${err instanceof Error ? err.message : String(err)}`);
  }
  return false;
}

export function isExactAccountSwitchHeader(label: string, target: string): boolean {
  const cleanTarget = normalizeProfileHandle(target).toLowerCase();
  return !!cleanTarget && extractHandleFromText(label).toLowerCase() === cleanTarget;
}

async function isRootTabBarVisible(driver: ScenarioContext['driver']): Promise<boolean> {
  for (const sel of [instagramSelectors.tabs.profile, instagramSelectors.tabs.home]) {
    try {
      const el = await driver.$(sel);
      if (el && await el.isDisplayed().catch(() => false)) {
        return true;
      }
    } catch {
      // ignore selector error while probing TabBar
    }
  }
  return false;
}

async function ensureUnlockedAndInstagramForeground(context: ScenarioContext): Promise<void> {
  const { driver, config, signal } = context;
  const isIpad = config.deviceModel?.toLowerCase().includes('ipad') === true;
  if (await isDeviceLocked(driver)) {
    context.log('warn', '[Account Switcher] Экран устройства заблокирован — пробуждаем и разблокируем...');
    const unlocked = await ensureDeviceUnlocked(driver, {
      passcode: config.devicePasscode,
      deviceLabel: isIpad ? 'iPad' : 'iPhone',
      wdaUrl: isIpad ? config.ipadWdaUrl : config.iphoneWdaUrl,
      log: (level, msg) => context.log(level, msg),
    });
    if (!unlocked) {
      throw new Error('Устройство осталось заблокированным во время переключения аккаунта.');
    }
  }

  const targetBundleId = config.bundleId || 'com.burbn.instagram';
  let activeBundleId: string | undefined;
  if (typeof (driver as unknown as { executeScript?: unknown }).executeScript === 'function') {
    const appInfo = await driver.executeScript('mobile: activeAppInfo', []).catch(() => null) as { bundleId?: string } | null;
    activeBundleId = appInfo?.bundleId;
  }
  const pageXml = typeof driver?.getPageSource === 'function'
    ? await driver.getPageSource().catch(() => '')
    : '';
  const displayAsleep = Boolean(pageXml) && !pageXml.includes('visible="true"');

  if ((activeBundleId && activeBundleId !== targetBundleId) || displayAsleep) {
    context.log('warn', `[Account Switcher] Instagram не на переднем плане (bundleId=${activeBundleId ?? 'unknown'}, asleep=${displayAsleep}) — пробуждаем и активируем...`);
    if (displayAsleep && typeof (driver as unknown as { executeScript?: unknown }).executeScript === 'function') {
      await driver.executeScript('mobile: pressButton', [{ name: 'home' }]).catch(() => {});
      await delay(900, signal);
    }
    await activateTargetApp(context).catch(() => {});
    await delay(1_000, signal);
  }
}

/** Unwind pushed screens, overlays, or modal sheets so the root TabBar is reachable before switching accounts. */
async function unwindToRootTabBar(context: ScenarioContext): Promise<boolean> {
  const { driver, signal } = context;
  await ensureUnlockedAndInstagramForeground(context);
  if (await isRootTabBarVisible(driver)) return true;

  context.log('warn', '[Account Switcher] Нижняя панель вкладок скрыта за вложенным экраном — сворачиваем поверх лежащие экраны...');
  const { width, height } = await getSafeWindowSize(driver);
  for (let round = 0; round < 3; round += 1) {
    throwIfAborted(signal);
    await dismissAnyActiveOverlay(context, 2).catch(() => {});
    if (await isRootTabBarVisible(driver)) return true;

    const modalSheet = await firstDisplayedSelector(driver, [
      '-ios predicate string:(name == "ig-partial-modal-sheet-view-controller-content" OR name == "bottom_sheet_background" OR name == "feed-controls-menu-drag-handle") AND visible == 1',
    ]).catch(() => null);
    if (modalSheet) {
      await dismissPartialModalSheet(driver, width, height, signal).catch(() => {});
      await delay(500, signal);
      if (await isRootTabBarVisible(driver)) return true;
    }

    const backSel = await firstDisplayedSelector(driver, [
      '-ios predicate string:(name == "back-button" OR name == "navigation-bar-back-button" OR name == "Back" OR label == "Back" OR label == "Назад" OR name == "Dismiss" OR label == "Dismiss" OR label == "Закрыть") AND visible == 1',
      '-ios class chain:**/XCUIElementTypeNavigationBar/**/XCUIElementTypeButton[`visible == 1`][1]',
    ]).catch(() => null);
    if (backSel) {
      await clickDisplayed(driver, backSel, 2_000).catch(() => {});
      await delay(700, signal);
      if (await isRootTabBarVisible(driver)) return true;
    }

    // Pushed foreign profile / viewer without TabBar (e.g. private profile with '<' at top-left):
    // W3C tapPoint on top-left Back chevron + iOS left-edge swipe pop.
    const topBackY = height >= 812 ? Math.round(height * 0.072) : Math.round(height * 0.062);
    await tapPoint(driver, Math.round(width * 0.06), topBackY).catch(() => {});
    await delay(650, signal);
    if (await isRootTabBarVisible(driver)) return true;

    await driver.performActions([{
      type: 'pointer',
      id: 'unwind_edge_back_swipe',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 4, y: Math.round(height * 0.45) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerMove', duration: 280, x: Math.round(width * 0.72), y: Math.round(height * 0.45) },
        { type: 'pointerUp', button: 0 },
      ],
    }]).catch(() => {});
    await driver.releaseActions().catch(() => {});
    await delay(650, signal);
    if (await isRootTabBarVisible(driver)) return true;
  }

  await restartInstagramApp(context, 'TabBar скрыт перед переключением аккаунта');
  return await isRootTabBarVisible(driver);
}

async function finalizeActiveProfile(
  context: ScenarioContext,
  cleanTarget: string,
  logMessage: string,
  skipSafeLanding: boolean | undefined,
): Promise<number> {
  context.log('info', logMessage);
  if (context.sessionStateStore) {
    context.sessionStateStore.setActiveProfileId?.(cleanTarget);
    const activeState = context.sessionStateStore.get?.(cleanTarget);
    if (activeState) context.onSessionState?.(activeState);
  }
  if (!skipSafeLanding) await performOrganicSafeLanding(context, cleanTarget);
  return 1;
}

export async function ensureActiveProfile(
  context: ScenarioContext,
  profileId: string,
  options: { skipSafeLanding?: boolean } = {},
): Promise<number> {
  const { driver, signal } = context;
  const switchStartedAt = Date.now();
  const cleanTarget = normalizeProfileHandle(profileId).toLowerCase();
  if (!cleanTarget) return 0;

  // 0. Anti-Shadowban Quarantine pre-check: rest restricted accounts to avoid bans
  if (context.sessionStateStore) {
    const activeState = context.sessionStateStore.get(cleanTarget);
    const quarantine = isAccountQuarantined(activeState);
    if (quarantine.inQuarantine) {
      context.log(
        'warn',
        `[Anti-Shadowban Shield] ⛔ Аккаунт @${cleanTarget} находится в карантине (осталось ~${quarantine.remainingHours ?? 24}ч): ${quarantine.reason}. Пропускаем действия для защиты аккаунта.`,
      );
      return 0;
    }
  }

  try {
    throwIfAborted(signal);
    await activateTargetApp(context);

    // Pre-dismiss any modals or security alerts that might cover profile tab
    const dismissRes = await dismissAccountSwitchInterstitials(driver, signal, (lvl, msg) => context.log(lvl, msg));
    if (dismissRes.checkpointDetected) {
      context.log('error', `[Account Switcher] 🚨 Обнаружен чекпоинт Instagram на экране для аккаунта @${cleanTarget}!`);
      if (context.sessionStateStore?.setQuarantine) {
        await context.sessionStateStore.setQuarantine(
          cleanTarget,
          true,
          'Instagram Checkpoint (капча / подтвердите, что вы человек)',
          24,
        );
      }
      if (process.env.LOCAL_IPHONE_EDITION !== '1') await dismissCheckpointScreenAndLogout(driver, signal, (lvl, msg) => context.log(lvl, msg));
      throw new Error(`AccountCheckpointError: Checkpoint challenge detected for @${cleanTarget}`);
    }

    // 0.5. If an account switcher drawer was left open from preflight/discovery, inspect or dismiss it first
    if (typeof driver?.getPageSource === 'function') {
      const preXml = await driver.getPageSource().catch(() => '');
      const preDrawerSelected = readSelectedAccountFromDrawer(preXml);
      if (preDrawerSelected === cleanTarget) {
        await dismissOpenAccountDrawerSafely(context);
        context.log('info', `[Account Switcher] Target profile is already selected in open drawer: @${cleanTarget}`);
        if (context.sessionStateStore) {
          context.sessionStateStore.setActiveProfileId?.(cleanTarget);
          const activeState = context.sessionStateStore.get?.(cleanTarget);
          if (activeState) context.onSessionState?.(activeState);
        }
        if (!options.skipSafeLanding) await performOrganicSafeLanding(context, cleanTarget);
        return 1;
      }
      if (/bottom_sheet_background|PopoverDismissRegion/iu.test(preXml)) {
        await dismissOpenAccountDrawerSafely(context);
      }
    }

    // 1. Navigate to Profile tab (unwind pushed/modal screens first if TabBar is hidden)
    await unwindToRootTabBar(context);
    await clickDisplayed(driver, instagramSelectors.tabs.profile, 3_000).catch(() => {});
    await humanSwitchPause(750, 1_100, 1_800, signal);

    // Ensure we landed on profile tab (if user-switch-title-button is not visible, retry profile tab click)
    let currentHeaderSelector = await firstDisplayedSelector(driver, [
      instagramSelectors.account.switcher,
      `-ios predicate string:type == "XCUIElementTypeButton" AND (name == "user-switch-title-button" OR name CONTAINS[c] "${cleanTarget}" OR label CONTAINS[c] "${cleanTarget}" OR label CONTAINS[c] "Профиль") AND visible == 1`,
    ]);
    if (!currentHeaderSelector) {
      await clickDisplayed(driver, instagramSelectors.tabs.profile, 3_000).catch(() => {});
      await humanSwitchPause(1_000, 1_500, 2_000, signal);
      currentHeaderSelector = await firstDisplayedSelector(driver, [
        instagramSelectors.account.switcher,
        `-ios predicate string:type == "XCUIElementTypeButton" AND (name == "user-switch-title-button" OR name CONTAINS[c] "${cleanTarget}" OR label CONTAINS[c] "${cleanTarget}" OR label CONTAINS[c] "Профиль") AND visible == 1`,
      ]);
    }

    if (currentHeaderSelector || process.env.LOCAL_IPHONE_EDITION === '1') {
      const headerLabel = currentHeaderSelector
        ? await (async () => {
          const headerElem = await driver.$(currentHeaderSelector);
          return (await headerElem.getAttribute('label')) ?? (await headerElem.getAttribute('name')) ?? '';
        })()
        : '';
      const activeHandle = extractHandleFromText(headerLabel);
      const headerMatches = activeHandle.toLowerCase() === cleanTarget || headerLabel.toLowerCase() === cleanTarget;
      let profileXml = process.env.LOCAL_IPHONE_EDITION === '1'
        ? await driver.getPageSource().catch(() => '')
        : '';
      let localIdentityMatches = process.env.LOCAL_IPHONE_EDITION === '1'
        && hasExactOwnProfileIdentity(profileXml, cleanTarget);
      // If own-profile is scrolled down (user-switch-title-button present, but Edit profile scrolled off),
      // tapping profile-tab once more scrolls the profile header back into view.
      if (process.env.LOCAL_IPHONE_EDITION === '1' && !localIdentityMatches && profileXml.includes('user-switch-title-button') && !profileXml.includes('profile-action-bar-button')) {
        await clickDisplayed(driver, instagramSelectors.tabs.profile, 2_000).catch(() => {});
        await delay(900, signal);
        profileXml = await driver.getPageSource().catch(() => '');
        localIdentityMatches = hasExactOwnProfileIdentity(profileXml, cleanTarget);
      }
      if (localIdentityMatches || (process.env.LOCAL_IPHONE_EDITION !== '1' && headerMatches)) {
        context.log('info', `[Account Switcher] Target profile is already active on device: @${cleanTarget}`);
        if (context.sessionStateStore) {
          context.sessionStateStore.setActiveProfileId?.(cleanTarget);
          const activeState = context.sessionStateStore.get?.(cleanTarget);
          if (activeState) context.onSessionState?.(activeState);
        }
        // Execute Organic Safe Landing to establish natural behavioral telemetry
        if (!options.skipSafeLanding) await performOrganicSafeLanding(context, cleanTarget);
        return 1;
      }
    }

    // 3. Summon Account Switcher bottom sheet
    context.log('info', `[Account Switcher] Switching active account to target: @${cleanTarget}`);
    let sheetOpened = await openAccountSwitcherSheet(context);
    if (!sheetOpened) {
      await ensureUnlockedAndInstagramForeground(context);
      context.log('warn', `[Account Switcher] Switcher sheet not detected; re-verifying profile screen and retrying...`);
      await clickDisplayed(driver, instagramSelectors.tabs.profile, 2_000).catch(() => {});
      await humanSwitchPause(1_000, 1_400, 2_000, signal);
      sheetOpened = await openAccountSwitcherSheet(context);
    }
    if (!sheetOpened) {
      await ensureUnlockedAndInstagramForeground(context);
      context.log('warn', '[Account Switcher] Переключатель аккаунтов не открылся после повторной попытки; перезапускаем Instagram...');
      await restartInstagramApp(context, 'переключатель аккаунтов не открылся');
      await ensureUnlockedAndInstagramForeground(context);
      await clickDisplayed(driver, instagramSelectors.tabs.profile, 3_000).catch(() => {});
      await humanSwitchPause(1_000, 1_400, 2_000, signal);
      if (process.env.LOCAL_IPHONE_EDITION === '1') {
        const restartedXml = await driver.getPageSource().catch(() => '');
        if (hasExactOwnProfileIdentity(restartedXml, cleanTarget)) {
          return await finalizeActiveProfile(
            context,
            cleanTarget,
            `[Account Switcher] Target profile is already active on device after restart: @${cleanTarget}`,
            options.skipSafeLanding,
          );
        }
      }
      sheetOpened = await openAccountSwitcherSheet(context);
    }
    if (!sheetOpened) {
      if (process.env.LOCAL_IPHONE_EDITION === '1') throw new Error('Не удалось подтвердить открытие переключателя аккаунтов.');
      context.log('warn', `[Account Switcher] Switcher sheet still not detected; attempting direct profile lookup for @${cleanTarget}`);
    }
    if (sheetOpened && typeof driver?.getPageSource === 'function') {
      const drawerXml = await driver.getPageSource().catch(() => '');
      if (readSelectedAccountFromDrawer(drawerXml) === cleanTarget) {
        await dismissOpenAccountDrawerSafely(context);
        context.log('info', `[Account Switcher] Exact selected account verified: @${cleanTarget}`);
        if (context.sessionStateStore) {
          context.sessionStateStore.setActiveProfileId?.(cleanTarget);
          const activeState = context.sessionStateStore.get?.(cleanTarget);
          if (activeState) context.onSessionState?.(activeState);
        }
        if (!options.skipSafeLanding) await performOrganicSafeLanding(context, cleanTarget);
        return 1;
      }
    }
    await humanSwitchPause(1_100, 1_550, 2_400, signal);

    // 4. Multi-Page Iterative Scroll & Exact Dynamic Match
    let targetElement: any = null;
    const { width, height } = await getSafeWindowSize(driver);

    // Iterative scroll loop (up to 4 pages of accounts in drawer)
    for (let scrollAttempt = 0; scrollAttempt < 4; scrollAttempt++) {
      throwIfAborted(signal);

      // Fast direct predicate lookup (tested and verified on iOS/iPadOS)
      const directTarget = await driver.$(`-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "${cleanTarget}" OR label CONTAINS[c] "${cleanTarget}") AND visible == 1`);
      if ((await directTarget.isExisting().catch(() => false)) && (await directTarget.isDisplayed().catch(() => false))) {
        const label = (await directTarget.getAttribute('label').catch(() => '')) || (await directTarget.getAttribute('name').catch(() => '')) || '';
        if (isExactAccountSwitchHeader(label, cleanTarget)) {
          context.log('info', `[Account Switcher] Found exact target account @${cleanTarget} via direct predicate.`);
          targetElement = directTarget;
          break;
        }
      }

      // Fast in-memory XML lookup of account row (single RPC)
      const drawerXml = await getCachedPageSource(driver, 500).catch(() => '');
      if (drawerXml && drawerXml.length > 50) {
        const nodes = parseXmlNodes(drawerXml);
        const matchNode = nodes.find(n =>
          n.visible &&
          n.centerY > 100 &&
          n.centerY < height - 30 &&
          !n.name.includes('feed-controls-menu-drag-handle') &&
          !n.name.includes('bottom_sheet_background') &&
          (isExactAccountSwitchHeader(n.label, cleanTarget) || isExactAccountSwitchHeader(n.name, cleanTarget))
        );
        if (matchNode) {
          if (['1', 'true'].includes((matchNode.value || '').toLowerCase())) {
            targetElement = { __alreadyActiveInDrawer: true } as any;
            break;
          }
          context.log('info', `[Account Switcher] Found exact dynamic row for @${cleanTarget} via FastXmlIndex at (${matchNode.centerX}, ${matchNode.centerY}). Tapping...`);
          await tapIndexedNode(driver, matchNode);
          targetElement = { __clickedDirectly: true } as any;
          break;
        }
      }

      // Inspect all drawer buttons and extract exact handle to prevent partial matches (e.g. wexbloodsoftware vs wexbloodsoftware1)
      const rows = await driver.$$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "Профиль" OR label CONTAINS[c] "Профиль" OR name CONTAINS[c] "Profile" OR label CONTAINS[c] "Profile" OR name == "user_row" OR label CONTAINS[c] "INSTAGRAM") AND visible == 1');
      for (const row of rows) {
        const rawLabel = (await row.getAttribute('label').catch(() => '')) ?? '';
        const rawName = (await row.getAttribute('name').catch(() => '')) ?? '';
        const handle = extractHandleFromText(rawLabel || rawName);
        if (handle.toLowerCase() === cleanTarget) {
          targetElement = row;
          break;
        }
      }
      if (targetElement) break;

      // Exact predicate checks for legacy/special formats
      const exactPredicates = [
        `-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (label BEGINSWITH "INSTAGRAM profile, ${cleanTarget}" OR name BEGINSWITH "INSTAGRAM profile, ${cleanTarget}" OR label BEGINSWITH "INSTAGRAM Profile, ${cleanTarget}" OR name BEGINSWITH "INSTAGRAM Profile, ${cleanTarget}")`,
        `-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (label BEGINSWITH "Профиль (INSTAGRAM), ${cleanTarget}," OR name BEGINSWITH "Профиль (INSTAGRAM), ${cleanTarget}," OR label == "Профиль (INSTAGRAM), ${cleanTarget}" OR name == "Профиль (INSTAGRAM), ${cleanTarget}")`,
        `-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (label BEGINSWITH "Profile (INSTAGRAM), ${cleanTarget}," OR name BEGINSWITH "Profile (INSTAGRAM), ${cleanTarget}," OR label == "Profile (INSTAGRAM), ${cleanTarget}" OR name == "Profile (INSTAGRAM), ${cleanTarget}")`,
        `-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name == "${cleanTarget}" OR label == "${cleanTarget}" OR name == "@${cleanTarget}" OR label == "@${cleanTarget}")`,
      ];
      for (const pred of exactPredicates) {
        const elem = await driver.$(pred);
        if ((await elem.isExisting().catch(() => false)) && (await elem.isDisplayed().catch(() => false))) {
          const label = (await elem.getAttribute('label').catch(() => '')) || (await elem.getAttribute('name').catch(() => '')) || '';
          if (!isExactAccountSwitchHeader(label, cleanTarget)) continue;
          targetElement = elem;
          break;
        }
      }
      if (targetElement) break;

      // Check if end of account sheet is reached ("Добавить аккаунт" / "Add account" / "Add Instagram Account")
      const addAccountElem = await driver.$('-ios predicate string:(name CONTAINS[c] "Добавить аккаунт" OR label CONTAINS[c] "Добавить аккаунт" OR name CONTAINS[c] "Add account" OR label CONTAINS[c] "Add account" OR name CONTAINS[c] "Add Instagram" OR label CONTAINS[c] "Add Instagram" OR name CONTAINS[c] "Meta Account" OR label CONTAINS[c] "Meta Account") AND visible == 1');
      const isAtBottom = await addAccountElem.isExisting().catch(() => false);

      if (scrollAttempt >= 3 || isAtBottom) {
        context.log('info', `[Account Switcher] Достигнут конец списка аккаунтов (scroll #${scrollAttempt + 1}).`);
        break;
      }

      context.log('info', `[Account Switcher] @${cleanTarget} не в верхней видимой части шторки — скролл списка вниз (шаг ${scrollAttempt + 1}/4)...`);
      await driver.performActions([
        {
          type: 'pointer',
          id: `sheet_scroll_${scrollAttempt}`,
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.65) },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerMove', duration: Math.round(280 + Math.random() * 110), x: Math.round(width * 0.50), y: Math.round(height * 0.35) },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ]).catch(() => {});
      await driver.releaseActions().catch(() => {});
      await humanSwitchPause(780, 1_050, 1_650, signal);
    }

    // 5. Click matched account element (unless already checked/active in drawer)
    if (targetElement) {
      const rawElemVal = !(targetElement as any).__alreadyActiveInDrawer
        && !(targetElement as any).__clickedDirectly
        && typeof (targetElement as any)?.getAttribute === 'function'
        ? String((await (targetElement as any).getAttribute('value').catch(() => '')) ?? '').trim().toLowerCase()
        : '';
      const alreadyChecked = Boolean((targetElement as any).__alreadyActiveInDrawer)
        || rawElemVal === '1'
        || rawElemVal === 'true';

      if (alreadyChecked) {
        context.log('info', `[Account Switcher] Target @${cleanTarget} is already checked in switcher; closing drawer without redundant tap.`);
        await dismissOpenAccountDrawerSafely(context);
        if (context.sessionStateStore) {
          context.sessionStateStore.setActiveProfileId?.(cleanTarget);
          const activeState = context.sessionStateStore.get?.(cleanTarget);
          if (activeState) context.onSessionState?.(activeState);
        }
        if (!options.skipSafeLanding) await performOrganicSafeLanding(context, cleanTarget);
        return 1;
      } else if ((targetElement as any).__clickedDirectly) {
        // Fast XML tap already performed directly on center coordinates
      } else {
        context.log('info', `[Account Switcher] Found exact dynamic row for @${cleanTarget}. Clicking...`);
        let clicked = false;
        try {
          await (targetElement as unknown as { click: () => Promise<void> }).click();
          clicked = true;
        } catch (clickErr) {
          context.log('warn', `[Account Switcher] Standard click on @${cleanTarget} failed (${clickErr}); trying coordinate tap...`);
        }
        if (!clicked) {
          const loc = typeof (targetElement as any)?.getLocation === 'function'
            ? await (targetElement as any).getLocation().catch(() => null)
            : null;
          const elSize = typeof (targetElement as any)?.getSize === 'function'
            ? await (targetElement as any).getSize().catch(() => null)
            : null;
          if (loc && elSize && elSize.width > 0 && elSize.height > 0 && typeof driver.performActions === 'function') {
            const tapX = Math.round(loc.x + elSize.width / 2);
            const tapY = Math.round(loc.y + elSize.height / 2);
            await driver.performActions([{
              type: 'pointer', id: 'tap_acc_row', parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: tapX, y: tapY },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: Math.round(80 + Math.random() * 60) },
                { type: 'pointerUp', button: 0 },
              ],
            }]);
            if (typeof driver.releaseActions === 'function') {
              await driver.releaseActions();
            }
            clicked = true;
          }
        }
      }
    } else {
      // Dismiss the open account switcher sheet before throwing so subsequent screens aren't blocked
      await driver.performActions([{
        type: 'pointer', id: 'dismiss_sheet_on_err', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.08) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]).catch(() => {});
      await driver.releaseActions().catch(() => {});
      throw new Error(`Profile @${cleanTarget} not found in Instagram account switcher sheet after multi-page scroll`);
    }

    // 6. Post-click Interstitial Dismissal & Restriction Check
    await humanSwitchPause(1_350, 1_850, 2_700, signal);
    await dismissAccountSwitchInterstitials(driver, signal, (lvl, msg) => context.log(lvl, msg));

    const postSwitchRestriction = await detectInAppRestrictions(driver, (lvl, msg) => context.log(lvl, msg));
    if (postSwitchRestriction.actionBlocked && context.sessionStateStore?.setQuarantine) {
      await context.sessionStateStore.setQuarantine(
        cleanTarget,
        true,
        postSwitchRestriction.reason || 'Action Block detected after account switch',
        24,
      );
      throw new Error(`Account @${cleanTarget} encountered Instagram Action Block: ${postSwitchRestriction.reason}`);
    }

    // 7. Post-click Profile Header Verification (poll up to 5 attempts, ~10s total)
    let switchVerified = false;
    const verifyAttempts = process.env.LOCAL_IPHONE_EDITION === '1' ? 2 : 5;
    for (let verifyAttempt = 0; verifyAttempt < verifyAttempts; verifyAttempt += 1) {
      if (verifyAttempt === 0) {
        await humanSwitchPause(650, 900, 1_250, signal);
      } else {
        await humanSwitchPause(1_200, 1_600, 2_200, signal);
      }
      await dismissAccountSwitchInterstitials(driver, signal, (lvl, msg) => context.log(lvl, msg));

      const postHeaderSelector = await firstDisplayedSelector(driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND name == "user-switch-title-button" AND visible == 1',
        instagramSelectors.account.switcher,
        `-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "${cleanTarget}" OR label CONTAINS[c] "${cleanTarget}") AND visible == 1`,
      ]);

      if (postHeaderSelector || process.env.LOCAL_IPHONE_EDITION === '1') {
        const postLabel = postHeaderSelector
          ? await (async () => {
            const postElem = await driver.$(postHeaderSelector);
            return (await postElem.getAttribute('label').catch(() => '')) ?? (await postElem.getAttribute('name').catch(() => '')) ?? '';
          })()
          : '';
        const activeHandle = extractHandleFromText(postLabel);

        const localIdentityMatches = process.env.LOCAL_IPHONE_EDITION === '1'
          && hasExactOwnProfileIdentity(await driver.getPageSource().catch(() => ''), cleanTarget);
        if (localIdentityMatches || (process.env.LOCAL_IPHONE_EDITION !== '1' && isExactAccountSwitchHeader(postLabel, cleanTarget))) {
          switchVerified = true;
          context.log('info', process.env.LOCAL_IPHONE_EDITION === '1'
            ? `[Account Switcher] Exact own-profile username verified: @${cleanTarget}`
            : `[Account Switcher] 100% VERIFIED: Device active profile confirmed as @${cleanTarget} (header: "${postLabel}")`);

          // Update SessionStateStore with verified active profile & notify UI
          if (context.sessionStateStore) {
            context.sessionStateStore.setActiveProfileId(cleanTarget);
            const activeState = context.sessionStateStore.get(cleanTarget);
            if (activeState) context.onSessionState?.(activeState);
          }
          break;
        } else if (postHeaderSelector) {
          context.log('info', `[Account Switcher] Switch verification waiting (Attempt ${verifyAttempt + 1}/${verifyAttempts}): Header is "${postLabel}" (@${activeHandle}), awaiting @${cleanTarget}...`);
        }
      }
    }

    // A switched profile can retain its previous scroll position, hiding the
    // username even though the account changed. Re-open the own profile and,
    // if necessary, inspect the selected account in the switcher drawer.
    if (!switchVerified && process.env.LOCAL_IPHONE_EDITION === '1') {
      const detected = await detectActiveInstagramProfile(context, cleanTarget);
      if (detected === cleanTarget) {
        switchVerified = true;
        context.log('info', `[Account Switcher] Exact active account verified after reopening profile: @${cleanTarget}`);
      }
    }
    if (!switchVerified) {
      throw new Error(`Could not verify the exact Instagram profile @${cleanTarget} after switching.`);
    }

    await saveVisualQaScreenshot(context, 'account_switched', `target_${cleanTarget}_${Date.now()}`);

    // 8. ANTI-SHADOWBAN SHIELD: Execute Organic Safe Landing on feed
    if (!options.skipSafeLanding) await performOrganicSafeLanding(context, cleanTarget);

    context.log('info', `[Account Switcher][Diag] ensureActiveProfile(@${cleanTarget}) completed in ${Date.now() - switchStartedAt}ms`);
    return 3;
  } catch (error) {
    throwIfAborted(signal);
    context.log('error', `[Account Switcher] ensureActiveProfile error for @${cleanTarget} after ${Date.now() - switchStartedAt}ms: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

export function findConfiguredProfileSelector(
  selectors: string[],
  profileId: string,
): string | null {
  const normalized = normalizeProfileHandle(profileId).toLocaleLowerCase();
  return selectors.find(selector => {
    const id = extractProfileFromSelector(selector);
    return id === normalized || selector.toLowerCase().includes(normalized);
  }) ?? null;
}

async function findNextAccount(context: ScenarioContext, previousUsername: string) {
  const candidates: Array<{
    selector: string;
    label: string;
    value: string | null;
  }> = [];

  for (const selector of context.config.profileSelectors) {
    throwIfAborted(context.signal);
    const element = await context.driver.$(selector);
    if (!(await element.isExisting()) || !(await element.isDisplayed())) continue;
    const label = (await element.getAttribute('label')) ?? (await element.getAttribute('name')) ?? '';
    const value = await element.getAttribute('value');
    candidates.push({ selector, label, value });
  }

  const cleanPrev = normalizeProfileHandle(previousUsername).toLowerCase();
  const selectedIndex = candidates.findIndex(candidate =>
    candidate.value === '1' || (cleanPrev && candidate.label.toLowerCase().includes(cleanPrev)),
  );
  for (let offset = 1; offset <= candidates.length; offset += 1) {
    const index = nextCyclicIndex(selectedIndex + offset - 1, candidates.length);
    const candidate = candidates[index];
    if (candidate && candidate.value !== '1' && (!cleanPrev || !candidate.label.toLowerCase().includes(cleanPrev))) {
      return context.driver.$(candidate.selector);
    }
  }
  return null;
}

function extractUsername(label: string): string | null {
  return extractProfileFromSelector(label);
}
