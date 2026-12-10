// Sets up (or removes) how a Windows machine starts its runner at logon: a Startup-folder shortcut and a backup logon task,
// both running `conhost --headless node packages\runner\src\main.ts` from this repo. No admin needed.
//   node scripts/pc/install-startup.ts            install (or replace) both
//   node scripts/pc/install-startup.ts --start    install, then start the runner now
//   node scripts/pc/install-startup.ts --stop     stop the running runner (its Claude processes end too)
//   node scripts/pc/install-startup.ts --restart  stop it, then start it again through the task
//   node scripts/pc/install-startup.ts --remove   stop it and remove both
// It runs Windows PowerShell 5 with -EncodedCommand, which works where endpoint-protection tools block .ps1 files.
// (`node scripts/setup.ts service install` does the same install on Windows.)
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { encodePowerShell, pcRemoveScript, pcStartupScript, pcStopScript, psQuote, TASK_NAME } from '../../packages/deploy/src/pcStartup.ts';

if (process.platform !== 'win32') throw new Error('run this on Windows');
const repo = resolve(import.meta.dirname, '..', '..');
const has = (flag: string) => process.argv.includes(flag);

let script: string;
if (has('--remove')) script = [pcStopScript(repo), pcRemoveScript()].join('\n');
else if (has('--stop')) script = pcStopScript(repo);
else if (has('--restart')) script = [pcStopScript(repo), 'Start-Sleep -Seconds 2', `Start-ScheduledTask -TaskName ${psQuote(TASK_NAME)}`, '"started"'].join('\n');
else script = pcStartupScript({ node: process.execPath, repo, startNow: has('--start') });

// No progress records: PowerShell would print them to stderr as CLIXML.
const full = `$ProgressPreference = 'SilentlyContinue'\n${script}`;
const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(full)], { encoding: 'utf8' });
process.stdout.write(out);
