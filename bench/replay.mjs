#!/usr/bin/env node
// Replay tune's hooks over your own Claude Code history and report what they would have
// done. Nothing runs; each recorded call is passed to the same decision functions the
// hooks use.
//
//   node bench/replay.mjs [--days 30] [--examples 5] [--exclude <text>] [--json]
//
// --exclude skips project folders whose name contains the text. A resumed or forked
// chat copies earlier calls into its new file; each call is counted once.
//
// File sizes are read from disk today, so a file that has since grown or shrunk is
// judged at its current size.
import fs from 'node:fs';
import path from 'node:path';
import { decide } from '../scripts/gate.mjs';
import { worthSizing } from '../scripts/first-prompt.mjs';
import { RANGE_READ_TOKENS } from '../scripts/savings.mjs';
import { CONFIG_DIR, isPrompt, messageText, readLines } from '../scripts/lib.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? Number(args[i + 1]) : def; };
const DAYS = opt('days', 30);
const EXAMPLES = opt('examples', 5);
const ROOT = path.join(CONFIG_DIR, 'projects');
const since = Date.now() - DAYS * 864e5;
const x = args.indexOf('--exclude');
const EXCLUDE = x >= 0 ? args[x + 1].toLowerCase() : null;
const seenCalls = new Set();

const stats = {
  days: DAYS,
  sessions: 0,
  calls: { agent: 0, session: 0, read: 0 },
  refused: { agent: 0, session: 0, read: 0 },
  refusedBy: { agent: {}, session: {} },
  readTokensAvoided: 0,
  examples: { agent: [], session: [], read: [] },
  firstPrompt: { sessions: 0, checked: 0, typed: 0 },
};

const kindOf = (name) => (name === 'Agent' || name === 'Task') ? 'agent'
  : name === 'Read' ? 'read'
  : /(^|__)start_session$/.test(name) ? 'session' : null;

function replay(file) {
  stats.sessions++;
  let firstPrompt = true;
  for (const line of readLines(file)) {
    // The first prompt: what the first-message hook would see. `turnOrigin` (not
    // visible to the hook) says whether the user typed it.
    if (firstPrompt && line.includes('"type":"user"')) {
      let r; try { r = JSON.parse(line); } catch { continue; }
      if (isPrompt(r)) {
        firstPrompt = false;
        stats.firstPrompt.sessions++;
        const hookFires = worthSizing(messageText(r.message.content).trim(), r.entrypoint);
        if (hookFires) stats.firstPrompt.checked++;
        if (hookFires && (r.turnOrigin === 'human' || r.origin?.kind === 'human')) stats.firstPrompt.typed++;
      }
      continue;
    }
    if (!line.includes('"tool_use"')) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    for (const c of r?.message?.content || []) {
      if (c?.type !== 'tool_use' || seenCalls.has(c.id)) continue;
      seenCalls.add(c.id);
      const kind = kindOf(c.name);
      if (!kind) continue;
      stats.calls[kind]++;
      const d = decide({ tool_name: c.name, tool_input: c.input || {} });
      if (!d) continue;
      stats.refused[kind]++;
      const t = c.input || {};
      if (kind === 'agent') { const k = t.subagent_type || '(none)'; stats.refusedBy.agent[k] = (stats.refusedBy.agent[k] || 0) + 1; }
      if (kind === 'session') { const k = `model=${t.model || '-'} effort=${t.effort || '-'}`; stats.refusedBy.session[k] = (stats.refusedBy.session[k] || 0) + 1; }
      if (kind === 'read') stats.readTokensAvoided += Math.max(0, d.tokens - RANGE_READ_TOKENS);
      if (stats.examples[kind].length < EXAMPLES) {
        stats.examples[kind].push(kind === 'read' ? t.file_path : kind === 'agent' ? `${t.subagent_type}: ${t.description || ''}` : String(t.prompt || '').slice(0, 80));
      }
    }
  }
}

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (EXCLUDE && e.name.toLowerCase().includes(EXCLUDE)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.jsonl') && !p.includes(`${path.sep}subagents${path.sep}`) && fs.statSync(p).mtimeMs >= since) replay(p);
  }
}

walk(ROOT);
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '-');
if (args.includes('--json')) {
  console.log(JSON.stringify(stats, null, 2));
} else {
  const { calls: n, refused: r } = stats;
  console.log(`tune replay: ${stats.sessions} chats, last ${DAYS} days\n`);
  console.log(`helper agents     ${r.agent} of ${n.agent} sent back to name a model (${pct(r.agent, n.agent)})`);
  console.log(`chats Claude made ${r.session} of ${n.session} sent back to set model/effort (${pct(r.session, n.session)})`);
  console.log(`file reads        ${r.read} of ${n.read} sent to search + range (${pct(r.read, n.read)}), ~${Math.round(stats.readTokensAvoided / 1000)}K tokens not read`);
  console.log(`first messages    ${stats.firstPrompt.checked} of ${stats.firstPrompt.sessions} chats get the first-message check; ${stats.firstPrompt.typed} were typed by you, the rest come from other sessions or tools`);
  for (const k of ['agent', 'session', 'read']) if (stats.examples[k].length) console.log(`\n${k} examples:\n  ` + stats.examples[k].join('\n  '));
}
