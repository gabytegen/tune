#!/usr/bin/env node
// tune UserPromptSubmit hook: the first-message check.
//
// No hook or setting can choose the model of a chat the user opens. What can be done
// is to size the task on the first message, while switching is still free (later, a
// switch throws away the chat's cache). If the chat's model or effort is more than the
// task needs, or a big task is missing its goal, Claude asks one question with options
// before starting: switch, use a sharper prompt, or go ahead. Otherwise it says nothing.
// TUNE_NO_FIRST=1 turns this off.
import fs from 'node:fs';
import path from 'node:path';
import { TUNE_DIR, ensureTuneDir, isMain, isPrompt, messageText, readHead, runHook } from './lib.mjs';

const SEEN_FILE = path.join(TUNE_DIR, 'first-seen.json');
const FORGET_AFTER_MS = 7 * 864e5;

export const CHECK = `tune first-message check. Before you start, size this task:
- lookups, questions, read-only checks: Haiku or Sonnet, effort low
- routine work (copy edits, one-file fixes, jobs that follow a recipe): Sonnet, medium
- multi-file work with a clear goal: Sonnet, high
- design choices, tricky bugs, vague or open-ended work: Opus, high
Also check whether a big task is missing its goal or what "done" looks like.
If your model or effort is above what the task needs, or a big task has gaps, ask ONE AskUserQuestion before any other work. Options, most useful first: "Switch to <model>, <effort> (Recommended)" if lower fits; "Use this sharper prompt" with your rewrite (only when there were gaps; put the full rewrite in the option's description); "Go ahead as written". If they pick a switch, call set_session_model and set_session_effort with session_id "self" when you have those tools (the user's pick is the request to switch); in a terminal, tell them to type /model <model> and /effort <effort> and wait. If nothing needs changing, or this message is a brief from another Claude session or an automated task rather than something the user typed, start the task and do not mention this check.`;

/**
 * Whether this prompt gets the check.
 * @param {{session_id?: string, prompt?: string, transcript_path?: string}} input
 * @param {Record<string, number>} seen  chats already past their first prompt
 * @param {Record<string, string | undefined>} [env]
 */
export function shouldCheck(input, seen, env = process.env) {
  const prompt = String(input.prompt || '').trim();
  if (!input.session_id || seen[input.session_id]) return false;
  if (!worthSizing(prompt, env.CLAUDE_CODE_ENTRYPOINT)) return false;
  return !hasEarlierPrompt(input.transcript_path, prompt);           // the chat began before tune
}

/**
 * The rules that need only the prompt itself (shared with bench/replay.mjs).
 * @param {string} prompt  trimmed
 * @param {string} [entrypoint]  CLAUDE_CODE_ENTRYPOINT
 */
export function worthSizing(prompt, entrypoint = '') {
  if (prompt.length < 20 || prompt.startsWith('/')) return false;  // too short to size, or a command
  if (prompt.startsWith('<')) return false;                         // scheduled tasks, notifications
  return !/^sdk/.test(entrypoint);                                  // headless: nobody to ask
}

/**
 * True when the transcript already holds a prompt other than this one (typed, sent by
 * another session, or scheduled). On a chat's real first prompt the transcript does not
 * exist yet. The first prompt sits near the top, so 2 MB is plenty.
 * @param {string | undefined} file
 * @param {string} prompt
 */
export function hasEarlierPrompt(file, prompt) {
  if (!file) return false;
  for (const line of readHead(file, 2 << 20).split('\n')) {
    if (!line.includes('"user"')) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (isPrompt(r) && !messageText(r.message.content).includes(prompt)) return true;
  }
  return false;
}

/** @param {string} id */
function remember(id) {
  /** @type {Record<string, number>} */
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')); } catch {}
  const now = Date.now();
  for (const k of Object.keys(seen)) if (now - seen[k] > FORGET_AFTER_MS) delete seen[k];
  seen[id] = now;
  ensureTuneDir();
  fs.writeFileSync(SEEN_FILE, JSON.stringify(seen));
}

if (isMain(import.meta.url)) {
  runHook((input) => {
    if (process.env.TUNE_NO_FIRST === '1' || !input.session_id) return null;
    let seen = {};
    try { seen = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')); } catch {}
    if (seen[input.session_id]) return null;
    const check = shouldCheck(input, seen);
    remember(input.session_id);
    return check ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: CHECK } } : null;
  });
}
