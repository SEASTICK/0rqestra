<#
  Tests setup-github-environments.ps1 on Windows without network, credentials or real GitHub changes.
  gh, ssh and ssh-keygen are replaced by the fakes in .\fakes (Node scripts); all "GitHub" state is a
  JSON file per test case. Runs under Windows PowerShell 5.1 and PowerShell 7 (the script is started with the
  same PowerShell that runs this file). Exit code 0 when every check passes.
#>
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path (Split-Path -Parent $here) 'setup-github-environments.ps1'
$psExe = (Get-Process -Id $PID).Path
$fakes = Join-Path $here 'fakes'
$root = Join-Path ([IO.Path]::GetTempPath()) ('orq-ps-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$failures = New-Object System.Collections.ArrayList
$checks = 0
$fakeVars = @('FAKE_GH_STATE', 'FAKE_LOG', 'FAKE_GH_FAIL', 'FAKE_GH_LOGIN', 'FAKE_GH_SIGNED_OUT', 'FAKE_GH_NOT_ADMIN',
  'FAKE_GH_NO_REVIEWERS', 'FAKE_GH_NO_BRANCH_POLICY', 'FAKE_GH_EXTRA_BRANCH', 'FAKE_HOSTKEY', 'FAKE_SSH')
$scanLine = '201.79.3.175 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFAKEHOSTKEY'

Write-Host "PowerShell $($PSVersionTable.PSVersion) ($($PSVersionTable.PSEdition)) at $psExe"

function Check([string]$Case, [bool]$Condition, [string]$Text) {
  $script:checks++
  if ($Condition) { Write-Host "  ok   $Text" }
  else { Write-Host "  FAIL $Text" -ForegroundColor Red; [void]$failures.Add("${Case}: $Text") }
}

function New-Case([string]$Name) {
  $dir = Join-Path $root $Name
  $c = @{ Name = $Name; Dir = $dir; Gh = (Join-Path $dir 'gh-state.json'); Log = (Join-Path $dir 'calls.log')
    State = (Join-Path $dir 'keys'); Temp = (Join-Path $dir 'temp') }
  New-Item -ItemType Directory -Path $dir, $c.Temp | Out-Null
  return $c
}

function Invoke-Setup($Case, [string[]]$ExtraArgs = @(), [hashtable]$Vars = @{}, [string]$IcaclsDir) {
  Write-Host ''
  Write-Host "-- $($Case.Name) $($ExtraArgs -join ' ')" -ForegroundColor Cyan
  if (Test-Path -LiteralPath $Case.Log) { Remove-Item -LiteralPath $Case.Log }
  $saved = @{ PATH = $env:PATH; TEMP = $env:TEMP; TMP = $env:TMP }
  foreach ($v in $fakeVars) { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
  $env:FAKE_GH_STATE = $Case.Gh
  $env:FAKE_LOG = $Case.Log
  foreach ($k in $Vars.Keys) { Set-Item "Env:$k" $Vars[$k] }
  $env:PATH = (@($IcaclsDir, $fakes) | Where-Object { $_ }) -join ';'
  $env:PATH += ';' + $saved.PATH
  $env:TEMP = $Case.Temp
  $env:TMP = $Case.Temp
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & $psExe -NoProfile -ExecutionPolicy Bypass -File $script -StateDir $Case.State @ExtraArgs 2>&1 | Out-String
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $old
    $env:PATH = $saved.PATH; $env:TEMP = $saved.TEMP; $env:TMP = $saved.TMP
    foreach ($v in $fakeVars) { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
  }
  Write-Host ($output.TrimEnd() -replace '(?m)^', '   | ')
  return @{ Code = $code; Output = $output; Calls = @(Get-Calls $Case) }
}

function Get-Calls($Case) {
  if (-not (Test-Path -LiteralPath $Case.Log)) { return @() }
  return @(Get-Content -LiteralPath $Case.Log | Where-Object { $_ } | ForEach-Object { $_ | ConvertFrom-Json })
}
function Get-GhState($Case) {
  if (-not (Test-Path -LiteralPath $Case.Gh)) { return $null }
  return (Get-Content -LiteralPath $Case.Gh -Raw | ConvertFrom-Json)
}
function Get-Secret($Case, [string]$EnvName, [string]$Name) {
  $s = Get-GhState $Case
  if (-not $s) { return $null }
  $e = $s.secrets.PSObject.Properties[$EnvName]
  if (-not $e) { return $null }
  $p = $e.Value.PSObject.Properties[$Name]
  if ($p) { return $p.Value } else { return $null }
}
function Get-KeyState($Case, [string]$EnvName) {
  $f = Join-Path $Case.State "$EnvName.json"
  if (-not (Test-Path -LiteralPath $f)) { return $null }
  return (Get-Content -LiteralPath $f -Raw | ConvertFrom-Json)
}
function Get-KeygenCount($Run) { return @($Run.Calls | Where-Object { $_.tool -eq 'ssh-keygen' -and $_.args -notcontains '-l' }).Count }
function Test-NoLeftovers($Case) {
  return (@(Get-ChildItem -LiteralPath $Case.Temp -Force).Count -eq 0)
}
function Test-NoPrivateKeyShown($Run) { return ($Run.Output -cnotmatch 'BEGIN OPENSSH|FAKE-PRIVATE') }
function Check-StoppedBeforeKeys([string]$Name, $Case, $Run, [string]$Expect) {
  Check $Name ($Run.Code -eq 1) 'exits with code 1'
  Check $Name ($Run.Output -match [regex]::Escape($Expect)) "says: $Expect"
  Check $Name ((Get-KeygenCount $Run) -eq 0) 'generated no key'
  Check $Name ($null -eq (Get-Secret $Case 'live-dev' 'LIVE_ENV_DEPLOY_KEY') -and $null -eq (Get-Secret $Case 'live-commercial' 'LIVE_ENV_DEPLOY_KEY')) 'stored no deploy key'
  Check $Name (Test-NoLeftovers $Case) 'left no temporary files'
}

try {
  # 1. Happy path ------------------------------------------------------------------------------------------
  $n = 'happy'; $c = New-Case $n
  $r = Invoke-Setup $c
  Check $n ($r.Code -eq 0) 'exits with code 0'
  $gs = Get-GhState $c
  foreach ($e in 'live-dev', 'live-commercial') {
    $envState = $gs.environments.$e
    Check $n ($envState.deployment_branch_policy.custom_branch_policies -eq $true -and $envState.deployment_branch_policy.protected_branches -eq $false) "$e limited to selected branches"
    Check $n ((@($envState.branchPolicies) -join ',') -eq 'main') "$e allows exactly main"
    $deploy = Get-Secret $c $e 'LIVE_ENV_DEPLOY_KEY'
    Check $n ($null -ne $deploy -and $deploy.value -match 'BEGIN OPENSSH PRIVATE KEY') "$e got the private key through stdin"
    $known = Get-Secret $c $e 'LIVE_ENV_KNOWN_HOSTS'
    Check $n ($null -ne $known -and $known.value.Trim() -eq $scanLine) "$e got the verified host key"
    $ks = Get-KeyState $c $e
    Check $n ($null -ne $ks -and $ks.secretUpdatedAt -eq $deploy.updatedAt) "$e public key saved with the secret's timestamp"
    Check $n ($null -ne $ks -and $r.Output.Contains($ks.publicKey)) "$e public key printed"
    Check $n (-not (Test-Path -LiteralPath (Join-Path $c.State "$e.pending.json"))) "$e has no pending file"
  }
  Check $n ((@($gs.environments.'live-commercial'.reviewers | ForEach-Object { $_.id }) -join ',') -eq '4242') 'live-commercial requires SEASTICK (id 4242)'
  Check $n ($gs.environments.'live-commercial'.prevent_self_review -eq $false) 'live-commercial allows SEASTICK to approve own runs'
  Check $n ((@($gs.environments.'live-dev'.reviewers).Count) -eq 0) 'live-dev has no reviewer'
  Check $n ($r.Output -match 'DEV_DEPLOY_PUBKEY' -and $r.Output -match 'COMMERCIAL_DEPLOY_PUBKEY') 'prints both labels'
  Check $n (Test-NoPrivateKeyShown $r) 'never prints a private key'
  Check $n (Test-NoLeftovers $c) 'temporary folder removed'
  Check $n ((Get-KeygenCount $r) -eq 2) 'generated two keys'
  # Order: every environment read-back, the host key scan and both known_hosts uploads come before the first key.
  $idx = 0; $firstKey = -1; $lastBefore = -1
  foreach ($call in $r.Calls) {
    $a = @($call.args)
    if ($call.tool -eq 'ssh-keygen' -and $a -notcontains '-l' -and $firstKey -lt 0) { $firstKey = $idx }
    if (($call.tool -eq 'gh' -and ($a -contains 'LIVE_ENV_KNOWN_HOSTS' -or ($a[0] -eq 'api' -and ($a -join ' ') -match 'environments'))) -or $call.tool -eq 'ssh' -or ($call.tool -eq 'ssh-keygen' -and $a -contains '-l')) { $lastBefore = $idx }
    $idx++
  }
  Check $n ($firstKey -gt $lastBefore -and $lastBefore -ge 0) 'protection, host key and known_hosts all happen before the first key'
  $happyKeys = @{ dev = (Get-KeyState $c 'live-dev'); com = (Get-KeyState $c 'live-commercial') }
  if ($null -eq $happyKeys.dev -or $null -eq $happyKeys.com) { throw 'The happy path failed; the remaining cases depend on it.' }

  # 2. Running again reuses the stored keys -----------------------------------------------------------------
  $n = 'happy-rerun'
  $r = Invoke-Setup $c
  Check $n ($r.Code -eq 0) 'exits with code 0'
  Check $n ((Get-KeygenCount $r) -eq 0) 'generated no new key'
  Check $n ((Get-Secret $c 'live-dev' 'LIVE_ENV_DEPLOY_KEY').updatedAt -eq $happyKeys.dev.secretUpdatedAt) 'live-dev secret untouched'
  Check $n ((Get-Secret $c 'live-commercial' 'LIVE_ENV_DEPLOY_KEY').updatedAt -eq $happyKeys.com.secretUpdatedAt) 'live-commercial secret untouched'
  Check $n ($r.Output.Contains($happyKeys.dev.publicKey) -and $r.Output.Contains($happyKeys.com.publicKey)) 'prints the same public keys'

  # 3. Secret changed outside the script -> stop ------------------------------------------------------------
  $n = 'secret-changed'
  $gs = Get-GhState $c
  $gs.secrets.'live-dev'.LIVE_ENV_DEPLOY_KEY.updatedAt = '2026-12-07T00:00:00.000Z'
  [IO.File]::WriteAllText($c.Gh, ($gs | ConvertTo-Json -Depth 10))
  $r = Invoke-Setup $c
  Check $n ($r.Code -eq 1) 'exits with code 1'
  Check $n ($r.Output -match 'changed after this script stored it') 'explains the changed secret'
  Check $n ((Get-KeygenCount $r) -eq 0) 'generated no key'
  Check $n ((Get-Secret $c 'live-commercial' 'LIVE_ENV_DEPLOY_KEY').updatedAt -eq $happyKeys.com.secretUpdatedAt) 'live-commercial secret untouched'

  # 4. Leftover pending file -> stop; -ReplaceKeys replaces both ----------------------------------------------
  $n = 'pending-left'
  $gs.secrets.'live-dev'.LIVE_ENV_DEPLOY_KEY.updatedAt = $happyKeys.dev.secretUpdatedAt
  [IO.File]::WriteAllText($c.Gh, ($gs | ConvertTo-Json -Depth 10))
  [IO.File]::WriteAllText((Join-Path $c.State 'live-commercial.pending.json'), '{"environment":"live-commercial","publicKey":"ssh-ed25519 AAAA pending"}')
  $r = Invoke-Setup $c
  Check $n ($r.Code -eq 1) 'exits with code 1'
  Check $n ($r.Output -match 'cut off') 'explains the interrupted run'
  Check $n ((Get-KeygenCount $r) -eq 0) 'generated no key'
  $n = 'replace-keys'
  $r = Invoke-Setup $c @('-ReplaceKeys')
  Check $n ($r.Code -eq 0) 'exits with code 0'
  Check $n ((Get-KeygenCount $r) -eq 2) 'generated two new keys'
  Check $n ((Get-KeyState $c 'live-dev').publicKey -ne $happyKeys.dev.publicKey) 'live-dev has a new public key'
  Check $n ((Get-KeyState $c 'live-commercial').publicKey -ne $happyKeys.com.publicKey) 'live-commercial has a new public key'
  Check $n (-not (Test-Path -LiteralPath (Join-Path $c.State 'live-commercial.pending.json'))) 'pending file cleared'
  Check $n (Test-NoPrivateKeyShown $r) 'never prints a private key'

  # 5. Upload of the second key fails, then a rerun finishes without touching the first ------------------------
  $n = 'upload-fails'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{ FAKE_GH_FAIL = 'secret-set:live-commercial:LIVE_ENV_DEPLOY_KEY' }
  Check $n ($r.Code -eq 1) 'exits with code 1'
  $dev = Get-KeyState $c 'live-dev'
  Check $n ($null -ne $dev) 'live-dev public key kept on disk'
  Check $n ($r.Output.Contains($c.State)) 'tells where the stored public keys are'
  Check $n ($null -eq (Get-KeyState $c 'live-commercial')) 'no live-commercial state'
  Check $n (-not (Test-Path -LiteralPath (Join-Path $c.State 'live-commercial.pending.json'))) 'no pending file after a known failure'
  Check $n (Test-NoLeftovers $c) 'private key and temporary folder removed'
  $n = 'upload-fails-rerun'
  $r = Invoke-Setup $c
  Check $n ($r.Code -eq 0) 'exits with code 0'
  Check $n ((Get-KeygenCount $r) -eq 1) 'generated only the missing key'
  Check $n ((Get-Secret $c 'live-dev' 'LIVE_ENV_DEPLOY_KEY').updatedAt -eq $dev.secretUpdatedAt) 'live-dev secret untouched'
  Check $n ($r.Output.Contains($dev.publicKey)) 'prints the live-dev public key from the first run'
  Check $n ($null -ne (Get-Secret $c 'live-commercial' 'LIVE_ENV_DEPLOY_KEY')) 'live-commercial key stored'

  # 6. An existing key this script did not record is never replaced automatically -----------------------------
  $n = 'foreign-secret'; $c = New-Case $n
  [IO.File]::WriteAllText($c.Gh, '{"environments":{},"secrets":{"live-dev":{"LIVE_ENV_DEPLOY_KEY":{"value":"old","updatedAt":"2026-12-05T10:00:00.000Z"}}},"counter":0}')
  $r = Invoke-Setup $c
  Check $n ($r.Code -eq 1) 'exits with code 1'
  Check $n ($r.Output -match 'did not record') 'explains the unknown key'
  Check $n ((Get-KeygenCount $r) -eq 0) 'generated no key'
  Check $n ((Get-Secret $c 'live-dev' 'LIVE_ENV_DEPLOY_KEY').value -eq 'old') 'existing secret untouched'

  # 7. Protection missing or wrong -> stop before any key -------------------------------------------------------
  $n = 'no-reviewers'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{ FAKE_GH_NO_REVIEWERS = '1' }
  Check-StoppedBeforeKeys $n $c $r 'no required reviewer'
  Check $n (@($r.Calls | Where-Object { $_.tool -eq 'ssh' }).Count -eq 0) 'did not even scan the host key'

  $n = 'no-branch-policy'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{ FAKE_GH_NO_BRANCH_POLICY = '1' }
  Check-StoppedBeforeKeys $n $c $r 'not limited to selected branches'

  $n = 'extra-branch'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{ FAKE_GH_EXTRA_BRANCH = 'feature/x' }
  Check-StoppedBeforeKeys $n $c $r 'it must allow exactly main'

  # 8. Host key -> stop before any key ---------------------------------------------------------------------------
  $n = 'hostkey-mismatch'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{ FAKE_HOSTKEY = 'bad' }
  Check-StoppedBeforeKeys $n $c $r 'host key fingerprint is'
  Check $n ($null -eq (Get-Secret $c 'live-dev' 'LIVE_ENV_KNOWN_HOSTS')) 'stored no known_hosts'

  $n = 'hostkey-unreachable'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{ FAKE_SSH = 'unreachable' }
  Check-StoppedBeforeKeys $n $c $r 'Could not read exactly one ed25519 host key'
  Check $n ($r.Output -match 'Connection timed out') 'shows what ssh said'

  # 9. Working folder permissions -> stop before any key ----------------------------------------------------------
  $n = 'icacls-fails'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{} (Join-Path $here 'fakes-icacls-fail')
  Check-StoppedBeforeKeys $n $c $r 'icacls could not restrict'
  Check $n (@($r.Calls | Where-Object { $_.tool -eq 'ssh' }).Count -eq 0) 'did not scan the host key'

  $n = 'icacls-noop'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{} (Join-Path $here 'fakes-icacls-noop')
  Check-StoppedBeforeKeys $n $c $r 'is not private'

  # 10. Sign-in --------------------------------------------------------------------------------------------------
  $n = 'wrong-login'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{ FAKE_GH_LOGIN = 'someone-else' }
  Check-StoppedBeforeKeys $n $c $r "signed in as 'someone-else'"
  Check $n ($null -eq (Get-GhState $c)) 'changed nothing on GitHub'

  $n = 'signed-out'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{ FAKE_GH_SIGNED_OUT = '1' }
  Check-StoppedBeforeKeys $n $c $r 'gh is not signed in'

  $n = 'not-admin'; $c = New-Case $n
  $r = Invoke-Setup $c @() @{ FAKE_GH_NOT_ADMIN = '1' }
  Check-StoppedBeforeKeys $n $c $r 'has no admin rights'
  Check $n ($null -eq (Get-GhState $c)) 'changed nothing on GitHub'
}
finally {
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ''
if ($failures.Count -gt 0) {
  Write-Host "$($failures.Count) of $checks checks failed:" -ForegroundColor Red
  $failures | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
  exit 1
}
Write-Host "All $checks checks passed." -ForegroundColor Green
exit 0
