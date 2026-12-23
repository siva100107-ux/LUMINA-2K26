param(
  [string]$TaskName = 'LUMINA 2K26 Local Emulator Backup',
  [string]$At = '23:00'
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$runner = Join-Path $PSScriptRoot 'run-backup.ps1'
$logDir = Join-Path $repoRoot 'backups\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$installLog = Join-Path $logDir 'scheduler-install.log'

function Write-InstallLog {
  param([string]$Message)
  $line = "[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-ddTHH:mm:ssK'), $Message
  Add-Content -Path $installLog -Value $line -Encoding UTF8
}

if (-not (Test-Path -LiteralPath $runner)) {
  throw "Backup runner not found: $runner"
}

$parsedTime = [datetime]::ParseExact($At, 'HH:mm', [System.Globalization.CultureInfo]::InvariantCulture)
$start = (Get-Date).Date.AddHours($parsedTime.Hour).AddMinutes($parsedTime.Minute)
if ($start -le (Get-Date)) { $start = $start.AddDays(1) }
$startBoundary = $start.ToString('yyyy-MM-ddTHH:mm:ss')
$userId = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }

$escapedRunner = [System.Security.SecurityElement]::Escape($runner)
$escapedRoot = [System.Security.SecurityElement]::Escape($repoRoot)
$escapedUser = [System.Security.SecurityElement]::Escape($userId)

$taskXml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>LUMINA 2K26 automatic daily local emulator backup (demo-lumina-2k26) to D:\lumina\backups. Runs daily at 23:00 IST and when available after startup if missed. Production backup remains disabled.</Description>
    <URI>\$([System.Security.SecurityElement]::Escape($TaskName))</URI>
  </RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <StartBoundary>$startBoundary</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByDay>
        <DaysInterval>1</DaysInterval>
      </ScheduleByDay>
    </CalendarTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>$escapedUser</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT4H</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT5M</Interval>
      <Count>2</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>powershell.exe</Command>
      <Arguments>-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$escapedRunner" -Target emulator -Mode daily -Trigger scheduler</Arguments>
      <WorkingDirectory>$escapedRoot</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@

$tempXml = Join-Path ([System.IO.Path]::GetTempPath()) ("lumina-backup-task-{0}.xml" -f [guid]::NewGuid().ToString('N'))
try {
  [System.IO.File]::WriteAllText($tempXml, $taskXml, [System.Text.Encoding]::Unicode)
  $createOutput = & schtasks.exe /Create /TN $TaskName /XML $tempXml /F 2>&1
  $createExit = $LASTEXITCODE
  if ($createExit -ne 0) {
    Write-InstallLog "FAILED register task '$TaskName' exit=$createExit output=$($createOutput -join ' ')"
    throw "Failed to register scheduled task: $($createOutput -join ' ')"
  }
  Write-InstallLog "REGISTERED task '$TaskName' dailyAt=$At nextRun=$startBoundary user=$userId runner=$runner"
  Write-Output "Registered scheduled task: $TaskName"
  Write-Output "Daily time: $At local time (machine timezone: $((Get-TimeZone).Id))"
  Write-Output "Next run boundary: $startBoundary"
  Write-Output 'Settings: StartWhenAvailable=true, MultipleInstancesPolicy=IgnoreNew'
  & schtasks.exe /Query /TN $TaskName /FO LIST /V | Select-String -Pattern 'TaskName|Status|Next Run Time|Schedule Type|Start Time|Days|Task To Run|Start In|Run As User' | ForEach-Object { $_.Line }
} finally {
  if (Test-Path -LiteralPath $tempXml) { Remove-Item -LiteralPath $tempXml -Force -ErrorAction SilentlyContinue }
}
