param(
  [ValidateSet('emulator', 'production')]
  [string]$Target = 'emulator',
  [ValidateSet('manual', 'daily')]
  [string]$Mode = 'manual',
  [ValidateSet('manual', 'scheduler')]
  [string]$Trigger = 'manual'
)

$ErrorActionPreference = 'Continue'
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$logDir = Join-Path $repoRoot 'backups\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logFile = Join-Path $logDir ("wrapper-{0}.log" -f (Get-Date).ToString('yyyy-MM-dd'))

function Write-WrapperLog {
  param([string]$Message)
  $line = "[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-ddTHH:mm:ssK'), $Message
  Add-Content -Path $logFile -Value $line -Encoding UTF8
}

$script = Join-Path $PSScriptRoot 'backup.mjs'
$node = $null
try {
  $cmd = Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { $node = $cmd.Source }
} catch { }
if (-not $node) {
  $fallbacks = @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )
  foreach ($candidate in $fallbacks) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { $node = $candidate; break }
  }
}

if (-not $node -or -not (Test-Path -LiteralPath $node)) {
  Write-WrapperLog "FAILED node executable not found; target=$Target mode=$Mode trigger=$Trigger"
  Write-Error 'Node.js executable not found. Install Node.js or add it to PATH.'
  exit 1
}
if (-not (Test-Path -LiteralPath $script)) {
  Write-WrapperLog "FAILED backup script missing; path=$script"
  Write-Error "Backup script not found: $script"
  exit 1
}

Write-WrapperLog "START target=$Target mode=$Mode trigger=$Trigger"
& $node $script $Target --mode $Mode --trigger $Trigger
$exitCode = $LASTEXITCODE
Write-WrapperLog "END target=$Target mode=$Mode trigger=$Trigger exitCode=$exitCode"
exit $exitCode
