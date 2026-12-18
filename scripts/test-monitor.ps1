Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class MonitorManagerTest {
    [DllImport("user32.dll")]
    public static extern int SendMessage(int hWnd, int hMsg, int wParam, int lParam);
    public static int Test() {
        return 42;
    }
}
"@
$res = [MonitorManagerTest]::Test()
Write-Host "RESULT:$res"
