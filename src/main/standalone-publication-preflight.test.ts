import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ photos: vi.fn(), picker: vi.fn(), history: vi.fn(), detect: vi.fn(), switchAccount: vi.fn() }));
vi.mock('./daily-qa-runner.js', () => ({ runPhotosInventoryPreflight: mocks.photos, runPickerInventoryPreflight: mocks.picker }));
vi.mock('./direct-instagram-preflight.js', () => ({ prepareDirectInstagramHistory: mocks.history }));
vi.mock('./scenarios/account-switcher.js', () => ({ detectActiveInstagramProfile: mocks.detect, ensureActiveProfile: mocks.switchAccount }));
vi.mock('./target-app-activator.js', () => ({ ensureTargetApp: vi.fn() }));
import { prepareStandalonePublication } from './standalone-publication-preflight.js';

describe('standalone publication preflight', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.detect.mockResolvedValue('profile');
    mocks.photos.mockImplementation(async context => { context.photosInventory = { coverage: 'complete', authorization: 'authorized',
      cancelled: false, enumerationEvidence: 'stable-revisions-v1', libraryStable: true, fingerprintsComplete: true,
      expectedCount: 0, observedCount: 0, assets: [], scope: { kind: 'full-library' } }; });
    mocks.picker.mockImplementation(async context => { context.pickerInventory = { coverage: 'complete', reason: 'empty', tiles: [], scope: { kind: 'full-library' } };
      context.pickerInventoryEvidence = { inventoryRunId: 'picker', generationSha256: 'hash' }; });
  });
  afterEach(() => vi.unstubAllEnvs());
  const context = (activeProfileId = 'profile') => ({ runId: 'run', driver: { capabilities: { udid: 'device' } }, videoVault: {},
    config: { activeProfileId, deviceUdid: 'device', deviceModel: 'ipad-5th-gen',
      useExistingPhotoLibraryMedia: true, photosInventoryScope: { kind: 'full-library' } } } as never);
  it('runs device, picker and exact account history checks in order', async () => {
    await prepareStandalonePublication(context());
    expect(mocks.photos.mock.invocationCallOrder[0]).toBeLessThan(mocks.picker.mock.invocationCallOrder[0]!);
    expect(mocks.picker.mock.invocationCallOrder[0]).toBeLessThan(mocks.history.mock.invocationCallOrder[0]!);
    expect(mocks.history.mock.calls[0]![1]).toBe('profile');
  });
  it('blocks an incomplete picker before account history and Share', async () => {
    mocks.picker.mockImplementation(async value => { value.pickerInventory = { coverage: 'partial', reason: 'incomplete', tiles: [] }; });
    await expect(prepareStandalonePublication(context())).rejects.toThrow(/picker is incomplete/);
    expect(mocks.history).not.toHaveBeenCalled();
  });
  it('stops before opening picker if the actual account differs', async () => {
    mocks.detect.mockResolvedValue('other');
    await expect(prepareStandalonePublication(context())).rejects.toThrow(/expected @profile, observed @other/);
    expect(mocks.picker).not.toHaveBeenCalled();
  });
  it('switches from a different authorized local account and verifies the exact target', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    mocks.detect.mockResolvedValueOnce('wexbloood322').mockResolvedValueOnce('wexblood3');
    const input = context('wexblood3');
    await prepareStandalonePublication(input);
    expect(mocks.switchAccount).toHaveBeenCalledWith(input, 'wexblood3', { skipSafeLanding: true });
    expect(mocks.detect.mock.invocationCallOrder[1]).toBeLessThan(mocks.picker.mock.invocationCallOrder[0]!);
  });
  it('rejects unauthorized local targets before opening any app', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    await expect(prepareStandalonePublication(context('unauthorized'))).rejects.toThrow(/not allowed/);
    expect(mocks.photos).not.toHaveBeenCalled();
    expect(mocks.detect).not.toHaveBeenCalled();
  });
  it.each(['wexbloood322', 'unauthorized'])('blocks the local picker while still on @%s', async activeProfile => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    mocks.detect.mockResolvedValue(activeProfile);
    await expect(prepareStandalonePublication(context('wexblood3'))).rejects.toThrow(/expected @wexblood3/);
    expect(mocks.switchAccount).toHaveBeenCalledTimes(activeProfile === 'unauthorized' ? 0 : 1);
    expect(mocks.picker).not.toHaveBeenCalled();
  });
});
