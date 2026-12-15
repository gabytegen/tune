#!/usr/bin/env node
// What tune's hooks did, from their own logs. Used by /tune:report.
//   node savings.mjs [--since ISO]      JSON summary
//
// Only what was logged is counted, and tokens are estimated (4 characters a token):
//   reads    whole-file reads sent to Grep + a ranged Read. Saving: the read's tokens,
//            capped where Read stops, less 2K for the search and range that replaced it.
//   trims    long Bash output shortened before Claude saw it. Saving: what was hidden.
//   agents, sessions   calls sent back to name a model or effort. Counted, not priced:
//            the saving depends on the model Claude then picked and the work it did.
import { isMain, readLog } from './lib.mjs';

export const RANGE_READ_TOKENS = 2_000;

/** @param {number} [since] ms since epoch */
export function savings(since = 0) {
  const gate = readLog('gate-log.jsonl', since);
  const trims = readLog('trim-log.jsonl', since);
  const count = (kind) => gate.filter((r) => r.kind === kind).length;
  const reads = gate.filter((r) => r.kind === 'read');
  return {
    since: since ? new Date(since).toISOString() : null,
    agents: count('agent'),
    sessions: count('session'),
    reads: reads.length,
    readTokensKeptOut: reads.reduce((n, r) => n + Math.max(0, (r.tokens || 0) - RANGE_READ_TOKENS), 0),
    trims: trims.length,
    trimTokensKeptOut: Math.round(trims.reduce((n, r) => n + (r.hidden || 0), 0) / 4),
  };
}

if (isMain(import.meta.url)) {
  const i = process.argv.indexOf('--since');
  const since = i > 0 ? Date.parse(process.argv[i + 1]) || 0 : 0;
  process.stdout.write(JSON.stringify(savings(since), null, 2) + '\n');
}
