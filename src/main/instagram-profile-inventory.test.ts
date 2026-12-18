import { describe, expect, it, vi } from 'vitest';
import { collectAndSaveInstagramProfileInventory, collectInstagramProfileInventory, requireCompleteInstagramProfileInventory, type InstagramInventoryAdapter, type InstagramInventoryItem } from './instagram-profile-inventory.js';

const frames = [
  { atSeconds: 0.5, hash: '0123456789abcdef', informative: true },
  { atSeconds: 1.5, hash: 'fedcba9876543210', informative: true },
  { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', informative: true },
];

function pagedAdapter(grid: InstagramInventoryItem[], reels: InstagramInventoryItem[]): InstagramInventoryAdapter {
  return {
    readProfile: async () => ({ handle: 'Target', exactPostCount: grid.length }),
    readPage: async (surface, cursor) => {
      const items = surface === 'profile-video-grid' ? grid : reels;
      const index = cursor === null ? 0 : Number(cursor);
      return { items: items.slice(index, index + 1), terminalObserved: index + 1 >= items.length,
        nextCursor: index + 1 >= items.length ? null : String(index + 1) };
    },
    collectVideo: async postId => ({ postId, accountHandle: 'Target', durationSeconds: 3, frames }),
  };
}

describe('Instagram profile content coverage', () => {
  it('does not let warmup-plus-publish proceed when mandatory Instagram coverage is partial', () => {
    expect(() => requireCompleteInstagramProfileInventory({
      profileId: 'target', coverage: 'partial', reason: 'WDA disconnected',
      expectedVideoCount: null, observedGridCount: 0, observations: [],
    })).toThrow(/partial: WDA disconnected/);
    const complete = {
      profileId: 'target', coverage: 'complete' as const, reason: 'verified',
      expectedVideoCount: 0, observedGridCount: 0, observations: [],
    };
    expect(requireCompleteInstagramProfileInventory(complete)).toBe(complete);
  });

  it('enumerates beyond seven pages, deduplicates the two surfaces and keeps hidden Reels', async () => {
    const grid: InstagramInventoryItem[] = Array.from({ length: 9 }, (_, i) => ({ postId: `post${i}`, kind: i === 0 ? 'non-video' : 'video' }));
    const reels: InstagramInventoryItem[] = [...grid.slice(1), { postId: 'hidden', kind: 'video' }];
    const result = await collectInstagramProfileInventory(pagedAdapter(grid, reels), '@target', new AbortController().signal);
    expect(result.coverage).toBe('complete');
    expect(result.observedGridCount).toBe(9);
    expect(result.expectedVideoCount).toBe(9);
    expect(new Set(result.observations.map(x => x.platformPostId)).size).toBe(9);
    expect(result.observations.some(x => x.platformPostId === 'hidden')).toBe(true);
    expect(result.observations.find(x => x.platformPostId === 'post1')?.evidence)
      .toEqual({ accountVerified: true, durationSeconds: 3 });
  });

  it('derives its default page budget from the exact count for profiles above 200 posts', async () => {
    const grid: InstagramInventoryItem[] = Array.from({ length: 205 }, (_, index) => ({ postId: `post${index}`, kind: 'video' }));
    const result = await collectInstagramProfileInventory(pagedAdapter(grid, grid), 'target', new AbortController().signal);
    expect(result.coverage).toBe('complete');
    expect(result.observedGridCount).toBe(205);
    expect(result.expectedVideoCount).toBe(205);
  });

  it('allows an actually empty, twice-confirmed account', async () => {
    const adapter = pagedAdapter([], []);
    adapter.readProfile = async () => ({ handle: 'target', exactPostCount: 0, draftEntryVisible: true });
    const result = await collectInstagramProfileInventory(adapter, 'target', new AbortController().signal);
    expect(result.coverage).toBe('complete');
    expect(result.expectedVideoCount).toBe(0);
    expect(result.draftEntryVisible).toBe(true);
    expect(result.draftContentInspected).toBe(false);
  });

  it('reopens both profile surfaces for stability without requesting duplicate frame sampling', async () => {
    const adapter = pagedAdapter([{ postId: 'post1', kind: 'video' }], [{ postId: 'post1', kind: 'video' }]);
    const pageReads: Array<{ surface: string; captureEvidence: boolean | undefined }> = [];
    const readPage = adapter.readPage;
    adapter.readPage = async (surface, cursor, signal, captureEvidence) => {
      pageReads.push({ surface, captureEvidence });
      return readPage(surface, cursor, signal);
    };

    const result = await collectInstagramProfileInventory(adapter, 'target', new AbortController().signal);

    expect(result.coverage).toBe('complete');
    expect(pageReads).toEqual([
      { surface: 'profile-reels-tab', captureEvidence: true },
      { surface: 'profile-video-grid', captureEvidence: true },
      { surface: 'profile-video-grid', captureEvidence: false },
      { surface: 'profile-reels-tab', captureEvidence: false },
    ]);
  });

  it('persists a visible drafts entry separately from published inventory evidence', async () => {
    const adapter = pagedAdapter([], []);
    adapter.readProfile = async () => ({ handle: 'target', exactPostCount: 0, draftEntryVisible: true });
    const saveInstagramProfileInventory = vi.fn(async () => {});
    const inventory = await collectAndSaveInstagramProfileInventory({
      saveInstagramProfileInventory,
      setAccountInventoryCoverage: vi.fn(async () => {}),
    }, adapter, { profileId: 'target', deviceId: 'ipad', signal: new AbortController().signal });
    expect(inventory.coverage).toBe('complete');
    expect(inventory.expectedVideoCount).toBe(0);
    expect(saveInstagramProfileInventory).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({ draftEntryVisible: true, draftContentInspected: false }),
    }));
  });

  it('returns partial on a page budget, a repeated cursor, or a mismatched account', async () => {
    const items: InstagramInventoryItem[] = Array.from({ length: 10 }, (_, i) => ({ postId: `post${i}`, kind: 'video' }));
    const signal = new AbortController().signal;
    expect((await collectInstagramProfileInventory(pagedAdapter(items, []), 'target', signal, 4)).coverage).toBe('partial');
    const repeated = pagedAdapter(items, []);
    repeated.readPage = async () => ({ items: [items[0]!], terminalObserved: false, nextCursor: 'same' });
    expect((await collectInstagramProfileInventory(repeated, 'target', signal)).coverage).toBe('partial');
    expect((await collectInstagramProfileInventory(pagedAdapter([], []), 'wrong', signal)).coverage).toBe('partial');
  });

  it('keeps independently verified post evidence when a later page is unavailable', async () => {
    const adapter = pagedAdapter([
      { postId: 'observed', kind: 'video' }, { postId: 'unreachable', kind: 'video' },
    ], []);
    const readPage = adapter.readPage;
    adapter.readPage = (surface, cursor, signal) => {
      if (surface === 'profile-video-grid' && cursor !== null) throw new Error('Page transport disconnected');
      return readPage(surface, cursor, signal);
    };
    const result = await collectInstagramProfileInventory(adapter, 'target', new AbortController().signal);
    expect(result.coverage).toBe('partial');
    expect(result.expectedVideoCount).toBeNull();
    expect(result.observedGridCount).toBe(1);
    expect(result.observations.map(observation => observation.platformPostId)).toEqual(['observed']);
  });

  it('does not complete when content, classification, or a stable second pass is missing', async () => {
    const item: InstagramInventoryItem = { postId: 'post1', kind: 'video' };
    const signal = new AbortController().signal;
    const unreadable = pagedAdapter([item], [item]);
    unreadable.collectVideo = async postId => ({ postId, accountHandle: 'target', frames: frames.map(frame => ({ ...frame, hash: '0000000000000000' })) });
    expect((await collectInstagramProfileInventory(unreadable, 'target', signal)).coverage).toBe('partial');
    const unknown = pagedAdapter([{ postId: 'post1', kind: 'unknown' }], []);
    expect((await collectInstagramProfileInventory(unknown, 'target', signal)).coverage).toBe('partial');
    const wrongPost = pagedAdapter([item], [item]);
    wrongPost.collectVideo = async () => ({ postId: 'neighbour', accountHandle: 'target', frames });
    expect((await collectInstagramProfileInventory(wrongPost, 'target', signal)).coverage).toBe('partial');
    const edited = pagedAdapter([item], [item]);
    let captures = 0;
    edited.collectVideo = async postId => ({ postId, accountHandle: 'target',
      frames: ++captures === 1 ? frames : frames.map(frame => ({ ...frame, hash: '0000000000000000' })) });
    expect((await collectInstagramProfileInventory(edited, 'target', signal)).coverage).toBe('partial');
    const resampled = pagedAdapter([item], [item]);
    let resampledCaptures = 0;
    const resampledFrames = [
      { atSeconds: 0.7, hash: 'ffffffffffffffff', informative: true },
      { atSeconds: 1.7, hash: 'eeeeeeeeeeeeeeee', informative: true },
      { atSeconds: 2.7, hash: 'cccccccccccccccc', informative: true },
    ];
    resampled.collectVideo = async postId => ({ postId, accountHandle: 'target', frames: ++resampledCaptures === 1 ? frames : resampledFrames });
    const resampledResult = await collectInstagramProfileInventory(resampled, 'target', signal);
    expect(resampledResult.coverage).toBe('complete');
    expect(resampledResult.observations[0]?.frameFingerprints).toEqual(resampledFrames);
    const changed = pagedAdapter([item], [item]);
    const original = changed.readPage;
    let gridPasses = 0;
    changed.readPage = async (surface, cursor, abort) => {
      if (surface === 'profile-video-grid' && ++gridPasses > 1) return { items: [], terminalObserved: true, nextCursor: null };
      return original(surface, cursor, abort);
    };
    expect((await collectInstagramProfileInventory(changed, 'target', signal)).coverage).toBe('partial');
  });

  it('does not claim complete after cancellation or collector failure', async () => {
    const controller = new AbortController();
    const adapter = pagedAdapter([{ postId: 'post1', kind: 'video' }], []);
    adapter.collectVideo = async postId => { controller.abort(); return { postId, accountHandle: 'target', frames }; };
    expect((await collectInstagramProfileInventory(adapter, 'target', controller.signal)).coverage).toBe('partial');
    const broken = pagedAdapter([], []);
    broken.readPage = async () => { throw new Error('Device disconnected'); };
    expect((await collectInstagramProfileInventory(broken, 'target', new AbortController().signal)).reason).toContain('disconnected');
  });
});
