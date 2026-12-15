#!/usr/bin/env node
// With/without benchmark: the same coding tasks, run by headless Claude Code with tune
// loaded from this folder and without it, in fresh copies of generated repos.
//
//   node bench/run.mjs [--reps 3] [--tasks big-log,failing-test,find-function]
//                      [--model <id>] [--jobs 3] [--out bench/results]
//
// Each run is `claude -p` in a new temp folder. Both arms turn the installed tune plugin
// off and skip MCP servers; the tune arm adds `--plugin-dir` for this checkout. A task
// passes only if its own check passes afterwards. Cost and tokens come from Claude
// Code's JSON result. What this cannot show: the auto-compact setting /tune:up writes
// (short tasks never reach it) and the first-message check (it skips headless runs).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASKS } from './tasks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function args() {
  const a = process.argv.slice(2);
  const get = (k, d) => { const i = a.indexOf(`--${k}`); return i >= 0 ? a[i + 1] : d; };
  return {
    reps: Number(get('reps', 3)),
    tasks: String(get('tasks', Object.keys(TASKS).join(','))).split(','),
    model: get('model', ''),
    jobs: Number(get('jobs', 3)),
    out: path.resolve(get('out', path.join(ROOT, 'bench', 'results'))),
  };
}

/** One headless run of `task` in a fresh repo. */
function runOnce(taskName, arm, rep, opt) {
  const task = TASKS[taskName];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tune-bench-${taskName}-${arm}-`));
  const repo = path.join(dir, 'repo');
  const state = path.join(dir, 'tune-state');
  fs.mkdirSync(repo);
  task.setup(repo);
  spawnSync('git', ['init', '-q'], { cwd: repo });
  spawnSync('git', ['add', '-A'], { cwd: repo });
  spawnSync('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', 'commit', '-qm', 'start'], { cwd: repo });

  const cli = [
    '-p', task.prompt,
    '--output-format', 'json',
    '--no-session-persistence',
    '--strict-mcp-config',
    '--settings', JSON.stringify({ enabledPlugins: { 'tune@tune': false } }),
    '--allowedTools', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash', 'Agent', 'Task',
    '--max-budget-usd', '5',
  ];
  if (opt.model) cli.push('--model', opt.model);
  if (arm === 'tune') cli.push('--plugin-dir', ROOT);

  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn('claude', cli, { cwd: repo, env: { ...process.env, TUNE_STATE_DIR: state }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      let r = {};
      try { r = JSON.parse(out); } catch {}
      let passed = false;
      try { passed = task.check(repo, String(r.result || '')); } catch {}
      const gateLog = path.join(state, 'gate-log.jsonl');
      const refusals = fs.existsSync(gateLog) ? fs.readFileSync(gateLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).kind) : [];
      const u = r.usage || {};
      resolve({
        task: taskName, arm, rep, passed, exit: code,
        costUsd: r.total_cost_usd ?? null,
        turns: r.num_turns ?? null,
        seconds: Math.round((Date.now() - started) / 1000),
        tokens: { input: u.input_tokens || 0, output: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0 },
        models: Object.fromEntries(Object.entries(r.modelUsage || {}).map(([m, v]) => [m, Math.round((v.costUSD || 0) * 1e4) / 1e4])),
        tuneLoaded: fs.existsSync(state),
        refusals,
        error: r.is_error ? String(r.result || r.subtype || '').slice(0, 300) : (code && !out ? err.slice(0, 300) : undefined),
      });
      fs.rmSync(dir, { recursive: true, force: true });
    });
  });
}

async function pool(jobs, n, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < jobs.length) { const j = jobs[next++]; results.push(await work(j)); }
  }));
  return results;
}

const median = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

/** Per task and arm: pass rate and medians. */
export function summarize(runs) {
  const rows = [];
  for (const task of [...new Set(runs.map((r) => r.task))]) {
    for (const arm of ['base', 'tune']) {
      const rs = runs.filter((r) => r.task === task && r.arm === arm);
      if (!rs.length) continue;
      rows.push({
        task, arm, runs: rs.length,
        passed: rs.filter((r) => r.passed).length,
        costUsd: median(rs.map((r) => r.costUsd)),
        tokens: median(rs.map((r) => r.tokens.input + r.tokens.output + r.tokens.cacheRead + r.tokens.cacheWrite)),
        turns: median(rs.map((r) => r.turns)),
        seconds: median(rs.map((r) => r.seconds)),
      });
    }
  }
  return rows;
}

async function main() {
  const opt = args();
  for (const t of opt.tasks) if (!TASKS[t]) throw new Error(`no task "${t}"; have ${Object.keys(TASKS).join(', ')}`);
  const jobs = [];
  for (let rep = 1; rep <= opt.reps; rep++) for (const t of opt.tasks) for (const arm of ['base', 'tune']) jobs.push([t, arm, rep]);
  console.error(`tune bench: ${jobs.length} runs, ${opt.jobs} at a time`);
  const runs = await pool(jobs, opt.jobs, async ([t, arm, rep]) => {
    const r = await runOnce(t, arm, rep, opt);
    console.error(`  ${t.padEnd(14)} ${arm.padEnd(4)} #${rep}  ${r.passed ? 'pass' : 'FAIL'}  $${(r.costUsd ?? 0).toFixed(3)}  ${r.turns ?? '?'} turns  ${r.seconds}s${r.refusals.length ? `  refused: ${r.refusals.join(',')}` : ''}${r.error ? `  error: ${r.error}` : ''}`);
    return r;
  });
  const claudeVersion = spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout.trim();
  const result = { at: new Date().toISOString(), claudeVersion, model: opt.model || 'default', reps: opt.reps, summary: summarize(runs), runs };
  fs.mkdirSync(opt.out, { recursive: true });
  const file = path.join(opt.out, `${result.at.slice(0, 10)}.json`);
  fs.writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result.summary, null, 2));
  console.error(`saved ${path.relative(process.cwd(), file)}`);
}

if (fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) main();
