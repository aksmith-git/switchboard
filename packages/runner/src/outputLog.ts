import { appendFileSync, existsSync, readFileSync } from 'node:fs';

function readLines(file: string): string[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').map(l => l.replace(/\r$/, '')).filter(l => l.length > 0);
}

/**
 * Every stdout line of one claude process, numbered from 1 with no gaps, appended to a file and kept in memory (the
 * newest `keep` lines). readFrom and subscribe are synchronous, so a caller can replay then subscribe without missing
 * a line in between.
 */
export class OutputLog {
  readonly file: string;
  readonly #keep: number;
  #lastSeq: number;
  #recent: string[];
  readonly #listeners = new Set<(seq: number, line: string) => void>();

  constructor(file: string, keep = 2000) {
    this.file = file;
    this.#keep = keep;
    const existing = readLines(file);
    this.#lastSeq = existing.length;
    this.#recent = existing.slice(-keep);
  }

  get lastSeq(): number {
    return this.#lastSeq;
  }

  append(line: string): number {
    appendFileSync(this.file, line + '\n');
    this.#lastSeq++;
    this.#recent.push(line);
    if (this.#recent.length > this.#keep) this.#recent.shift();
    for (const listener of this.#listeners) listener(this.#lastSeq, line);
    return this.#lastSeq;
  }

  readFrom(fromSeq: number): Array<{ seq: number; line: string }> {
    if (fromSeq > this.#lastSeq) return [];
    const firstRecent = this.#lastSeq - this.#recent.length + 1;
    const lines = fromSeq >= firstRecent
      ? this.#recent.slice(fromSeq - firstRecent)
      : readLines(this.file).slice(fromSeq - 1, this.#lastSeq);
    return lines.map((line, i) => ({ seq: fromSeq + i, line }));
  }

  subscribe(listener: (seq: number, line: string) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }
}
