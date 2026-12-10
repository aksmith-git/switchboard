import { describe, expect, it } from 'vitest';
import { encodePowerShell, pcRemoveScript, pcStartupScript, pcStopScript, psQuote } from '../src/pcStartup.ts';

const opts = { node: 'C:\\Program Files\\nodejs\\node.exe', repo: "C:\\code\\Sam's Switchboard" };

describe('pcStartupScript', () => {
  const script = pcStartupScript(opts);

  it('makes a Startup-folder shortcut that starts the runner hidden with conhost', () => {
    expect(script).toContain("[Environment]::GetFolderPath('Startup')");
    expect(script).toContain("'Switchboard runner.lnk'");
    expect(script).toContain("$link.TargetPath = 'C:\\Windows\\System32\\conhost.exe'");
    expect(script).toContain(`$link.Arguments = '--headless "C:\\Program Files\\nodejs\\node.exe" "C:\\code\\Sam''s Switchboard\\packages\\runner\\src\\main.ts"'`);
    expect(script).toContain("$link.WorkingDirectory = 'C:\\code\\Sam''s Switchboard'");
    expect(script).toContain('$link.WindowStyle = 7');
  });

  it('registers a backup logon task, 20 s after logon, restarting on failure, never two at once', () => {
    expect(script).toContain("Register-ScheduledTask -TaskName 'Switchboard runner'");
    expect(script).toContain('New-ScheduledTaskTrigger -AtLogOn -User $user');
    expect(script).toContain("$trigger.Delay = 'PT20S'");
    expect(script).toContain('-RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)');
    expect(script).toContain('-MultipleInstances IgnoreNew');
    expect(script).toContain('-ExecutionTimeLimit ([TimeSpan]::Zero)');
    expect(script).toContain('-LogonType Interactive');
  });

  it('can start the runner now through the task', () => {
    expect(script).not.toContain('Start-ScheduledTask');
    expect(pcStartupScript({ ...opts, startNow: true })).toContain("Start-ScheduledTask -TaskName 'Switchboard runner'");
  });
});

describe('pcRemoveScript', () => {
  it('removes the shortcut and the task', () => {
    const script = pcRemoveScript();
    expect(script).toContain("Remove-Item -LiteralPath $lnk -Force");
    expect(script).toContain("Unregister-ScheduledTask -TaskName 'Switchboard runner' -Confirm:$false");
  });
});

describe('pcStopScript', () => {
  it('stops the Node process running this repo\'s runner, matched by its command line', () => {
    const script = pcStopScript(opts.repo);
    expect(script).toContain("Get-CimInstance Win32_Process -Filter \"Name='node.exe'\"");
    expect(script).toContain("$_.CommandLine -like ('*' + 'C:\\code\\Sam''s Switchboard\\packages\\runner\\src\\main.ts' + '*')");
    expect(script).toContain('Stop-Process -Id $_.ProcessId -Force');
  });
});

describe('PowerShell helpers', () => {
  it('quotes single quotes by doubling them', () => {
    expect(psQuote("it's")).toBe("'it''s'");
  });

  it('encodes a script for -EncodedCommand as UTF-16LE base64', () => {
    expect(encodePowerShell('echo 1')).toBe(Buffer.from('echo 1', 'utf16le').toString('base64'));
  });
});
