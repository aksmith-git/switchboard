import type { ChildProcess } from 'node:child_process';
import type { Effort } from '@switchboard/protocol';

/** What starts a task or router process; the runner fills in the folder and the files. */
export type SpawnInput =
  | {
    kind: 'task'; project: string; mode: 'auto' | 'bypass'; resumeSessionId?: string; fork?: boolean; model?: string; effort?: Effort;
    mcp?: { url: string; token: string };
    /** Which CLI runs it: absent is Claude Code. Only runners whose hello lists the 'agents' feature take another. */
    agent?: 'claude' | 'codex';
  }
  | { kind: 'router'; routerId: string; systemPrompt: string; mcp: { url: string; token: string }; resumeSessionId?: string; model?: string; effort?: Effort };

/** What a driver needs to start one process. */
export interface StartContext {
  input: SpawnInput;
  /** The project folder (a task) or the router's folder, resolved by the runner. */
  cwd: string;
  procId: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** A file in the runner's temp folder for this process, removed when it ends. */
  tmpFile: (name: string) => string;
}

/**
 * One running agent process. The runner keeps its output log, seq numbers, attach, kill and recovery the same for
 * every agent; the driver decides the command line, what may be written to the process and what goes in the log.
 */
export interface AgentRun {
  child: ChildProcess;
  /** The session id the process starts with (a Claude --session-id, a resumed id, or Codex's thread id once known). */
  ready: Promise<string>;
  /** One stdout line of the process: the lines for the output log (Claude's as they are). */
  fromChild(line: string): string[];
  /** One line from the coordinator; throws RunnerError bad_line when it is not allowed. */
  toChild(line: string): void;
  /** Lines to log that the driver made itself (Codex's translated events, answers to control requests). */
  onLog(write: (line: string) => void): void;
  /** Ends the process gently (Claude: close stdin, so it exits when no turn runs). */
  end(): void;
}

/** One CLI the runner can drive. */
export interface AgentDriver {
  /** Starts the process; rejects with RunnerError when the CLI is missing or refuses. */
  start(ctx: StartContext): Promise<AgentRun>;
  /** Whether a process name (from ps or tasklist) is this agent's, to clean up after a runner restart. */
  isOwnProcess(name: string): boolean;
}
