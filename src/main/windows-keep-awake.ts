import { execSync, spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';

/**
 * Windows Keep-Awake & Away Mode Engine
 *
 * Prevents Windows from:
 * 1. Suspending the application or going to sleep when the laptop lid is closed.
 * 2. Selectively suspending USB ports (disconnecting the iPhone/tidevice).
 * 3. Entering 802.11 power saving on the Wi-Fi adapter (which adds 10-20s packet latency).
 * 4. Applying EcoQoS / Efficiency Mode CPU throttling when the screen turns off.
 */

export interface PowerOptimizationResult {
  lidActionConfigured: boolean;
  usbSuspendDisabled: boolean;
  wifiPowerOptimized: boolean;
  sleepTimeoutsDisabled: boolean;
  processPriorityElevated: boolean;
  awayModeActive: boolean;
}

export class WindowsKeepAwakeService {
  private blockerId: number | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private isAwake = false;

  /**
   * Applies Windows OS-level power optimizations via powercfg.
   * Safe, non-destructive, and idempotent.
   */
  applyWindowsPowerOptimizations(): PowerOptimizationResult {
    const result: PowerOptimizationResult = {
      lidActionConfigured: false,
      usbSuspendDisabled: false,
      wifiPowerOptimized: false,
      sleepTimeoutsDisabled: false,
      processPriorityElevated: false,
      awayModeActive: false,
    };

    if (process.platform !== 'win32') {
      return result;
    }

    try {
      // 1. Lid close action = 0 (Do nothing on AC & DC)
      // Subgroup: SUB_BUTTONS (4f971e89-eebd-4455-a8de-9e59040e7347)
      // Setting: LIDACTION (5ca83367-6e45-459f-a27b-476b1d01c936)
      execSync(
        'powercfg /SETACVALUEINDEX SCHEME_CURRENT 4f971e89-eebd-4455-a8de-9e59040e7347 5ca83367-6e45-459f-a27b-476b1d01c936 0; ' +
        'powercfg /SETDCVALUEINDEX SCHEME_CURRENT 4f971e89-eebd-4455-a8de-9e59040e7347 5ca83367-6e45-459f-a27b-476b1d01c936 0',
        { windowsHide: true, timeout: 5000, shell: 'powershell.exe' },
      );
      result.lidActionConfigured = true;
    } catch { /* best effort */ }

    try {
      // 2. USB Selective Suspend = 0 (Disabled on AC & DC so USB iPhone never drops)
      // Subgroup: 2a737441-1930-4402-8d77-b2bebba308a3
      // Setting: 48e6b7a6-50f5-4782-a5d4-53bb8f07e226
      execSync(
        'powercfg /SETACVALUEINDEX SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0; ' +
        'powercfg /SETDCVALUEINDEX SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0',
        { windowsHide: true, timeout: 5000, shell: 'powershell.exe' },
      );
      result.usbSuspendDisabled = true;
    } catch { /* best effort */ }

    try {
      // 3. Wireless Adapter Power Saving = 0 (Maximum Performance on AC & DC)
      // Subgroup: 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1
      // Setting: 12bbebe6-58d6-4636-95bb-3217ef867c1a
      execSync(
        'powercfg /SETACVALUEINDEX SCHEME_CURRENT 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 12bbebe6-58d6-4636-95bb-3217ef867c1a 0; ' +
        'powercfg /SETDCVALUEINDEX SCHEME_CURRENT 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 12bbebe6-58d6-4636-95bb-3217ef867c1a 0',
        { windowsHide: true, timeout: 5000, shell: 'powershell.exe' },
      );
      result.wifiPowerOptimized = true;
    } catch { /* best effort */ }

    try {
      // 4. Standby & Hibernate timeout = 0 (Never sleep automatically during automation)
      execSync(
        'powercfg /change standby-timeout-ac 0; ' +
        'powercfg /change standby-timeout-dc 0; ' +
        'powercfg /change hibernate-timeout-ac 0; ' +
        'powercfg /change hibernate-timeout-dc 0; ' +
        'powercfg /SETACTIVE SCHEME_CURRENT',
        { windowsHide: true, timeout: 5000, shell: 'powershell.exe' },
      );
      result.sleepTimeoutsDisabled = true;
    } catch { /* best effort */ }

    // 5. Elevate process priority to Above Normal to prevent Windows 10/11 EcoQoS throttling
    try {
      os.setPriority(process.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL);
      result.processPriorityElevated = true;
    } catch { /* best effort */ }

    // 6. Assert initial Away Mode / Execution state
    this.assertWindowsAwayMode();
    result.awayModeActive = true;

    return result;
  }

  /**
   * Calls Windows SetThreadExecutionState:
   * ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001) | ES_AWAYMODE_REQUIRED (0x00000040)
   *
   * Away Mode allows the screen to turn off and display to sleep while the CPU, network,
   * Wi-Fi, and background automation continue running at full speed.
   */
  assertWindowsAwayMode(): void {
    if (process.platform !== 'win32') return;

    try {
      // Fast non-blocking P/Invoke execution state update
      const cp = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class P { [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f); }'; [P]::SetThreadExecutionState(0x80000001 -bor 0x00000040);`,
        ],
        { windowsHide: true, detached: true, stdio: 'ignore' },
      );
      cp.on('error', () => {});
      cp.unref();
    } catch {
      /* best effort */
    }
  }

  /**
   * Starts keep-awake service:
   * - Connects Electron powerSaveBlocker (if passed)
   * - Sets process priority
   * - Runs periodic 60-second system keep-alive heartbeats
   */
  startKeepAwake(powerSaveBlockerModule?: { start: (type: 'prevent-app-suspension' | 'prevent-display-sleep') => number; isStarted: (id: number) => boolean }): void {
    if (this.isAwake) return;
    this.isAwake = true;

    // Apply OS-level power optimizations
    this.applyWindowsPowerOptimizations();

    // Start Electron powerSaveBlocker
    if (powerSaveBlockerModule && typeof powerSaveBlockerModule.start === 'function') {
      try {
        this.blockerId = powerSaveBlockerModule.start('prevent-app-suspension');
      } catch {
        /* best effort */
      }
    }

    // Set process priority
    try {
      os.setPriority(process.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL);
    } catch {
      /* best effort */
    }

    // Periodic heartbeat every 45 seconds to reset Windows system idle timer
    this.heartbeatTimer = setInterval(() => {
      this.assertWindowsAwayMode();
    }, 45_000);
  }

  stopKeepAwake(powerSaveBlockerModule?: { stop: (id: number) => void }): void {
    this.isAwake = false;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    if (this.blockerId !== null && powerSaveBlockerModule && typeof powerSaveBlockerModule.stop === 'function') {
      try {
        powerSaveBlockerModule.stop(this.blockerId);
      } catch {
        /* best effort */
      }
      this.blockerId = null;
    }
  }

  isActive(): boolean {
    return this.isAwake;
  }
}

export const windowsKeepAwake = new WindowsKeepAwakeService();
