import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isPrompt, messageText, readHead, readLines } from '../scripts/lib.mjs';
import { decide, readTokens, READ_CAP_TOKENS } from '../scripts/gate.mjs';
import { worthSizing } from '../scripts/first-prompt.mjs';
import { cost, capped, COMPACT_AT, AFTER_COMPACT } from '../bench/estimate.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tune-lib-'));

test('readLines keeps a line whole across the 4 MB read boundary', () => {
  const f = path.join(tmp(), 'big.jsonl');
  const long = 'x'.repeat((1 << 22) - 3);           // ends 3 bytes before the boundary
  fs.writeFileSync(f, `${long}\nacross-the-boundary\nlast`);
  const got = [...readLines(f)];
  assert.equal(got.length, 3);
  assert.equal(got[0].length, long.length);
  assert.deepEqual(got.slice(1), ['across-the-boundary', 'last']);
});

test('readHead returns the start, or "" for a missing file', () => {
  const f = path.join(tmp(), 'a.txt');
  fs.writeFileSync(f, 'hello world');
  assert.equal(readHead(f, 5), 'hello');
  assert.equal(readHead(path.join(tmp(), 'missing'), 5), '');
});

test('isPrompt: user text counts; tool results and meta lines do not', () => {
  assert.equal(isPrompt({ type: 'user', message: { content: 'fix the header' } }), true);
  assert.equal(isPrompt({ type: 'user', message: { content: [{ type: 'text', text: 'hi' }] } }), true);
  assert.equal(isPrompt({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }), false);
  assert.equal(isPrompt({ type: 'user', isMeta: true, message: { content: 'caveat' } }), false);
  assert.equal(isPrompt({ type: 'assistant', message: { content: 'hi' } }), false);
  assert.equal(messageText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\n\nb');
});

test('readTokens is capped where Read stops', () => {
  assert.equal(readTokens(4_000), 1_000);
  assert.equal(readTokens(10_000_000), READ_CAP_TOKENS);
});

test('decide ignores tools it does not gate', () => {
  assert.equal(decide({ tool_name: 'Bash', tool_input: { command: 'ls' } }), null);
  assert.equal(decide({}), null);
});

test('worthSizing skips short prompts, commands, wrapped tasks and headless runs', () => {
  assert.equal(worthSizing('rebuild the pricing page with the new tiers'), true);
  assert.equal(worthSizing('fix it'), false);
  assert.equal(worthSizing('/tune:report and then the rest'), false);
  assert.equal(worthSizing('<scheduled-task>check the site daily</scheduled-task>'), false);
  assert.equal(worthSizing('rebuild the pricing page with the new tiers', 'sdk-cli'), false);
  assert.equal(worthSizing('rebuild the pricing page with the new tiers', 'claude-desktop'), true);
});

test('cost prices a reply at list prices, cache writes by duration', () => {
  const u = { input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6,
    cache_creation_input_tokens: 2e6, cache_creation: { ephemeral_1h_input_tokens: 1e6 } };
  // Opus 5.5: 4 + 20 + 0.2 + 5 (5-minute write) + 8 (1-hour write)
  assert.equal(Math.round(cost(u, 'claude-opus-5-5') * 100) / 100, 37.2);
  // Sonnet 5.5 is half of Opus 5.5 on every line
  assert.equal(Math.round(cost(u, 'claude-sonnet-5-5') * 100) / 100, 18.6);
});

test('estimate: a long chat is cut to what a 200K auto-compact leaves, once per compaction', () => {
  const st = { last: 0, cuts: 0 };
  const small = { cache_read_input_tokens: 100_000, cache_creation_input_tokens: 2_000, output_tokens: 500 };
  assert.deepEqual(capped(small, st), { usage: small, compactions: 0 });
  const big = { cache_read_input_tokens: 600_000, cache_creation_input_tokens: 5_000, output_tokens: 500 };
  const a = capped(big, st);
  const ctx = a.usage.cache_read_input_tokens + a.usage.cache_creation_input_tokens;
  assert.ok(ctx >= AFTER_COMPACT && ctx <= COMPACT_AT);
  assert.equal(a.usage.output_tokens, 500);
  assert.equal(a.compactions, Math.floor((605_000 - AFTER_COMPACT) / (COMPACT_AT - AFTER_COMPACT)));
  assert.equal(capped({ ...big, cache_read_input_tokens: 601_000 }, st).compactions, 0); // same cut, no new compaction
});
