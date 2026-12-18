param([string]$OutputDirectory = 'release-candidate')

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $projectRoot
try {
  npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Electron build failed.' }

  $localNode = Join-Path $env:LOCALAPPDATA 'Instagram Flow iPhone 11\runtime\node.exe'
  if (-not (Test-Path -LiteralPath $localNode)) {
    $localNode = (Get-Command node -ErrorAction Stop).Source
  }
  $majorVersion = [int](& $localNode -p 'parseInt(process.versions.node, 10)')
  if ($majorVersion -lt 24) { throw 'Building the installer requires Node.js 24 or newer.' }

  & $localNode 'node_modules\electron-builder\cli.js' --win nsis "--config.directories.output=$OutputDirectory"
  if ($LASTEXITCODE -ne 0) { throw 'Installer packaging failed.' }
} finally {
  Pop-Location
}
