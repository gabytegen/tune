// Shared plumbing for tune's hooks and commands. No dependencies, Node 18+.
// (statusline.mjs is copied out of the plugin to run, so it keeps its own copy.)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

/** Claude Code's config folder (~/.claude, or CLAUDE_CONFIG_DIR). */
export const CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
/** tune's own folder. Everything tune writes lives here, private to the user.
 *  TUNE_STATE_DIR moves it (the benchmark uses this to keep runs apart). */
export const TUNE_DIR = process.env.TUNE_STATE_DIR || path.join(CONFIG_DIR, 'tune');

export function ensureTuneDir() {
  fs.mkdirSync(TUNE_DIR, { recursive: true, mode: 0o700 });
  return TUNE_DIR;
}

/** True when `url` (import.meta.url) is the script Node was started with. */
export function isMain(url) {
  try { return fs.realpathSync(fileURLToPath(url)) === fs.realpathSync(process.argv[1]); } catch { return false; }
}

/** The hook's JSON input from stdin; {} when there is none. */
export function readInput() {
  const raw = fs.readFileSync(0, 'utf8');
  return raw.trim() ? JSON.parse(raw) : {};
}

/** Append one record to a tune log, stamped with the time. Never throws. */
export function log(name, record) {
  try {
    ensureTuneDir();
    fs.appendFileSync(path.join(TUNE_DIR, name), JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n');
  } catch {}
}

/** Records of a tune log, optionally only those at or after `since` (ms). */
export function readLog(name, since = 0) {
  try {
    return fs.readFileSync(path.join(TUNE_DIR, name), 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((r) => r && Date.parse(r.at) >= since);
  } catch { return []; }
}

/** The first `bytes` of a file as text, or '' if it cannot be read. */
export function readHead(file, bytes) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(bytes);
      return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, bytes, 0));
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
}

/** Lines of a file of any size, read in 4 MB blocks. A single line over 64 MB is skipped. */
export function* readLines(file) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 22);
  let rest = '';
  try {
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) {
      const parts = (rest + buf.toString('utf8', 0, n)).split('\n');
      rest = parts.pop();
      if (rest.length > 64 << 20) rest = '';
      yield* parts;
    }
    if (rest) yield rest;
  } finally { fs.closeSync(fd); }
}

/** The text of a transcript message's content (a string or a list of blocks). */
export function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((x) => x?.text || '').join('\n');
  return '';
}

/** True for a transcript record that is a prompt (not a tool result or meta line). */
export function isPrompt(record) {
  const c = record?.message?.content;
  return record?.type === 'user' && !record.isMeta && !(Array.isArray(c) && c.some((x) => x?.type === 'tool_result'));
}

/**
 * Run a hook: read its input, call `handle`, print what it returns as JSON. Any error
 * lets Claude Code carry on as if the hook were not there; a broken helper must never
 * block the user's work.
 */
export function runHook(handle) {
  try {
    const out = handle(readInput());
    if (out) process.stdout.write(JSON.stringify(out));
  } catch {}
  process.exitCode = 0;
}

/** The size Claude Code compacts a chat at, if the user set one (env wins, as in Claude Code). */
export function compactWindow() {
  let w = Number(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  if (!w) try { w = Number(JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'settings.json'), 'utf8')).autoCompactWindow); } catch {}
  return w >= 100000 ? w : null;
}
