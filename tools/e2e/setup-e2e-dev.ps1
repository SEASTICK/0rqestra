<#
.SYNOPSIS
  Sets up the two-user test against Orqestra Dev (docs/e2e-dev-setup.md) from Philip's computer, then starts it.

.DESCRIPTION
  In this order, stopping at the first problem:
    1. Checks that gh is installed and signed in with admin rights on the repository.
    2. Asks for the two Dev test accounts' email addresses and passwords (passwords are typed hidden).
    3. Signs in to Orqestra Dev with each account, so a wrong password or an unconfirmed account is found now.
    4. Creates the GitHub environment e2e-dev (free) if it is missing, and stores the four values as its secrets.
       The values go from memory straight to gh's standard input: never on a command line, in a file or on screen.
    5. Starts the workflow "Two-user test (Orqestra Dev)" on main and prints where to follow it.
  Nothing else is changed: no database, no paid resource.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\tools\e2e\setup-e2e-dev.ps1
#>
[CmdletBinding()]
param(
  [string]$Repo = 'SEASTICK/0rqestra',
  [string]$Environment = 'e2e-dev',
  [switch]$NoStart
)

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
Step 'The two Dev test accounts (created in the Dev Supabase dashboard, see docs/e2e-dev-setup.md)'
$accounts = @()
foreach ($who in @('A', 'B')) {
  $email = (Read-Host -Prompt "Email address of test account $who").Trim()
  if ($email -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { Stop-Script "That is not an email address." }
  $password = Read-Plain "Password of test account $who (hidden)"
  if (-not $password) { Stop-Script 'The password is empty.' }
  $accounts += [pscustomobject]@{ Who = $who; Email = $email; Password = $password }
}
if ($accounts[0].Email -eq $accounts[1].Email) { Stop-Script 'A and B must be two different accounts.' }

# 3. Sign in to Orqestra Dev with each (the address and the publishable key are public, in the repository).
Step 'Signing in to Orqestra Dev'
$config = Invoke-RestMethod -Uri "https://raw.githubusercontent.com/$Repo/main/apps/desktop/teams-config.json"
foreach ($a in $accounts) {
  $body = @{ email = $a.Email; password = $a.Password } | ConvertTo-Json -Compress
  try {
    $null = Invoke-RestMethod -Method Post -Uri "$($config.supabaseUrl)/auth/v1/token?grant_type=password" -Headers @{ apikey = $config.publishableKey } -ContentType 'application/json' -Body $body
    Ok "account $($a.Who) signs in"
  } catch {
    Stop-Script "Account $($a.Who) could not sign in to Orqestra Dev. Check the password, and that the user was created with ""Auto Confirm User"" in Authentication > Users."
  }
}

# 4. The environment and its secrets
Step "GitHub environment $Environment"
$created = Invoke-Gh @('api', '-X', 'PUT', "repos/$Repo/environments/$Environment", '--silent')
if ($created.Code -ne 0) { Stop-Script "Could not create the environment: $($created.Err)" }
Ok "environment $Environment exists"
foreach ($a in $accounts) {
  foreach ($pair in @(@("E2E_$($a.Who)_EMAIL", $a.Email), @("E2E_$($a.Who)_PASSWORD", $a.Password))) {
    $r = Invoke-Gh @('secret', 'set', $pair[0], '--env', $Environment, '--repo', $Repo) $pair[1]
    if ($r.Code -ne 0) { Stop-Script "Could not store $($pair[0]): $($r.Err)" }
    Ok "secret $($pair[0]) stored"
  }
}
$accounts = $null

# 5. Start the test
if ($NoStart) { Write-Host ''; Write-Host 'Done. Start the test later under Actions > "Two-user test (Orqestra Dev)" > Run workflow.'; exit 0 }
Step 'Starting the test'
$run = Invoke-Gh @('workflow', 'run', 'e2e-dev.yml', '--repo', $Repo, '--ref', 'main')
if ($run.Code -ne 0) { Stop-Script "Could not start the workflow: $($run.Err)" }
Ok 'started. It takes about 25 minutes.'
Write-Host ''
Write-Host "Follow it here: https://github.com/$Repo/actions/workflows/e2e-dev.yml"
Write-Host 'The result is the table at the bottom of the run summary. Claude reads it too; nothing more is needed from you.'
