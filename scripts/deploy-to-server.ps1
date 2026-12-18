param(
    [string]$ServerHost = "goldenhand.cc.cd",
    [int]$ServerPort = 2222,
    [string]$ServerUser = "manavoid228",
    [string]$RemoteDir = "/home/manavoid228/traficAutomationSoftware"
)

$ErrorActionPreference = "Stop"

$Target = "$ServerUser" + "@" + "$ServerHost"
Write-Host "Deploying to $Target on port $ServerPort ($RemoteDir)..."

# Test SSH connection
$test = Test-NetConnection -ComputerName $ServerHost -Port $ServerPort -InformationLevel Quiet -WarningAction SilentlyContinue
if (-not $test) {
    # If 2222 failed and host is 192.168.1.41, or vice versa, test port 22 as fallback
    if ($ServerPort -eq 2222) {
        $test22 = Test-NetConnection -ComputerName $ServerHost -Port 22 -InformationLevel Quiet -WarningAction SilentlyContinue
        if ($test22) {
            Write-Host "Port 2222 unreachable, falling back to port 22..."
            $ServerPort = 22
            $test = $true
        }
    }
}
if (-not $test) {
    Write-Warning "Cannot reach $ServerHost on port $ServerPort. If remote home server IP changed or is offline, please verify network/DDNS."
}

$ProjectRoot = (Resolve-Path "$PSScriptRoot\..").Path
Write-Host "Project root: $ProjectRoot"

$tempTar = "$env:TEMP\deploy-archive.tar.gz"
if (Test-Path $tempTar) { Remove-Item $tempTar -Force }

Write-Host "Packing project archive into $tempTar..."
tar -czf $tempTar `
    --exclude="node_modules" `
    --exclude=".git" `
    --exclude="out" `
    --exclude="release" `
    --exclude=".aider*" `
    --exclude="*.log" `
    --exclude="data" `
    --exclude="video-queue" `
    --exclude="logs" `
    --exclude="test-results" `
    --exclude=".tmp" `
    --exclude=".antigravity" `
    --exclude="*.sqlite*" `
    -C "$ProjectRoot" .

$IdentityFlag = "$HOME\.ssh\id_ed25519"
$sshKeyArgs = @()
if (Test-Path $IdentityFlag) {
    $sshKeyArgs = @("-i", $IdentityFlag)
}

Write-Host "Uploading archive to server..."
scp @sshKeyArgs -P $ServerPort "$tempTar" "${Target}:${RemoteDir}/deploy-archive.tar.gz"

Write-Host "Unpacking archive on server..."
$unpackCmd = "tar -xzf $RemoteDir/deploy-archive.tar.gz -C $RemoteDir && rm -f $RemoteDir/deploy-archive.tar.gz && sed -i 's/\r$//' $RemoteDir/scripts/*.sh $RemoteDir/scripts/gateway/*.sh 2>/dev/null || true && chmod +x $RemoteDir/scripts/*.sh $RemoteDir/scripts/gateway/*.sh 2>/dev/null || true"
ssh @sshKeyArgs -p $ServerPort "$Target" $unpackCmd

Write-Host "Running typecheck and tests on server..."
$verifyCmd = "cd $RemoteDir && npm run typecheck && npm test src/main/warmup/ src/main/niche/ src/main/scheduling/"
ssh @sshKeyArgs -p $ServerPort "$Target" $verifyCmd

Write-Host "Restarting instagram-automation systemd service..."
$restartCmd = "sudo -n systemctl restart instagram-automation"
ssh @sshKeyArgs -p $ServerPort "$Target" $restartCmd

Write-Host "Checking service health..."
$healthCmd = "sleep 3 && curl -s http://localhost:8180/health"
ssh @sshKeyArgs -p $ServerPort "$Target" $healthCmd

Write-Host "`nDeployment completed successfully!"
