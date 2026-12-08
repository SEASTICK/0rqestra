# In-app update check (see .github/workflows/windows-update-check.yml).
# Installs an older Orqestra Dev and customer app Orqestra from real installers, then lets each app update itself
# from its own real update feed, the way a person does: the app's own check at start offers the new version, and
# "Restart now" is clicked in the window. Also checks Settings -> Updates and a failed check with the feed blocked.
# Writes report.md; fails on any FAIL.
param([Parameter(Mandatory)] [string]$Downloads, [Parameter(Mandatory)] [string]$Probe, [Parameter(Mandatory)] [string]$Shots,
  [string]$DevExpected = "", [string]$ComExpected = "")
$ErrorActionPreference = "Stop"
$Downloads = (Resolve-Path $Downloads).Path
$Probe = (Resolve-Path $Probe).Path
New-Item -ItemType Directory -Force $Shots | Out-Null
$Shots = (Resolve-Path $Shots).Path
$Drive = Join-Path $PSScriptRoot "windows-update-drive.mjs"
$Hosts = "$env:SystemRoot\System32\drivers\etc\hosts"
$FeedHost = "seastick.github.io"
$report = New-Object System.Collections.Generic.List[string]
$script:failures = 0

function Say([string]$text) { $report.Add($text); Write-Host $text }
function Check([bool]$ok, [string]$what) {
  if ($ok) { Say "- PASS $what" } else { Say "- **FAIL** $what"; $script:failures++ }
}

function Installs {
  Get-ChildItem "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue |
    ForEach-Object { Get-ItemProperty $_.PSPath } |
    Where-Object { $_.DisplayName -match "rqestra" } |
    ForEach-Object {
      $folder = $_.InstallLocation
      if (-not $folder -and $_.UninstallString) { $folder = Split-Path -Parent ([regex]::Match($_.UninstallString, '^"?([^"]+\.exe)').Groups[1].Value) }
      [pscustomobject]@{ Key = $_.PSChildName; Name = $_.DisplayName; Version = $_.DisplayVersion; Folder = $folder }
    }
}

function Packed([string]$folder) {
  # While an installer replaces the files, app.asar can be missing or locked for a moment.
  $text = ""
  try { $text = [IO.File]::ReadAllText((Join-Path $folder "resources\app.asar"), [Text.Encoding]::GetEncoding(28591)) } catch { $text = "" }
  $pick = { param($pattern) $m = [regex]::Match($text, $pattern); if ($m.Success) { $m.Groups[1].Value } else { "" } }
  [pscustomobject]@{
    Flavor = (& $pick '"flavor":\s*"(\w+)"')
    Channel = (& $pick '"channel":\s*"(\w+)"')
    Feed = (& $pick '"feedUrl":\s*"([^"]+)"')
  }
}

function Find-Install([string]$flavor) {
  foreach ($i in Installs) {
    if (((Packed $i.Folder).Flavor -eq "commercial") -eq ($flavor -eq "commercial")) { return $i }
  }
  return $null
}

function AppExe([string]$folder) {
  Get-ChildItem $folder -Filter *.exe | Where-Object { $_.Name -notmatch "^Uninstall" } | Select-Object -First 1 -ExpandProperty FullName
}

function Running([string]$folder) {
  $f = $folder.TrimEnd([char]92)
  @(Get-Process | Where-Object { $_.Path -and (Split-Path -Parent $_.Path) -eq $f })
}

function Stop-App([string]$folder) {
  Running $folder | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3
}

# Closes the window the way a person does, so the app writes its storage to disk (a forced stop can lose it).
function Close-App([string]$folder) {
  foreach ($p in Running $folder) { if ($p.MainWindowHandle -ne 0) { $null = $p.CloseMainWindow() } }
  $deadline = (Get-Date).AddSeconds(30)
  while ((Running $folder).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 1 }
  $left = (Running $folder).Count
  Stop-App $folder
  return $left -eq 0
}

function Start-App([string]$folder, [int]$port) {
  $null = Start-Process -FilePath (AppExe $folder) -ArgumentList "--remote-debugging-port=$port" -PassThru
}

function Drive([int]$port, [string]$action) {
  $out = node $Drive $Probe $port $action $Shots
  if ($LASTEXITCODE -ne 0) { throw "drive $action on port $port failed" }
  $line = $out | Select-Object -Last 1
  Write-Host $line
  $line | ConvertFrom-Json
}

function Install([string]$file) {
  $p = Start-Process -FilePath (Join-Path $Downloads $file) -ArgumentList @("/S") -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "$file exited with $($p.ExitCode)" }
  Start-Sleep -Seconds 3
}

function Block-Feed([bool]$on) {
  $lines = @(Get-Content $Hosts | Where-Object { $_ -notmatch [regex]::Escape($FeedHost) })
  if ($on) { $lines += "127.0.0.1 $FeedHost" }
  Set-Content -Path $Hosts -Value $lines
  ipconfig /flushdns | Out-Null
}

function Text($value) { ($value | ConvertTo-Json -Compress -Depth 5) }

# Lets one installed app update itself from its own feed and checks what it keeps.
function Update-InApp([string]$flavor, [int]$port, [string]$expected) {
  $i = Find-Install $flavor
  $other = Find-Install $(if ($flavor -eq "commercial") { "dev" } else { "commercial" })
  $name = if ($flavor -eq "commercial") { "The customer app" } else { "Orqestra Dev" }
  $before = $i.Version
  Start-App $i.Folder $port
  $seen = Drive $port "state"
  Stop-App $i.Folder
  Start-App $i.Folder $port
  $r = Drive $port "install"
  Say "$name $before, offer from its own check at start: $(Text $r.offer)"
  Check ($r.offer -and $r.offer.title -match "A new version is available") "$($name): its own check at start (automatic updates on) offers a new version, downloaded and verified"
  if ($expected) { Check ($r.offer.title -match [regex]::Escape("v$expected")) "$($name): the offer is v$expected from its own feed" }
  Check ([bool]$r.clicked) "$($name): Restart now is clicked in the window"
  Say "After the click: $(Text $r.installing)"
  # The app closes, the installer runs with --updated /S, and the installer starts the app again.
  $deadline = (Get-Date).AddMinutes(6)
  $now = $null
  while ((Get-Date) -lt $deadline) {
    $found = Find-Install $flavor
    if ($found) { $now = $found }
    if ($now -and $now.Version -ne $before -and (Running $i.Folder).Count -gt 0) { break }
    Start-Sleep -Seconds 3
  }
  Check ($now.Version -ne $before) "$($name): updated in place by the app itself ($before -> $($now.Version))"
  Check ($now.Folder -eq $i.Folder) "$($name): same install folder after the update"
  Check ((Running $i.Folder).Count -gt 0) "$($name): started again by itself after the update"
  Start-Sleep -Seconds 5
  Stop-App $i.Folder
  Start-App $i.Folder $port
  $after = Drive $port "state"
  Stop-App $i.Folder
  Say "Stored before: $(Text $seen.stored)"
  Say "Stored after: $(Text $after.stored)"
  Check ($after.stored.version -eq $now.Version) "$($name): the window reports the new version ($($after.stored.version))"
  Check ($after.stored.marker -eq $seen.stored.marker -and $seen.stored.marker) "$($name): data in the app's storage is kept"
  Check ($after.stored.theme -eq "dark") "$($name): settings are kept (theme dark)"
  # Projects are compared by id: a release may rename a built-in project (0.2.7 renamed "Ask anything" to "Chats").
  $ids = { param($list) (@($list) | ForEach-Object { ($_ -split ":", 2)[0] }) -join "|" }
  Check ((& $ids $after.stored.projects) -eq (& $ids $seen.stored.projects)) "$($name): projects are kept ($($seen.stored.projects.Count))"
  Check ($after.stored.flavor -eq $flavor) "$($name): it is still the same app ($($after.stored.flavor))"
  $p = Packed $i.Folder
  Say "Update config after: channel $($p.Channel), feed $($p.Feed)"
  if ($flavor -eq "commercial") {
    Check ($p.Channel -eq "commercial" -and $p.Feed -like "*/commercial") "$($name): still on its own channel and feed"
  } else {
    Check ($p.Channel -eq "stable" -and $p.Feed -notlike "*/commercial" -and $p.Feed -notlike "*/test") "$($name): still on the stable channel and root feed"
  }
  if ($other) {
    $o = Find-Install $(if ($flavor -eq "commercial") { "dev" } else { "commercial" })
    Check ($o.Version -eq $other.Version -and $o.Folder -eq $other.Folder) "The other app is untouched ($($o.Name) $($o.Version))"
  }
}

Say "## In-app update check"
Say ""
Say "Runner: $([Environment]::OSVersion.VersionString)."

# 1. Both older versions installed, each with data that must survive.
Install "dev_old.exe"
Install "com_old.exe"
$dev = Find-Install "dev"; $com = Find-Install "commercial"
Check ($dev -and $com -and $dev.Folder -ne $com.Folder) "Both apps installed, in separate folders ($($dev.Version), $($com.Version))"
# The feed is blocked while seeding, so no update is offered yet: closing an offer would put it off for a day.
Block-Feed $true
try {
  foreach ($pair in @(@($dev, 9301), @($com, 9302))) {
    Start-App $pair[0].Folder $pair[1]
    $s = Drive $pair[1] "seed"
    Say "Seeded $($pair[0].Name): $(Text $s.stored)"
    Check ($s.stored.marker -and $s.stored.theme -eq "dark" -and -not $s.dialog) "$($pair[0].Name): marker and theme saved, no update offered while the feed is blocked"
    Check (Close-App $pair[0].Folder) "$($pair[0].Name): closes normally"
    Start-App $pair[0].Folder $pair[1]
    $s = Drive $pair[1] "state"
    Check ($s.stored.marker -and $s.stored.theme -eq "dark") "$($pair[0].Name): marker and theme are still there after a normal restart"
    Stop-App $pair[0].Folder
  }
} finally {
  Block-Feed $false
}
$cp = Packed $com.Folder
Say "Customer app update config: channel $($cp.Channel), feed $($cp.Feed)"

# 2. A failed check: the feed host is blocked. The person sees what went wrong, and Settings stays open.
Block-Feed $true
try {
  Start-App $com.Folder 9302
  $f = Drive 9302 "settings"
  Stop-App $com.Folder
} finally {
  Block-Feed $false
}
Say "Customer app, feed blocked: $(Text $f)"
Check ($f.switchShown -and $f.switchOn) "Settings -> Updates shows the Automatic updates switch, on by default"
Check ([bool]$f.checkEnabled) "Check for updates is available in the installed customer app"
Check ($f.dialog -and $f.dialog.title -eq "Update check failed" -and $f.dialog.text -match "Could not check") "A failed check says so: '$($f.dialog.title)': $($f.dialog.text) $($f.dialog.detail)"
Check ([bool]$f.settingsBehindDialog -and [bool]$f.dialogAbove) "Settings stays open behind the update dialog"
Check (-not $f.afterClose.dialog -and $f.afterClose.settings -and $f.afterClose.onUpdatesTab) "Close returns to Settings -> Updates"

# 3. Each app updates itself from its own feed.
Update-InApp "commercial" 9302 $ComExpected
Update-InApp "dev" 9301 $DevExpected

# 4. The updated customer app: a manual check now finds nothing newer.
$com = Find-Install "commercial"
Start-App $com.Folder 9302
$c = Drive 9302 "settings"
Stop-App $com.Folder
Say "Customer app after the update, Check for updates: $(Text $c)"
Check ($c.switchShown -and $c.switchOn) "After the update: Automatic updates is still on"
Check ($c.dialog -and $c.dialog.text -match "latest version") "After the update: Check for updates says it is the latest version"
Check ([bool]$c.settingsBehindDialog -and $c.afterClose.settings) "After the update: Settings stays open behind the dialog and after Close"

Say ""
Say "**$script:failures check(s) failed.**"
$report | Set-Content report.md
if ($script:failures -gt 0) { exit 1 }
