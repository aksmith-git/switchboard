import type { GptStatus, HealthInfo } from '@switchboard/protocol';

/**
 * Whether GPT tasks can run on a machine, from its runner's features and last /health (docs/notes/codex-cli.md), with
 * what to do there when not. Signed out is as the runner last checked (it looks again every few minutes); a GPT task
 * that starts anyway fails at once with the same advice.
 */
export function gptStatus(machine: string, features: readonly string[] | null, health: HealthInfo | null): GptStatus {
  if (!features) return { ready: false, problem: `The ${machine} is not connected: GPT can be picked once it is back.` };
  if (!features.includes('agents')) {
    return { ready: false, problem: `The ${machine} runs an older Switchboard that cannot run GPT tasks: update it there first.` };
  }
  const codex = health?.codex;
  if (!codex) return { ready: false, problem: `Not known yet whether the ${machine} has Codex.` };
  if (!codex.path) {
    return { ready: false, problem: `Codex is not installed on the ${machine}: install the Codex CLI there (npm install -g @openai/codex), then run \`codex login\`.` };
  }
  if (!codex.versionOk) {
    return { ready: false, problem: `Codex ${codex.version ?? '(version unknown)'} on the ${machine} is older than ${codex.minVersion}: update it there.` };
  }
  if (codex.signedIn === false) {
    return { ready: false, problem: `Codex is signed out on the ${machine}: run \`codex login\` there (with ChatGPT), then try again.` };
  }
  if (codex.method === 'apikey') {
    return { ready: true, problem: `Codex on the ${machine} is signed in with an API key, which bills the API rather than the ChatGPT plan.` };
  }
  return { ready: true, problem: null };
}
