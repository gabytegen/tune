#!/usr/bin/env node
// tune SessionStart hook. Fast and silent on any error.
//  - loads a /tune:fresh handoff note for this folder after /clear or at startup
//  - shows the user (not the model) one line a day: a first-run tip, or proof tune is
//    working, led by a reminder while auto-compact is not set
//  - tells Claude (one short line) to send searches to the cheap scout helper
//  - keeps the status line copy current, writes a heartbeat, prunes old files
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, TUNE_DIR, compactWindow } from './lib.mjs';
import { fileURLToPath } from 'node:url';

const CLAUDE_DIR = CONFIG_DIR;
const DIR = TUNE_DIR;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const result = { };
const ctx = [];
const show = [];
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

try {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch {}
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(DIR, 'heartbeat'), new Date().toISOString());

  // keep the status line copy up to date with the plugin
  try {
    const src = path.join(HERE, 'statusline.mjs'), dst = path.join(DIR, 'statusline.mjs');
    if (fs.existsSync(dst) && fs.readFileSync(src, 'utf8') !== fs.readFileSync(dst, 'utf8')) fs.copyFileSync(src, dst);
  } catch {}

  // 1. handoff note for this folder
  if (input.source !== 'resume' && input.cwd) {
    const note = path.join(DIR, 'handoff', input.cwd.replace(/\//g, '-') + '.md');
    try {
      const st = fs.statSync(note);
      if (Date.now() - st.mtimeMs < 12 * 3600e3) {
        ctx.push('Handoff note from the previous chat in this folder (saved with /tune:fresh). Background only:\n\n' + fs.readFileSync(note, 'utf8').slice(0, 6000));
        show.push('tune: loaded your /tune:fresh note.');
      }
      fs.rmSync(note);
    } catch {}
  }

  // 1b. helper routing. Without this line Claude picks its built-in helpers, which run on
  // the main model, and scout is never used. Chats Claude opens copy its model and effort unless
  // it asks for less. About 150 tokens. TUNE_NO_ROUTE=1 turns it off.
  if (process.env.TUNE_NO_ROUTE !== '1') {
    ctx.push('tune: for a search or read-only lookup that takes 3+ searches or files, or a web lookup, use the tune:scout agent (Haiku). Use tune:thinker (Opus) only for a hard design choice or bug, or work that failed its check twice.');
  }

  // 2. one line a day for the user
  let state = {};
  try { state = JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8')); } catch {}
  const today = localDay();
  if (input.source !== 'resume' && state.lastShown !== today) {
    let line = null;
    if (!state.lastApplied) {
      state.nudges = (state.nudges || 0) + 1;
      if (state.nudges <= 3) line = 'tune is installed. Type /tune:up once: it shows where your Claude usage went and fixes it (about 3 minutes; nothing changes without your yes).';
    } else {
      const since = Date.parse(state.lastApplied);
      const days = Math.floor((Date.now() - since) / 864e5);
      const hits = countLimitHits(since);
      const hidden = trimmedChars(since);
      const before = state.firstBaseline?.metrics?.limitHitsPerWeek;
      const parts = [];
      // The biggest single saving, so it is asked for until it is on.
      if (!compactWindow()) parts.push('auto-compact is not set, so chats grow far past 200K (the biggest cost); /tune:up sets it');
      if (hits !== null) parts.push(`${hits} limit hit${hits === 1 ? '' : 's'} since tuning ${days} day${days === 1 ? '' : 's'} ago${typeof before === 'number' ? ` (before: ${before}/week)` : ''}`);
      if (hidden > 0) parts.push(`${Math.round(hidden / 1000)}K characters of command output kept out of chats`);
      if (days >= 7 && !state.reportSeen) parts.push('/tune:report for the full before/after');
      if (parts.length) line = 'tune: ' + parts.join(' · ');
    }
    if (line) { show.push(line); state.lastShown = today; }
    try { fs.writeFileSync(path.join(DIR, 'state.json'), JSON.stringify(state, null, 2), { mode: 0o600 }); } catch {}
  }

  // 3. tidy: old output files and leftovers
  prune(path.join(DIR, 'output'), 2);
  prune(path.join(DIR, 'handoff'), 2);
} catch {}

if (ctx.length) result.hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext: ctx.join('\n\n') };
if (show.length) result.systemMessage = show.join('\n');
if (ctx.length || show.length) process.stdout.write(JSON.stringify(result));
process.exit(0);

function countLimitHits(since) {
  // Byte search in history files changed since tuning. Incremental: it remembers how far
  // it read in each file (history files only grow), so each run reads only new bytes.
  // Reads at most 300 MB a run (the hook has 10 s); past that it saves its progress,
  // shows nothing (null) and goes on from there next time.
  const root = path.join(CLAUDE_DIR, 'projects');
  const cacheFile = path.join(DIR, 'limit-scan.json');
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}
  if (cache.since !== since || cache.v !== 2) cache = { v: 2, since, files: {}, hits: [] };
  const seen = {};
  const hits = new Set(cache.hits);
  const NEEDLE = Buffer.from("You've hit your");
  let budget = 3e8;
  let done = true;
  try {
    for (const d of fs.readdirSync(root)) {
      const dir = path.join(root, d);
      let files = [];
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { continue; }
      for (const f of files) {
        const fp = path.join(dir, f);
        let st;
        try { st = fs.statSync(fp); } catch { continue; }
        if (st.mtimeMs < since) continue;
        seen[fp] = true;
        let from = cache.files[fp] || 0;
        if (from > st.size) from = 0; // file was rewritten
        if (from === st.size) continue;
        from = Math.max(0, from - 4096); // a line may straddle the old end
        if ((budget -= st.size - from) < 0) { done = false; continue; }
        const buf = Buffer.alloc(st.size - from);
        const fd = fs.openSync(fp, 'r');
        try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); }
        let i = buf.indexOf(NEEDLE);
        while (i >= 0) {
          const lineStart = buf.lastIndexOf(10, i) + 1;
          let lineEnd = buf.indexOf(10, i);
          if (lineEnd < 0) lineEnd = buf.length;
          const line = buf.toString('utf8', lineStart, lineEnd);
          // only Claude Code's own limit message counts, not a chat that quotes one
          let rec = null;
          try { rec = JSON.parse(line); } catch {}
          const c = rec?.message?.content;
          const text = rec?.message?.model === '<synthetic>' && Array.isArray(c) ? c.map((x) => x?.text || '').join(' ') : '';
          const msg = /^You've hit your ([\w-]+) limit · resets ([^(\n]+)/.exec(text.trim());
          if (msg && Date.parse(rec.timestamp) >= since) hits.add(String(rec.timestamp).slice(0, 10) + '|' + msg[1] + '|' + msg[2].trim());
          i = buf.indexOf(NEEDLE, lineEnd);
        }
        cache.files[fp] = st.size;
      }
    }
  } catch { return null; }
  // drop files that no longer exist or fell out of the window
  for (const fp of Object.keys(cache.files)) if (!seen[fp]) delete cache.files[fp];
  cache.hits = [...hits];
  try { fs.writeFileSync(cacheFile, JSON.stringify(cache), { mode: 0o600 }); } catch {}
  return done ? hits.size : null;
}

function trimmedChars(since) {
  try {
    return fs.readFileSync(path.join(DIR, 'trim-log.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map((l) => JSON.parse(l)).filter((r) => Date.parse(r.at) >= since).reduce((a, r) => a + (r.hidden || 0), 0);
  } catch { return 0; }
}

function prune(dir, days) {
  try {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (Date.now() - fs.statSync(p).mtimeMs > days * 864e5) fs.rmSync(p, { force: true });
    }
  } catch {}
}
