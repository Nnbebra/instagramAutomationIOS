param (
    [string]$Action = "status"
)

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public class WinPowerHelper {
    [DllImport("user32.dll")]
    public static extern int SendMessage(int hWnd, int hMsg, int wParam, int lParam);

    [DllImport("user32.dll")]
    public static extern void mouse_event(int dwFlags, int dx, int dy, int dwData, int dwExtraInfo);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern uint SetThreadExecutionState(uint esFlags);

    public const uint ES_SYSTEM_REQUIRED = 0x00000001;
    public const uint ES_DISPLAY_REQUIRED = 0x00000002;
    public const uint ES_AWAYMODE_REQUIRED = 0x00000040;
    public const uint ES_CONTINUOUS = 0x80000000;

    public static void TurnOffScreen() {
        SendMessage(0xFFFF, 0x0112, 0xF170, 2);
    }

    public static void WakeScreen() {
        mouse_event(0x0001, 0, 1, 0, 0);
        System.Threading.Thread.Sleep(50);
        mouse_event(0x0001, 0, -1, 0, 0);
    }

    public static uint EnableContinuousExecution() {
        return SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_AWAYMODE_REQUIRED);
    }

    public static uint RestoreExecutionState() {
        return SetThreadExecutionState(ES_CONTINUOUS);
    }
}
"@

switch ($Action.ToLower()) {
    "off" {
        [WinPowerHelper]::EnableContinuousExecution() | Out-Null
        Start-Sleep -Milliseconds 200
        [WinPowerHelper]::TurnOffScreen()
        Write-Host "MONITORS_OFF"
    }
    "wake" {
        [WinPowerHelper]::RestoreExecutionState() | Out-Null
        [WinPowerHelper]::WakeScreen()
        Write-Host "MONITORS_WAKEN"
    }
    "keepalive" {
        [WinPowerHelper]::EnableContinuousExecution() | Out-Null
        Write-Host "KEEPALIVE_ENABLED"
    }
    "restore" {
        [WinPowerHelper]::RestoreExecutionState() | Out-Null
        Write-Host "EXECUTION_RESTORED"
    }
    default {
        Write-Host "READY"
    }
}
