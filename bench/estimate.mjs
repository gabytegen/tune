#!/usr/bin/env node
// One number: how much less usage your Claude Code history would have cost with tune.
//
//   node bench/estimate.mjs [--days 30 | --from 2026-09-01] [--to 2026-12-04]
//                           [--exclude <text>] [--json]
//
// --from/--to pick replies by date (default: the last 30 days). Point --to at the day
// before you ran /tune:up to replay only the time without tune. --exclude skips project
// folders whose name contains the text.
//
// It prices what Claude Code recorded, at API list prices (usage on a plan is drawn
// down in proportion to the same token costs), then prices the same replies again with
// tune's settings and rules:
//
//   compaction     /tune:up sets auto-compact at 200K. With that setting a chat compacts
//                  at about COMPACT_AT tokens and comes back at about AFTER_COMPACT
//                  (medians of 355 compactions after the setting went on). A longer reply
//                  is cut the same way: AFTER_COMPACT plus how far it has grown since the
//                  last cut. Each cut is charged as a compaction: reading COMPACT_AT,
//                  writing a summary, and writing AFTER_COMPACT to the cache.
//   helper agents  Each agent tune would have sent back is linked to its own transcript
//                  and priced on the model tune asks for (Haiku for Explore, Sonnet for
//                  the rest). Same tokens both ways.
//   big reads      Tokens not read, charged once as a cache write and then as a cache
//                  read on every later reply in that chat until it compacts.
//   overhead       tune's own text costs about 1,000 tokens per reply (measured in
//                  bench/run.mjs). Charged as a cache read on every reply, helpers too.
//
// Not counted, so the number is low: sessions tune would have sent back (their
// transcripts cannot be linked), Bash output trimming, and the first-message check.
// Not modeled, so the number could be high: a cheaper model taking more turns, and
// work redone because a compaction dropped something.
import fs from 'node:fs';
import path from 'node:path';
import { decide } from '../scripts/gate.mjs';
import { RANGE_READ_TOKENS } from '../scripts/savings.mjs';
import { CONFIG_DIR, isMain, readLines } from '../scripts/lib.mjs';

const args = process.argv.slice(2);
/** @param {string} name */
const arg = (name) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : undefined; };
const DAYS = Number(arg('days') || 30);
const FROM = arg('from') || new Date(Date.now() - DAYS * 864e5).toISOString().slice(0, 10);
const TO = arg('to') || '9999';
const EXCLUDE = arg('exclude')?.toLowerCase() || null;
const ROOT = path.join(CONFIG_DIR, 'projects');

/** Per-reply tokens tune adds, from the bench (median 800 to 980). */
export const OVERHEAD_TOKENS = 1000;
/** With autoCompactWindow 200000: median context when a chat compacts. */
export const COMPACT_AT = 168_000;
/** Median context of the first reply after those compactions. */
export const AFTER_COMPACT = 114_000;
/** Tokens a compaction writes as its summary. */
const SUMMARY_TOKENS = 10_000;

// $ per million tokens: input, output, cache read. Cache writes are 1.25x input (5 min)
// or 2x input (1 hour). First match wins.
/** @type {Array<{re: RegExp, input: number, output: number, read: number}>} */
const PRICES = [
  { re: /fable-5-2|mythos-5-2/, input: 8, output: 40, read: 0.8 },
  { re: /fable|mythos/, input: 10, output: 50, read: 1 },
  { re: /opus-5-5/, input: 4, output: 20, read: 0.2 },
  { re: /opus/, input: 5, output: 25, read: 0.5 },
  { re: /sonnet-5-5/, input: 2, output: 10, read: 0.1 },
  { re: /sonnet-5/, input: 2, output: 10, read: 0.2 },
  { re: /sonnet/, input: 3, output: 15, read: 0.3 },
  { re: /haiku-5-5/, input: 0.1, output: 0.5, read: 0.01 },
  { re: /haiku/, input: 1, output: 5, read: 0.1 },
];
/** @param {string} [model] */
const price = (model) => PRICES.find((p) => p.re.test(model || '')) || PRICES[2];

/** Dollar cost of one usage record on one model. */
export function cost(u, model) {
  const p = price(model);
  const hour = u.cache_creation?.ephemeral_1h_input_tokens || 0;
  const write = (u.cache_creation_input_tokens || 0) - hour;
  return ((u.input_tokens || 0) * p.input + (u.output_tokens || 0) * p.output
    + (u.cache_read_input_tokens || 0) * p.read + write * p.input * 1.25 + hour * p.input * 2) / 1e6;
}

/** Context a reply was sent with. */
const contextOf = (u) => (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);

/**
 * The same reply in a chat that compacts at COMPACT_AT. `state` follows one transcript
 * ({last: 0, cuts: 0} to start). Returns the cut usage and how many new compactions it took.
 */
export function capped(u, state) {
  const ctx = contextOf(u);
  if (ctx < state.last - 50_000) state.cuts = 0; // the chat compacted on its own
  state.last = ctx;
  if (ctx <= COMPACT_AT) return { usage: u, compactions: 0 };
  const span = COMPACT_AT - AFTER_COMPACT;
  const cuts = Math.floor((ctx - AFTER_COMPACT) / span);
  const sim = AFTER_COMPACT + ((ctx - AFTER_COMPACT) % span);
  const added = Math.max(0, cuts - state.cuts);
  state.cuts = Math.max(state.cuts, cuts);
  const write = Math.min(u.cache_creation_input_tokens || 0, sim);
  const hour = Math.min(u.cache_creation?.ephemeral_1h_input_tokens || 0, write);
  return {
    usage: {
      ...u,
      cache_creation_input_tokens: write,
      cache_creation: { ephemeral_1h_input_tokens: hour },
      cache_read_input_tokens: Math.max(0, sim - write - (u.input_tokens || 0)),
    },
    compactions: added,
  };
}

/** One compaction: read the chat, write the summary, write the shorter chat to the cache. */
export const compactionCost = (model) => cost({
  cache_read_input_tokens: COMPACT_AT, output_tokens: SUMMARY_TOKENS, cache_creation_input_tokens: AFTER_COMPACT,
}, model);

// A resumed or forked chat copies earlier replies into its new file, so replies and
// calls are counted once across all files.
const seen = new Set();
const seenCalls = new Set();

/** The reply on this line if it is new and inside the date range, else null. */
function reply(r) {
  const m = r.message;
  if (r.type !== 'assistant' || !m?.usage || !m.id || seen.has(m.id) || m.model === '<synthetic>') return null;
  seen.add(m.id);
  return inRange(r) ? m : null;
}

/** @param {any} r */
function inRange(r) {
  const day = String(r.timestamp || '').slice(0, 10);
  return day >= FROM && day <= TO;
}

const target = (type) => (type === 'Explore' ? 'claude-haiku-5-5' : 'claude-sonnet-5-5');

const s = {
  from: FROM, to: TO, chats: 0, replies: 0, spend: 0,
  compaction: { added: 0, saved: 0, cost: 0 },
  agents: { refused: 0, linked: 0, spent: 0, onTarget: 0 },
  reads: { refused: 0, saved: 0 },
  overhead: 0,
};

/** Price one reply as it ran and as it would have run with tune. */
function tally(m, state, helperType) {
  const c = cost(m.usage, m.model);
  const cut = capped(m.usage, state);
  const onCap = cost(cut.usage, m.model);
  s.replies++; s.spend += c;
  s.compaction.added += cut.compactions;
  s.compaction.saved += c - onCap;
  s.compaction.cost += cut.compactions * compactionCost(m.model);
  s.overhead += OVERHEAD_TOKENS * price(m.model).read / 1e6;
  if (helperType === undefined) return;
  s.agents.spent += onCap;
  s.agents.onTarget += Math.min(onCap, cost(cut.usage, target(helperType)));
}

function chat(file) {
  const dir = path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents');
  const refusedAgents = new Map(); // tool_use id -> { type, id? }
  const reads = []; // { at: reply count when refused, tokens }
  const perReply = []; // chat model's prices per reply; null marks a compaction
  const state = { last: 0, cuts: 0 };
  let counted = false;

  for (const line of readLines(file)) {
    if (!line.includes('"usage"') && !line.includes('compact_boundary') && !line.includes('"toolUseResult"')) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (r.subtype === 'compact_boundary') { perReply.push(null); continue; }
    const m = reply(r);
    if (m) {
      if (!counted) { s.chats++; counted = true; }
      tally(m, state, undefined);
      perReply.push(price(m.model));
    }
    // A reply's blocks are written one per line under the same id, so calls are read
    // from every assistant line, not only the first.
    if (r.type === 'assistant' && inRange(r)) {
      for (const c of r.message?.content || []) {
        if (c?.type !== 'tool_use' || seenCalls.has(c.id)) continue;
        seenCalls.add(c.id);
        const d = decide({ tool_name: c.name, tool_input: c.input || {} });
        if (d?.kind === 'agent') { s.agents.refused++; refusedAgents.set(c.id, { type: c.input?.subagent_type || '' }); }
        if (d?.kind === 'read') { s.reads.refused++; reads.push({ at: perReply.length, tokens: Math.max(0, d.tokens - RANGE_READ_TOKENS) }); }
      }
    }
    const id = r.toolUseResult?.agentId;
    const use = (r.message?.content || []).find?.((c) => c?.type === 'tool_result')?.tool_use_id;
    if (id && refusedAgents.has(use)) refusedAgents.get(use).id = id;
  }
  // A whole read refused at reply k is written to the cache on the next reply, then
  // re-read on every reply after that until the chat compacts.
  for (const r of reads) {
    let first = true;
    for (const p of perReply.slice(r.at)) {
      if (p === null) break;
      s.reads.saved += r.tokens * (first ? p.input * 1.25 : p.read) / 1e6; first = false;
    }
  }
  // Helpers: all of them count toward the total; the refused ones are repriced.
  const refusedIds = new Map([...refusedAgents.values()].filter((v) => v.id).map((v) => [v.id, v.type]));
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue;
    const type = refusedIds.get(f.replace(/^agent-/, '').replace(/\.jsonl$/, ''));
    if (type !== undefined) s.agents.linked++;
    const st = { last: 0, cuts: 0 };
    for (const line of readLines(path.join(dir, f))) {
      if (!line.includes('"usage"')) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }
      const m = reply(r);
      if (m) tally(m, st, type);
    }
  }
}

const since = Date.parse(FROM);
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (EXCLUDE && e.name.toLowerCase().includes(EXCLUDE)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'subagents') walk(p); }
    else if (e.name.endsWith('.jsonl') && fs.statSync(p).mtimeMs >= since) chat(p);
  }
}

export function main() {
  walk(ROOT);
  const compactionSaved = s.compaction.saved - s.compaction.cost;
  const agentSaved = s.agents.spent - s.agents.onTarget;
  const net = compactionSaved + agentSaved + s.reads.saved - s.overhead;
  const out = { ...s, compactionSaved, agentSaved, net, pct: net / s.spend };
  if (args.includes('--json')) return console.log(JSON.stringify(out, null, 2));
  const $ = (x) => `$${Math.round(x).toLocaleString('en-US')}`;
  const pc = (x) => `${Math.round(100 * x)}%`;
  const range = TO === '9999' ? `since ${FROM}` : `${FROM} to ${TO}`;
  console.log(`tune estimate: ${s.chats} chats, ${s.replies.toLocaleString('en-US')} replies, ${range}, at API list prices\n`);
  console.log(`what they cost                  ${$(s.spend)}`);
  console.log(`compacting at 200K              ${$(compactionSaved)} (${$(s.compaction.saved)} less context, ${s.compaction.added.toLocaleString('en-US')} compactions at ${$(s.compaction.cost)})`);
  console.log(`helper agents tune sends back   ${$(agentSaved)} (${s.agents.refused}, ${s.agents.linked} matched to their transcript)`);
  console.log(`big reads tune sends back       ${$(s.reads.saved)} (${s.reads.refused})`);
  console.log(`tune's own text in every reply  -${$(s.overhead)}`);
  console.log(`\nnet: ${pc(out.pct)} less usage for the same work (${(1 / (1 - out.pct)).toFixed(2)}x the work per unit of usage)`);
}

if (isMain(import.meta.url)) main();
