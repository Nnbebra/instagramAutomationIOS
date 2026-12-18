import { describe, expect, it } from 'vitest';
import { createMediaSeederCacheLease, createMediaSeederExportLease, createMediaSeederImportLease, createMediaSeederImportRequestId, createMediaSeederInventoryUploadLease, resolveLocalAddressForPeer } from './mediaseeder-inventory-upload.js';
import { createHash } from 'node:crypto';

describe('MediaSeeder local inventory transfer', () => {
  it('derives a repeatable valid request ID from the source SHA-256', () => {
    const sha = 'a'.repeat(64);
    const first = createMediaSeederImportRequestId(sha);
    expect(first).toBe(createMediaSeederImportRequestId(sha));
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    expect(() => createMediaSeederImportRequestId('not-a-sha')).toThrow(/SHA-256/u);
  });
  it('chooses only a private interface on the device subnet', () => {
    const interfaces = {
      wlan0: [{ family: 'IPv4', internal: false, address: '192.168.1.41' }],
      eth0: [{ family: 'IPv4', internal: false, address: '10.2.0.4' }],
      lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    } as never;
    expect(resolveLocalAddressForPeer('192.168.1.39', interfaces)).toBe('192.168.1.41');
    expect(() => resolveLocalAddressForPeer('192.168.2.39', interfaces)).toThrow(/No private server interface/);
    expect(() => resolveLocalAddressForPeer('host.local', interfaces)).toThrow(/numeric/);
    expect(resolveLocalAddressForPeer('127.0.0.1', {})).toBe('127.0.0.1');
  });

  it('serves one checksum-bound video and accepts only its exact Photos import result', async () => {
    const peer = '127.0.0.1';
    const video = Buffer.from('single exact MediaSeeder import fixture');
    const request = {
      requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', fileName: 'e2e-fixture.mov',
      sha256: createHash('sha256').update(video).digest('hex'),
    };
    const lease = await createMediaSeederImportLease(peer, request, video, true);
    try {
      const auth = { authorization: `Bearer ${lease.token}` };
      const denied = await fetch(`${lease.url}/request`, { headers: { authorization: `Bearer ${'0'.repeat(64)}` } });
      expect(denied.status).toBe(401);
      const requestResponse = await fetch(`${lease.url}/request`, { headers: auth });
      expect(await requestResponse.json()).toEqual(request);
      const videoResponse = await fetch(`${lease.url}/video`, { headers: auth });
      expect(Buffer.from(await videoResponse.arrayBuffer())).toEqual(video);
      const badResult = await fetch(`${lease.url}/result`, {
        method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'success', ...request, localIdentifier: '' }),
      });
      expect(badResult.status).toBe(409);
      const validResult = { status: 'success', ...request, localIdentifier: 'photos/local/1' };
      const resultResponse = await fetch(`${lease.url}/result`, {
        method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(validResult),
      });
      expect(resultResponse.status).toBe(200);
      await expect(lease.result).resolves.toEqual(validResult);
      expect((await fetch(`${lease.url}/video`, { headers: auth })).status).toBe(404);
    } finally {
      await lease.close();
    }
  }, 10_000);

  it('rejects a source whose bytes do not match the declared import identity', async () => {
    await expect(createMediaSeederImportLease('127.0.0.1', {
      requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', fileName: 'fixture.mov', sha256: 'a'.repeat(64),
    }, Buffer.from('wrong bytes'))).rejects.toThrow(/do not match the requested SHA-256/u);
  });

  it('rejects unauthorized upload and accepts one bounded manifest once', async () => {
    const peer = '127.0.0.1';
    const lease = await createMediaSeederInventoryUploadLease(peer);
    try {
      const manifest = { inventoryRunId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', version: 2 };
      const denied = await fetch(lease.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${'0'.repeat(64)}` }, body: JSON.stringify(manifest) });
      expect(denied.status).toBe(401);
      const accepted = await fetch(lease.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${lease.token}` }, body: JSON.stringify(manifest) });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toEqual({ accepted: true, inventoryRunId: manifest.inventoryRunId });
      await expect(lease.result).resolves.toEqual(manifest);
      const repeated = await fetch(lease.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${lease.token}` }, body: JSON.stringify(manifest) });
      expect(repeated.status).toBe(404);
    } finally {
      await lease.close();
    }
  }, 10_000);

  it('binds exported resource metadata and bytes to one exact Photo asset request', async () => {
    const request = { requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', localIdentifier: 'photo/7', revisionHash: 'a'.repeat(64) };
    const lease = await createMediaSeederExportLease('127.0.0.1', request);
    try {
      const auth = { authorization: `Bearer ${lease.token}` };
      const fetched = await fetch(`${lease.url}/request`, { headers: auth });
      expect(await fetched.json()).toEqual(request);
      const body = Buffer.from('exported-video');
      const metadata = { ...request, fileName: `export-${request.requestId}.video`, bytes: body.length,
        sha256: 'c'.repeat(64), resourceType: 'original-video' };
      const registered = await fetch(`${lease.url}/result`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(metadata) });
      expect(registered.status).toBe(200);
      const uploaded = await fetch(`${lease.url}/video`, { method: 'POST', headers: { ...auth, 'content-type': 'application/octet-stream' }, body });
      expect(uploaded.status).toBe(200);
      await expect(lease.result).resolves.toEqual({ result: metadata, payload: body });
    } finally {
      await lease.close();
    }
  }, 10_000);

  it('accepts the Foundation URL path form used by appendingPathComponent', async () => {
    const request = { requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', localIdentifier: 'photo/8', revisionHash: 'b'.repeat(64) };
    const lease = await createMediaSeederExportLease('127.0.0.1', request);
    try {
      const auth = { authorization: `Bearer ${lease.token}` };
      const response = await fetch(`${lease.url}/request`.replace('/export/request', '/request'), { headers: auth });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(request);
      const body = Buffer.from('path-alias-video');
      const metadata = { ...request, fileName: `export-${request.requestId}.video`, bytes: body.length,
        sha256: 'd'.repeat(64), resourceType: 'original-video' };
      const registered = await fetch(`${lease.url}/result`.replace('/export/result', '/result'), {
        method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(metadata),
      });
      expect(registered.status).toBe(200);
      const uploaded = await fetch(`${lease.url}/video`.replace('/export/video', '/video'), {
        method: 'POST', headers: { ...auth, 'content-type': 'application/octet-stream' }, body,
      });
      expect(uploaded.status).toBe(200);
      await expect(lease.result).resolves.toMatchObject({ result: metadata, payload: body });
    } finally {
      await lease.close();
    }
  }, 10_000);

  it('requires an exact run ID and inventory count before confirming cache commit', async () => {
    const manifest = { inventoryRunId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', observedCount: 1, expectedCount: 1,
      assets: [{ localIdentifier: 'photo/7', revisionHash: 'a'.repeat(64) }] };
    const lease = await createMediaSeederCacheLease('127.0.0.1', manifest);
    try {
      const auth = { authorization: `Bearer ${lease.token}` };
      const downloaded = await fetch(lease.url, { headers: auth });
      expect(await downloaded.json()).toEqual(manifest);
      const bad = await fetch(`${lease.url.replace('/cache', '/confirm')}`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ accepted: true, inventoryRunId: manifest.inventoryRunId, observedCount: 2 }) });
      expect(bad.status).toBe(409);
      const ok = await fetch(`${lease.url.replace('/cache', '/confirm')}`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ accepted: true, inventoryRunId: manifest.inventoryRunId, observedCount: 1 }) });
      expect(ok.status).toBe(200);
      await expect(lease.result).resolves.toBeUndefined();
    } finally {
      await lease.close();
    }
  }, 10_000);
});
