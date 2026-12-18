import type { ScenarioContext } from './scenarios/context.js';

export function resolvePreflightDeviceId(context: ScenarioContext): string {
  const capabilities = context.driver.capabilities as Record<string, unknown>;
  const reported = [capabilities.udid, capabilities['appium:udid']]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim());
  if (new Set(reported).size > 1) throw new Error('Appium reported conflicting device IDs.');
  // Engine ignores the phone override for iPad; bind iPad to Appium's actual capability.
  const configured = context.config.deviceModel === 'ipad-5th-gen' ? undefined : context.config.deviceUdid?.trim();
  if (configured && reported.length && configured !== reported[0]) throw new Error('Configured and Appium device IDs differ.');
  const deviceId = reported[0];
  if (!deviceId) throw new Error('Instagram preflight requires a verified device ID.');
  return deviceId;
}
