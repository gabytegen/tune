#!/usr/bin/env node
// tune status line: model, how full the conversation is, and how much of the 5-hour and
// weekly limits are used. Suggests /tune:fresh when the conversation gets big.
// Also logs the limit readings to ~/.claude/tune/usage.jsonl (when they change), so
// /tune:report can show real usage, not estimates.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const CONFIG = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const DIR = path.join(CONFIG, 'tune');
// "big chat" from 60% of the auto-compact size if one is set (else 200K), so it shows
// before the chat compacts. Kept in step with chat-size.mjs (this file is copied alone).
function bigAt() {
  let w = Number(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  if (!w) try { w = Number(JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.json'), 'utf8')).autoCompactWindow); } catch {}
  return w >= 100000 ? Math.round(w * 0.6 / 10000) * 10000 : 200000;
}
let line = '';
try {
  const j = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const parts = [];
  const model = j.model?.display_name || j.model?.id;
  if (model) parts.push(model);
  const ctx = j.context_window?.used_percentage;
  const win = j.context_window?.context_window_size;
  // chat size in tokens: what each reply re-reads. Shown as tokens, since 50% of a 1M window is already 500K.
  const tokens = typeof ctx === 'number' && typeof win === 'number' ? Math.round(ctx / 100 * win) : null;
  if (tokens !== null) parts.push(`chat ${Math.round(tokens / 1000)}K`);
  else if (typeof ctx === 'number') parts.push(`context ${Math.round(ctx)}%`);
  const five = j.rate_limits?.five_hour?.used_percentage;
  const week = j.rate_limits?.seven_day?.used_percentage;
  if (typeof five === 'number') parts.push(`5h ${Math.round(five)}%`);
  if (typeof week === 'number') parts.push(`week ${Math.round(week)}%`);
  if ((tokens !== null && tokens >= bigAt()) || (typeof ctx === 'number' && ctx >= 50)) parts.push('big chat: /tune:fresh');
  line = parts.join(' · ');

  if (typeof five === 'number' || typeof week === 'number') {
    const rec = { five, week, fiveResets: j.rate_limits?.five_hour?.resets_at ?? null, ctx: ctx ?? null, model: j.model?.id ?? null, session: j.session_id ?? null };
    const lastPath = path.join(DIR, 'usage-last.json');
    let last = null;
    try { last = fs.readFileSync(lastPath, 'utf8'); } catch {}
    const key = JSON.stringify([rec.five, rec.week, rec.session]);
    if (key !== last) {
      fs.mkdirSync(DIR, { recursive: true });
      fs.appendFileSync(path.join(DIR, 'usage.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n');
      fs.writeFileSync(lastPath, key);
    }
  }
} catch {}
process.stdout.write(line);
