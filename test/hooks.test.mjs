import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempConfig, run, script } from './helpers.mjs';

const bash = (stdout, command = 'npm test') => JSON.stringify({ tool_input: { command }, tool_response: { stdout, stderr: '', interrupted: false, isImage: false } });
const lines = (n, at = -1) => Array.from({ length: n }, (_, i) => (i === at ? 'FAIL src/a.test.ts' : `test line number ${i}`)).join('\n');

test('trim shortens mid-size output and keeps the error with context', () => {
  const config = tempConfig();
  const r = run('trim.mjs', [], { config, input: bash(lines(1000, 500)) });
  const out = JSON.parse(r.out).hookSpecificOutput.updatedToolOutput.stdout;
  assert.ok(out.length < 4000);
  assert.match(out, /501: FAIL src\/a\.test\.ts/);
  assert.match(out, /502: test line number 501/);
  const saved = fs.readdirSync(path.join(config, 'tune', 'output'));
  assert.equal(saved.length, 1);
  assert.equal(fs.statSync(path.join(config, 'tune', 'output', saved[0])).mode & 0o777, 0o600);
});

test('trim leaves short, very long and opted-out output alone', () => {
  const config = tempConfig();
  assert.equal(run('trim.mjs', [], { config, input: bash(lines(100)) }).out, '');
  assert.equal(run('trim.mjs', [], { config, input: bash(lines(3000)) }).out, ''); // over 30K: Claude Code handles it
  assert.equal(run('trim.mjs', [], { config, input: bash(lines(1000), 'TUNE_FULL=1 npm test') }).out, '');
  assert.equal(run('trim.mjs', [], { config, input: 'not json' }).code, 0);
});

test('first session shows the user a tip, at most once a day', () => {
  const config = tempConfig();
  const first = JSON.parse(run('session-start.mjs', [], { config, input: '{"source":"startup","cwd":"/x"}' }).out);
  assert.match(first.systemMessage, /\/tune:up/);
  const second = JSON.parse(run('session-start.mjs', [], { config, input: '{"source":"startup","cwd":"/x"}' }).out);
  assert.equal(second.systemMessage, undefined);
});

test('Claude gets one short line that routes searches to scout, unless turned off', () => {
  const config = tempConfig();
  const r = JSON.parse(run('session-start.mjs', [], { config, input: '{"source":"startup","cwd":"/x"}' }).out);
  assert.match(r.hookSpecificOutput.additionalContext, /tune:scout/);
  assert.ok(r.hookSpecificOutput.additionalContext.length < 300);
  const off = spawnSync(process.execPath, [script('session-start.mjs')], { input: '{"source":"startup","cwd":"/x"}', encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: config, TUNE_NO_ROUTE: '1' } }).stdout;
  assert.equal(off.includes('tune:scout'), false);
});

test('limit hits are counted from new bytes only, by day, and a 2nd run reuses the count', () => {
  const config = tempConfig();
  const since = Date.now() - 3 * 864e5;
  fs.mkdirSync(path.join(config, 'tune'), { recursive: true });
  fs.writeFileSync(path.join(config, 'tune', 'state.json'), JSON.stringify({ lastApplied: new Date(since).toISOString() }));
  const dir = path.join(config, 'projects', '-work-app');
  fs.mkdirSync(dir, { recursive: true });
  const hit = (when, reset = '3pm') => JSON.stringify({ type: 'assistant', timestamp: new Date(when).toISOString(), message: { model: '<synthetic>', content: [{ type: 'text', text: `You've hit your 5-hour limit · resets ${reset}` }] } }) + '\n';
  const file = path.join(dir, 'a.jsonl');
  const pad = JSON.stringify({ type: 'user', text: 'x'.repeat(5000) }) + '\n'; // pushes the first hit past the 4 KB re-read
  fs.writeFileSync(file, hit(since - 864e5) + hit(since + 3600e3) + pad);
  const day = () => {
    const sf = path.join(config, 'tune', 'state.json');
    const st = JSON.parse(fs.readFileSync(sf, 'utf8')); delete st.lastShown; fs.writeFileSync(sf, JSON.stringify(st));
    return JSON.parse(run('session-start.mjs', [], { config, input: '{"source":"startup","cwd":"/x"}' }).out).systemMessage;
  };
  assert.match(day(), /1 limit hit since/); // the hit before tuning is not counted
  assert.ok(fs.existsSync(path.join(config, 'tune', 'limit-scan.json')));
  // plant a new in-window hit, same length, in bytes already read: only a full re-read sees it
  const body = fs.readFileSync(file, 'utf8');
  const planted = body.replace(hit(since - 864e5), hit(since + 2 * 864e5));
  assert.equal(planted.length, body.length);
  assert.notEqual(planted, body);
  fs.writeFileSync(file, planted);
  fs.appendFileSync(file, hit(since + 864e5 + 3600e3)); // another day, same "3pm" reset
  assert.match(day(), /2 limit hits since/);
  // a chat that only quotes the message (a test, a log) is not a hit
  fs.appendFileSync(file, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { model: 'claude', content: [{ type: 'tool_use', input: { command: `echo "<synthetic> You've hit your 5-hour limit · resets 9pm"` } }] } }) + '\n');
  assert.match(day(), /2 limit hits since/);
});

test('a /tune:fresh note loads once, only in its own folder', () => {
  const config = tempConfig();
  fs.mkdirSync(path.join(config, 'tune', 'handoff'), { recursive: true });
  fs.writeFileSync(path.join(config, 'tune', 'handoff', '-work-app.md'), 'Next: ship it');
  assert.equal(run('session-start.mjs', [], { config, input: '{"source":"clear","cwd":"/work/other"}' }).out.includes('ship it'), false);
  const r = JSON.parse(run('session-start.mjs', [], { config, input: '{"source":"clear","cwd":"/work/app"}' }).out);
  assert.match(r.hookSpecificOutput.additionalContext, /Next: ship it/);
  assert.equal(fs.existsSync(path.join(config, 'tune', 'handoff', '-work-app.md')), false);
});

test('status line shows limits and logs readings when they change', () => {
  const config = tempConfig();
  const tick = (five) => run('statusline.mjs', [], { config, input: JSON.stringify({ session_id: 's', model: { display_name: 'Sonnet' }, context_window: { used_percentage: 62 }, rate_limits: { five_hour: { used_percentage: five, resets_at: 'r' }, seven_day: { used_percentage: 5 } } }) }).out;
  assert.equal(tick(10), 'Sonnet · context 62% · 5h 10% · week 5% · big chat: /tune:fresh');
  tick(10); tick(14);
  const log = fs.readFileSync(path.join(config, 'tune', 'usage.jsonl'), 'utf8').trim().split('\n');
  assert.equal(log.length, 2);
  const u = JSON.parse(run('usage.mjs', [], { config }).out);
  assert.equal(u.fiveHourPctPerSession, 4);
});

test('big-chat line shows once per size step, with one short line for Claude', () => {
  const config = tempConfig();
  const t = path.join(config, 'chat.jsonl');
  const reply = (k, extra = {}) => JSON.stringify({ type: 'assistant', ...extra, message: { id: String(Math.random()), model: 'claude-opus-5-5', usage: { input_tokens: 5, cache_read_input_tokens: k * 1000, cache_creation_input_tokens: 0 } } });
  const send = () => run('chat-size.mjs', [], { config, input: JSON.stringify({ session_id: 's1', transcript_path: t }) }).out;
  fs.writeFileSync(t, reply(150) + '\n');
  assert.equal(send(), '');
  fs.appendFileSync(t, reply(260) + '\n' + reply(900, { isSidechain: true }) + '\n'); // helper replies don't count
  const r = JSON.parse(send());
  assert.match(r.systemMessage, /260K tokens/);
  assert.match(r.hookSpecificOutput.additionalContext, /unrelated to the work/);
  assert.ok(r.hookSpecificOutput.additionalContext.length < 500);
  assert.equal(send(), ''); // same step: quiet
  fs.appendFileSync(t, reply(310) + '\n');
  assert.match(JSON.parse(send()).systemMessage, /310K/);
});

test('big-chat line starts below the auto-compact size and returns after a compaction', () => {
  const config = tempConfig();
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ autoCompactWindow: 200000 }));
  const t = path.join(config, 'chat.jsonl');
  const reply = (k) => JSON.stringify({ type: 'assistant', message: { id: String(Math.random()), model: 'claude-sonnet-5-5', usage: { input_tokens: 5, cache_read_input_tokens: k * 1000 } } });
  const send = () => run('chat-size.mjs', [], { config, input: JSON.stringify({ session_id: 's1', transcript_path: t }) }).out;
  fs.writeFileSync(t, reply(110) + '\n');
  assert.equal(send(), '');
  fs.appendFileSync(t, reply(125) + '\n');
  assert.match(JSON.parse(send()).systemMessage, /125K/);
  assert.equal(send(), '');
  fs.appendFileSync(t, reply(35) + '\n'); // compacted
  assert.equal(send(), '');
  fs.appendFileSync(t, reply(130) + '\n');
  assert.match(JSON.parse(send()).systemMessage, /130K/);
});

test('status line shows chat size in tokens on large windows', () => {
  const config = tempConfig();
  const out = run('statusline.mjs', [], { config, input: JSON.stringify({ model: { display_name: 'Opus' }, context_window: { used_percentage: 25, context_window_size: 1000000 } }) }).out;
  assert.equal(out, 'Opus · chat 250K · big chat: /tune:fresh');
});

const gate = (config, tool_name, tool_input, env = {}) => {
  const r = spawnSync(process.execPath, [script('gate.mjs')], { input: JSON.stringify({ session_id: 's1', tool_name, tool_input }), encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: config, ...env } });
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
};

test('gate: a helper that would run on the chat model is refused once, with the tiers', () => {
  const config = tempConfig();
  const d = gate(config, 'Agent', { subagent_type: 'general-purpose', prompt: 'find x', description: 'x' });
  assert.equal(d.permissionDecision, 'deny');
  assert.match(d.permissionDecisionReason, /haiku.*sonnet.*opus/s);
  assert.equal(gate(config, 'Agent', { subagent_type: 'general-purpose', prompt: 'x', model: 'haiku' }), null);
  assert.ok(gate(config, 'Agent', { subagent_type: 'Explore', prompt: 'x' }));
  assert.equal(gate(config, 'Agent', { subagent_type: 'tune:scout', prompt: 'x' }), null);
  assert.equal(gate(config, 'Agent', { subagent_type: 'fork', prompt: 'x' }), null);
  assert.equal(gate(config, 'Agent', { subagent_type: 'general-purpose', prompt: 'x' }, { TUNE_NO_GATE: '1' }), null);
  assert.match(fs.readFileSync(path.join(config, 'tune', 'gate-log.jsonl'), 'utf8'), /"kind":"agent"/);
});

test('gate: start_session must name effort, and model unless the work is hard', () => {
  const config = tempConfig();
  const S = 'mcp__ccd_session__start_session';
  assert.equal(gate(config, S, { initiation: 'offer', title: 'x' }), null);           // offer card, no prompt yet
  assert.equal(gate(config, S, { proposal_id: 'p1', prompt: 'x' }), null);            // starting a card
  assert.equal(gate(config, S, { prompt: 'fix it' }).permissionDecision, 'deny');
  assert.ok(gate(config, S, { prompt: 'fix it', effort: 'medium' }));                 // cheap effort, no model
  assert.equal(gate(config, S, { prompt: 'fix it', effort: 'medium', model: 'claude-sonnet-5-5' }), null);
  assert.equal(gate(config, S, { prompt: 'design it', effort: 'high' }), null);
  assert.equal(gate(config, S, { prompt: 'x', effort: 'low', context: 'fork' }), null);
});

test('gate: a whole read of a big file is refused; small, ranged and image reads pass', () => {
  const config = tempConfig();
  const big = path.join(config, 'big.js'); fs.writeFileSync(big, 'x'.repeat(50_000));
  const small = path.join(config, 'small.js'); fs.writeFileSync(small, 'x'.repeat(5_000));
  const png = path.join(config, 'a.png'); fs.writeFileSync(png, 'x'.repeat(50_000));
  const d = gate(config, 'Read', { file_path: big });
  assert.equal(d.permissionDecision, 'deny');
  assert.match(d.permissionDecisionReason, /50 KB.*Grep.*offset and limit/s);
  assert.equal(gate(config, 'Read', { file_path: big, limit: 200 }), null);
  assert.equal(gate(config, 'Read', { file_path: big, offset: 10 }), null);
  assert.equal(gate(config, 'Read', { file_path: small }), null);
  assert.equal(gate(config, 'Read', { file_path: png }), null);
  const zip = path.join(config, 'a.zip'); fs.writeFileSync(zip, Buffer.concat([Buffer.from('PK\x03\x04\x00'), Buffer.alloc(50_000, 7)]));
  assert.equal(gate(config, 'Read', { file_path: zip }), null);
  assert.equal(gate(config, 'Read', { file_path: path.join(config, 'missing.js') }), null);
});

test('gate: bad input lets the call run', () => {
  const r = spawnSync(process.execPath, [script('gate.mjs')], { input: 'not json', encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: tempConfig() } });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('first-message check: once per chat, on a real first prompt only', () => {
  const config = tempConfig();
  const fp = (session_id, prompt, env = {}) => spawnSync(process.execPath, [script('first-prompt.mjs')], { input: JSON.stringify({ session_id, prompt }), encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: config, ...env } }).stdout;
  const first = JSON.parse(fp('a', 'rebuild the pricing page so the plans compare side by side'));
  assert.match(first.hookSpecificOutput.additionalContext, /AskUserQuestion/);
  assert.match(first.hookSpecificOutput.additionalContext, /set_session_model/);
  assert.equal(fp('a', 'and make the buttons blue on the pricing page'), '');   // second message
  assert.equal(fp('b', 'hi'), '');                                               // too short
  assert.equal(fp('b', 'now a longer real task for this same chat'), '');        // chat already seen
  assert.equal(fp('c', '/tune:report please and thanks'), '');                    // slash command
  assert.equal(fp('d', 'a long enough first prompt here', { TUNE_NO_FIRST: '1' }), '');
  assert.ok(first.hookSpecificOutput.additionalContext.length < 1500);
});

test('first-message check skips headless runs and chats that already had a message', () => {
  const config = tempConfig();
  const transcript = path.join(config, 't.jsonl');
  const fp = (session_id, prompt, env = {}) => spawnSync(process.execPath, [script('first-prompt.mjs')], { input: JSON.stringify({ session_id, prompt, transcript_path: transcript }), encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_ENTRYPOINT: 'cli', ...env } }).stdout;
  const human = (text) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } });
  fs.writeFileSync(transcript, human('an older task from before tune was installed') + '\n');
  assert.equal(fp('old', 'make this best in class for investors'), '');
  fs.writeFileSync(transcript, human('make this best in class for investors') + '\n');
  assert.ok(fp('new', 'make this best in class for investors'));            // only this prompt so far
  assert.equal(fp('cli', 'a long enough headless prompt here', { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), '');
  assert.equal(fp('sched', '<scheduled-task name="daily">check the site</scheduled-task>'), '');
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', turnOrigin: 'host_synthetic', message: { role: 'user', content: 'a brief from another session' } }) + '\n');
  assert.equal(fp('started', 'now the user types a follow-up here'), '');      // earlier prompt, any source
});

test('savings totals what the hooks logged, after --since', () => {
  const config = tempConfig();
  const dir = path.join(config, 'tune');
  fs.mkdirSync(dir, { recursive: true });
  const line = (r) => JSON.stringify(r) + '\n';
  fs.writeFileSync(path.join(dir, 'gate-log.jsonl'),
    line({ at: '2026-01-01T00:00:00Z', kind: 'agent' }) +
    line({ at: '2026-02-01T00:00:00Z', kind: 'agent' }) +
    line({ at: '2026-02-01T00:00:00Z', kind: 'read', tokens: 25000 }) +
    line({ at: '2026-02-01T00:00:00Z', kind: 'session' }) + 'not json\n');
  fs.writeFileSync(path.join(dir, 'trim-log.jsonl'), line({ at: '2026-02-02T00:00:00Z', hidden: 40000 }));
  const s = JSON.parse(run('savings.mjs', ['--since', '2026-01-15'], { config }).out);
  assert.deepEqual(
    { agents: s.agents, sessions: s.sessions, reads: s.reads, read: s.readTokensKeptOut, trims: s.trims, trim: s.trimTokensKeptOut },
    { agents: 1, sessions: 1, reads: 1, read: 23000, trims: 1, trim: 10000 });
  assert.equal(JSON.parse(run('savings.mjs', [], { config: tempConfig() }).out).agents, 0); // no logs yet
});

test('after /tune:up, the daily line asks for auto-compact until it is set', () => {
  const config = tempConfig();
  fs.mkdirSync(path.join(config, 'tune'), { recursive: true });
  const sf = path.join(config, 'tune', 'state.json');
  const day = () => {
    fs.writeFileSync(sf, JSON.stringify({ lastApplied: new Date().toISOString() }));
    return JSON.parse(run('session-start.mjs', [], { config, input: '{"source":"startup","cwd":"/x"}' }).out || '{}').systemMessage || '';
  };
  assert.match(day(), /auto-compact is not set/);
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ autoCompactWindow: 200000 }));
  assert.doesNotMatch(day(), /auto-compact/);
});
