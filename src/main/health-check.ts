import type { DeviceStatus, ServiceStatus } from '../shared/types.js';

export interface HealthSummary {
  ready: boolean;
  message: string;
  tone: 'ready' | 'warning' | 'error';
}

export function summarizeHealth(
  wda: DeviceStatus,
  appium: ServiceStatus,
): HealthSummary {
  if (!wda.reachable || !wda.ready) {
    return {
      ready: false,
      tone: 'error',
      message: 'Подключите iPhone по USB и проверьте, что WDA запущен на телефоне.',
    };
  }
  if (!appium.reachable || !appium.ready) {
    return {
      ready: false,
      tone: 'warning',
      message: 'WDA доступен, но Appium не отвечает на порту 4723.',
    };
  }
  return {
    ready: true,
    tone: 'ready',
    message: 'iPhone, WDA и Appium готовы к запуску QA Pipeline.',
  };
}

export interface BatteryCheckResult {
  level: number | null; // 0..100
  charging: boolean | null;
  warning?: string;
}

export async function checkDeviceBattery(driver: any): Promise<BatteryCheckResult> {
  try {
    const battery = (await driver.executeScript('mobile: batteryInfo', []).catch(() => null)) as { state?: number; level?: number } | null;
    if (battery && typeof battery.level === 'number' && battery.level >= 0) {
      const level = Math.round(battery.level * 100);
      const charging = battery.state === 2 || battery.state === 3;
      let warning: string | undefined;
      if (level <= 20 && !charging) {
        warning = `Низкий заряд батареи (${level}%), устройство НЕ заряжается. Риск отключения во время ночного прогона!`;
      }
      return { level, charging, warning };
    }
  } catch {}
  return { level: null, charging: null };
}
