// How a Windows machine starts its runner at logon (spec section 12): a Startup-folder shortcut, plus a scheduled task
// as a backup, because Windows updates have been known to disable Startup-folder entries. Both run
// `conhost.exe --headless node.exe <repo>\packages\runner\src\main.ts`: some endpoint-protection tools allow conhost and
// Node but block .cmd, .bat or .ps1 launchers. Only one runner survives (instanceLock.ts). Neither needs admin. Pure
// (pcStartup.test.ts); scripts/pc/install-startup.ts runs the PowerShell with -EncodedCommand.

export const TASK_NAME = 'Switchboard runner';
export const SHORTCUT = 'Switchboard runner.lnk';
const CONHOST = 'C:\\Windows\\System32\\conhost.exe';

/** A PowerShell single-quoted string. */
export const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`;

export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function pcStartupScript(o: { node: string; repo: string; startNow?: boolean }): string {
  const main = `${o.repo}\\packages\\runner\\src\\main.ts`;
  const args = `--headless "${o.node}" "${main}"`;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) ${psQuote(SHORTCUT)}`,
    '$link = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)',
    `$link.TargetPath = ${psQuote(CONHOST)}`,
    `$link.Arguments = ${psQuote(args)}`,
    `$link.WorkingDirectory = ${psQuote(o.repo)}`,
    '$link.WindowStyle = 7',
    `$link.Description = ${psQuote('Switchboard runner (Claude Code on this machine)')}`,
    '$link.Save()',
    '"shortcut: $lnk"',
    '$user = "$env:USERDOMAIN\\$env:USERNAME"',
    `$action = New-ScheduledTaskAction -Execute ${psQuote(CONHOST)} -Argument ${psQuote(args)} -WorkingDirectory ${psQuote(o.repo)}`,
    '$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user',
    "$trigger.Delay = 'PT20S'",
    '$settings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries',
    '$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive',
    `Register-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description ${psQuote('Starts the Switchboard runner at logon (backup for the Startup-folder shortcut)')} -Force | Out-Null`,
    `"task: ${TASK_NAME}"`,
    ...(o.startNow ? [`Start-ScheduledTask -TaskName ${psQuote(TASK_NAME)}`, '"started"'] : []),
  ].join('\n');
}

/** Stops the runner started from this repo (by the shortcut, the task or by hand). Its Claude processes end too. */
export function pcStopScript(repo: string): string {
  const main = `${repo}\\packages\\runner\\src\\main.ts`;
  return [
    `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like ('*' + ${psQuote(main)} + '*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; "stopped runner pid $($_.ProcessId)" }`,
  ].join('\n');
}

export function pcRemoveScript(): string {
  return [
    `$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) ${psQuote(SHORTCUT)}`,
    'if (Test-Path -LiteralPath $lnk) { Remove-Item -LiteralPath $lnk -Force; "removed $lnk" }',
    `if (Get-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -Confirm:$false; "removed task ${TASK_NAME}" }`,
  ].join('\n');
}
