# Called by the mod: find the Claude Code main process and start a detached process
# that deletes the session file once CC has exited. The mod then runs /exit, so CC
# quits normally and restores the terminal (mouse tracking, keyboard modes...);
# a CC ended with taskkill leaves them on, and the shell fills with escape codes.
# If CC is still running after -GraceSeconds, the detached process ends it with
# taskkill as a fallback; if that fails too, the file is kept.
# Arguments: <session id> <session file path>
# On success: exit 0, stdout "cc_pid=<pid>". On failure: exit 1, the reason on stdout.
# (ASCII-only so Windows PowerShell 5.1 reads it correctly without a BOM;
#  the user-facing messages are passed in from the mod as UTF-8 text.)
param(
    [Parameter(Mandatory)][string]$SessionId,
    [Parameter(Mandatory)][string]$SessionFile,
    [string]$MsgNoClaude = 'Claude Code main process not found; cancelled',
    [string]$MsgKillFailed = 'Could not end Claude Code; cancelled',
    [ValidateRange(1, 600)][int]$GraceSeconds = 15
)
$ErrorActionPreference = 'Stop'
# The mod reads stdout as UTF-8; the default would be the console's ANSI code page.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

$log = Join-Path $HOME '.claude\exit-clean.log'

function Fail([string]$msg) { Write-Output $msg; exit 1 }

function Get-Proc([uint32]$id) {
    Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
}

# claude.exe (native install) or node/bun running the npm package's cli.js
function Test-Claude($p) {
    if (-not $p) { return $false }
    if ($p.Name -ieq 'claude.exe') { return $true }
    return ($p.Name -match '^(node|bun)\.exe$' -and "$($p.CommandLine)" -match '@anthropic-ai[\\/]claude-code')
}

# Walk up the parents. A mod worker may itself be a claude process, so take the
# outermost run of consecutive claude processes and stop at the first non-claude
# one above it: that ends this session, not a worker or an outer CC that started it.
# Windows reuses process ids, so a "parent" created after its child is not the parent.
$ccPid = $null
$child = Get-Proc $PID
for ($i = 0; $i -lt 8 -and $child; $i++) {
    $parent = Get-Proc $child.ParentProcessId
    if (-not $parent -or $parent.CreationDate -gt $child.CreationDate) { break }
    if (Test-Claude $parent) { $ccPid = $parent.ProcessId }
    elseif ($ccPid) { break }
    $child = $parent
}
if (-not $ccPid) { Fail $MsgNoClaude }

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $log) | Out-Null
$exists = if (Test-Path -LiteralPath $SessionFile) { 'Y' } else { 'N' }
Add-Content -LiteralPath $log -Encoding UTF8 -Value ("{0} mod-delete sid={1} file={2} exists={3} cc_pid={4}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $SessionId, $SessionFile, $exists, $ccPid)

# The deleter: waits for CC to exit (the mod's /exit), ends it with taskkill if it is
# still running after the grace period, then deletes the file. If CC cannot be ended,
# the file is kept, so a later normal exit never deletes it.
# A new session's file may only be written as CC exits, so it is not required to exist now.
$q = { param($s) "'" + ($s -replace "'", "''") + "'" }
$deleter = @"
`$cc = $ccPid; `$f = $(& $q $SessionFile); `$log = $(& $q $log)
`$alive = { [bool](Get-Process -Id `$cc -ErrorAction SilentlyContinue) }
for (`$n = 0; `$n -lt ($GraceSeconds * 5) -and (& `$alive); `$n++) { Start-Sleep -Milliseconds 200 }
if (& `$alive) {
    & taskkill.exe /PID `$cc /T /F | Out-Null
    for (`$n = 0; `$n -lt 50 -and (& `$alive); `$n++) { Start-Sleep -Milliseconds 200 }
    if (& `$alive) {
        Add-Content -LiteralPath `$log -Encoding UTF8 -Value ('{0} kill-failed cc_pid={1} file kept' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), `$cc)
        return
    }
    Add-Content -LiteralPath `$log -Encoding UTF8 -Value ('{0} fallback-kill cc_pid={1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), `$cc)
}
Start-Sleep -Milliseconds 500
Remove-Item -LiteralPath `$f -Force -ErrorAction SilentlyContinue
`$gone = [int](-not (Test-Path -LiteralPath `$f))
Add-Content -LiteralPath `$log -Encoding UTF8 -Value ('{0} post-delete file={1} gone={2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), `$f, `$gone)
"@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($deleter))
$psExe = Join-Path $PSHOME 'powershell.exe'
if (-not (Test-Path -LiteralPath $psExe)) { $psExe = 'powershell.exe' }

# Created through WMI, the deleter is not CC's descendant and not in its job object,
# so ending CC (and its process tree) does not end the deleter too.
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
$created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = "`"$psExe`" -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $encoded"
    ProcessStartupInformation = $startup
}
if ($created.ReturnValue -ne 0) { Fail $MsgKillFailed }

# CC is not ended here: the mod runs /exit next. Tell it which process to end
# if /exit is refused.
Write-Output "cc_pid=$ccPid"
