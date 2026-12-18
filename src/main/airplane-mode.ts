import type { ScenarioContext } from './scenarios/context.js';
import { resolveExternalIp } from './network-diagnostics.js';
import { rotateVpnForProfile } from './cyberghost-vpn.js';

export interface AirplaneModeRotationResult {
  success: boolean;
  previousIp: string | null;
  newIp: string | null;
  durationMs: number;
  message: string;
}

export interface AirplaneModeOptions {
  airplaneHoldSeconds?: number;
  reconnectWaitSeconds?: number;
  skipExternalIpResolution?: boolean;
}

/**
 * IP Rotation using CyberGhost VPN (US Region Server Rotation per profile).
 */
export async function rotateIpViaAirplaneMode(
  context: ScenarioContext,
  options: AirplaneModeOptions = {},
): Promise<AirplaneModeRotationResult> {
  const startedAt = Date.now();
  const previousIp = (await resolveExternalIp()).ip;
  const profileId = context.config.activeProfileId || 'default_profile';

  context.log('info', `[IP Rotation] Starting CyberGhost VPN IP swap for profile @${profileId}...`);

  try {
    const vpnOk = await rotateVpnForProfile(context, profileId);
    let newIp: string | null = null;
    let message = 'CyberGhost VPN rotated successfully';

    if (!options.skipExternalIpResolution) {
      const external = await resolveExternalIp();
      newIp = external.ip;
      if (newIp && previousIp && newIp !== previousIp) {
        message = `VPN IP rotated: ${previousIp} → ${newIp}`;
        context.log('info', `[IP Rotation] SUCCESS: ${message}`);
      } else if (newIp) {
        message = `VPN IP active: ${newIp}`;
        context.log('info', `[IP Rotation] ${message}`);
      }
    }

    return {
      success: vpnOk,
      previousIp,
      newIp,
      durationMs: Date.now() - startedAt,
      message,
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    context.log('warn', `[IP Rotation] CyberGhost VPN notice: ${errorMsg}`);
    return {
      success: false,
      previousIp,
      newIp: previousIp,
      durationMs: Date.now() - startedAt,
      message: `Failed: ${errorMsg}`,
    };
  }
}
