import { DEFAULT_FARM_VPN_MAP } from '../session-state.js';

export type ExitProviderKind = 'cyberghost' | 'wireguard' | 'openvpn' | 'residential-proxy';

export interface ExitNodeDescriptor {
  exitId: string;
  provider: ExitProviderKind;
  serverLabel: string;
  city: string;
  countryCode: string;
  timeZone: string;
  health: 'healthy' | 'degraded' | 'burned';
  quarantineIncidents: number;
  lastVerifiedIp?: string | null;
  lastVerifiedAsn?: string | null;
  lastVerifiedAt?: string | null;
}

export interface ExitProvider {
  readonly kind: ExitProviderKind;
  resolveExitForAccount(profileId: string, configuredMap?: Record<string, string>): ExitNodeDescriptor;
  recordExitIncident(exitId: string, reason: string): void;
  recordExitVerified(exitId: string, ip: string, asn?: string | null): void;
  listExits(): ExitNodeDescriptor[];
}

function extractCityFromLabel(serverLabel: string): string {
  const parts = serverLabel.split('-');
  if (parts.length > 1) {
    return parts[parts.length - 1]!.trim();
  }
  return serverLabel.trim();
}

/**
 * CyberGhost Exit Provider with per-account city isolation (B0.1) and health tracking.
 * Ensures no two active farm accounts share the same default city exit unless explicitly overridden.
 */
export class CyberGhostExitProvider implements ExitProvider {
  readonly kind = 'cyberghost' as const;
  private readonly exits = new Map<string, ExitNodeDescriptor>();

  resolveExitForAccount(
    profileId: string,
    configuredMap?: Record<string, string>,
  ): ExitNodeDescriptor {
    const cleanId = profileId.replace(/^@+/u, '').trim().toLowerCase();
    const explicitServer = configuredMap?.[cleanId];
    const serverLabel =
      explicitServer ||
      DEFAULT_FARM_VPN_MAP[cleanId] ||
      this.assignDistinctFallbackServer(cleanId);

    const city = extractCityFromLabel(serverLabel);
    const exitId = `cg-us-${city.toLowerCase().replace(/\s+/gu, '-')}:${cleanId}`;

    let existing = this.exits.get(exitId);
    if (!existing) {
      existing = {
        exitId,
        provider: 'cyberghost',
        serverLabel,
        city,
        countryCode: 'US',
        timeZone: 'America/New_York',
        health: 'healthy',
        quarantineIncidents: 0,
      };
      this.exits.set(exitId, existing);
    } else if (existing.serverLabel !== serverLabel) {
      existing.serverLabel = serverLabel;
      existing.city = city;
    }

    return { ...existing };
  }

  recordExitIncident(exitId: string, _reason: string): void {
    const existing = this.exits.get(exitId);
    if (!existing) return;
    existing.quarantineIncidents += 1;
    if (existing.quarantineIncidents >= 3) {
      existing.health = 'burned';
    } else if (existing.quarantineIncidents >= 1) {
      existing.health = 'degraded';
    }
  }

  recordExitVerified(exitId: string, ip: string, asn?: string | null): void {
    const existing = this.exits.get(exitId);
    if (!existing) return;
    existing.lastVerifiedIp = ip;
    existing.lastVerifiedAsn = asn ?? existing.lastVerifiedAsn ?? null;
    existing.lastVerifiedAt = new Date().toISOString();
  }

  listExits(): ExitNodeDescriptor[] {
    return Array.from(this.exits.values()).map(e => ({ ...e }));
  }

  private assignDistinctFallbackServer(cleanId: string): string {
    const cities = [
      'Соединенные Штаты Америки - Washington',
      'Соединенные Штаты Америки - New York',
      'Соединенные Штаты Америки - Miami',
      'Соединенные Штаты Америки - Atlanta',
      'Соединенные Штаты Америки - Chicago',
      'Соединенные Штаты Америки - Dallas',
      'Соединенные Штаты Америки - Seattle',
      'Соединенные Штаты Америки - Las Vegas',
      'Соединенные Штаты Америки - Phoenix',
      'Соединенные Штаты Америки - San Francisco',
      'Соединенные Штаты Америки - Los Angeles',
    ];
    let hash = 0;
    for (let i = 0; i < cleanId.length; i += 1) {
      hash = (hash * 31 + cleanId.charCodeAt(i)) >>> 0;
    }
    return cities[hash % cities.length]!;
  }
}

export const defaultExitProvider = new CyberGhostExitProvider();
