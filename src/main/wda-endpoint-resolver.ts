import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface ResolvedWdaEndpoint {
  host: string;
  port: number;
  url: string;
  isLocal: boolean;
  networkType: 'loopback' | 'cached' | 'hotspot' | 'lan' | 'usb';
  deviceName?: string;
  iosVersion?: string;
  wdaVersion?: string;
}

export interface ResolveWdaEndpointOptions {
  allowFullScan?: boolean;
  priorityHost?: string;
  skipLocal?: boolean;
  targetDevice?: 'iphone' | 'ipad' | 'any';
}

interface CachedEndpointData {
  host: string;
  port: number;
  updatedAt: string;
  deviceName?: string;
  iosVersion?: string;
}

export function isDeviceTypeMatching(
  targetDevice: 'iphone' | 'ipad' | 'any' = 'any',
  deviceName?: string,
): boolean {
  if (targetDevice === 'any') return true;
  const name = (deviceName || '').toLowerCase();
  if (targetDevice === 'iphone') {
    return !name.includes('ipad');
  }
  if (targetDevice === 'ipad') {
    return name.includes('ipad');
  }
  return true;
}

function getCacheFilePath(targetDevice: 'iphone' | 'ipad' | 'any' = 'any'): string {
  if (targetDevice === 'ipad') return path.join(process.cwd(), 'data', 'device-network-ipad.json');
  if (targetDevice === 'iphone') return path.join(process.cwd(), 'data', 'device-network-iphone.json');
  return path.join(process.cwd(), 'data', 'device-network.json');
}

/**
 * Fast, reliable TCP port check with explicit timer guarantee.
 * Never hangs on non-responsive subnets or Windows SYN retransmits.
 */
export function checkTcpPort(host: string, port = 8100, timeoutMs = 350): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false;
    const socket = new net.Socket();

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(false);
      }
    }, timeoutMs);

    socket.once('connect', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(true);
      }
    });

    socket.once('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(false);
      }
    });

    try {
      socket.connect(port, host);
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(false);
      }
    }
  });
}

/**
 * Verify if the host is running a functioning WebDriverAgent by querying /status.
 */
export async function checkWdaStatus(
  host: string,
  port = 8100,
  timeoutMs = 1200,
): Promise<{ ready: boolean; deviceName?: string; iosVersion?: string; wdaVersion?: string } | null> {
  try {
    const response = await fetch(`http://${host}:${port}/status`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;

    const data = (await response.json()) as {
      value?: {
        ready?: boolean;
        build?: { version?: string };
        os?: { version?: string };
        device?: string;
      };
    };

    if (data.value && typeof data.value.ready === 'boolean') {
      return {
        ready: data.value.ready,
        deviceName: data.value.device,
        iosVersion: data.value.os?.version,
        wdaVersion: data.value.build?.version,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Inspect active non-internal IPv4 interfaces and extract subnet prefixes (e.g. ['192.168.1', '172.20.10']).
 */
export function detectActiveSubnets(): string[] {
  const subnets = new Set<string>();
  const interfaces = os.networkInterfaces();

  for (const list of Object.values(interfaces)) {
    if (!list) continue;
    for (const iface of list) {
      if (iface.family === 'IPv4' && !iface.internal) {
        const ip = iface.address;
        if (!ip.startsWith('169.254.') && !ip.startsWith('127.')) {
          const parts = ip.split('.');
          if (parts.length === 4) {
            subnets.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
          }
        }
      }
    }
  }

  return Array.from(subnets);
}

/**
 * Read cached endpoint from disk.
 */
export async function getCachedWdaEndpoint(targetDevice: 'iphone' | 'ipad' | 'any' = 'any'): Promise<CachedEndpointData | null> {
  try {
    const filePath = getCacheFilePath(targetDevice);
    const raw = await fs.readFile(filePath, 'utf-8');
    const data = JSON.parse(raw) as CachedEndpointData;
    if (data && data.host && data.port) {
      if (isDeviceTypeMatching(targetDevice, data.deviceName)) {
        return data;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Save working endpoint to disk cache.
 */
export async function saveCachedWdaEndpoint(
  endpoint: {
    host: string;
    port: number;
    deviceName?: string;
    iosVersion?: string;
  },
  explicitTarget?: 'iphone' | 'ipad' | 'any',
): Promise<void> {
  try {
    const target = explicitTarget ?? ((endpoint.deviceName || '').toLowerCase().includes('ipad') ? 'ipad' : 'iphone');
    const filePath = getCacheFilePath(target);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const data: CachedEndpointData = {
      host: endpoint.host,
      port: endpoint.port,
      updatedAt: new Date().toISOString(),
      deviceName: endpoint.deviceName,
      iosVersion: endpoint.iosVersion,
    };
    await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch {
    // Best effort caching
  }
}

/**
 * Scan a subnet range for port 8100 with concurrency control.
 */
export async function scanSubnetForWda(
  subnetPrefix: string,
  start = 1,
  end = 254,
  port = 8100,
  concurrency = 35,
  targetDevice: 'iphone' | 'ipad' | 'any' = 'any',
): Promise<{ host: string; status: { ready: boolean; deviceName?: string; iosVersion?: string; wdaVersion?: string } } | null> {
  const ips: string[] = [];
  for (let i = start; i <= end; i++) {
    ips.push(`${subnetPrefix}.${i}`);
  }

  let found: { host: string; status: { ready: boolean; deviceName?: string; iosVersion?: string; wdaVersion?: string } } | null = null;

  for (let i = 0; i < ips.length; i += concurrency) {
    if (found) break;
    const batch = ips.slice(i, i + concurrency);
    const checks = await Promise.all(
      batch.map(async (ip) => {
        const isOpen = await checkTcpPort(ip, port, 300);
        if (isOpen) {
          const status = await checkWdaStatus(ip, port, 1000);
          if (status?.ready && isDeviceTypeMatching(targetDevice, status.deviceName)) {
            return { host: ip, status };
          }
        }
        return null;
      }),
    );

    const hit = checks.find(Boolean);
    if (hit) {
      found = hit;
      break;
    }
  }

  return found;
}

/**
 * Primary WDA endpoint resolution ladder:
 * 1. Loopback / USB relay check (127.0.0.1:8100)
 * 2. Cached working endpoint check (<50ms)
 * 3. Quick candidate check:
 *    - Device-specific known IPs
 * 4. Active interface subnet scans
 */
export async function resolveActiveWdaEndpoint(options?: ResolveWdaEndpointOptions): Promise<ResolvedWdaEndpoint | null> {
  const port = 8100;
  const targetDevice = options?.targetDevice ?? 'any';

  // 1. Check local loopback / existing relay unless explicitly skipped
  if (!options?.skipLocal) {
    const localOpen = await checkTcpPort('127.0.0.1', port, 250);
    if (localOpen) {
      const localStatus = await checkWdaStatus('127.0.0.1', port, 600);
      if (localStatus?.ready && isDeviceTypeMatching(targetDevice, localStatus.deviceName)) {
        return {
          host: '127.0.0.1',
          port,
          url: `http://127.0.0.1:${port}`,
          isLocal: true,
          networkType: 'loopback',
          deviceName: localStatus.deviceName,
          iosVersion: localStatus.iosVersion,
          wdaVersion: localStatus.wdaVersion,
        };
      }
    }
  }

  // 2. Check priority host if requested
  if (options?.priorityHost) {
    const open = await checkTcpPort(options.priorityHost, port, 300);
    if (open) {
      const status = await checkWdaStatus(options.priorityHost, port, 800);
      if (status?.ready && isDeviceTypeMatching(targetDevice, status.deviceName)) {
        await saveCachedWdaEndpoint({ host: options.priorityHost, port, ...status }, targetDevice);
        return {
          host: options.priorityHost,
          port,
          url: `http://${options.priorityHost}:${port}`,
          isLocal: options.priorityHost === '127.0.0.1',
          networkType: 'lan',
          deviceName: status.deviceName,
          iosVersion: status.iosVersion,
          wdaVersion: status.wdaVersion,
        };
      }
    }
  }

  // 3. Check cached endpoint for this specific device type
  const cached = await getCachedWdaEndpoint(targetDevice);
  if (cached && cached.host !== '127.0.0.1') {
    const open = await checkTcpPort(cached.host, cached.port, 600);
    if (open) {
      const status = await checkWdaStatus(cached.host, cached.port, 1500);
      if (status?.ready && isDeviceTypeMatching(targetDevice, status.deviceName ?? cached.deviceName)) {
        return {
          host: cached.host,
          port: cached.port,
          url: `http://${cached.host}:${cached.port}`,
          isLocal: false,
          networkType: 'cached',
          deviceName: status.deviceName ?? cached.deviceName,
          iosVersion: status.iosVersion ?? cached.iosVersion,
          wdaVersion: status.wdaVersion,
        };
      }
    }
  }

  // 4. Quick candidate check: separated candidates for iPad vs iPhone
  const quickCandidates = targetDevice === 'iphone'
    ? [
        '192.168.1.34',
        '192.168.1.36',
        '172.20.10.3',
        '192.168.1.38',
        '172.20.10.2',
        '192.168.137.21',
        '192.168.137.165',
      ]
    : targetDevice === 'ipad'
      ? ['192.168.1.39', '192.168.1.38', '192.168.1.36']
      : [
          '192.168.1.39',
          '192.168.137.21',
          '192.168.137.165',
          '192.168.1.34',
          '192.168.1.36',
          '172.20.10.3',
          '192.168.1.38',
          '172.20.10.2',
        ];

  for (const cand of quickCandidates) {
    if (cand === cached?.host) continue;
    const open = await checkTcpPort(cand, port, 500);
    if (open) {
      const status = await checkWdaStatus(cand, port, 1200);
      if (status?.ready && isDeviceTypeMatching(targetDevice, status.deviceName)) {
        await saveCachedWdaEndpoint({ host: cand, port, ...status }, targetDevice);
        return {
          host: cand,
          port,
          url: `http://${cand}:${port}`,
          isLocal: false,
          networkType: cand.startsWith('172.20.10.') ? 'hotspot' : 'lan',
          deviceName: status.deviceName,
          iosVersion: status.iosVersion,
          wdaVersion: status.wdaVersion,
        };
      }
    }
  }

  if (options?.allowFullScan === false) {
    return null;
  }

  // 5. Scan active subnets detected on the PC
  const subnets = detectActiveSubnets();
  for (const subnet of subnets) {
    const isHotspot = subnet === '172.20.10';
    const end = isHotspot ? 14 : 254;
    const result = await scanSubnetForWda(subnet, 1, end, port, 40, targetDevice);
    if (result?.status.ready && isDeviceTypeMatching(targetDevice, result.status.deviceName)) {
      await saveCachedWdaEndpoint({ host: result.host, port, ...result.status }, targetDevice);
      return {
        host: result.host,
        port,
        url: `http://${result.host}:${port}`,
        isLocal: false,
        networkType: isHotspot ? 'hotspot' : 'lan',
        deviceName: result.status.deviceName,
        iosVersion: result.status.iosVersion,
        wdaVersion: result.status.wdaVersion,
      };
    }
  }

  return null;
}
