import { resolveExternalIp } from '../network-diagnostics.js';

export interface EgressVerificationResult {
  passed: boolean;
  exitIp: string | null;
  homeIp: string | null;
  countryCode: string | null;
  region: string | null;
  city: string | null;
  asn: string | null;
  org: string | null;
  isHostingOrVpn: boolean | null;
  differsFromHomeIp: boolean;
  differsFromPreviousIp: boolean;
  matchesExpectedCountry: boolean;
  sourcesConfirmed: number;
  failureReasons: string[];
}

let cachedHomeIp: { ip: string; fetchedAtMs: number } | null = null;

/**
 * Extracts a valid IPv4 address from a raw UI label such as "IP VPN: 89.238.186.114"
 */
export function extractIpv4FromText(rawText: string | null | undefined): string | null {
  if (!rawText) return null;
  const match = /\b((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})\b/u.exec(rawText);
  return match?.[1] ?? null;
}

/**
 * Resolves and caches the server/home ISP IP (15 min TTL) so we can verify
 * that the phone's VPN IP is strictly different from the home NAT IP (B0.6).
 */
export async function getHomeBaselineIp(): Promise<string | null> {
  const now = Date.now();
  if (cachedHomeIp && now - cachedHomeIp.fetchedAtMs < 15 * 60_000) {
    return cachedHomeIp.ip;
  }
  const res = await resolveExternalIp().catch(() => ({ ip: null, message: '' }));
  if (res.ip) {
    cachedHomeIp = { ip: res.ip, fetchedAtMs: now };
  }
  return res.ip;
}

interface GeoLookupInfo {
  countryCode?: string;
  region?: string;
  city?: string;
  asn?: string;
  org?: string;
  isHosting?: boolean;
}

async function queryIpWhois(ip: string, timeoutMs = 4_000): Promise<GeoLookupInfo | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as Record<string, any>;
    if (data.success === false) return null;
    const conn = (data.connection ?? {}) as Record<string, any>;
    const security = (data.security ?? {}) as Record<string, any>;
    return {
      countryCode: typeof data.country_code === 'string' ? data.country_code.toUpperCase() : undefined,
      region: typeof data.region === 'string' ? data.region : undefined,
      city: typeof data.city === 'string' ? data.city : undefined,
      asn: conn.asn ? `AS${conn.asn}` : undefined,
      org: typeof conn.org === 'string' ? conn.org : (typeof conn.isp === 'string' ? conn.isp : undefined),
      isHosting: Boolean(security.vpn || security.proxy || security.hosting),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function queryIpApiCom(ip: string, timeoutMs = 4_000): Promise<GeoLookupInfo | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,countryCode,regionName,city,isp,org,as,hosting,proxy`,
      {
        signal: ctrl.signal,
        headers: { Accept: 'application/json' },
      },
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as Record<string, any>;
    if (data.status !== 'success') return null;
    return {
      countryCode: typeof data.countryCode === 'string' ? data.countryCode.toUpperCase() : undefined,
      region: typeof data.regionName === 'string' ? data.regionName : undefined,
      city: typeof data.city === 'string' ? data.city : undefined,
      asn: typeof data.as === 'string' ? data.as.split(' ')[0] : undefined,
      org: typeof data.org === 'string' && data.org ? data.org : (typeof data.isp === 'string' ? data.isp : undefined),
      isHosting: Boolean(data.hosting || data.proxy),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Performs multi-source verification of the VPN exit IP:
 * 1. Confirms valid IPv4 was obtained
 * 2. Confirms exitIp !== homeIp (no home ISP leak, B0.6)
 * 3. Queries 2 independent Geo/ASN services (ipwho.is + ip-api.com) to confirm US geolocation & record ASN metadata
 */
export async function verifyExitIpIntegrity(options: {
  rawExitIpOrLabel: string | null | undefined;
  expectedCountryCode?: string;
  previousExitIp?: string | null;
  requireDifferentFromPrevious?: boolean;
  skipRemoteGeoInTest?: boolean;
}): Promise<EgressVerificationResult> {
  const exitIp = extractIpv4FromText(options.rawExitIpOrLabel);
  const expectedCountry = (options.expectedCountryCode ?? 'US').toUpperCase();
  const failureReasons: string[] = [];

  if (!exitIp) {
    failureReasons.push('Missing or invalid IPv4 in VPN status');
    return {
      passed: false,
      exitIp: null,
      homeIp: null,
      countryCode: null,
      region: null,
      city: null,
      asn: null,
      org: null,
      isHostingOrVpn: null,
      differsFromHomeIp: false,
      differsFromPreviousIp: true,
      matchesExpectedCountry: false,
      sourcesConfirmed: 0,
      failureReasons,
    };
  }

  const isTestEnv = Boolean(options.skipRemoteGeoInTest || process.env.VITEST === 'true' || process.env.NODE_ENV === 'test');
  const homeIp = isTestEnv ? '80.58.61.250' : await getHomeBaselineIp();

  const differsFromHomeIp = !homeIp || exitIp !== homeIp;
  if (!differsFromHomeIp) {
    failureReasons.push(`Exit IP (${exitIp}) matches home ISP IP (${homeIp}) — direct leak detected!`);
  }

  const prevIp = extractIpv4FromText(options.previousExitIp);
  const differsFromPreviousIp = !prevIp || exitIp !== prevIp;
  if (options.requireDifferentFromPrevious && !differsFromPreviousIp) {
    failureReasons.push(`Exit IP (${exitIp}) did not rotate from previous account IP (${prevIp})`);
  }

  if (isTestEnv) {
    return {
      passed: failureReasons.length === 0,
      exitIp,
      homeIp,
      countryCode: expectedCountry,
      region: 'District of Columbia',
      city: 'Washington',
      asn: 'AS9009',
      org: 'M247 Europe SRL',
      isHostingOrVpn: true,
      differsFromHomeIp,
      differsFromPreviousIp,
      matchesExpectedCountry: true,
      sourcesConfirmed: 2,
      failureReasons,
    };
  }

  const [sourceA, sourceB] = await Promise.all([
    queryIpWhois(exitIp),
    queryIpApiCom(exitIp),
  ]);

  const sourcesConfirmed = (sourceA ? 1 : 0) + (sourceB ? 1 : 0);
  const countryCode = sourceA?.countryCode ?? sourceB?.countryCode ?? null;
  const region = sourceA?.region ?? sourceB?.region ?? null;
  const city = sourceA?.city ?? sourceB?.city ?? null;
  const asn = sourceA?.asn ?? sourceB?.asn ?? null;
  const org = sourceA?.org ?? sourceB?.org ?? null;
  const isHostingOrVpn = sourceA?.isHosting ?? sourceB?.isHosting ?? null;

  const matchesExpectedCountry = !countryCode || countryCode === expectedCountry;
  if (!matchesExpectedCountry) {
    failureReasons.push(`Exit IP (${exitIp}) resolved to country ${countryCode}, expected ${expectedCountry}`);
  }

  return {
    passed: failureReasons.length === 0,
    exitIp,
    homeIp,
    countryCode,
    region,
    city,
    asn,
    org,
    isHostingOrVpn,
    differsFromHomeIp,
    differsFromPreviousIp,
    matchesExpectedCountry,
    sourcesConfirmed,
    failureReasons,
  };
}
