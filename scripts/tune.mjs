#!/usr/bin/env node
// tune: apply fixes in one step, and undo exactly what tune changed (nothing else).
//   node tune.mjs apply <plan.json>   apply a plan (see below), record every change
//   node tune.mjs undo                reverse the last apply, change by change
//   node tune.mjs status              print state (plan, runs, last apply)
//   node tune.mjs plan <pro|max|other>
//
// Plan file (JSON), every key optional:
// {
//   "globalRules":  ["rule", ...],                         -> tune block in ~/.claude/CLAUDE.md
//   "projectRules": { "/abs/project": ["rule", ...] },     -> tune block in <project>/CLAUDE.local.md (personal, git-excluded)
//   "allow":        ["Bash(git status)", ...],             -> ~/.claude/settings.json permissions.allow (safe list only)
//   "denyReads":    { "/abs/project": ["node_modules", "dist"] } -> <project>/.claude/settings.local.json
//   "model":        "sonnet" | "opusplan" | "opus" | null,
//   "subagentModel":"sonnet" | null,                       -> env CLAUDE_CODE_SUBAGENT_MODEL
//   "compactWindow":200000 | null,                         -> autoCompactWindow (100K to 1M tokens)
//   "statusLine":   true | false,
//   "summary":      "one line"
// }
// Never touches ~/.claude.json. Writes files atomically.

import fs from 'node:fs';
import path from 'node:path';
import { TUNE_DIR } from './lib.mjs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const DIR = TUNE_DIR;
const STATE = path.join(DIR, 'state.json');
const USER_SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
const GLOBAL_MD = path.join(CLAUDE_DIR, 'CLAUDE.md');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const START = '<!-- tune:start -->', END = '<!-- tune:end -->';

fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });

// ---------- small helpers ----------
const expand = (p) => path.resolve(String(p).replace(/^~(?=\/|$)/, HOME));
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const writeAtomic = (f, text, mode) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tune-${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, mode ? { mode } : undefined);
  fs.renameSync(tmp, f);
};
const readJson = (f) => {
  const t = readText(f);
  if (t === null || !t.trim()) return {};
  return JSON.parse(t); // throws on a broken file: we never overwrite what we cannot read
};
const writeJson = (f, obj) => writeAtomic(f, JSON.stringify(obj, null, 2) + '\n');
/** @returns {{runs: any[], [key: string]: any}} */
const readState = () => {
  /** @type {any} */
  let s = {};
  try { s = JSON.parse(readText(STATE) || '{}'); } catch { s = {}; }
  if (!Array.isArray(s.runs)) s.runs = [];
  return s;
};
const writeState = (s) => writeAtomic(STATE, JSON.stringify(s, null, 2), 0o600);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- safe permission rules ----------
// Only read-only commands. Anything else in a plan is dropped and reported.
const SAFE_ALLOW = [
  /^Bash\((git (status|diff|log|show|branch|blame|ls-files)|ls|pwd|which|wc|head|tail|cat|tree|du|df|file|stat|echo|date|whoami|uname|node -v|node --version|npm -v|python3? --version)( \*)?\)$/,
  /^WebSearch$/,
];
const isSafe = (rule) => SAFE_ALLOW.some((re) => re.test(rule));

// ---------- CLAUDE.md block ----------
function getBlock(text) {
  if (!text) return null;
  const a = text.indexOf(START), b = text.indexOf(END);
  return a >= 0 && b > a ? text.slice(a, b + END.length) : null;
}
function setBlock(text, block) {
  text = text || '';
  const cur = getBlock(text);
  if (cur !== null) {
    if (block === null) return text.replace(cur, '').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
    return text.replace(cur, block);
  }
  if (block === null) return text;
  return (text.trim() ? text.replace(/\s*$/, '\n\n') : '') + block + '\n';
}
const makeBlock = (title, rules) =>
  `${START}\n## ${title} (kept by the tune plugin; edit freely, /tune:undo removes it)\n${rules.map((r) => '- ' + String(r).replace(/\n/g, ' ').trim()).join('\n')}\n${END}`;

function gitExclude(projectDir, rel) {
  // keep personal files out of the team's git without touching .gitignore
  try {
    const gitDir = execFileSync('git', ['-C', projectDir, 'rev-parse', '--git-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const ex = path.resolve(projectDir, gitDir, 'info', 'exclude');
    const cur = readText(ex) || '';
    if (!cur.split('\n').includes(rel)) { fs.mkdirSync(path.dirname(ex), { recursive: true }); fs.appendFileSync(ex, (cur.endsWith('\n') || !cur ? '' : '\n') + rel + '\n'); return ex; }
  } catch {}
  return null;
}

// ---------- apply ----------
function apply(planPath) {
  const plan = JSON.parse(readText(expand(planPath)) || '{}');
  const changes = [], notes = [];
  try { applySteps(plan, changes, notes); }
  finally { record(plan, changes); }
  report(changes, notes);
}

function applySteps(plan, changes, notes) {

  // 1. global rules
  if (Array.isArray(plan.globalRules) && plan.globalRules.length) {
    const text = readText(GLOBAL_MD);
    const before = getBlock(text);
    const block = makeBlock('Working with me', plan.globalRules.slice(0, 15));
    writeAtomic(GLOBAL_MD, setBlock(text, block));
    changes.push({ type: 'block', file: GLOBAL_MD, before, after: block, created: text === null });
  }

  // 2. project rules -> CLAUDE.local.md (personal; never the shared CLAUDE.md)
  for (const [proj, rules] of Object.entries(plan.projectRules || {})) {
    if (!Array.isArray(rules) || !rules.length) continue;
    const dir = expand(proj);
    if (!fs.existsSync(dir)) { notes.push(`skipped rules for ${proj}: folder not found`); continue; }
    const f = path.join(dir, 'CLAUDE.local.md');
    const text = readText(f);
    const before = getBlock(text);
    const block = makeBlock('Working in this project', rules.slice(0, 10));
    writeAtomic(f, setBlock(text, block));
    const excluded = gitExclude(dir, 'CLAUDE.local.md');
    changes.push({ type: 'block', file: f, before, after: block, created: text === null, gitExclude: excluded });
  }

  // 3. user settings: allow, model, env, statusLine
  const wantsSettings = plan.allow?.length || plan.model || plan.subagentModel || plan.statusLine || plan.compactWindow;
  if (wantsSettings) {
    const st = readJson(USER_SETTINGS);
    if (plan.allow?.length) {
      st.permissions ||= {};
      st.permissions.allow ||= [];
      const added = [];
      for (const rule of plan.allow) {
        if (!isSafe(rule)) { notes.push(`not allowed (not on the read-only list): ${rule}`); continue; }
        if (!st.permissions.allow.includes(rule)) { st.permissions.allow.push(rule); added.push(rule); }
      }
      if (added.length) changes.push({ type: 'allow', file: USER_SETTINGS, added });
    }
    if (plan.model) {
      changes.push({ type: 'key', file: USER_SETTINGS, key: ['model'], before: st.model, after: plan.model });
      st.model = plan.model;
    }
    if (plan.compactWindow) {
      const w = Math.round(Number(plan.compactWindow));
      if (w >= 100000 && w <= 1000000) {
        changes.push({ type: 'key', file: USER_SETTINGS, key: ['autoCompactWindow'], before: st.autoCompactWindow, after: w });
        st.autoCompactWindow = w;
      } else notes.push(`skipped compactWindow ${plan.compactWindow}: must be 100000 to 1000000`);
    }
    if (plan.subagentModel) {
      st.env ||= {};
      changes.push({ type: 'key', file: USER_SETTINGS, key: ['env', 'CLAUDE_CODE_SUBAGENT_MODEL'], before: st.env.CLAUDE_CODE_SUBAGENT_MODEL, after: plan.subagentModel });
      st.env.CLAUDE_CODE_SUBAGENT_MODEL = plan.subagentModel;
    }
    if (plan.statusLine) {
      const dest = path.join(DIR, 'statusline.mjs');
      fs.copyFileSync(path.join(HERE, 'statusline.mjs'), dest);
      const cmd = { type: 'command', command: `node "${dest}"` };
      if (st.statusLine && !same(st.statusLine, cmd)) notes.push('kept your existing status line (tune did not replace it)');
      else if (!st.statusLine) {
        changes.push({ type: 'key', file: USER_SETTINGS, key: ['statusLine'], before: undefined, after: cmd });
        st.statusLine = cmd;
      }
    }
    writeJson(USER_SETTINGS, st);
  }

  // 4. per-project read blocks -> .claude/settings.local.json (personal)
  for (const [proj, dirs] of Object.entries(plan.denyReads || {})) {
    const dir = expand(proj);
    if (Array.isArray(plan.denyReads) || !Array.isArray(dirs)) { notes.push('skipped denyReads: it must be {"/full/project/path": ["node_modules", ...]}'); break; }
    if (!fs.existsSync(dir)) { notes.push(`skipped blocked reads for ${proj}: folder not found`); continue; }
    const f = path.join(dir, '.claude', 'settings.local.json');
    const st = readJson(f);
    st.permissions ||= {}; st.permissions.deny ||= [];
    const added = [];
    for (const d of dirs) {
      const clean = String(d).replace(/^\.\//, '').replace(/\/+$/, '');
      if (clean.split('/').includes('..') || !/^\.?[\w@-][\w.@-]*(\/[\w.@-]+)*$/.test(clean)) { notes.push(`skipped odd path: ${d}`); continue; }
      const rule = `Read(./${clean}/**)`;
      if (!st.permissions.deny.includes(rule)) { st.permissions.deny.push(rule); added.push(rule); }
    }
    if (added.length) { const created = !fs.existsSync(f); writeJson(f, st); changes.push({ type: 'deny', file: f, added, created }); gitExclude(dir, '.claude/settings.local.json'); }
  }

}

function record(plan, changes) {
  if (!changes.length) return;
  const state = readState();
  let baseline = null;
  try { baseline = JSON.parse(readText(path.join(DIR, 'last-scan.json'))).metrics; } catch {}
  const now = new Date().toISOString();
  state.runs.push({ at: now, summary: plan.summary || '', changes, baseline });
  state.lastApplied = now;
  if (!state.firstBaseline && baseline) state.firstBaseline = { at: now, metrics: baseline };
  writeState(state);
}

function report(changes, notes) {
  const out = changes.map((c) => {
    const f = c.file.replace(HOME, '~');
    if (c.type === 'block') return `rules → ${f}${c.created ? ' (new file)' : ''}`;
    if (c.type === 'allow') return `allowed without asking: ${c.added.join(', ')}`;
    if (c.type === 'deny') return `blocked reads: ${c.added.join(', ')} (${f})`;
    if (c.type === 'key') return `${c.key.join('.')} = ${JSON.stringify(c.after)}`;
    return c.type;
  });
  console.log(['Applied:', ...out.map((x) => '  - ' + x), ...notes.map((n) => '  note: ' + n), 'Undo any time: /tune:undo'].join('\n'));
}

// ---------- undo ----------
function getKey(obj, key) { return key.reduce((o, k) => (o == null ? undefined : o[k]), obj); }
function setKey(obj, key, val) {
  let o = obj;
  for (const k of key.slice(0, -1)) { o[k] ||= {}; o = o[k]; }
  const last = key[key.length - 1];
  if (val === undefined) delete o[last]; else o[last] = val;
  if (key.length > 1 && Object.keys(o).length === 0) {
    const parent = key.length > 2 ? getKey(obj, key.slice(0, -2)) : obj;
    if (parent) delete parent[key[key.length - 2]];
  }
}

function undo() {
  const state = readState();
  const run = [...state.runs].reverse().find((r) => !r.undone && Array.isArray(r.changes));
  if (!run) { console.log('Nothing to undo.'); return; }
  const done = [], kept = [];
  for (const c of [...run.changes].reverse()) {
    try {
      if (c.type === 'block') {
        const text = readText(c.file);
        if (text === null) continue;
        let next = setBlock(text, c.before ?? null);
        if (c.created && !next.trim()) { fs.rmSync(c.file); done.push(`removed ${c.file.replace(HOME, '~')}`); continue; }
        writeAtomic(c.file, next);
        done.push(`${c.before ? 'restored' : 'removed'} tune rules in ${c.file.replace(HOME, '~')}`);
      } else if (c.type === 'allow' || c.type === 'deny') {
        const st = readJson(c.file);
        const list = st.permissions?.[c.type] || [];
        const left = list.filter((r) => !c.added.includes(r));
        setKey(st, ['permissions', c.type], left.length ? left : undefined);
        if (c.created && !Object.keys(st).length) fs.rmSync(c.file, { force: true });
        else writeJson(c.file, st);
        done.push(`removed ${c.added.length} ${c.type} rule(s)`);
      } else if (c.type === 'key') {
        const st = readJson(c.file);
        if (same(getKey(st, c.key), c.after)) {
          setKey(st, c.key, c.before);
          writeJson(c.file, st);
          done.push(`${c.key.join('.')} back to ${c.before === undefined ? '(not set)' : JSON.stringify(c.before)}`);
        } else kept.push(`${c.key.join('.')}: you changed it since, so it stays`);
      }
    } catch (e) {
      kept.push(`could not undo a change in ${c.file}: ${e.message}`);
    }
  }
  run.undone = new Date().toISOString();
  if (state.lastApplied === run.at) delete state.lastApplied;
  writeState(state);
  console.log(['Undone:', ...done.map((d) => '  - ' + d), ...kept.map((k) => '  note: ' + k)].join('\n'));
}

// ---------- main ----------
const [cmd, arg] = process.argv.slice(2);
try {
  if (cmd === 'apply') apply(arg || path.join(DIR, 'plan.json'));
  else if (cmd === 'undo') undo();
  else if (cmd === 'report-seen') { const s = readState(); s.reportSeen = new Date().toISOString(); writeState(s); }
  else if (cmd === 'plan') { const s = readState(); s.plan = String(arg || '').toLowerCase(); writeState(s); console.log('Plan saved: ' + s.plan); }
  else console.log(JSON.stringify(readState(), null, 2));
} catch (e) {
  console.error('tune: ' + e.message + ' (each file is replaced in one step; any change already made was recorded, so /tune:undo can reverse it)');
  process.exit(1);
}
