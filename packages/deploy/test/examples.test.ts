import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCoordinatorConfig } from '../../coordinator/src/config.ts';
import { parseRunnerConfig } from '../../runner/src/config.ts';

const example = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', 'config', name), 'utf8'));

describe('the example configs in config/', () => {
  it('are valid, and the laptop runner matches its coordinator entry', () => {
    const co = parseCoordinatorConfig(example('coordinator.example.json'));
    const runner = parseRunnerConfig(example('runner.example.json'));
    expect(co.machines[runner.machine].token).toBe(runner.token);
    expect(co.machines[runner.machine].url).toBe(`ws://${runner.listen[0]}`);
    expect(co.router.machine).toBe(runner.allowedCaller);
  });
});
