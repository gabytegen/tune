import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempConfig, run } from './helpers.mjs';

function setup() {
  const config = tempConfig();
  const project = fs.mkdtempSync(path.join(config, 'proj-'));
  execFileSync('git', ['init', '-q', project]);
  fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Team rules\n');
  fs.writeFileSync(path.join(config, 'CLAUDE.md'), 'My own note\n');
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(make *)'] }, model: 'opus' }));
  // a state file without runs, as the first session leaves it
  fs.mkdirSync(path.join(config, 'tune'));
  fs.writeFileSync(path.join(config, 'tune', 'state.json'), JSON.stringify({ lastShown: 'x' }));
  const plan = path.join(config, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({
    globalRules: ['Check your work before saying done.'],
    projectRules: { [project]: ['Tests: pnpm test --filter api'] },
    allow: ['Bash(git status)', 'Bash(rm -rf *)', 'Bash(git push *)', 'Read'],
    denyReads: { [project]: ['node_modules', 'dist/', '../etc'] },
    model: 'sonnet', subagentModel: 'sonnet', statusLine: true, compactWindow: 200000,
  }));
  return { config, project, plan };
}
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('apply writes rules, settings and personal project files', () => {
  const { config, project, plan } = setup();
  const r = run('tune.mjs', ['apply', plan], { config });
  assert.equal(r.code, 0, r.err);

  const md = fs.readFileSync(path.join(config, 'CLAUDE.md'), 'utf8');
  assert.match(md, /^My own note/);
  assert.match(md, /<!-- tune:start -->[\s\S]*Check your work[\s\S]*<!-- tune:end -->/);

  const st = json(path.join(config, 'settings.json'));
  assert.deepEqual(st.permissions.allow, ['Bash(make *)', 'Bash(git status)']);
  assert.equal(st.model, 'sonnet');
  assert.equal(st.env.CLAUDE_CODE_SUBAGENT_MODEL, 'sonnet');
  assert.match(st.statusLine.command, /statusline\.mjs/);
  assert.equal(st.autoCompactWindow, 200000);

  // shared project files untouched; personal ones created and kept out of git
  assert.equal(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8'), '# Team rules\n');
  assert.match(fs.readFileSync(path.join(project, 'CLAUDE.local.md'), 'utf8'), /pnpm test/);
  assert.deepEqual(json(path.join(project, '.claude', 'settings.local.json')).permissions.deny, ['Read(./node_modules/**)', 'Read(./dist/**)']);
  const status = execFileSync('git', ['-C', project, 'status', '--porcelain'], { encoding: 'utf8' });
  assert.doesNotMatch(status, /CLAUDE\.local\.md|settings\.local/);

  // unsafe rules refused and reported
  assert.match(r.out, /not allowed.*rm -rf/);
  assert.match(r.out, /not allowed.*git push/);
  assert.match(r.out, /not allowed.*Read/);
  assert.match(r.out, /skipped odd path: \.\.\/etc/);
});

test('undo removes only what tune added and keeps later changes', () => {
  const { config, project, plan } = setup();
  run('tune.mjs', ['apply', plan], { config });

  // the user changes things after the apply
  const sp = path.join(config, 'settings.json');
  const st = json(sp);
  st.model = 'haiku';
  st.permissions.allow.push('Bash(npm test)');
  fs.writeFileSync(sp, JSON.stringify(st));

  const r = run('tune.mjs', ['undo'], { config });
  assert.equal(r.code, 0, r.err);
  const after = json(sp);
  assert.equal(after.model, 'haiku'); // changed since: kept
  assert.deepEqual(after.permissions.allow, ['Bash(make *)', 'Bash(npm test)']);
  assert.equal(after.env, undefined);
  assert.equal(after.statusLine, undefined);
  assert.equal(after.autoCompactWindow, undefined);
  assert.equal(fs.readFileSync(path.join(config, 'CLAUDE.md'), 'utf8').trim(), 'My own note');
  assert.equal(fs.existsSync(path.join(project, 'CLAUDE.local.md')), false);
  assert.match(r.out, /model: you changed it since, so it stays/);

  assert.match(run('tune.mjs', ['undo'], { config }).out, /Nothing to undo/);
});

test('apply twice replaces the tune block instead of adding a second one', () => {
  const { config, plan } = setup();
  run('tune.mjs', ['apply', plan], { config });
  run('tune.mjs', ['apply', plan], { config });
  const md = fs.readFileSync(path.join(config, 'CLAUDE.md'), 'utf8');
  assert.equal(md.match(/tune:start/g).length, 1);
});

test('a broken settings file is never overwritten', () => {
  const { config, plan } = setup();
  fs.writeFileSync(path.join(config, 'settings.json'), '{ not json');
  const r = run('tune.mjs', ['apply', plan], { config });
  assert.equal(r.code, 1);
  assert.equal(fs.readFileSync(path.join(config, 'settings.json'), 'utf8'), '{ not json');
  // the CLAUDE.md change made before the failure is recorded, so undo can reverse it
  assert.match(run('tune.mjs', ['undo'], { config }).out, /removed tune rules/);
});
