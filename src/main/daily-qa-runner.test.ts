import { describe, expect, it } from 'vitest';
import {
  auditSelectedProfilesBeforeWarmup,
  canRetryPublicationOutcome,
  hasExactVisibleInstagramProfileHeader,
  isNonQuarantineSwitchUiError,
  reconcileUnresolvedPublicationAttempt,
  refreshInstagramHistoryBeforePublication,
  shouldAbortDueToSwitchUiErrors,
  shouldDeferPublicationForAdaptiveReadiness,
  shouldRunPostWarmupPublication,
  shouldRotateVpnForRun,
} from './daily-qa-runner.js';

describe('publication outcome retry policy', () => {
  it('keeps adaptive readiness deferral in server mode and bypasses it for the local due event', () => {
    expect(shouldDeferPublicationForAdaptiveReadiness(false)).toBe(true);
    expect(shouldDeferPublicationForAdaptiveReadiness(true)).toBe(false);
  });
  it('forces a local warmup-publish attempt at the end of each account visit', () => {
    expect(shouldRunPostWarmupPublication({ localScheduleEnabled: true, publicationDue: false,
      warmupSecondsAccumulated: 120, warmupTargetSeconds: 1_500 })).toBe(true);
    expect(shouldRunPostWarmupPublication({ localScheduleEnabled: true, publicationDue: false,
      warmupSecondsAccumulated: 120, warmupTargetSeconds: 1_500, visitTargetReached: false })).toBe(false);
    expect(shouldRunPostWarmupPublication({ localScheduleEnabled: true, publicationDue: true,
      warmupSecondsAccumulated: 900, warmupTargetSeconds: 1_500, visitTargetReached: false })).toBe(true);
    expect(shouldRunPostWarmupPublication({ localScheduleEnabled: false, publicationDue: false,
      warmupSecondsAccumulated: 120, warmupTargetSeconds: 1_500 })).toBe(false);
    expect(shouldRunPostWarmupPublication({ localScheduleEnabled: false, publicationDue: true,
      warmupSecondsAccumulated: 120, warmupTargetSeconds: 1_500 })).toBe(true);
  });
  it('does not retry blocked, unknown, verified, or unresolved publication outcomes', () => {
    expect(canRetryPublicationOutcome('blocked')).toBe(false);
    expect(canRetryPublicationOutcome('submitted_unknown')).toBe(false);
    expect(canRetryPublicationOutcome('published_verified')).toBe(false);
    expect(canRetryPublicationOutcome('failed_before_submit', true)).toBe(false);
  });

  it('allows a retry only for a known failure before submission', () => {
    expect(canRetryPublicationOutcome('failed_before_submit')).toBe(true);
    expect(canRetryPublicationOutcome('failed_before_submit', false,
      'The local publication candidate is not proven at the visible start of the picker')).toBe(false);
    expect(canRetryPublicationOutcome('failed_before_submit', false, 'selected-scope-membership-unconfirmed')).toBe(false);
    expect(canRetryPublicationOutcome('failed_before_submit', false, 'import-outcome-unresolved-asset')).toBe(false);
  });
});

describe('Instagram profile identity gate', () => {
  it('requires the exact visible configured username in the profile header', () => {
    const xml = '<XCUIElementTypeButton name="user-switch-title-button" label="@GloomyCod13166" visible="true"/>';
    expect(hasExactVisibleInstagramProfileHeader(xml, 'gloomycod13166')).toBe(true);
    expect(hasExactVisibleInstagramProfileHeader(xml, 'another-account')).toBe(false);
    expect(hasExactVisibleInstagramProfileHeader(xml.replace('visible="true"', 'visible="false"'), 'gloomycod13166')).toBe(false);
  });
});

describe('validation session side effects', () => {
  it('does not rotate the device VPN during bounded UI validation', () => {
    expect(shouldRotateVpnForRun(15)).toBe(false);
  });

  it('retains VPN rotation for regular warmup and publish runs', () => {
    expect(shouldRotateVpnForRun(0)).toBe(true);
    expect(shouldRotateVpnForRun(undefined)).toBe(true);
  });
});

describe('startup Instagram history preflight', () => {
  it('refreshes the exact target account immediately before publication and blocks incomplete refresh', async () => {
    const audit = async (key: string, profile: string) => {
      expect(key).toBe('target');
      expect(profile).toBe('target');
    };
    await expect(refreshInstagramHistoryBeforePublication('target', audit)).resolves.toEqual({ allowed: true });
    await expect(refreshInstagramHistoryBeforePublication('target', async () => {
      throw new Error('Instagram inventory is partial');
    })).resolves.toEqual({ allowed: false, reason: 'Instagram inventory is partial' });
  });

  it('reconciles a possible Share from fresh account observations and stops after positive proof', async () => {
    const calls: string[] = [];
    const vault = {
      getUnresolvedPublicationAttempt: async () => ({
        attemptId: 'attempt-1', reservationOwnerToken: 'owner-1', state: 'submitted_unknown',
      }),
      reconcileUnknownAttemptFromObservation: async ({ observationId }: { observationId: string }) => {
        calls.push(observationId);
        return { confirmed: observationId === 'new-post', reason: 'content proof' };
      },
    };
    const result = await reconcileUnresolvedPublicationAttempt({
      vault: vault as never, profileId: 'Target', observations: [
        { observationId: 'old-post', surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: [] },
        { observationId: 'new-post', surface: 'profile-video-grid', fingerprintStatus: 'collected', frameFingerprints: [] },
        { observationId: 'later-post', surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: [] },
      ],
    });
    expect(result).toEqual({ attempted: true, confirmed: true, attemptId: 'attempt-1' });
    expect(calls).toEqual(['old-post', 'new-post']);
  });

  it('keeps an uncertain attempt unresolved when no fresh post proves publication', async () => {
    const reconcile = async () => ({ confirmed: false, reason: 'not proven' });
    const vault = {
      getUnresolvedPublicationAttempt: async () => ({
        attemptId: 'attempt-2', reservationOwnerToken: 'owner-2', state: 'submitting',
      }),
      reconcileUnknownAttemptFromObservation: reconcile,
    };
    const result = await reconcileUnresolvedPublicationAttempt({
      vault: vault as never, profileId: 'target', observations: [
        { observationId: 'existing-post', surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: [] },
      ],
    });
    expect(result).toEqual({ attempted: true, confirmed: false, attemptId: 'attempt-2' });
  });

  it('does not attempt reconciliation for a pre-submit reservation', async () => {
    const reconcile = async () => { throw new Error('must not be called'); };
    const vault = {
      getUnresolvedPublicationAttempt: async () => ({
        attemptId: 'attempt-3', reservationOwnerToken: 'owner-3', state: 'ready',
      }),
      reconcileUnknownAttemptFromObservation: reconcile,
    };
    const result = await reconcileUnresolvedPublicationAttempt({
      vault: vault as never, profileId: 'target', observations: [],
    });
    expect(result).toEqual({ attempted: false, confirmed: false });
  });

  it('confirms and fully audits every selected non-quarantined profile before warmup', async () => {
    const events: string[] = [];
    let activeProfile = 'initial';
    const result = await auditSelectedProfilesBeforeWarmup(['@alpha', 'quarantined', 'beta'], {
        resolveActiveProfile: async () => activeProfile,
        isQuarantined: profileId => profileId === 'quarantined',
        switchToProfile: async profileId => {
          events.push(`switch:${profileId}`);
          activeProfile = profileId;
        },
        readActiveProfile: async () => {
          events.push(`confirm:${activeProfile}`);
          return activeProfile;
        },
        auditProfile: async (profileKey, profileId) => {
          events.push(`audit:${profileKey}:${profileId}`);
        },
        onQuarantined: profileId => events.push(`quarantine:${profileId}`),
      });
    events.push('warmup');

    expect(events).toEqual([
      'switch:alpha', 'confirm:alpha', 'audit:alpha:alpha',
      'quarantine:quarantined',
      'switch:beta', 'confirm:beta', 'audit:beta:beta',
      'warmup',
    ]);
    expect(result.auditedProfileIds).toEqual(new Set(['alpha', 'beta']));
    expect(result.failedProfiles.size).toBe(0);
  });

  it('isolates an unconfirmed account and continues preflight for the other selected accounts', async () => {
    const events: string[] = [];
    let activeProfile = 'wrong-account';

    const result = await auditSelectedProfilesBeforeWarmup(['target', 'second'], {
        resolveActiveProfile: async () => null,
        isQuarantined: () => false,
        switchToProfile: async profileId => {
          events.push(`switch:${profileId}`);
          if (profileId === 'target') throw new Error('switch unavailable');
          activeProfile = profileId;
        },
        readActiveProfile: async () => activeProfile,
        auditProfile: async (_key, profileId) => { events.push(`audit:${profileId}`); },
      });

    expect(events).toEqual(['switch:target', 'switch:second', 'audit:second']);
    expect(result.auditedProfileIds).toEqual(new Set(['second']));
    expect(result.failedProfiles.get('target')).toMatchObject({ reason: expect.stringContaining('switch unavailable'), identityConfirmed: false });
  });

  it('keeps warmup available while blocking only the profile with incomplete history', async () => {
    const events: string[] = [];

    const result = await auditSelectedProfilesBeforeWarmup(['target', 'healthy'], {
        resolveActiveProfile: async () => null,
        isQuarantined: () => false,
        switchToProfile: async profileId => { events.push(`switch:${profileId}`); },
        readActiveProfile: async () => events.at(-1)?.slice('switch:'.length) ?? '',
        auditProfile: async (_key, profileId) => {
          events.push(`audit:${profileId}`);
          if (profileId === 'target') throw new Error('partial profile inventory');
        },
      });
    events.push('warmup');

    expect(events).toEqual(['switch:target', 'audit:target', 'switch:healthy', 'audit:healthy', 'warmup']);
    expect(result.auditedProfileIds).toEqual(new Set(['healthy']));
    expect(result.failedProfiles.get('target')).toMatchObject({ reason: 'partial profile inventory', identityConfirmed: true });
  });
});

describe('switch UI failure abort policy', () => {
  it('distinguishes switcher UI errors from checkpoints or quarantine rejections', () => {
    expect(isNonQuarantineSwitchUiError('Не удалось подтвердить открытие переключателя аккаунтов.')).toBe(true);
    expect(isNonQuarantineSwitchUiError('AccountCheckpointError: Checkpoint challenge detected for @leah742621')).toBe(false);
    expect(isNonQuarantineSwitchUiError('Action Block detected during switch')).toBe(false);
    expect(isNonQuarantineSwitchUiError('Target account @wexblood67 not found in drawer')).toBe(false);
  });

  it('aborts loudly without sleeping the phone when switcher UI errors leave accounts incomplete', () => {
    expect(shouldAbortDueToSwitchUiErrors({
      switchUiFailedProfileIds: new Set(['leah742621', 'wexblood67']),
      incompleteProfileIds: ['leah742621', 'rosyfairy8'],
    })).toBe(true);

    expect(shouldAbortDueToSwitchUiErrors({
      switchUiFailedProfileIds: new Set(['leah742621']),
      incompleteProfileIds: ['rosyfairy8'],
    })).toBe(false);
  });
});
