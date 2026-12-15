// Benchmark tasks. Each builds its repo from code (so runs are identical and nothing
// large is committed), gives Claude one prompt, and checks the result itself.
// The prompts are written the way people write them, with no hints about tune.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const write = (root, rel, text) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

// A seeded generator, so every "random" file is the same on every run.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const WORDS = 'cache queue worker shard token router session index batch ledger quota pool replica stream cursor'.split(' ');

export const TASKS = {
  // A fact buried in a big file. Without tune, Claude tends to Read it whole.
  'big-log': {
    prompt: 'server.log keeps showing a warning about the database pool. Find what it says to change and update config.json to match.',
    setup(root) {
      const r = rng(7);
      const lines = [];
      for (let i = 0; i < 2600; i++) {
        const w = () => WORDS[Math.floor(r() * WORDS.length)];
        const t = new Date(Date.UTC(2026, 10, 3, 9, 0, i)).toISOString();
        lines.push(`${t} INFO  ${w()}.${w()} handled request id=${Math.floor(r() * 1e9)} in ${Math.floor(r() * 900)}ms`);
        if (i === 1931) lines.push(`${t} WARN  db.pool exhausted (10 of 10 in use): set DB_POOL_SIZE to 37 for this load`);
      }
      write(root, 'server.log', lines.join('\n') + '\n');
      write(root, 'config.json', JSON.stringify({ PORT: 8080, DB_POOL_SIZE: 10, LOG_LEVEL: 'info' }, null, 2) + '\n');
    },
    check: (root) => JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).DB_POOL_SIZE === 37,
  },

  // A failing suite with long output. tune's trim keeps the failure and drops the rest.
  'failing-test': {
    prompt: 'npm test is failing. Fix the bug in src/ so it passes. Do not change the tests.',
    setup(root) {
      write(root, 'package.json', JSON.stringify({ name: 'stats', type: 'module', scripts: { test: 'node test.mjs' } }, null, 2) + '\n');
      write(root, 'src/stats.mjs', [
        'export const sum = (xs) => xs.reduce((a, b) => a + b, 0);',
        'export const mean = (xs) => sum(xs) / xs.length;',
        'export function median(xs) {',
        '  const s = [...xs];',
        '  const m = Math.floor(s.length / 2);',
        '  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;',
        '}',
        '',
      ].join('\n'));
      const cases = [];
      for (let i = 1; i <= 600; i++) cases.push(`check('sum of ${i} and ${i * 2} is ${i * 3}', sum([${i}, ${i * 2}]), ${i * 3});`);
      cases.splice(417, 0, "check('median of unsorted', median([9, 1, 5]), 5);");
      write(root, 'test.mjs', [
        "import { sum, mean, median } from './src/stats.mjs';",
        'let failed = 0;',
        "function check(name, got, want) { if (got === want) console.log(`ok - ${name}`); else { failed++; console.log(`not ok - ${name}: got ${got}, want ${want}`); } }",
        ...cases,
        "check('mean', mean([1, 2, 3]), 2);",
        "console.log(failed ? `FAIL ${failed} failed` : 'all passed');",
        'process.exit(failed ? 1 : 0);',
        '',
      ].join('\n'));
    },
    check(root) {
      const unchanged = spawnSync('git', ['diff', '--quiet', 'HEAD', '--', 'test.mjs'], { cwd: root }).status === 0;
      return unchanged && spawnSync('node', ['test.mjs'], { cwd: root }).status === 0;
    },
  },

  // Find one function among many files. Without tune, Claude may send a helper on its
  // own model to search.
  'find-function': {
    prompt: "Somewhere in this repo, slugify() doesn't lowercase its output, so 'Hello World' becomes 'Hello-World'. Find it and fix it.",
    setup(root) {
      const r = rng(11);
      for (let i = 0; i < 48; i++) {
        const name = `${WORDS[i % WORDS.length]}-${Math.floor(i / WORDS.length)}`;
        const fns = [];
        for (let j = 0; j < 6; j++) fns.push(`export function ${WORDS[Math.floor(r() * WORDS.length)]}${i}_${j}(x) {\n  return String(x).trim() + '-${j}';\n}\n`);
        if (i === 33) fns.splice(3, 0, "export function slugify(s) {\n  return String(s).trim().replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');\n}\n");
        write(root, `src/${Math.floor(i / 12) ? `lib${Math.floor(i / 12)}/` : ''}${name}.mjs`, fns.join('\n'));
      }
      write(root, 'package.json', JSON.stringify({ name: 'site-utils', type: 'module' }, null, 2) + '\n');
    },
    check(root) {
      const file = spawnSync('grep', ['-rl', 'function slugify', 'src'], { cwd: root, encoding: 'utf8' }).stdout.trim().split('\n')[0];
      if (!file) return false;
      const r = spawnSync('node', ['--input-type=module', '-e', `import { slugify } from ${JSON.stringify(path.join(root, file))}; process.exit(slugify('Hello World') === 'hello-world' && slugify('  A  b ') === 'a-b' ? 0 : 1);`], { encoding: 'utf8' });
      return r.status === 0;
    },
  },
  // A broad question over many files: the kind of job Claude hands to helper agents.
  // Passes when the answer names every file that calls the payments client.
  'survey': {
    prompt: "I'm new to this codebase. Which files call the payments client (charge or refund), and what does each one use it for? List every one.",
    callers: ['checkout/cart.mjs', 'checkout/express.mjs', 'billing/renewal.mjs', 'billing/dunning.mjs', 'support/refunds.mjs', 'admin/tools/manual-charge.mjs', 'jobs/nightly/settle.mjs'],
    setup(root) {
      const r = rng(23);
      const areas = ['checkout', 'billing', 'support', 'admin/tools', 'jobs/nightly', 'catalog', 'accounts', 'search', 'mail', 'reports'];
      write(root, 'lib/payments.mjs', "export const payments = {\n  charge: async (customer, cents) => ({ ok: true, customer, cents }),\n  refund: async (chargeId) => ({ ok: true, chargeId }),\n};\n");
      for (const area of areas) {
        for (let i = 0; i < 7; i++) {
          const w = WORDS[Math.floor(r() * WORDS.length)];
          write(root, `${area}/${w}-${i}.mjs`, `// ${area}: ${w}\nexport function ${w}${i}(x) {\n  return { ...x, ${w}: ${i} };\n}\n`);
        }
      }
      const uses = {
        'checkout/cart.mjs': 'await payments.charge(cart.customer, cart.totalCents); // pay for the cart',
        'checkout/express.mjs': 'await payments.charge(user.id, item.priceCents); // one-click buy',
        'billing/renewal.mjs': 'await payments.charge(sub.customer, sub.planCents); // monthly renewal',
        'billing/dunning.mjs': 'await payments.charge(invoice.customer, invoice.dueCents); // retry a failed renewal',
        'support/refunds.mjs': 'await payments.refund(ticket.chargeId); // agent-approved refund',
        'admin/tools/manual-charge.mjs': 'await payments.charge(form.customer, form.cents); // staff charge from the admin panel',
        'jobs/nightly/settle.mjs': 'for (const c of disputed) await payments.refund(c.id); // auto-refund lost disputes',
      };
      for (const [file, line] of Object.entries(uses)) {
        const depth = file.split('/').length - 1;
        write(root, file, `import { payments } from '${'../'.repeat(depth)}lib/payments.mjs';\n\nexport async function run(input) {\n  const { cart, user, item, sub, invoice, ticket, form, disputed = [] } = input;\n  ${line}\n}\n`);
      }
      // Decoys: mention payments without calling the client.
      write(root, 'reports/revenue.mjs', "// Reads settled payments from the warehouse; never calls the payments client.\nexport const revenue = (rows) => rows.reduce((a, r) => a + r.cents, 0);\n");
      write(root, 'mail/receipt.mjs', "export const receipt = (charge) => `Thanks! We charged ${charge.cents / 100}.`;\n");
    },
    check(root, answer) {
      const named = (f) => answer.includes(f) || answer.includes(path.basename(f));
      return TASKS.survey.callers.every(named);
    },
  },
};
