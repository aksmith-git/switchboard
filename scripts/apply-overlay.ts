// Copies the private assets overlay over packages/web/public (npm run build:web runs this first; see
// docs/notes/deploy.md, "Private assets overlay"). Without the overlay directory it warns and carries on: the app
// builds with the public defaults.
//   node scripts/apply-overlay.ts            the overlay in ~/.switchboard/deploy.json "privateOverlay", else
//                                            $SWITCHBOARD_OVERLAY_DIR, else ~/.switchboard/private/overlay
//   node scripts/apply-overlay.ts --json     also prints the applied files as JSON on the last line (deploy.ts)
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyOverlay, describeOverlay, resolveOverlayDir } from '../packages/deploy/src/overlay.ts';

const repo = resolve(import.meta.dirname, '..');
const deployFile = join(homedir(), '.switchboard', 'deploy.json');
const deploy = (existsSync(deployFile) ? JSON.parse(readFileSync(deployFile, 'utf8')) : {}) as { privateOverlay?: string };
const dir = resolveOverlayDir(process.env.SWITCHBOARD_OVERLAY_DIR || deploy.privateOverlay);

const result = applyOverlay(dir, join(repo, 'packages', 'web', 'public'), repo);
for (const l of describeOverlay(result)) (result.present ? console.log : console.warn)(l);
if (process.argv.includes('--json')) console.log(JSON.stringify(result.applied));
