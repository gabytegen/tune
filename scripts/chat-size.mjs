#!/usr/bin/env node
// tune UserPromptSubmit hook: tells the user when the chat has grown big, and gives
// Claude one short line (about 60 tokens) so it moves a new, unrelated task to a fresh
// chat instead of piling it onto this one. Every reply re-reads the whole chat, so a 400K chat spends
// about four times what a 100K chat does on each reply. Shown once per size step
// (200K, 300K, 400K, 600K, 800K) per chat. Fast and silent on any error.
// TUNE_NO_NUDGE=1 turns it off.
import fs from 'node:fs';
import path from 'node:path';
import { TUNE_DIR, CONFIG_DIR, compactWindow } from './lib.mjs';

const DIR = TUNE_DIR;
const CONFIG = CONFIG_DIR;
const BASE = [200, 300, 400, 600, 800].map((k) => k * 1000);

export { compactWindow };

export function steps(w = compactWindow()) {
  if (!w) return BASE;
  const first = Math.round(w * 0.6 / 10000) * 10000;
  return [first, ...BASE.filter((s) => s > first)];
}

// size of the chat at the last main-chat reply, from the end of the transcript
export function lastContext(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 2 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      if (!l.includes('"usage"') || !l.includes('"assistant"')) continue;
      let r; try { r = JSON.parse(l); } catch { continue; }
      if (r.type !== 'assistant' || r.isSidechain || !r.message?.usage || r.message.model === '<synthetic>') continue;
      const u = r.message.usage;
      return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    }
  } finally { fs.closeSync(fd); }
  return null;
}

try {
  if (process.env.TUNE_NO_NUDGE === '1') process.exit(0);
  const input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  if (!input.transcript_path || !input.session_id) process.exit(0);
  const ctx = lastContext(input.transcript_path);
  if (!ctx) process.exit(0);
  const STEPS = steps();
  const step = STEPS.filter((s) => ctx >= s).pop();
  const file = path.join(DIR, 'chat-size.json');
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const save = () => {
    const keys = Object.keys(seen);
    if (keys.length > 100) for (const k of keys.slice(0, keys.length - 100)) delete seen[k];
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(seen));
  };
  if (!step) {
    // the chat shrank below the first step (it compacted): show the line again next time it grows
    if (seen[input.session_id]) { delete seen[input.session_id]; save(); }
    process.exit(0);
  }
  if ((seen[input.session_id] || 0) >= step) process.exit(0);
  seen[input.session_id] = step;
  save();

  let start = null;
  try { start = JSON.parse(fs.readFileSync(path.join(DIR, 'last-scan.json'), 'utf8')).metrics?.startContext || null; } catch {}
  const k = Math.round(ctx / 1000);
  const times = start ? Math.max(2, Math.round(ctx / start)) : null;
  const msg = `tune: this chat is ${k}K tokens, and every reply re-reads all of it` +
    (times ? ` (about ${times}x a new chat)` : '') +
    '. Starting something new? /tune:fresh, then /clear, keeps your place in a small chat. Same task? /compact.';
  const forClaude = `tune: this chat is ${k}K tokens and every reply re-reads all of it. If the user's new message starts a task unrelated to the work in this chat, do not start it here: first save a /tune:fresh handoff note for the current work (only if something is unfinished), then tell the user in one line to start it in a new chat (/clear, or a new session in the desktop app). If it continues the same work, carry on and do not mention this.`;
  process.stdout.write(JSON.stringify({ systemMessage: msg, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: forClaude } }));
} catch {}
