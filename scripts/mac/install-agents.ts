// Installs (or with --uninstall removes) the hub Mac's two LaunchAgents, then loads them. Run it on the Mac from the
// current release, after the first deploy:
//   node ~/Switchboard/current/scripts/mac/install-agents.ts [--uninstall] [--label-prefix <prefix>]
// It writes ~/Library/LaunchAgents/<prefix>.{coordinator,runner}.plist with the user's login-shell PATH, so Claude's
// tools find what they find in Terminal. Running it again replaces and reloads both. The prefix is --label-prefix,
// else ~/Switchboard/label-prefix (written by install-release.sh), else dev.switchboard. It refuses to install when
// Switchboard agents with another prefix exist, so an install never ends up with two coordinators.
// (A Mac that is not the hub, or a hub run from a clone, uses `node scripts/setup.ts service install` instead.)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { agentPath, checkLabelPrefix, DEFAULT_LABEL_PREFIX, switchboardAgents } from '../../packages/deploy/src/launchd.ts';

if (process.platform !== 'darwin') throw new Error('run this on the Mac');
const { values } = parseArgs({ options: { uninstall: { type: 'boolean', default: false }, 'label-prefix': { type: 'string' } } });
const home = homedir();
const domain = `gui/${userInfo().uid}`;
const uninstall = values.uninstall;
const prefixFile = join(home, 'Switchboard', 'label-prefix');
const labelPrefix = checkLabelPrefix(values['label-prefix']
  ?? (existsSync(prefixFile) ? readFileSync(prefixFile, 'utf8').trim() : DEFAULT_LABEL_PREFIX));

/** The PATH of the user's interactive login shell (zsh reads .zprofile and .zshrc). */
function loginShellPath(): string {
  const out = execFileSync('/bin/zsh', ['-lic', 'printf "\\n__SB__%s__SB__\\n" "$PATH"'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return /__SB__(.*)__SB__/.exec(out)?.[1] ?? '';
}

// Homebrew's stable link, so a `brew upgrade node` does not break the agents (process.execPath is the versioned path).
const node = existsSync('/opt/homebrew/bin/node') ? '/opt/homebrew/bin/node' : process.execPath;
const env: Record<string, string> = { PATH: agentPath(loginShellPath(), home), LANG: process.env.LANG ?? 'en_US.UTF-8' };
const agents = switchboardAgents({ home, node, env, labelPrefix });

const agentsDir = join(home, 'Library', 'LaunchAgents');
mkdirSync(agentsDir, { recursive: true });
mkdirSync(join(home, 'Library', 'Logs', 'Switchboard'), { recursive: true });
const others = readdirSync(agentsDir).filter(f => /switchboard\.(coordinator|runner)\.plist$/.test(f) && !f.startsWith(`${labelPrefix}.`));
if (!uninstall && others.length > 0) {
  throw new Error(`Switchboard LaunchAgents with another label prefix exist (${others.join(', ')}). Use --label-prefix with their `
    + 'prefix, or remove them first with --uninstall --label-prefix <their prefix>.');
}
for (const a of agents) {
  try { execFileSync('launchctl', ['bootout', `${domain}/${a.label}`], { stdio: 'ignore' }); } catch { /* not loaded */ }
  if (uninstall) {
    rmSync(a.file, { force: true });
    console.log(`removed ${a.label}`);
    continue;
  }
  writeFileSync(a.file, a.plist);
  execFileSync('launchctl', ['bootstrap', domain, a.file]);
  console.log(`loaded ${a.label} (${a.file})`);
}
if (!uninstall) {
  writeFileSync(prefixFile, `${labelPrefix}\n`);
  // The runner now runs the current release: install-release.sh never removes it while it does.
  writeFileSync(join(home, 'Switchboard', 'runner-release'), basename(realpathSync(join(home, 'Switchboard', 'current'))) + '\n');
  console.log(`node ${node}; logs in ${join(home, 'Library', 'Logs', 'Switchboard')}`);
}
