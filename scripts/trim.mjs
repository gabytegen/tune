#!/usr/bin/env node
// tune PostToolUse hook for Bash. When a command prints a long output (10K-30K characters,
// 150+ lines), Claude sees the start, the end and the error lines (with a little context),
// and the full output is saved to a private file it can read if needed. Above 30K
// characters Claude Code already shortens output itself, so tune leaves those alone.
// The command itself already ran unchanged. TUNE_NO_TRIM=1 turns this off; prefix a
// command with TUNE_FULL=1 to see all of its output.
import fs from 'node:fs';
import path from 'node:path';
import { TUNE_DIR } from './lib.mjs';

const MIN = 10000, MAX = 30000, MIN_LINES = 150;
const HEAD = 30, TAIL = 50, MAX_ERR = 20, CTX = 2;
const ERR = /\b(error|errors|failed|failure|failing|exception|traceback|panic|fatal)\b|✗|✖|FAIL\b/i;
const DIR = TUNE_DIR;

function shorten(text, full) {
  const lines = text.split('\n');
  if (text.length <= MIN || text.length > MAX || lines.length < MIN_LINES) return null;
  const mid0 = HEAD, mid1 = lines.length - TAIL;
  const keep = new Set();
  let errCount = 0;
  for (let i = mid0; i < mid1 && errCount < MAX_ERR; i++) {
    if (!ERR.test(lines[i])) continue;
    errCount++;
    for (let j = Math.max(mid0, i - CTX); j <= Math.min(mid1 - 1, i + CTX); j++) keep.add(j);
  }
  const out = lines.slice(0, HEAD);
  out.push(`… [tune: showing ${HEAD} first lines, ${TAIL} last lines${errCount ? ` and ${errCount} error lines with context` : ''} of ${lines.length}. Full output: ${full} (Read with an offset for a part). To see everything, rerun with TUNE_FULL=1 in front]`);
  let last = -2;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i !== last + 1) out.push('  …');
    out.push(`  ${i + 1}: ${lines[i].slice(0, 200)}`);
    last = i;
  }
  out.push('…', ...lines.slice(mid1));
  const result = out.join('\n');
  return result.length < text.length * 0.6 ? result : null; // not worth it otherwise
}

try {
  if (process.env.TUNE_NO_TRIM === '1') process.exit(0);
  const input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const r = input.tool_response;
  if (!r || typeof r !== 'object' || r.isImage) process.exit(0);
  if (/\bTUNE_FULL=1\b/.test(String(input.tool_input?.command || ''))) process.exit(0);
  const stdout = typeof r.stdout === 'string' ? r.stdout : '';
  const stderr = typeof r.stderr === 'string' ? r.stderr : '';
  if (stdout.length <= MIN && stderr.length <= MIN) process.exit(0);

  const outDir = path.join(DIR, 'output');
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const stamp = Date.now();
  const fullOut = path.join(outDir, `${stamp}.out.txt`), fullErr = path.join(outDir, `${stamp}.err.txt`);
  const newOut = shorten(stdout, fullOut);
  const newErr = shorten(stderr, fullErr);
  if (!newOut && !newErr) process.exit(0);
  if (newOut) fs.writeFileSync(fullOut, stdout, { mode: 0o600 });
  if (newErr) fs.writeFileSync(fullErr, stderr, { mode: 0o600 });
  const hidden = (newOut ? stdout.length - newOut.length : 0) + (newErr ? stderr.length - newErr.length : 0);
  try { fs.appendFileSync(path.join(DIR, 'trim-log.jsonl'), JSON.stringify({ at: new Date().toISOString(), hidden }) + '\n'); } catch {}

  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      updatedToolOutput: { ...r, stdout: newOut || stdout, stderr: newErr || stderr },
    },
  }));
} catch {
  process.exit(0);
}
