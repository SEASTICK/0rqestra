<#
.SYNOPSIS
  Section A of docs/live-server-handover.md on Philip's Windows computer: GitHub environments, deploy keys
  and the droplet's host key for the Live Event Server.

.DESCRIPTION
  In this order, stopping at the first problem:
    1. Checks that gh is installed and signed in as SEASTICK with admin rights on SEASTICK/0rqestra.
    2. Creates or updates the environments live-dev and live-commercial: deploys only from the branch main,
       and live-commercial waits for SEASTICK's approval.
    3. Reads the protection back from GitHub and stops, before any key exists, if it is not exactly that
       (for example because the GitHub plan does not support it).
    4. Creates two ed25519 key pairs in a private temporary folder, stores each private key as the
       environment secret LIVE_ENV_DEPLOY_KEY (straight from the file to gh, never printed), deletes the
       private keys and prints only the two public keys.
    5. Checks the droplet's SSH host key against the fingerprint Claude in Chrome verified on the server and,
       only if it matches, stores it as LIVE_ENV_KNOWN_HOSTS in both environments.
  It refuses to overwrite existing deploy keys unless -ReplaceKeys is given. Nothing on the droplet changes.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\tools\live-server\setup-github-environments.ps1
#>
[CmdletBinding()]
param(
  [string]$Repo = 'SEASTICK/0rqestra',
  [string]$Owner = 'SEASTICK',
  [string]$DropletHost = '201.79.3.175',
  [string]$ExpectedHostKeyFingerprint = 'SHA256:LdkTY/jY6xHkoRldI7tUR+5CYTUzy8PBvsirzfjAUMY',
  [switch]$ReplaceKeys
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$Environments = @('live-dev', 'live-commercial')

function Step([string]$Text) { Write-Host ''; Write-Host "== $Text" -ForegroundColor Cyan }
function Ok([string]$Text) { Write-Host "   OK  $Text" -ForegroundColor Green }
function Stop-Script([string]$Text) {
  Write-Host ''
  Write-Host "STOPPED: $Text" -ForegroundColor Red
  Write-Host 'No deploy key has been created unless a line above says so.' -ForegroundColor Red
  exit 1
}

# A property of a JSON object, or $null when it is missing (StrictMode would otherwise stop the script).
function Get-Field($Object, [string]$Name) {
  if ($null -eq $Object) { return $null }
  $prop = $Object.PSObject.Properties[$Name]
  if ($prop) { return $prop.Value } else { return $null }
}

# gh with arguments; returns stdout as one string and stops the script when gh fails.
function Invoke-Gh([string[]]$GhArgs, [string]$What) {
  $out = & gh @GhArgs
  if ($LASTEXITCODE -ne 0) { Stop-Script "$What failed (gh exit code $LASTEXITCODE). See the message above." }
  return ($out -join "`n")
}

# Runs a program with an exact command line (so an empty argument like -N "" survives in every PowerShell
# version), optionally with stdin from a file. Returns the exit code.
function Invoke-Native([string]$Exe, [string]$CommandLine, [string]$StdinFile, [string]$StdoutFile, [string]$StderrFile) {
  $p = @{ FilePath = $Exe; ArgumentList = $CommandLine; NoNewWindow = $true; Wait = $true; PassThru = $true }
  if ($StdinFile) { $p.RedirectStandardInput = $StdinFile }
  if ($StdoutFile) { $p.RedirectStandardOutput = $StdoutFile }
  if ($StderrFile) { $p.RedirectStandardError = $StderrFile }
  return (Start-Process @p).ExitCode
}

# --- 1. Tools and sign-in -------------------------------------------------------------------------------
Step 'Checking gh, ssh-keygen and the GitHub sign-in'
$gh = Get-Command gh -ErrorAction SilentlyContinue
if (-not $gh) { Stop-Script 'gh (GitHub CLI) is not installed. Install it from https://cli.github.com and run gh auth login.' }
$sshKeygen = Get-Command ssh-keygen -ErrorAction SilentlyContinue
$sshKeyscan = Get-Command ssh-keyscan -ErrorAction SilentlyContinue
if (-not $sshKeygen -or -not $sshKeyscan) {
  Stop-Script 'ssh-keygen/ssh-keyscan are missing. Turn on Windows "OpenSSH Client" (Settings > System > Optional features).'
}
$login = & gh api user --jq .login
if ($LASTEXITCODE -ne 0 -or -not $login) { Stop-Script 'gh is not signed in to github.com. Run: gh auth login' }
if ($login.Trim() -ne $Owner) { Stop-Script "gh is signed in as '$($login.Trim())', not $Owner. Run: gh auth switch (or gh auth login)." }
$userId = [long](Invoke-Gh @('api', 'user', '--jq', '.id') 'Reading the user id').Trim()
$admin = Invoke-Gh @('api', "repos/$Repo", '--jq', '.permissions.admin') "Reading $Repo"
if ($admin.Trim() -ne 'true') { Stop-Script "$Owner has no admin rights on $Repo; environments cannot be configured." }
Ok "signed in as $Owner (id $userId) with admin rights on $Repo"

# --- 2. Environments with protection --------------------------------------------------------------------
Step 'Creating the environments with protection (deploys only from main; commercial needs approval)'
$work = Join-Path ([IO.Path]::GetTempPath()) ('orq-live-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
# Only the current user may read the folder that will briefly hold the private keys.
& icacls $work /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null

try {
  foreach ($envName in $Environments) {
    $body = @{ deployment_branch_policy = @{ protected_branches = $false; custom_branch_policies = $true } }
    if ($envName -eq 'live-commercial') {
      $body.reviewers = @(@{ type = 'User'; id = $userId })
      # Philip both starts and approves commercial deploys; with self-review blocked nobody could approve.
      $body.prevent_self_review = $false
    }
    $bodyFile = Join-Path $work "$envName.json"
    [IO.File]::WriteAllText($bodyFile, ($body | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))
    Invoke-Gh @('api', '-X', 'PUT', "repos/$Repo/environments/$envName", '--input', $bodyFile, '--silent') "Configuring $envName" | Out-Null
    $existing = Invoke-Gh @('api', "repos/$Repo/environments/$envName/deployment-branch-policies", '--jq', '[.branch_policies[] | .name] | join(",")') "Reading the branch policies of $envName"
    if (($existing.Trim() -split ',') -notcontains 'main') {
      Invoke-Gh @('api', '-X', 'POST', "repos/$Repo/environments/$envName/deployment-branch-policies", '-f', 'name=main', '-f', 'type=branch', '--silent') "Allowing main in $envName" | Out-Null
    }
    Ok "$envName configured"
  }

  # --- 3. Read the protection back; stop before any key if it is not in place ---------------------------
  Step 'Verifying the protection as GitHub reports it'
  foreach ($envName in $Environments) {
    $envInfo = Invoke-Gh @('api', "repos/$Repo/environments/$envName") "Reading $envName" | ConvertFrom-Json
    $policy = Get-Field $envInfo 'deployment_branch_policy'
    if (-not $policy -or (Get-Field $policy 'custom_branch_policies') -ne $true -or (Get-Field $policy 'protected_branches') -ne $false) {
      Stop-Script "$envName is not limited to selected branches. GitHub may not support deployment branch rules on this plan."
    }
    $branches = @(Get-Field (Invoke-Gh @('api', "repos/$Repo/environments/$envName/deployment-branch-policies") "Reading the branch policies of $envName" | ConvertFrom-Json) 'branch_policies')
    $names = @($branches | Where-Object { $_ } | ForEach-Object { Get-Field $_ 'name' })
    if ($names.Count -ne 1 -or $names[0] -ne 'main') {
      Stop-Script "$envName allows the branches '$($names -join ', ')'; it must allow exactly main. Remove the others under Settings > Environments."
    }
    $reviewRule = @(@(Get-Field $envInfo 'protection_rules') | Where-Object { $_ -and (Get-Field $_ 'type') -eq 'required_reviewers' })
    if ($envName -eq 'live-commercial') {
      $logins = @($reviewRule | ForEach-Object { @(Get-Field $_ 'reviewers') } | Where-Object { $_ } | ForEach-Object { Get-Field (Get-Field $_ 'reviewer') 'login' })
      if ($reviewRule.Count -ne 1 -or $logins -notcontains $Owner) {
        Stop-Script "live-commercial has no required reviewer $Owner. Required reviewers may not be supported on this GitHub plan; nothing was upgraded."
      }
      Ok "live-commercial: only main, approval by $Owner required"
    } else {
      Ok 'live-dev: only main'
    }
  }

  # --- 4. Deploy keys --------------------------------------------------------------------------------------
  Step 'Creating the deploy keys and storing the private keys in GitHub'
  foreach ($envName in $Environments) {
    $names = Invoke-Gh @('secret', 'list', '--repo', $Repo, '--env', $envName, '--json', 'name', '--jq', '[.[].name] | join(",")') "Listing the secrets of $envName"
    if ((($names.Trim() -split ',') -contains 'LIVE_ENV_DEPLOY_KEY') -and -not $ReplaceKeys) {
      Stop-Script "$envName already has LIVE_ENV_DEPLOY_KEY. Run again with -ReplaceKeys to replace it (the server then needs the new public key)."
    }
  }
  $publicKeys = @()
  foreach ($envName in $Environments) {
    $short = $envName -replace '^live-', ''
    $keyFile = Join-Path $work "live-deploy-$short"
    $code = Invoke-Native $sshKeygen.Source "-q -t ed25519 -N `"`" -C live-deploy-$short -f `"$keyFile`""
    if ($code -ne 0 -or -not (Test-Path "$keyFile.pub")) { Stop-Script "ssh-keygen failed for $envName (exit code $code)." }
    $code = Invoke-Native $gh.Source "secret set LIVE_ENV_DEPLOY_KEY --repo $Repo --env $envName" $keyFile
    Remove-Item -LiteralPath $keyFile -Force
    if ($code -ne 0) { Stop-Script "Storing the private key of $envName failed (gh exit code $code). The private key was deleted." }
    $publicKeys += (Get-Content -LiteralPath "$keyFile.pub" -Raw).Trim()
    Ok "$envName : private key stored as LIVE_ENV_DEPLOY_KEY and deleted from this computer"
  }

  # --- 5. Host key ---------------------------------------------------------------------------------------
  Step "Checking the droplet's host key against $ExpectedHostKeyFingerprint"
  $knownHosts = Join-Path $work 'known_hosts_live'
  $code = Invoke-Native $sshKeyscan.Source "-t ed25519 $DropletHost" $null $knownHosts (Join-Path $work 'keyscan.err')
  $lines = @(Get-Content -LiteralPath $knownHosts -ErrorAction SilentlyContinue | Where-Object { $_ -match '^\S+ ssh-ed25519 ' })
  $hostKeyStored = $false
  if ($code -ne 0 -or $lines.Count -ne 1) {
    Write-Host "   !!  Could not read exactly one ed25519 host key from $DropletHost. LIVE_ENV_KNOWN_HOSTS was not set." -ForegroundColor Yellow
  } else {
    [IO.File]::WriteAllText($knownHosts, $lines[0] + "`n", (New-Object Text.ASCIIEncoding))
    $fpOut = Join-Path $work 'fingerprint.txt'
    Invoke-Native $sshKeygen.Source "-l -f `"$knownHosts`"" $null $fpOut $null | Out-Null
    $fingerprint = ((Get-Content -LiteralPath $fpOut -Raw) -split '\s+')[1]
    if ($fingerprint -ne $ExpectedHostKeyFingerprint) {
      Write-Host "   !!  Host key fingerprint is $fingerprint, expected $ExpectedHostKeyFingerprint. NOT stored. Check with Claude in Chrome on the droplet." -ForegroundColor Yellow
    } else {
      foreach ($envName in $Environments) {
        $code = Invoke-Native $gh.Source "secret set LIVE_ENV_KNOWN_HOSTS --repo $Repo --env $envName" $knownHosts
        if ($code -ne 0) { Stop-Script "Storing LIVE_ENV_KNOWN_HOSTS in $envName failed (gh exit code $code)." }
      }
      $hostKeyStored = $true
      Ok "host key $fingerprint matches and is stored as LIVE_ENV_KNOWN_HOSTS in both environments"
    }
  }

  # --- Result --------------------------------------------------------------------------------------------
  Step 'Done. The two PUBLIC keys for Claude in Chrome (section B, DEV first, then COMMERCIAL):'
  Write-Host ''
  Write-Host 'DEV_DEPLOY_PUBKEY:' -ForegroundColor White
  Write-Host $publicKeys[0]
  Write-Host ''
  Write-Host 'COMMERCIAL_DEPLOY_PUBKEY:' -ForegroundColor White
  Write-Host $publicKeys[1]
  Write-Host ''
  if (-not $hostKeyStored) { Write-Host 'LIVE_ENV_KNOWN_HOSTS is still missing: deploys stay off until it is set (handover B5).' -ForegroundColor Yellow }
  Write-Host 'These two lines are public keys and safe to share. No private key was shown or kept.'
}
finally {
  # Private keys are deleted right after upload; this removes the public keys and temporary files too.
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
