#!/usr/bin/env node
// tune: summarize the real limit readings the status line logged.
//   node usage.mjs [--since ISO] [--until ISO]
// Prints JSON: readings, sessions, and the average share of the 5-hour limit used per
// session and per reading (a reading is logged when the meter moves, about once a reply).
import fs from 'node:fs';
import path from 'node:path';
import { TUNE_DIR } from './lib.mjs';

const DIR = TUNE_DIR;
const a = process.argv.slice(2);
const get = (n) => { const i = a.indexOf('--' + n); return i >= 0 ? Date.parse(a[i + 1]) : null; };
const since = get('since') ?? 0, until = get('until') ?? Infinity;
let rows = [];
try {
  rows = fs.readFileSync(path.join(DIR, 'usage.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
} catch {}
rows = rows.filter((r) => { const t = Date.parse(r.at); return t >= since && t < until && typeof r.five === 'number'; });
if (rows.length < 2) { console.log(JSON.stringify({ readings: rows.length, note: 'not enough readings yet' })); process.exit(0); }
let used = 0, steps = 0;
const perSession = {};
for (let i = 1; i < rows.length; i++) {
  const p = rows[i - 1], r = rows[i];
  if (p.fiveResets !== r.fiveResets) continue; // a new 5-hour window started
  const d = r.five - p.five;
  if (d < 0) continue;
  used += d; steps++;
  const s = r.session || 'unknown';
  perSession[s] = (perSession[s] || 0) + d;
}
const sessions = Object.keys(perSession).length || 1;
console.log(JSON.stringify({
  readings: rows.length,
  sessions: Object.keys(perSession).length,
  fiveHourPctPerSession: +(used / sessions).toFixed(1),
  fiveHourPctPerReading: steps ? +(used / steps).toFixed(2) : null,
  latestWeekPct: rows[rows.length - 1].week ?? null,
}));
