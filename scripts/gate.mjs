#!/usr/bin/env node
// tune PreToolUse hook: rules Claude cannot skip.
//
// Advice alone is mostly ignored: most helper agents and sessions Claude opens run on
// the chat's own model, even when a start line asks otherwise. So these calls are refused once with a short reason, and
// Claude calls again with the fix:
//
//   Agent / Task     a helper that would inherit the chat's model must name one.
//   start_session    a session Claude opens (desktop app) must name its effort, and its
//                    model unless the work is hard; effort high or above keeps Claude's.
//   Read             reading a whole text file over 40 KB goes through Grep and a
//                    ranged Read. A `limit` reads the start as before.
//
// The hook refuses and never rewrites: in auto mode a rewritten input can be refused
// anyway, while a refusal's reason always reaches Claude. Each refusal is logged to
// ~/.claude/tune/gate-log.jsonl for /tune:report. TUNE_NO_GATE=1 turns it all off.
import fs from 'node:fs';
import path from 'node:path';
import { isMain, log, runHook } from './lib.mjs';

export const BIG_READ_BYTES = 40_000;
/** Read stops a whole-file read at about this many tokens. */
export const READ_CAP_TOKENS = 25_000;
/** @param {number} bytes */
export const readTokens = (bytes) => Math.min(Math.round(bytes / 4), READ_CAP_TOKENS);

// Built-in helpers that run on the chat's model unless told otherwise. On a
// subscription even Explore runs on Opus. Helpers that set their own model (tune:scout,
// most plugin agents) and forks pass.
const INHERITS = new Set(['', 'general-purpose', 'Explore', 'Plan', 'claude', 'code-reviewer']);
const MEDIA = /\.(png|jpe?g|gif|webp|bmp|svg|pdf|ipynb)$/i;

export const TIERS = 'haiku for searching, reading and lookups; sonnet for edits, multi-step work and reviews; opus only for a hard design choice or a bug that failed its check twice';

const SESSION_REASON = 'tune: choose this session\'s model and effort from its task, or it copies yours. Call start_session again with them: '
  + '"claude-haiku-5-5" + "low" for lookups and read-only checks; "claude-sonnet-5-5" + "medium" for routine work (copy edits, one-file fixes, jobs that follow a recipe); '
  + '"claude-sonnet-5-5" + "high" for multi-file work with a clear goal; only for design choices, tricky bugs or open-ended work, leave model out and pass effort "high" to keep yours. '
  + 'A "fork" context keeps your model, so pass effort only.';

/**
 * @typedef {{kind: 'agent'|'session'|'read', reason: string, tokens?: number}} Refusal
 * @typedef {{tool_name?: string, tool_input?: Record<string, any>}} ToolCall
 */

/**
 * What the gate does with one tool call: null lets it run.
 * @param {ToolCall} call
 * @returns {Refusal | null}
 */
export function decide({ tool_name: name = '', tool_input: t = {} }) {
  if (name === 'Agent' || name === 'Task') return checkAgent(t);
  if (/(^|__)start_session$/.test(name)) return checkSession(t);
  if (name === 'Read') return checkRead(t);
  return null;
}

/** @returns {Refusal | null} */
function checkAgent(t) {
  if (t.model) return null;
  const type = String(t.subagent_type ?? '');
  if (type === 'fork' || !INHERITS.has(type)) return null;
  return {
    kind: 'agent',
    reason: `tune: name the model for this helper, or it runs on this chat's model, the most expensive choice. Call Agent again with the same input plus "model": ${TIERS}.`,
  };
}

/** @returns {Refusal | null} */
function checkSession(t) {
  if (!t.prompt || t.proposal_id) return null; // an offer card, or starting one
  const keepsModel = t.context === 'fork' || ['high', 'xhigh', 'max'].includes(t.effort);
  if (t.effort && (t.model || keepsModel)) return null;
  return { kind: 'session', reason: SESSION_REASON };
}

/** @returns {Refusal | null} */
function checkRead(t) {
  if (t.limit || t.offset || t.pages) return null;
  const file = String(t.file_path || '');
  if (!file || MEDIA.test(file)) return null;
  let size;
  try { size = fs.statSync(file).size; } catch { return null; }
  if (size <= BIG_READ_BYTES || isBinary(file)) return null;
  const tokens = readTokens(size);
  return {
    kind: 'read',
    tokens,
    reason: `tune: ${path.basename(file)} is ${Math.round(size / 1000)} KB, about ${Math.round(tokens / 1000)}K tokens to read whole, and every later reply re-reads it. Find the part you need with Grep (-n for line numbers), then Read it with offset and limit. If you need the start of the file, pass a limit.`,
  };
}

/** Archives, fonts and databases are not text Claude would page through. */
function isBinary(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const head = Buffer.alloc(8192);
      return head.subarray(0, fs.readSync(fd, head, 0, head.length, 0)).includes(0);
    } finally { fs.closeSync(fd); }
  } catch { return false; }
}

if (isMain(import.meta.url)) {
  runHook((input) => {
    if (process.env.TUNE_NO_GATE === '1') return null;
    const d = decide(input);
    if (!d) return null;
    log('gate-log.jsonl', { kind: d.kind, tokens: d.tokens, session: input.session_id });
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason } };
  });
}
