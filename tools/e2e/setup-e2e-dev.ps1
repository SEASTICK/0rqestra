<#
.SYNOPSIS
  Sets up the two-user test against Orqestra Dev (docs/e2e-dev-setup.md) or, with -Target commercial, against
  Orqestra Commercial (docs/e2e-commercial.md) from Philip's computer, then starts it.

.DESCRIPTION
  In this order, stopping at the first problem:
    1. Checks that gh is installed and signed in with admin rights on the repository.
    2. Asks for the two test accounts' email addresses and passwords (passwords are typed hidden); with
       -ThirdAccount also a third (C), for the three-person Friends demo.
    3. Signs in to Orqestra Dev with each account, so a wrong password or an unconfirmed account is found now.
    4. Creates the GitHub environment e2e-dev (free) if it is missing, and stores the four values as its secrets.
       The values go from memory straight to gh's standard input: never on a command line, in a file or on screen.
    5. Starts the workflow "Two-user test (Orqestra Dev)" on main and prints where to follow it.
  Nothing else is changed: no database, no paid resource.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\tools\e2e\setup-e2e-dev.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\tools\e2e\setup-e2e-dev.ps1 -Target commercial

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\tools\e2e\setup-e2e-dev.ps1 -Target commercial -ThirdAccount
#>
[CmdletBinding()]
param(
  [string]$Repo = '0rqestra/0rqestra',
  [ValidateSet('dev', 'commercial')][string]$Target = 'dev',
  [string]$Environment = '',
  [switch]$NoStart,
  # Also asks for a third test account (C), for the three-person Friends demo. Stored as E2E_C_EMAIL / E2E_C_PASSWORD.
  [switch]$ThirdAccount
)

# Dev: the Dev test accounts, environment e2e-dev, workflow e2e-dev.yml. Commercial: the Commercial test accounts,
# environment e2e-commercial, workflow e2e-commercial.yml. The two never share accounts or secrets.
if ($Target -eq 'commercial') {
  $Backend = 'Orqestra Commercial'; $ConfigPath = 'tools/releasing/commercial-backend.json'; $Workflow = 'e2e-commercial.yml'; $Doc = 'docs/e2e-commercial.md'
  if (-not $Environment) { $Environment = 'e2e-commercial' }
} else {
  $Backend = 'Orqestra Dev'; $ConfigPath = 'apps/desktop/teams-config.json'; $Workflow = 'e2e-dev.yml'; $Doc = 'docs/e2e-dev-setup.md'
  if (-not $Environment) { $Environment = 'e2e-dev' }
}

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

function Step([string]$Text) { Write-Host ''; Write-Host "== $Text" -ForegroundColor Cyan }
function Ok([string]$Text) { Write-Host "   OK  $Text" -ForegroundColor Green }
function Stop-Script([string]$Text) { Write-Host ''; Write-Host "STOPPED: $Text" -ForegroundColor Red; exit 1 }

# Runs gh with the given arguments and, when $Stdin is set, writes it to gh's standard input without a newline.
function Invoke-Gh([string[]]$GhArgs, [string]$Stdin = $null) {
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = 'gh'
  $psi.Arguments = ($GhArgs | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = [Diagnostics.Process]::Start($psi)
  if ($null -ne $Stdin) { $p.StandardInput.Write($Stdin) }
  $p.StandardInput.Close()
  $out = $p.StandardOutput.ReadToEnd()
  $err = $p.StandardError.ReadToEnd()
  $p.WaitForExit()
  return [pscustomobject]@{ Code = $p.ExitCode; Out = $out.Trim(); Err = $err.Trim() }
}

function Read-Plain([string]$Prompt) {
  $secure = Read-Host -Prompt $Prompt -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

# 1. gh
Step 'GitHub CLI'
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Stop-Script 'gh is not installed. Install it from https://cli.github.com and run "gh auth login".' }
$admin = Invoke-Gh @('api', "repos/$Repo", '--jq', '.permissions.admin')
if ($admin.Code -ne 0) { Stop-Script "gh cannot read $Repo. Run ""gh auth login"" first. ($($admin.Err))" }
if ($admin.Out -ne 'true') { Stop-Script "Your gh account is not an admin of $Repo." }
Ok "signed in with admin rights on $Repo"

# 2. The two accounts
$whoList = @('A', 'B')
if ($ThirdAccount) { $whoList += 'C' }
Step "The $($whoList.Count) $Backend test accounts (see $Doc)"
$accounts = @()
foreach ($who in $whoList) {
  $email = (Read-Host -Prompt "Email address of test account $who").Trim()
  if ($email -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { Stop-Script "That is not an email address." }
  $password = Read-Plain "Password of test account $who (hidden)"
  if (-not $password) { Stop-Script 'The password is empty.' }
  $accounts += [pscustomobject]@{ Who = $who; Email = $email; Password = $password }
}
if (@($accounts | ForEach-Object { $_.Email.ToLowerInvariant() } | Select-Object -Unique).Count -ne $accounts.Count) { Stop-Script 'The test accounts must be different accounts.' }

# 3. Sign in with each (the address and the publishable key are public, in the repository).
Step "Signing in to $Backend"
$config = Invoke-RestMethod -Uri "https://raw.githubusercontent.com/$Repo/main/$ConfigPath"
foreach ($a in $accounts) {
  $body = @{ email = $a.Email; password = $a.Password } | ConvertTo-Json -Compress
  try {
    $grant = Invoke-RestMethod -Method Post -Uri "$($config.supabaseUrl)/auth/v1/token?grant_type=password" -Headers @{ apikey = $config.publishableKey } -ContentType 'application/json' -Body $body
    Ok "account $($a.Who) signs in"
  } catch {
    Stop-Script "Account $($a.Who) could not sign in to $Backend. Check the password, and that the user was created with ""Auto Confirm User"" in Authentication > Users."
  }
}

# Test accounts must be ordinary customers: an account that can open the admin panel is refused here.
if ($Target -eq 'commercial') {
  Step 'The test accounts are not administrators'
  foreach ($a in $accounts) {
    $body = @{ email = $a.Email; password = $a.Password } | ConvertTo-Json -Compress
    $grant = Invoke-RestMethod -Method Post -Uri "$($config.supabaseUrl)/auth/v1/token?grant_type=password" -Headers @{ apikey = $config.publishableKey } -ContentType 'application/json' -Body $body
    $isAdmin = $false
    try {
      $null = Invoke-RestMethod -Method Post -Uri "$($config.supabaseUrl)/rest/v1/rpc/admin_overview" -Headers @{ apikey = $config.publishableKey; Authorization = "Bearer $($grant.access_token)" } -ContentType 'application/json' -Body '{"p_days":1}'
      $isAdmin = $true
    } catch {
      # not_admin (403/400 once the admin migration is applied) or no such function (404, not applied yet): an
      # ordinary account. Anything else (no answer, a server error) stops the setup instead of guessing.
      $status = 0
      if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
      if ($status -lt 400 -or $status -gt 404) { Stop-Script "Could not check whether test account $($a.Who) is an administrator (answer $status)." }
      $isAdmin = $false
    }
    $grant = $null
    if ($isAdmin) { Stop-Script "Test account $($a.Who) is an administrator. Use a separate test account without admin rights." }
    Ok "account $($a.Who) is not an administrator"
  }
}

# 4. The environment and its secrets
Step "GitHub environment $Environment"
$created = Invoke-Gh @('api', '-X', 'PUT', "repos/$Repo/environments/$Environment", '--silent')
if ($created.Code -ne 0) { Stop-Script "Could not create the environment: $($created.Err)" }
Ok "environment $Environment exists"
if ($Target -eq 'commercial') {
  # Only runs from main may read these secrets.
  $policy = Invoke-Gh @('api', '-X', 'PUT', "repos/$Repo/environments/$Environment", '--input', '-', '--silent') '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
  if ($policy.Code -ne 0) { Stop-Script "Could not limit the environment to main: $($policy.Err)" }
  $branches = Invoke-Gh @('api', "repos/$Repo/environments/$Environment/deployment-branch-policies", '--jq', '[.branch_policies[].name] | join(",")')
  if ($branches.Code -ne 0) { Stop-Script "Could not read the environment's branch rules: $($branches.Err)" }
  if (($branches.Out -split ',') -notcontains 'main') {
    $add = Invoke-Gh @('api', '-X', 'POST', "repos/$Repo/environments/$Environment/deployment-branch-policies", '-f', 'name=main', '-f', 'type=branch', '--silent')
    if ($add.Code -ne 0) { Stop-Script "Could not allow main: $($add.Err)" }
  }
  $branches = Invoke-Gh @('api', "repos/$Repo/environments/$Environment/deployment-branch-policies", '--jq', '[.branch_policies[].name] | join(",")')
  if ($branches.Out -ne 'main') { Stop-Script "The environment allows other branches than main: $($branches.Out). Remove them under Settings > Environments > $Environment." }
  Ok "only main may use $Environment"
}
foreach ($a in $accounts) {
  foreach ($pair in @(@("E2E_$($a.Who)_EMAIL", $a.Email), @("E2E_$($a.Who)_PASSWORD", $a.Password))) {
    $r = Invoke-Gh @('secret', 'set', $pair[0], '--env', $Environment, '--repo', $Repo) $pair[1]
    if ($r.Code -ne 0) { Stop-Script "Could not store $($pair[0]): $($r.Err)" }
    Ok "secret $($pair[0]) stored"
  }
}
$accounts = $null

# 5. Start the test
if ($NoStart) { Write-Host ''; Write-Host "Done. Start the test later under Actions > ""Two-user test ($Backend)"" > Run workflow."; exit 0 }
Step 'Starting the test'
$run = Invoke-Gh @('workflow', 'run', $Workflow, '--repo', $Repo, '--ref', 'main')
if ($run.Code -ne 0) { Stop-Script "Could not start the workflow: $($run.Err)" }
Ok 'started. It takes 25 to 60 minutes.'
Write-Host ''
Write-Host "Follow it here: https://github.com/$Repo/actions/workflows/$Workflow"
Write-Host 'The result is the table at the bottom of the run summary. Claude reads it too; nothing more is needed from you.'
