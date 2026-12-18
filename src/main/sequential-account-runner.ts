import { randomInteger } from './random.js';
import { nextCyclicIndex } from './account-schedule.js';
import { detectActiveInstagramProfile, ensureActiveProfile, runAccountSwitcherScenario } from './scenarios/account-switcher.js';
import { selectorsToProfiles } from '../shared/profile-utils.js';
import type { ScenarioContext } from './scenarios/context.js';
import { delay, throwIfAborted } from './scenarios/context.js';
import { runInstagramFeedScenario } from './scenarios/instagram-feed.js';
import { runMediaPublishScenario } from './scenarios/media-publish.js';
import { prepareStandalonePublication } from './standalone-publication-preflight.js';
import { isRecoverableAutomationError } from './network-recovery.js';
import { reviveWda } from './wda-guard.js';
import { getAccountCooldownManager } from './account-cooldown-manager.js';

export function shouldRunSequentialMatrix(config: Pick<ScenarioContext['config'], 'operationMode' | 'sequentialAccountMode' | 'profileSelectors'>): boolean {
  return config.operationMode === 'warmup-publish' || (config.sequentialAccountMode && config.profileSelectors.length > 1);
}

export async function runSequentialAccountMatrix(context: ScenarioContext): Promise<number> {
  const selectors = context.config.operationMode === 'warmup-publish' && context.config.profileMode === 'single'
    ? [context.config.activeProfileId] : context.config.profileSelectors;
  const accountCount = Math.max(1, selectors.length);
  let steps = 0;
  const publishProfiles = context.config.operationMode === 'warmup-publish'
    ? (selectors.length ? selectorsToProfiles(selectors)
      : selectorsToProfiles([context.config.activeProfileId])) : [];
  const selectVerifiedProfile = async (profile: string) => {
    if (!await ensureActiveProfile(context, profile, { skipSafeLanding: true })) throw new Error(`Cannot select @${profile} for inventory.`);
    const actual = (await detectActiveInstagramProfile(context, profile))?.replace(/^@+/u, '').trim().toLowerCase();
    if (actual !== profile.toLowerCase()) throw new Error(`Expected @${profile}, observed @${actual || 'unknown'}.`);
  };
  if (context.config.operationMode === 'warmup-publish') {
    if (publishProfiles.length !== accountCount) throw new Error('Cannot identify every selected Instagram account for startup inventory.');
    // Audit all selected profiles before the first feed session starts.
    for (const profile of publishProfiles) {
      throwIfAborted(context.signal);
      await selectVerifiedProfile(profile);
      await prepareStandalonePublication({ ...context, profileId: profile, targetProfileId: profile,
        config: { ...context.config, activeProfileId: profile } });
    }
    await context.preWarmupBarrier?.();
  }

  for (let accountIndex = 0; accountIndex < accountCount; accountIndex += 1) {
    throwIfAborted(context.signal);
    const selectedProfile = publishProfiles[accountIndex];
    if (selectedProfile) await selectVerifiedProfile(selectedProfile);
    const durationMs = calculateSessionDurationMs(
      context.config.sessionTimeoutMinutes,
      context.config.sessionJitterSeconds,
      context.random,
    );
    const deadline = Date.now() + durationMs;
    context.log(
      'info',
      `QA account session ${accountIndex + 1}/${accountCount}: ${Math.round(durationMs / 1_000)} sec`,
    );

    let consecutiveFailures = 0;
    let publicationAttempted = false;
    do {
      try {
        steps += await runInstagramFeedScenario({
          ...context,
          ...(selectedProfile ? { profileId: selectedProfile, targetProfileId: selectedProfile } : {}),
          sessionDeadlineMs: deadline,
          config: {
            ...context.config,
            ...(selectedProfile ? { activeProfileId: selectedProfile } : {}),
            maxAllowlistClicks: 0,
          },
        });

        if (context.config.operationMode === 'warmup-publish' && !publicationAttempted) {
          publicationAttempted = true;
          const targetProfile = selectedProfile ?? context.config.activeProfileId;
          const cooldownCheck = getAccountCooldownManager().checkCooldown(targetProfile);
          if (cooldownCheck.onCooldown) {
            context.log('warn', `[Sequential Matrix] ⏳ Публикация для @${targetProfile} пропущена: ${cooldownCheck.message}`);
          } else {
            context.log('info', `Sequential matrix: triggering media publish scenario for account #${accountIndex + 1} (@${targetProfile})`);
            try {
              const publicationContext: ScenarioContext = {
                ...context,
                profileId: targetProfile,
                targetProfileId: targetProfile,
                config: {
                  ...context.config,
                  activeProfileId: targetProfile,
                },
              };
              await prepareStandalonePublication(publicationContext);
              const outcome = await runMediaPublishScenario(publicationContext);
              steps += outcome.steps;
              if (outcome.status !== 'published_verified') {
                context.log(
                  outcome.status === 'submitted_unknown' ? 'error' : 'warn',
                  `Media publication for @${targetProfile} ended with ${outcome.status}; this account will not receive an automatic Share retry.${outcome.reason ? ` ${outcome.reason}` : ''}`,
                );
              }
            } catch (pubErr) {
              context.log('warn', `Media publish failed during sequential matrix: ${pubErr instanceof Error ? pubErr.message : String(pubErr)}`);
            }
          }
        }
        consecutiveFailures = 0;
      } catch (error) {
        throwIfAborted(context.signal);
        consecutiveFailures += 1;
        context.log(
          'warn',
          `Account session cycle failed (${consecutiveFailures}/3): ${error instanceof Error ? error.message : String(error)}`,
        );
        if (isRecoverableAutomationError(error)) {
          context.log('info', '[Sequential Matrix] Обнаружен сетевой/WDA сбой: запуск авто-восстановления WDA...');
          const isIpad = context.config?.deviceModel === 'ipad-5th-gen';
          const revived = await reviveWda((level, msg) => context.log(level, msg), {
            targetDevice: isIpad ? 'ipad' : 'iphone',
            targetUrl: isIpad ? (context.config?.ipadWdaUrl || 'http://127.0.0.1:8101') : undefined,
            passcode: context.config?.devicePasscode,
            allowSupremeResurrect: !isIpad,
            allowDeviceReboot: !isIpad,
          }).catch(() => false);
          if (!revived) {
            throw error;
          }
          try {
            const driverAny = context.driver as unknown as {
              getWindowRect?: () => Promise<unknown>;
              getWindowSize?: () => Promise<unknown>;
            };
            if (typeof driverAny.getWindowRect === 'function') {
              await driverAny.getWindowRect();
            } else if (typeof driverAny.getWindowSize === 'function') {
              await driverAny.getWindowSize();
            }
          } catch {
            context.log('error', '[Sequential Matrix] Сессия драйвера мертва после ревива WDA — передаём управление engine для пересоздания драйвера.');
            throw error;
          }
        }
        if (consecutiveFailures >= 3) {
          if (isRecoverableAutomationError(error)) {
            throw error;
          }
          context.log('warn', 'Session error budget exhausted; proceeding to account switch');
          break;
        }
        await delay(2_000, context.signal);
      }
    } while (Date.now() < deadline);

    if (accountIndex < accountCount - 1) {
      if (context.config.operationMode !== 'warmup-publish') steps += await runAccountSwitcherScenario(context);
    }
  }

  context.log('info', `Sequential QA matrix completed for ${accountCount} account(s)`);
  return steps;
}

export function calculateSessionDurationMs(
  timeoutMinutes: number,
  jitterSeconds: number,
  random: () => number,
): number {
  const baseMs = timeoutMinutes * 60_000;
  const jitterMs = randomInteger(-jitterSeconds * 1_000, jitterSeconds * 1_000, random);
  return Math.max(1_000, baseMs + jitterMs);
}

export { nextCyclicIndex };
