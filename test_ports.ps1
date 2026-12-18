$ports = @(22, 2222, 8180, 8199, 80, 443, 8080, 3389, 5900, 4723, 8100)
foreach ($p in $ports) {
    $t = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $t.BeginConnect('81.37.85.145', $p, $null, $null)
        $wh = $iar.AsyncWaitHandle
        if ($wh.WaitOne(1000, $false)) {
            $t.EndConnect($iar)
            Write-Output "PORT $p is OPEN"
        } else {
            Write-Output "PORT $p is CLOSED/TIMEOUT"
        }
    } catch {
        Write-Output "PORT $p ERROR: $_"
    } finally {
        $t.Close()
    }
}
