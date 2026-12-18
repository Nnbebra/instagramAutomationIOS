import { createServer, type Server } from 'node:http';
import { networkInterfaces } from 'node:os';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const PORT = 18_975;
const MAX_BYTES = 10 * 1024 * 1024;
const EXPORT_PORT = PORT;
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
const CACHE_PORT = PORT;

export interface InventoryUploadLease {
  url: string;
  token: string;
  result: Promise<unknown>;
  close(): Promise<void>;
}

export interface MediaSeederExportRequest {
  requestId: string;
  localIdentifier: string;
  revisionHash: string;
}

export interface MediaSeederExportLease {
  url: string;
  token: string;
  result: Promise<{ result: unknown; payload: Buffer }>;
  close(): Promise<void>;
}

export interface MediaSeederCacheLease {
  url: string;
  token: string;
  result: Promise<void>;
  close(): Promise<void>;
}

export interface MediaSeederImportRequest {
  requestId: string;
  fileName: string;
  sha256: string;
}

export interface MediaSeederImportLease {
  url: string;
  token: string;
  result: Promise<unknown>;
  close(): Promise<void>;
}

/** Stable identity makes retries recover the prior Photos import instead of inserting a second copy. */
export function createMediaSeederImportRequestId(sha256: string): string {
  if (!/^[0-9a-f]{64}$/iu.test(sha256)) throw new Error('MediaSeeder import SHA-256 is invalid.');
  const bytes = sha256.toLowerCase().slice(0, 32).split('');
  bytes[12] = '5';
  bytes[16] = ((Number.parseInt(bytes[16]!, 16) & 0x3) | 0x8).toString(16);
  const hex = bytes.join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Serve one exact source video to MediaSeeder without Appium's base64 JSON bridge. */
export async function createMediaSeederImportLease(
  peerIp: string, importRequest: MediaSeederImportRequest, video: Buffer, restrictToPeer = false,
): Promise<MediaSeederImportLease> {
  const address = resolveLocalAddressForPeer(peerIp);
  if (!/^[0-9a-f]{64}$/iu.test(importRequest.sha256)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(importRequest.requestId)
      || !/^[A-Za-z0-9._-]+\.(?:mp4|mov|m4v)$/iu.test(importRequest.fileName)) {
    throw new Error('MediaSeeder import request has invalid identity or filename.');
  }
  if (video.length === 0 || video.length > 256 * 1024 * 1024) throw new Error('MediaSeeder import video size is invalid.');
  const actualSha256 = createHash('sha256').update(video).digest('hex');
  if (actualSha256 !== importRequest.sha256.toLowerCase()) throw new Error('MediaSeeder import bytes do not match the requested SHA-256.');
  const token = randomBytes(32).toString('hex');
  const served = new Set<string>();
  let settle!: (value: unknown) => void;
  let fail!: (error: Error) => void;
  const result = new Promise<unknown>((resolve, reject) => { settle = resolve; fail = reject; });
  const server = createServer((request, response) => {
    if (restrictToPeer && request.socket.remoteAddress !== peerIp) {
      response.writeHead(403, { Connection: 'close' }).end();
      return;
    }
    response.setHeader('Connection', 'close');
    const supplied = /^Bearer ([a-f0-9]{64})$/u.exec(request.headers.authorization ?? '')?.[1] ?? '';
    const a = Buffer.from(token, 'hex'); const b = Buffer.from(supplied, 'hex');
    if (b.length !== a.length || !timingSafeEqual(a, b)) { response.writeHead(401).end(); return; }
    if (request.method === 'POST' && ['/import/result', '/result'].includes(request.url ?? '')
        && /^application\/json(?:\s*;|$)/iu.test(request.headers['content-type'] ?? '')) {
      collectBody(request, 4096).then(body => {
        const value = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
        if (value.status !== 'success' || value.requestId !== importRequest.requestId
            || value.fileName !== importRequest.fileName || value.sha256 !== importRequest.sha256
            || typeof value.localIdentifier !== 'string' || !value.localIdentifier.trim()) {
          response.writeHead(409).end(); return;
        }
        if (!served.has('request') || !served.has('video') || served.has('result')) {
          response.writeHead(409).end(); return;
        }
        served.add('result');
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify({ accepted: true, requestId: importRequest.requestId }));
        settle(value);
      }).catch(error => { response.writeHead(400).end(); fail(error instanceof Error ? error : new Error('Invalid MediaSeeder import result.')); });
      return;
    }
    if (request.method !== 'GET' || !['/import/request', '/request', '/import/video', '/video'].includes(request.url ?? '')) {
      response.writeHead(404).end(); return;
    }
    const kind = (request.url ?? '').endsWith('/request') ? 'request' : 'video';
    if (served.has(kind)) { response.writeHead(404).end(); return; }
    served.add(kind);
    if (kind === 'request') {
      const body = Buffer.from(JSON.stringify(importRequest));
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': body.length }).end(body);
    } else {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': video.length }).end(video);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, address, () => { server.removeListener('error', reject); resolve(); });
  });
  let timeout: NodeJS.Timeout | undefined;
  const close = async (): Promise<void> => {
    if (timeout) clearTimeout(timeout);
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  };
  timeout = setTimeout(() => { fail(new Error('MediaSeeder import transfer timed out.')); void close(); }, 180_000);
  timeout.unref();
  return { url: `http://${address}:${PORT}/import`, token, result, close };
}

/** One-shot, size bounded receiver for the MediaSeeder file-sharing fallback. */
export async function createMediaSeederInventoryUploadLease(peerIp: string): Promise<InventoryUploadLease> {
  const address = resolveLocalAddressForPeer(peerIp);
  const token = randomBytes(32).toString('hex');
  let received = false;
  let settle!: (value: unknown) => void;
  let fail!: (error: Error) => void;
  const result = new Promise<unknown>((resolve, reject) => { settle = resolve; fail = reject; });
  const server: Server = createServer((request, response) => {
    response.setHeader('Connection', 'close');
    if (request.method !== 'POST' || request.url !== '/inventory' || received) {
      response.writeHead(404).end();
      return;
    }
    const authorization = request.headers.authorization ?? '';
    const supplied = /^Bearer ([a-f0-9]{64})$/u.exec(authorization)?.[1] ?? '';
    const expectedBytes = Buffer.from(token, 'hex');
    const suppliedBytes = Buffer.from(supplied, 'hex');
    if (suppliedBytes.length !== expectedBytes.length || !timingSafeEqual(expectedBytes, suppliedBytes)) {
      response.writeHead(401).end();
      return;
    }
    if (!/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type'] ?? '')
        || (request.headers['content-length'] && Number(request.headers['content-length']) > MAX_BYTES)) {
      response.writeHead(413).end();
      return;
    }
    received = true;
    const chunks: Buffer[] = [];
    let bytes = 0;
    request.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) {
        request.destroy();
        fail(new Error('MediaSeeder inventory upload exceeded 10 MiB.'));
      } else chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify({ accepted: true, inventoryRunId: (value as { inventoryRunId?: unknown })?.inventoryRunId }));
        settle(value);
      } catch {
        response.writeHead(400).end();
        fail(new Error('MediaSeeder inventory upload was not valid JSON.'));
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, address, () => { server.removeListener('error', reject); resolve(); });
  });
  let timeout: NodeJS.Timeout | undefined;
  const close = async (): Promise<void> => {
    if (timeout) clearTimeout(timeout);
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  };
  timeout = setTimeout(() => {
    fail(new Error('MediaSeeder inventory upload timed out.'));
    void close();
  }, 60_000);
  timeout.unref();
  return { url: `http://${address}:${PORT}/inventory`, token, result, close };
}

/** One-asset, identity-bound request and resource receiver for TrollStore apps. */
export async function createMediaSeederExportLease(
  peerIp: string, exportRequest: MediaSeederExportRequest,
): Promise<MediaSeederExportLease> {
  const address = resolveLocalAddressForPeer(peerIp);
  const token = randomBytes(32).toString('hex');
  let requestDelivered = false;
  let resultData: Record<string, unknown> | undefined;
  let settle!: (value: { result: unknown; payload: Buffer }) => void;
  let fail!: (error: Error) => void;
  const result = new Promise<{ result: unknown; payload: Buffer }>((resolve, reject) => { settle = resolve; fail = reject; });
  const server = createServer((incoming, response) => {
    response.setHeader('Connection', 'close');
    const authorized = (() => {
      const supplied = /^Bearer ([a-f0-9]{64})$/u.exec(incoming.headers.authorization ?? '')?.[1] ?? '';
      const a = Buffer.from(token, 'hex'); const b = Buffer.from(supplied, 'hex');
      return b.length === a.length && timingSafeEqual(a, b);
    })();
    if (!authorized) { response.writeHead(401).end(); return; }
    if (incoming.method === 'GET' && ['/export/request', '/request'].includes(incoming.url ?? '') && !requestDelivered) {
      requestDelivered = true;
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(exportRequest));
      return;
    }
    if (incoming.method === 'POST' && ['/export/result', '/result'].includes(incoming.url ?? '') && !resultData
        && /^application\/json(?:\s*;|$)/iu.test(incoming.headers['content-type'] ?? '')) {
      collectBody(incoming, 4096).then(body => {
        const value = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
        if (value.requestId !== exportRequest.requestId || value.localIdentifier !== exportRequest.localIdentifier
            || value.revisionHash !== exportRequest.revisionHash || typeof value.bytes !== 'number'
            || value.bytes <= 0 || value.bytes > MAX_EXPORT_BYTES || typeof value.sha256 !== 'string'
            || !/^[a-f0-9]{64}$/u.test(value.sha256) || value.fileName !== `export-${exportRequest.requestId}.video`
            || !['original-video', 'modified-video'].includes(String(value.resourceType))) {
          response.writeHead(409).end();
          return;
        }
        resultData = value;
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify({ accepted: true, requestId: exportRequest.requestId }));
      }).catch(error => { response.writeHead(400).end(); fail(error instanceof Error ? error : new Error('Invalid export metadata.')); });
      return;
    }
    if (incoming.method === 'POST' && ['/export/video', '/video'].includes(incoming.url ?? '') && resultData
        && /^application\/octet-stream(?:\s*;|$)/iu.test(incoming.headers['content-type'] ?? '')) {
      collectBody(incoming, Number(resultData.bytes)).then(payload => {
        if (payload.length !== resultData!.bytes) { response.writeHead(409).end(); fail(new Error('Export payload size mismatch.')); return; }
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify({ accepted: true, requestId: exportRequest.requestId }));
        settle({ result: resultData, payload });
      }).catch(error => { response.writeHead(413).end(); fail(error instanceof Error ? error : new Error('Export payload rejected.')); });
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(EXPORT_PORT, address, () => { server.removeListener('error', reject); resolve(); });
  });
  let timeout: NodeJS.Timeout | undefined;
  const close = async (): Promise<void> => {
    if (timeout) clearTimeout(timeout);
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  };
  timeout = setTimeout(() => { fail(new Error('MediaSeeder export transfer timed out.')); void close(); }, 180_000);
  timeout.unref();
  return { url: `http://${address}:${EXPORT_PORT}/export`, token, result, close };
}

/** Serve one exact recovered inventory to the helper and wait for its commit ACK. */
export async function createMediaSeederCacheLease(
  peerIp: string,
  manifest: { inventoryRunId: string; observedCount: number; expectedCount: number; assets: Array<{ localIdentifier: string; revisionHash: string }> },
): Promise<MediaSeederCacheLease> {
  const address = resolveLocalAddressForPeer(peerIp);
  const token = randomBytes(32).toString('hex');
  const data = Buffer.from(JSON.stringify(manifest));
  if (data.length > MAX_BYTES) throw new Error('Recovered inventory exceeds the local transfer limit.');
  let settle!: () => void;
  let fail!: (error: Error) => void;
  const result = new Promise<void>((resolve, reject) => { settle = resolve; fail = reject; });
  const server = createServer((incoming, response) => {
    response.setHeader('Connection', 'close');
    const supplied = /^Bearer ([a-f0-9]{64})$/u.exec(incoming.headers.authorization ?? '')?.[1] ?? '';
    const a = Buffer.from(token, 'hex'); const b = Buffer.from(supplied, 'hex');
    if (b.length !== a.length || !timingSafeEqual(a, b)) { response.writeHead(401).end(); return; }
    if (incoming.method === 'GET' && incoming.url === '/cache') {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': data.length }).end(data);
      return;
    }
    if (incoming.method === 'POST' && incoming.url === '/confirm'
        && /^application\/json(?:\s*;|$)/iu.test(incoming.headers['content-type'] ?? '')) {
      collectBody(incoming, 4096).then(body => {
        const ack = JSON.parse(body.toString('utf8')) as { accepted?: unknown; inventoryRunId?: unknown; observedCount?: unknown };
        if (ack.accepted !== true || ack.inventoryRunId !== manifest.inventoryRunId || ack.observedCount !== manifest.observedCount) {
          response.writeHead(409).end();
          return;
        }
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify({ accepted: true, inventoryRunId: manifest.inventoryRunId }));
        settle();
      }).catch(error => { response.writeHead(400).end(); fail(error instanceof Error ? error : new Error('Inventory cache confirmation failed.')); });
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(CACHE_PORT, address, () => { server.removeListener('error', reject); resolve(); });
  });
  let timeout: NodeJS.Timeout | undefined;
  const close = async (): Promise<void> => {
    if (timeout) clearTimeout(timeout);
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  };
  timeout = setTimeout(() => { fail(new Error('MediaSeeder cache transfer timed out.')); void close(); }, 60_000);
  timeout.unref();
  return { url: `http://${address}:${CACHE_PORT}/cache`, token, result, close };
}

async function collectBody(request: import('node:http').IncomingMessage, maxBytes: number): Promise<Buffer> {
  const contentLength = Number(request.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) throw new Error('Upload exceeds its size limit.');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const rawChunk of request) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    total += chunk.length;
    if (total > maxBytes) throw new Error('Upload exceeds its size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function resolveLocalAddressForPeer(peerIp: string, interfaces = networkInterfaces()): string {
  if (!isIPv4(peerIp)) throw new Error('A numeric iPad/iPhone LAN address is required for MediaSeeder transfer.');
  // A loopback peer is valid only for local integration tests. Binding the
  // lease to loopback keeps those tests deterministic on non-device networks.
  if (isLoopbackIPv4(peerIp)) return peerIp;
  const prefix = peerIp.split('.').slice(0, 3).join('.');
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address.split('.').slice(0, 3).join('.') === prefix
          && isPrivateIPv4(entry.address)) return entry.address;
    }
  }
  throw new Error(`No private server interface shares the device subnet ${prefix}.x.`);
}

function isIPv4(value: string): boolean {
  const parts = value.split('.').map(Number);
  return parts.length === 4 && parts.every(part => Number.isInteger(part) && part >= 0 && part <= 255)
    && parts.map(String).join('.') === value;
}

function isPrivateIPv4(value: string): boolean {
  const [a, b] = value.split('.').map(Number);
  return a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168);
}

function isLoopbackIPv4(value: string): boolean {
  return value.split('.')[0] === '127';
}
