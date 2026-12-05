# Windows install check (see .github/workflows/windows-install-check.yml).
# Installs Orqestra Dev and the customer app Orqestra from real installers, then updates each, and checks after every
# step that the two apps stay apart and that Orqestra Dev's data is untouched. Writes report.md; fails on any FAIL.
param([Parameter(Mandatory)] [string]$Downloads, [Parameter(Mandatory)] [string]$Probe, [string]$DevShortcut = "", [string]$ComShortcut = "")
$ErrorActionPreference = "Stop"
$Downloads = (Resolve-Path $Downloads).Path
$Probe = (Resolve-Path $Probe).Path
$ProbeScript = Join-Path $PSScriptRoot "windows-probe.mjs"
$report = New-Object System.Collections.Generic.List[string]
$script:failures = 0

function Say([string]$text) { $report.Add($text); Write-Host $text }
function Check([bool]$ok, [string]$what) {
  if ($ok) { Say "- PASS $what" } else { Say "- **FAIL** $what"; $script:failures++ }
}

# Installed apps, from the uninstall entries the installers write.
function Installs {
  Get-ChildItem "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue |
    ForEach-Object { Get-ItemProperty $_.PSPath } |
    Where-Object { $_.DisplayName -match "rqestra" } |
    ForEach-Object {
      # electron-builder's per-user entry may leave out InstallLocation; the uninstaller sits in the install folder.
      $folder = $_.InstallLocation
      if (-not $folder -and $_.UninstallString) { $folder = Split-Path -Parent ([regex]::Match($_.UninstallString, '^"?([^"]+\.exe)').Groups[1].Value) }
      [pscustomobject]@{ Key = $_.PSChildName; Name = $_.DisplayName; Version = $_.DisplayVersion; Folder = $folder; Uninstall = $_.UninstallString }
    }
}

# What a build is, read from the files packed in its app.asar (they are stored uncompressed).
function Packed([string]$folder) {
  $asar = Join-Path $folder "resources\app.asar"
  $text = [IO.File]::ReadAllText($asar, [Text.Encoding]::GetEncoding(28591))
  $pick = { param($pattern) $m = [regex]::Match($text, $pattern); if ($m.Success) { $m.Groups[1].Value } else { "" } }
  [pscustomobject]@{
    Flavor = (& $pick '"flavor":\s*"(\w+)"')
    Backend = (& $pick '"supabaseUrl":\s*"([^"]+)"')
    Feed = (& $pick '"feedUrl":\s*"([^"]+)"')
  }
}

function AppExe([string]$folder) {
  Get-ChildItem $folder -Filter *.exe | Where-Object { $_.Name -notmatch "^Uninstall" } | Select-Object -First 1 -ExpandProperty FullName
}

function DataFolders {
  Get-ChildItem $env:APPDATA -Directory -Recurse -Depth 1 -ErrorAction SilentlyContinue |
    Where-Object { Test-Path (Join-Path $_.FullName "Local Storage") } | ForEach-Object { $_.FullName }
}

function Shortcuts {
  $shell = New-Object -ComObject WScript.Shell
  $places = @("$env:APPDATA\Microsoft\Windows\Start Menu\Programs", [Environment]::GetFolderPath("Desktop"))
  foreach ($place in $places) {
    Get-ChildItem $place -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "rqestra" } |
      ForEach-Object { [pscustomobject]@{ Link = $_.FullName; Target = $shell.CreateShortcut($_.FullName).TargetPath } }
  }
}

function Start-App([string]$exe, [int]$port) {
  Start-Process -FilePath $exe -ArgumentList "--remote-debugging-port=$port" -PassThru
}

function Probe-App([int]$port) {
  $out = node $ProbeScript $Probe $port
  if ($LASTEXITCODE -ne 0) { throw "probe on port $port failed" }
  $out | Select-Object -Last 1 | ConvertFrom-Json
}

function Stop-Apps {
  Get-Process | Where-Object { $_.Path -and $_.Path -like "$env:LOCALAPPDATA\Programs\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3
}

function Install([string]$file, [bool]$update) {
  $argList = if ($update) { @("--updated", "/S") } else { @("/S") }
  $p = Start-Process -FilePath (Join-Path $Downloads $file) -ArgumentList $argList -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "$file exited with $($p.ExitCode)" }
  Start-Sleep -Seconds 3
}

function Find-Install([string]$flavor) {
  foreach ($i in Installs) {
    $isCommercial = (Packed $i.Folder).Flavor -eq "commercial"
    if (($flavor -eq "commercial") -eq $isCommercial) { return $i }
  }
  return $null
}

function Describe([string]$step) {
  Say ""
  Say "### $step"
  Say ""
  Say "| App | Version | Install folder | Program | Uninstall entry | Backend | Update feed |"
  Say "|---|---|---|---|---|---|---|"
  foreach ($i in Installs) {
    $p = Packed $i.Folder
    $exeName = Split-Path -Leaf (AppExe $i.Folder)
    Say "| $($i.Name) ($($p.Flavor)) | $($i.Version) | $($i.Folder) | $exeName | $($i.Key) | $($p.Backend) | $($p.Feed) |"
  }
  Say ""
  Say "Shortcuts:"
  foreach ($s in Shortcuts) { Say "- $($s.Link) -> $($s.Target)" }
  Say ""
}

# Both apps running at the same time: each shows its own name, and they are separate processes with separate data.
function Run-Both([string]$step) {
  $dev = Find-Install "dev"; $com = Find-Install "commercial"
  $before = @(DataFolders)
  $pd = Start-App (AppExe $dev.Folder) 9301
  $pc = Start-App (AppExe $com.Folder) 9302
  $d = Probe-App 9301
  $c = Probe-App 9302
  Say "Orqestra Dev window: title '$($d.title)', Dev badge $($d.devBadge), app says '$($d.info.flavor)' / '$($d.info.flavorName)' $($d.info.appVersion)"
  Say "Orqestra window: title '$($c.title)', Dev badge $($c.devBadge), app says '$($c.info.flavor)' / '$($c.info.flavorName)' $($c.info.appVersion)"
  Check ($d.title -eq "Orqestra Dev" -and $d.devBadge -and $d.info.flavor -eq "dev") "$($step): Orqestra Dev is called Orqestra Dev and shows the Dev badge"
  Check ($c.title -eq "Orqestra" -and -not $c.devBadge -and $c.info.flavor -eq "commercial") "$($step): the customer app is called Orqestra, without the Dev badge"
  $running = @(Get-Process | Where-Object { $_.Path -and $_.Path -like "$env:LOCALAPPDATA\Programs\*" } | ForEach-Object { Split-Path -Parent $_.Path } | Sort-Object -Unique)
  $devFolder = $dev.Folder.TrimEnd([char]92); $comFolder = $com.Folder.TrimEnd([char]92)
  Check (($running -contains $devFolder) -and ($running -contains $comFolder)) "$($step): both apps run at the same time, each from its own folder"
  $after = @(DataFolders)
  $list = $after -join ", "
  Say "Data folders: $list"
  Stop-Apps
  return $after
}

Say "## Windows install check"
Say ""
$names = (Get-ChildItem $Downloads -Filter *.exe | ForEach-Object Name) -join ", "
Say "Runner: $([Environment]::OSVersion.VersionString). Installers: $names."

# 1. Orqestra Dev alone, as Philip has it today, with data that must survive.
Install "dev_old.exe" $false
Installs | Format-List | Out-String | Write-Host
$dev = Find-Install "dev"
Check ($null -ne $dev) "Orqestra Dev installs"
$before = @(DataFolders)
$pd = Start-App (AppExe $dev.Folder) 9301
$d = Probe-App 9301
Stop-Apps
$devData = @(DataFolders | Where-Object { $before -notcontains $_ })[0]
if (-not $devData) { $devData = @(DataFolders)[0] }
Check ([bool]$devData) "Orqestra Dev creates its data folder ($devData)"
$marker = Join-Path $devData "install-check-marker.txt"
"Orqestra Dev data that must survive" | Set-Content $marker
Describe "1. Orqestra Dev $($dev.Version) installed"

# 2. The customer app installed next to it.
Install "com_old.exe" $false
$com = Find-Install "commercial"
Check ($null -ne $com) "The customer app installs"
Check ($com.Folder -ne $dev.Folder) "Separate install folders"
Check ($com.Key -ne $dev.Key) "Separate uninstall entries"
Check ((AppExe $com.Folder) -ne (AppExe $dev.Folder)) "Separate programs"
Check ((Packed $dev.Folder).Backend -ne (Packed $com.Folder).Backend) "Separate backends"
Check ((Packed $dev.Folder).Feed -ne (Packed $com.Folder).Feed) "Separate update feeds"
Check ((Packed $com.Folder).Feed -like "*/commercial") "The customer app looks for updates only under /commercial"
Check ((Packed $com.Folder).Backend -notmatch "wlwspolislzdkdqukdfd") "The customer app never uses the Dev backend"
Check (Test-Path $marker) "Orqestra Dev's data is untouched after installing the customer app"
Describe "2. The customer app $($com.Version) installed next to it"
$folders = Run-Both "Fresh install"
$comData = @($folders | Where-Object { $_ -ne $devData })
Check ($comData.Count -ge 1) "The customer app has its own data folder ($($comData -join ', '))"
$shortcuts = @(Shortcuts)
$devPattern = $dev.Folder.TrimEnd([char]92) + "\*"
$comPattern = $com.Folder.TrimEnd([char]92) + "\*"
$devLinks = @($shortcuts | Where-Object { $_.Target -like $devPattern }).Count
$comLinks = @($shortcuts | Where-Object { $_.Target -like $comPattern }).Count
Check ($devLinks -ge 1 -and $comLinks -ge 1) "Each app has its own shortcut, pointing to its own program"

# 3. Orqestra Dev updates itself (the app runs the installer with --updated /S).
Install "dev_new.exe" $true
$dev2 = Find-Install "dev"; $com2 = Find-Install "commercial"
Check ($dev2.Folder -eq $dev.Folder) "Orqestra Dev updates in place ($($dev.Version) -> $($dev2.Version))"
Check ($com2.Folder -eq $com.Folder -and $com2.Version -eq $com.Version -and (Test-Path (AppExe $com.Folder))) "The customer app is untouched by Orqestra Dev's update"
Check (Test-Path $marker) "Orqestra Dev's data survives its update"
Describe "3. Orqestra Dev updated"
$null = Run-Both "After Orqestra Dev's update"

# 4. The customer app updates itself.
Install "com_new.exe" $true
$dev3 = Find-Install "dev"; $com3 = Find-Install "commercial"
Check ($com3.Folder -eq $com.Folder) "The customer app updates in place ($($com.Version) -> $($com3.Version))"
Check ($dev3.Folder -eq $dev.Folder -and $dev3.Version -eq $dev2.Version -and (Test-Path (AppExe $dev.Folder))) "Orqestra Dev is untouched by the customer app's update"
Check (Test-Path $marker) "Orqestra Dev's data survives the customer app's update"
Describe "4. The customer app updated"
$null = Run-Both "After the customer app's update"

# Shortcuts after both updates: each points to its own program, and none is left behind under an old name.
$devPattern = $dev.Folder.TrimEnd([char]92) + "\*"
$comPattern = $com.Folder.TrimEnd([char]92) + "\*"
$all = @(Shortcuts)
$devLinks = @($all | Where-Object { $_.Target -like $devPattern })
$comLinks = @($all | Where-Object { $_.Target -like $comPattern })
Check ($devLinks.Count -eq 2 -and $comLinks.Count -eq 2) "After both updates: one Start menu and one desktop shortcut per app ($($devLinks.Count) and $($comLinks.Count))"
Check ($all.Count -eq $devLinks.Count + $comLinks.Count) "After both updates: no shortcut points anywhere else"
if ($DevShortcut) {
  $names = @($devLinks | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_.Link) } | Sort-Object -Unique)
  Check ($names.Count -eq 1 -and $names[0] -eq $DevShortcut) "Orqestra Dev's shortcuts are called '$DevShortcut' (found: $($names -join ', '))"
}
if ($ComShortcut) {
  $names = @($comLinks | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_.Link) } | Sort-Object -Unique)
  Check ($names.Count -eq 1 -and $names[0] -eq $ComShortcut) "The customer app's shortcuts are called '$ComShortcut' (found: $($names -join ', '))"
}

Say ""
Say "**$script:failures check(s) failed.**"
$report | Set-Content report.md
if ($script:failures -gt 0) { exit 1 }
