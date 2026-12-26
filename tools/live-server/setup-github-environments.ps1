<#
.SYNOPSIS
  Section A of 0rqestra-ops/docs/live-server-handover.md on Philip's Windows computer: GitHub environments, the droplet's
  host key and the deploy keys for the Live Event Server.

.DESCRIPTION
  In this order, stopping at the first problem. Nothing before step 6 creates a key.
    1. Checks that gh, ssh and ssh-keygen exist, and that gh is signed in as SEASTICK with admin
       rights on 0rqestra/0rqestra.
    2. Creates or updates the environments live-dev and live-commercial: deploys only from the branch main,
       and live-commercial waits for SEASTICK's approval.
    3. Reads the protection back from GitHub and stops if it is not exactly that (for example because the
       GitHub plan does not support it).
    4. Creates a temporary folder, makes it readable by the current user only (plus SYSTEM and Administrators, as
       OpenSSH for Windows accepts for private keys), and checks those permissions.
    5. Reads the droplet's SSH host key and stops unless its fingerprint is the one Claude in Chrome verified
       on the server. Then stores it as LIVE_ENV_KNOWN_HOSTS in both environments.
    6. Deploy keys, per environment:
       - Existing keys are never replaced automatically. A key this script stored earlier is reused (its
         public key is kept in -StateDir); any other existing key stops the script unless -ReplaceKeys.
       - A new key: the public key is saved as "pending" first, the private key goes straight from its file
         to the environment secret LIVE_ENV_DEPLOY_KEY (never printed) and is deleted, then the public key is
         saved for good. A run that was cut off in the middle is detected on the next run.
    7. Prints only the two public keys (also saved in -StateDir, so they are never lost).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\tools\live-server\setup-github-environments.ps1
#>
[CmdletBinding()]
param(
  [string]$Repo = '0rqestra/0rqestra',
  [string]$Owner = 'SEASTICK',
  [string]$DropletHost = '201.79.3.175',
  [string]$ExpectedHostKeyFingerprint = 'SHA256:LdkTY/jY6xHkoRldI7tUR+5CYTUzy8PBvsirzfjAUMY',
  [string]$StateDir = (Join-Path $env:LOCALAPPDATA 'Orqestra\live-deploy-keys'),
  [switch]$ReplaceKeys
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$Environments = @('live-dev', 'live-commercial')
$Utf8 = New-Object Text.UTF8Encoding $false

function Step([string]$Text) { Write-Host ''; Write-Host "== $Text" -ForegroundColor Cyan }
function Ok([string]$Text) { Write-Host "   OK  $Text" -ForegroundColor Green }
function Stop-Script([string]$Text) {
  Write-Host ''
  Write-Host "STOPPED: $Text" -ForegroundColor Red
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
function Invoke-GhJson([string[]]$GhArgs, [string]$What) {
  $text = Invoke-Gh $GhArgs $What
  if (-not $text.Trim()) { return $null }
  return ($text | ConvertFrom-Json)
}

# Runs a program with an exact command line (so an empty argument like -N "" survives in every PowerShell
# version), optionally with stdin from a file and stdout/stderr to files. Returns the exit code.
function Invoke-Native([string]$Exe, [string]$CommandLine, [string]$StdinFile, [string]$StdoutFile, [string]$StderrFile) {
  $p = @{ FilePath = $Exe; ArgumentList = $CommandLine; NoNewWindow = $true; Wait = $true; PassThru = $true }
  if ($StdinFile) { $p.RedirectStandardInput = $StdinFile }
  if ($StdoutFile) { $p.RedirectStandardOutput = $StdoutFile }
  if ($StderrFile) { $p.RedirectStandardError = $StderrFile }
  return (Start-Process @p).ExitCode
}

# The secrets of an environment as a name -> updatedAt map.
function Get-Secrets([string]$EnvName) {
  $map = @{}
  $list = Invoke-GhJson @('secret', 'list', '--repo', $Repo, '--env', $EnvName, '--json', 'name,updatedAt') "Listing the secrets of $EnvName"
  foreach ($s in @($list)) { if ($s) { $map[(Get-Field $s 'name')] = [string](Get-Field $s 'updatedAt') } }
  return $map
}

function Write-Json([string]$Path, $Object) {
  $tmp = "$Path.tmp"
  [IO.File]::WriteAllText($tmp, ($Object | ConvertTo-Json -Depth 5), $Utf8)
  Move-Item -LiteralPath $tmp -Destination $Path -Force
}

# --- 1. Tools and sign-in -------------------------------------------------------------------------------
Step 'Checking gh, ssh, ssh-keygen and the GitHub sign-in'
$gh = Get-Command gh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $gh) { Stop-Script 'gh (GitHub CLI) is not installed. Install it from https://cli.github.com and run: gh auth login' }
$sshKeygen = Get-Command ssh-keygen -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$ssh = Get-Command ssh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $sshKeygen -or -not $ssh) {
  Stop-Script 'ssh/ssh-keygen are missing. Turn on "OpenSSH Client" under Settings > System > Optional features.'
}
$user = $null
$userText = & gh api user
if ($LASTEXITCODE -eq 0 -and $userText) { $user = ($userText -join "`n") | ConvertFrom-Json }
if (-not $user) { Stop-Script 'gh is not signed in to github.com. Run: gh auth login' }
$login = [string](Get-Field $user 'login')
if ($login -ne $Owner) { Stop-Script "gh is signed in as '$login', not $Owner. Run: gh auth login (or gh auth switch)." }
$userId = [long](Get-Field $user 'id')
$repoInfo = Invoke-GhJson @('api', "repos/$Repo") "Reading $Repo"
if ((Get-Field (Get-Field $repoInfo 'permissions') 'admin') -ne $true) {
  Stop-Script "$Owner has no admin rights on $Repo; environments cannot be configured."
}
Ok "signed in as $Owner (id $userId) with admin rights on $Repo"

$work = $null
try {
  # --- 2. Environments with protection ------------------------------------------------------------------
  Step 'Configuring the environments (deploys only from main; commercial needs approval)'
  $bodyDir = Join-Path ([IO.Path]::GetTempPath()) ('orq-live-body-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $bodyDir | Out-Null
  try {
    foreach ($envName in $Environments) {
      $body = @{ deployment_branch_policy = @{ protected_branches = $false; custom_branch_policies = $true } }
      if ($envName -eq 'live-commercial') {
        $body.reviewers = @(@{ type = 'User'; id = $userId })
        # Philip both starts and approves commercial deploys; with self-review blocked nobody could approve.
        $body.prevent_self_review = $false
      }
      $bodyFile = Join-Path $bodyDir "$envName.json"
      Write-Json $bodyFile $body
      Invoke-Gh @('api', '-X', 'PUT', "repos/$Repo/environments/$envName", '--input', $bodyFile, '--silent') "Configuring $envName" | Out-Null
      $policies = Invoke-GhJson @('api', "repos/$Repo/environments/$envName/deployment-branch-policies") "Reading the branch policies of $envName"
      $names = @(@(Get-Field $policies 'branch_policies') | Where-Object { $_ } | ForEach-Object { Get-Field $_ 'name' })
      if ($names -notcontains 'main') {
        Invoke-Gh @('api', '-X', 'POST', "repos/$Repo/environments/$envName/deployment-branch-policies", '-f', 'name=main', '-f', 'type=branch', '--silent') "Allowing main in $envName" | Out-Null
      }
      Ok "$envName configured"
    }
  } finally {
    Remove-Item -LiteralPath $bodyDir -Recurse -Force -ErrorAction SilentlyContinue
  }

  # --- 3. Read the protection back ----------------------------------------------------------------------
  Step 'Verifying the protection as GitHub reports it'
  foreach ($envName in $Environments) {
    $envInfo = Invoke-GhJson @('api', "repos/$Repo/environments/$envName") "Reading $envName"
    $policy = Get-Field $envInfo 'deployment_branch_policy'
    if (-not $policy -or (Get-Field $policy 'custom_branch_policies') -ne $true -or (Get-Field $policy 'protected_branches') -ne $false) {
      Stop-Script "$envName is not limited to selected branches. GitHub may not support this on the current plan; nothing was upgraded and no key was created."
    }
    $policies = Invoke-GhJson @('api', "repos/$Repo/environments/$envName/deployment-branch-policies") "Reading the branch policies of $envName"
    $names = @(@(Get-Field $policies 'branch_policies') | Where-Object { $_ } | ForEach-Object { Get-Field $_ 'name' })
    if ($names.Count -ne 1 -or $names[0] -ne 'main') {
      Stop-Script "$envName allows the branches '$($names -join ', ')'; it must allow exactly main. Fix it under Settings > Environments. No key was created."
    }
    if ($envName -eq 'live-commercial') {
      $reviewRule = @(@(Get-Field $envInfo 'protection_rules') | Where-Object { $_ -and (Get-Field $_ 'type') -eq 'required_reviewers' })
      $logins = @($reviewRule | ForEach-Object { @(Get-Field $_ 'reviewers') } | Where-Object { $_ } | ForEach-Object { Get-Field (Get-Field $_ 'reviewer') 'login' })
      if ($reviewRule.Count -ne 1 -or $logins -notcontains $Owner) {
        Stop-Script "live-commercial has no required reviewer $Owner. The GitHub plan may not support required reviewers; nothing was upgraded and no key was created."
      }
      Ok "live-commercial: only main, approval by $Owner required"
    } else {
      Ok 'live-dev: only main'
    }
  }

  # --- 4. A private working folder ----------------------------------------------------------------------
  Step 'Creating a working folder that only you can read'
  $work = Join-Path ([IO.Path]::GetTempPath()) ('orq-live-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $work | Out-Null
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  & icacls $work /inheritance:r /grant:r "*${sid}:(OI)(CI)F" | Out-Null
  if ($LASTEXITCODE -ne 0) { Stop-Script "icacls could not restrict $work (exit code $LASTEXITCODE). No key was created." }
  $acl = Get-Acl -LiteralPath $work
  $rules = @($acl.Access)
  # Same rule as OpenSSH for Windows uses for private key files: besides the user, only SYSTEM (S-1-5-18) and the
  # Administrators group (S-1-5-32-544) may have access; both can read every file on the computer anyway.
  $allowed = @($sid, 'S-1-5-18', 'S-1-5-32-544')
  $foreign = @($rules | Where-Object { $allowed -notcontains $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value })
  $mine = @($rules | Where-Object {
      $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq $sid -and
      $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl })
  if (-not $acl.AreAccessRulesProtected -or $foreign.Count -gt 0 -or $mine.Count -eq 0) {
    $others = ($foreign | ForEach-Object { "$($_.IdentityReference) $($_.AccessControlType) $($_.FileSystemRights)$(if ($_.IsInherited) { ' (inherited)' })" }) -join '; '
    Stop-Script "The working folder $work is not private (inheritance blocked: $($acl.AreAccessRulesProtected); other accounts: $others). No key was created."
  }
  Ok 'working folder is readable by you only'

  # --- 5. Host key, before any deploy key -----------------------------------------------------------------
  Step "Checking the droplet's host key against $ExpectedHostKeyFingerprint"
  # ssh-keyscan in Windows OpenSSH 9.5 offers a key exchange it cannot do (sntrup761) and gives up, so the host key
  # is fetched with ssh instead: an empty config, a key exchange Windows supports, and a throwaway known_hosts
  # file that ssh fills in. Every way of logging in is switched off, so the connection ends right after the key
  # exchange. Nothing is trusted until the fingerprint below matches.
  $scan = Join-Path $work 'hostkey_scan'
  $emptyConfig = Join-Path $work 'ssh_config'
  $emptyGlobal = Join-Path $work 'known_hosts_global'
  $sshErr = Join-Path $work 'ssh.err'
  [IO.File]::WriteAllText($emptyConfig, '')
  [IO.File]::WriteAllText($emptyGlobal, '')
  # ssh reads -o values like its config file, where a backslash is an escape character, so use forward slashes.
  $scanOpt = $scan -replace '\\', '/'
  $globalOpt = $emptyGlobal -replace '\\', '/'
  $sshArgs = "-F `"$emptyConfig`" -o BatchMode=yes -o ConnectTimeout=15 -o KexAlgorithms=curve25519-sha256,curve25519-sha256@libssh.org " +
    "-o HostKeyAlgorithms=ssh-ed25519 -o StrictHostKeyChecking=accept-new -o HashKnownHosts=no " +
    "-o `"UserKnownHostsFile=$scanOpt`" -o `"GlobalKnownHostsFile=$globalOpt`" -o PubkeyAuthentication=no " +
    "-o PasswordAuthentication=no -o KbdInteractiveAuthentication=no hostkey-check@$DropletHost exit"
  # ssh exits with an error because it may not log in; only the known_hosts file matters.
  [void](Invoke-Native $ssh.Source $sshArgs $null (Join-Path $work 'ssh.out') $sshErr)
  $lines = @(Get-Content -LiteralPath $scan -ErrorAction SilentlyContinue | Where-Object { $_ -match '^\S+ ssh-ed25519 \S+' })
  if ($lines.Count -ne 1) {
    $why = @(Get-Content -LiteralPath $sshErr -ErrorAction SilentlyContinue | Where-Object { $_.Trim() }) -join ' | '
    Stop-Script "Could not read exactly one ed25519 host key from $DropletHost (ssh said: $why). No key was created."
  }
  $knownHosts = Join-Path $work 'known_hosts_live'
  [IO.File]::WriteAllText($knownHosts, $lines[0] + "`n", (New-Object Text.ASCIIEncoding))
  $fpOut = Join-Path $work 'fingerprint.txt'
  $code = Invoke-Native $sshKeygen.Source "-l -f `"$knownHosts`"" $null $fpOut (Join-Path $work 'fingerprint.err')
  $fingerprint = $null
  if ($code -eq 0) { $fingerprint = @(((Get-Content -LiteralPath $fpOut -Raw) -split '\s+') | Where-Object { $_ -like 'SHA256:*' })[0] }
  if ($fingerprint -ne $ExpectedHostKeyFingerprint) {
    Stop-Script "The host key fingerprint is '$fingerprint', expected $ExpectedHostKeyFingerprint. Check with Claude in Chrome on the droplet. No key was created."
  }
  foreach ($envName in $Environments) {
    $code = Invoke-Native $gh.Source "secret set LIVE_ENV_KNOWN_HOSTS --repo $Repo --env $envName" $knownHosts
    if ($code -ne 0) { Stop-Script "Storing LIVE_ENV_KNOWN_HOSTS in $envName failed (gh exit code $code). No deploy key was created." }
  }
  Ok "host key $fingerprint matches; stored as LIVE_ENV_KNOWN_HOSTS in both environments"

  # --- 6. Deploy keys -------------------------------------------------------------------------------------
  Step 'Deploy keys'
  New-Item -ItemType Directory -Path $StateDir -Force | Out-Null
  # Decide for every environment before any key is generated.
  $plan = @{}
  foreach ($envName in $Environments) {
    $stateFile = Join-Path $StateDir "$envName.json"
    $pendingFile = Join-Path $StateDir "$envName.pending.json"
    $secrets = Get-Secrets $envName
    $state = $null
    if (Test-Path -LiteralPath $stateFile) { $state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json }
    if ($ReplaceKeys) { $plan[$envName] = 'new'; continue }
    if (Test-Path -LiteralPath $pendingFile) {
      Stop-Script "An earlier run was cut off while storing the deploy key of $envName, so it is unknown which key GitHub holds. Run again with -ReplaceKeys to create a new one."
    }
    if (-not $secrets.ContainsKey('LIVE_ENV_DEPLOY_KEY')) { $plan[$envName] = 'new'; continue }
    if (-not $state) {
      Stop-Script "$envName already has a LIVE_ENV_DEPLOY_KEY that this script did not record in $StateDir. Run again with -ReplaceKeys to replace it (the server then needs the new public key)."
    }
    if ([string](Get-Field $state 'secretUpdatedAt') -ne $secrets['LIVE_ENV_DEPLOY_KEY']) {
      Stop-Script "LIVE_ENV_DEPLOY_KEY in $envName was changed after this script stored it. Run again with -ReplaceKeys to replace it."
    }
    $plan[$envName] = 'keep'
  }

  $publicKeys = @{}
  foreach ($envName in $Environments) {
    $stateFile = Join-Path $StateDir "$envName.json"
    $pendingFile = Join-Path $StateDir "$envName.pending.json"
    if ($plan[$envName] -eq 'keep') {
      $publicKeys[$envName] = [string](Get-Field (Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json) 'publicKey')
      Ok "$envName : keeping the deploy key stored earlier"
      continue
    }
    $short = $envName -replace '^live-', ''
    $keyFile = Join-Path $work "live-deploy-$short"
    $code = Invoke-Native $sshKeygen.Source "-q -t ed25519 -N `"`" -C live-deploy-$short -f `"$keyFile`""
    if ($code -ne 0 -or -not (Test-Path -LiteralPath $keyFile) -or -not (Test-Path -LiteralPath "$keyFile.pub")) {
      Stop-Script "ssh-keygen failed for $envName (exit code $code)."
    }
    $public = (Get-Content -LiteralPath "$keyFile.pub" -Raw).Trim()
    Write-Json $pendingFile @{ environment = $envName; publicKey = $public; started = (Get-Date).ToUniversalTime().ToString('o') }
    $code = Invoke-Native $gh.Source "secret set LIVE_ENV_DEPLOY_KEY --repo $Repo --env $envName" $keyFile
    Remove-Item -LiteralPath $keyFile -Force
    if ($code -ne 0) {
      Remove-Item -LiteralPath $pendingFile -Force
      Stop-Script "Storing the private key of $envName failed (gh exit code $code). That private key was deleted. Keys stored before it are kept, with their public keys in $StateDir. Run the script again to continue."
    }
    $secrets = Get-Secrets $envName
    Write-Json $stateFile @{ environment = $envName; publicKey = $public; secretUpdatedAt = $secrets['LIVE_ENV_DEPLOY_KEY'] }
    Remove-Item -LiteralPath $pendingFile -Force
    $publicKeys[$envName] = $public
    Ok "$envName : private key stored as LIVE_ENV_DEPLOY_KEY and deleted; public key saved in $StateDir"
  }

  # --- 7. Result --------------------------------------------------------------------------------------------
  Step 'Done. The two PUBLIC keys for Claude in Chrome (section B):'
  Write-Host ''
  Write-Host 'DEV_DEPLOY_PUBKEY:' -ForegroundColor White
  Write-Host $publicKeys['live-dev']
  Write-Host ''
  Write-Host 'COMMERCIAL_DEPLOY_PUBKEY:' -ForegroundColor White
  Write-Host $publicKeys['live-commercial']
  Write-Host ''
  Write-Host "These are public keys and safe to share. They are also saved in $StateDir."
  Write-Host 'No private key was shown or kept on this computer.'
}
finally {
  if ($work -and (Test-Path -LiteralPath $work)) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
