// Test helpers: a throwaway Claude config folder with made-up history.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const script = (name) => path.join(ROOT, 'scripts', name);

export function tempConfig() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tune-test-'));
}

// Run a script with its own config folder. `input` goes to stdin.
/**
 * Run one of tune's scripts as Claude Code would, against a temporary config folder.
 * @param {string} name  script file name in scripts/
 * @param {string[]} [args]
 * @param {{config?: string, input?: string}} [opts]
 */
export function run(name, args = [], { config, input = '' } = {}) {
  const r = spawnSync(process.execPath, [script(name), ...args], {
    input,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CONFIG_DIR: config, TUNE_NO_TRIM: '' },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

let n = 0;
const id = () => `id-${++n}`;
const iso = (minsAgo) => new Date(Date.now() - minsAgo * 60e3).toISOString();

// Records in the shape Claude Code writes to ~/.claude/projects/<folder>/<session>.jsonl
export const rec = {
  human: (text, minsAgo, cwd = '/work/app') => ({ type: 'user', uuid: id(), timestamp: iso(minsAgo), cwd, origin: { kind: 'human' }, message: { role: 'user', content: text } }),
  reply: (minsAgo, { model = 'claude-opus-5-5', tools = [], tokens = 1000 } = {}) => ({
    type: 'assistant', uuid: id(), timestamp: iso(minsAgo),
    message: {
      id: id(), model, role: 'assistant',
      usage: { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: tokens, cache_creation_input_tokens: 0 },
      content: tools.length ? tools : [{ type: 'text', text: 'ok' }],
    },
  }),
  bash: (cmdId, command) => ({ type: 'tool_use', id: cmdId, name: 'Bash', input: { command } }),
  edit: (cmdId, file) => ({ type: 'tool_use', id: cmdId, name: 'Edit', input: { file_path: file } }),
  result: (cmdId, text, minsAgo, extra = {}) => ({ type: 'user', uuid: id(), timestamp: iso(minsAgo), ...extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: cmdId, content: text }] } }),
  limit: (minsAgo, kind = '5-hour', reset = '11:30pm (America/New_York)') => ({
    type: 'assistant', uuid: id(), timestamp: iso(minsAgo),
    message: { id: id(), model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: `You've hit your ${kind} limit · resets ${reset}` }] },
  }),
};

export function writeSession(config, folder, name, records) {
  const dir = path.join(config, 'projects', folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name + '.jsonl'), records.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
