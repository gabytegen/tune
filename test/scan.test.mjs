import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempConfig, run, rec, writeSession } from './helpers.mjs';

function history() {
  const config = tempConfig();
  const long = Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n');
  for (let s = 0; s < 3; s++) {
    writeSession(config, '-work-app', `session-${s}`, [
      rec.human('Run the tests with pnpm test --filter api please', 300 + s),
      rec.reply(299 + s, { tools: [rec.edit(`e${s}`, '/work/app/a.ts'), rec.bash(`b${s}`, 'git -C . status')] }),
      rec.result(`e${s}`, 'ok', 298 + s),
      rec.result(`b${s}`, long, 298 + s, { permissionDecision: { decision: 'accept', source: 'user_temporary' } }),
      rec.human('no, you changed the wrong file', 297 + s),
      rec.reply(296 + s),
      rec.human('no need to test it', 295 + s),
      rec.reply(294 + s, { model: 'claude-sonnet-5-5' }),
    ]);
  }
  writeSession(config, '-work-app', 'locked', [rec.human('build the page', 200), rec.reply(199), rec.limit(198)]);
  return config;
}

test('scan counts lockouts, corrections, approvals and models', () => {
  const config = history();
  const r = run('scan.mjs', ['--days', '30', '--json'], { config });
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out);
  assert.equal(j.metrics.sessions, 4);
  assert.equal(j.metrics.limitHits, 1);
  assert.ok(j.metrics.hoursLockedOut >= 0);
  // "no, you changed the wrong file" counts; "no need to test it" and first messages do not
  assert.equal(j.corrections.total, 3);
  assert.ok(j.corrections.sample.every((c) => c.text.startsWith('no, you changed')));
  // flags are skipped when reading the command: git -C . status -> git status
  assert.deepEqual(j.permissions.approvedByHand[0], { rule: 'Bash(git status)', count: 3 });
  assert.ok(j.metrics.opusShare > 0.5 && j.metrics.opusShare < 1);
  assert.ok(j.repeatedExplanations.some((r) => r.sessions === 3 && /pnpm|api/.test(r.phrase)));
});

test('scan text output is wrapped as data', () => {
  const r = run('scan.mjs', ['--days', '30'], { config: history() });
  assert.match(r.out, /^<scan-data>/);
  assert.match(r.out, /<\/scan-data>\s*$/);
  assert.match(r.out, /LIMITS: hit a usage limit 1 time in/);
});

test('scan counts each copied message once (forked sessions)', () => {
  const config = tempConfig();
  const shared = [rec.human('start here', 100), rec.reply(99), rec.human("that's wrong, try again", 98), rec.reply(97)];
  writeSession(config, '-work-app', 'original', shared);
  writeSession(config, '-work-app', 'fork', [...shared, rec.human('a new question', 50), rec.reply(49)]);
  const j = JSON.parse(run('scan.mjs', ['--json'], { config }).out);
  assert.equal(j.corrections.total, 1);
});

test('scan ignores messages from before the window', () => {
  const config = tempConfig();
  writeSession(config, '-work-app', 'old', [rec.human('long ago', 60 * 24 * 40), rec.reply(60 * 24 * 40), rec.human('today', 10), rec.reply(9)]);
  const j = JSON.parse(run('scan.mjs', ['--days', '30', '--json'], { config }).out);
  assert.equal(j.metrics.messagesPerSession, 1);
});

test('scan writes nothing outside the tune folder', () => {
  const config = history();
  run('scan.mjs', ['--days', '30'], { config });
  assert.deepEqual(fs.readdirSync(config).sort(), ['projects', 'tune']);
  assert.ok(fs.existsSync(path.join(config, 'tune', 'last-scan.json')));
});

test('scan counts limit hits on different days that reset at the same clock time', () => {
  const config = tempConfig();
  const day = 24 * 60;
  for (const d of [1, 2, 3]) writeSession(config, '-work-app', `day${d}`, [rec.human('build the page', d * day + 2), rec.reply(d * day + 1), rec.limit(d * day)]);
  // the same lockout, seen again in another chat a minute later
  writeSession(config, '-work-app', 'again', [rec.human('try again', day - 1), rec.limit(day - 1)]);
  const { out } = run('scan.mjs', ['--days', '30', '--json'], { config });
  assert.equal(JSON.parse(out).metrics.limitHits, 3);
});

test('scan reads the plan from the account type, not only the limit tier', () => {
  for (const [organizationType, organizationRateLimitTier, plan] of [
    ['claude_pro', 'default_other', 'pro'], ['claude_max', 'default_claude_max_5x', 'max'], [undefined, 'default_claude_max_20x', 'max'], [undefined, undefined, null],
  ]) {
    const config = tempConfig();
    fs.writeFileSync(path.join(config, '.claude.json'), JSON.stringify({ oauthAccount: { organizationType, organizationRateLimitTier } }));
    writeSession(config, '-work-app', 'a', [rec.human('build the page', 20), rec.reply(19)]);
    const { out } = run('scan.mjs', ['--days', '30', '--json'], { config });
    assert.equal(JSON.parse(out).setup.plan, plan);
  }
});
