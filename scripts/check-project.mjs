#!/usr/bin/env node
// Project sanity checks that do not need any dependency:
//  1. required files exist
//  2. no secrets are committed (token patterns, .env files, private keys)
//  3. src/ is Workers-compatible (no node:* imports, no process/Buffer/fs usage)
//  4. no runtime import cycles inside src/
//  5. wrangler.jsonc / .env.example sanity
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const problems = [];
const fail = (msg) => problems.push(msg);

const REQUIRED = [
  'README.md', 'BUILD-REPORT.md', 'LICENSE', 'package.json', 'tsconfig.json', 'tsconfig.test.json', 'wrangler.jsonc', '.env.example',
  '.gitignore', 'eslint.config.js', '.github/workflows/ci.yml', 'migrations/0001_init.sql', 'src/index.ts', 'src/app.ts',
  'docs/ARCHITECTURE.md', 'docs/DATABASE.md', 'docs/DEPLOYMENT.md', 'docs/ADMIN_GUIDE.md', 'docs/PROVIDERS.md', 'docs/SECURITY.md', 'docs/TROUBLESHOOTING.md',
];
for (const f of REQUIRED) if (!existsSync(join(root, f))) fail(`missing required file: ${f}`);

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.wrangler']);
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (IGNORED_DIRS.has(name)) return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const all = walk(root).filter((p) => !p.endsWith('.zip'));

// 2. secrets
const SECRET_PATTERNS = [
  [/\d{8,10}:[A-Za-z0-9_-]{35}/, 'Telegram bot token'],
  [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, 'private key'],
  [/AKIA[0-9A-Z]{16}/, 'AWS access key'],
  [/ghp_[A-Za-z0-9]{36}/, 'GitHub token'],
  [/sk-[A-Za-z0-9]{32,}/, 'API secret key'],
];
for (const file of all) {
  const rel = relative(root, file);
  if (/(^|\/)\.env(\..*)?$/.test(rel) && !rel.endsWith('.example')) fail(`environment file must not be committed: ${rel}`);
  if (/(^|\/)\.dev\.vars$/.test(rel)) fail(`.dev.vars must not be committed: ${rel}`);
  if (!/\.(ts|js|mjs|json|jsonc|md|yml|yaml|sql|txt)$/.test(rel) && !rel.endsWith('.example')) continue;
  const text = readFileSync(file, 'utf8');
  for (const [re, label] of SECRET_PATTERNS) {
    // test fixtures use an obviously fake token containing "TEST_TOKEN"/"AAEh…" placeholders; allow only inside tests/
    const m = re.exec(text);
    if (m && !(rel.startsWith('tests/') && /TEST|AAEh|abcdefghij/.test(m[0]))) fail(`possible ${label} in ${rel}`);
  }
}
const envExample = existsSync(join(root, '.env.example')) ? readFileSync(join(root, '.env.example'), 'utf8') : '';
for (const line of envExample.split('\n')) {
  const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
  if (m && m[2] !== '') fail(`.env.example must contain names only, found a value for ${m[1]}`);
}

// 3. Workers compatibility of src/
const src = all.filter((p) => relative(root, p).startsWith('src/') && p.endsWith('.ts'));
for (const file of src) {
  const text = readFileSync(file, 'utf8');
  const rel = relative(root, file);
  if (/from\s+'node:/.test(text) || /(^|[^.\w])require\(/m.test(text)) fail(`${rel}: Node built-in/require is not available in Workers`);
  if (/\bprocess\.(env|cwd|exit)/.test(text) || /\bBuffer\./.test(text) || /from\s+'(fs|path|child_process)'/.test(text)) fail(`${rel}: Node-only API used`);
  if (/localStorage|eval\(|new Function\(/.test(text)) fail(`${rel}: forbidden API`);
  if (/\bany\b(?!\w)/.test(text.replace(/\/\/.*$/gm, '').replace(/'[^']*'|`[^`]*`/g, '')) && /:\s*any\b|as any\b|<any>/.test(text)) fail(`${rel}: explicit any`);
}

// 4. import cycles (runtime imports only)
const graph = new Map();
for (const f of src.filter((p) => !p.endsWith('.d.ts'))) {
  const text = readFileSync(f, 'utf8');
  const deps = [];
  for (const m of text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+'(\.[^']+)'/gms)) deps.push(resolve(dirname(f), m[1]));
  graph.set(resolve(f), deps);
}
const state = new Map();
function dfs(n, stack) {
  state.set(n, 1);
  stack.push(n);
  for (const d of graph.get(n) ?? []) {
    if (state.get(d) === 1) fail(`import cycle: ${[...stack.slice(stack.indexOf(d)), d].map((x) => relative(root, x)).join(' -> ')}`);
    else if (!state.has(d)) dfs(d, stack);
  }
  stack.pop();
  state.set(n, 2);
}
for (const n of graph.keys()) if (!state.has(n)) dfs(n, []);

// 5. wrangler config
const wrangler = existsSync(join(root, 'wrangler.jsonc')) ? readFileSync(join(root, 'wrangler.jsonc'), 'utf8') : '';
if (!/"main"\s*:\s*"src\/index\.ts"/.test(wrangler)) fail('wrangler.jsonc: main must be src/index.ts');
if (!/"binding"\s*:\s*"DB"/.test(wrangler)) fail('wrangler.jsonc: D1 binding "DB" missing');
const configuredD1Id = wrangler.match(/"database_id"\s*:\s*"([^"]+)"/)?.[1];
const productionD1Id = 'e748fdbb-daf9-46d7-92b5-d965380a6582';
// This repository is the production Worker, not a reusable template: pin the known D1 ID
// so deploys cannot accidentally create or bind a different database.
if (configuredD1Id !== productionD1Id) fail('wrangler.jsonc: database_id must match the existing production D1 database');
if (/TELEGRAM_BOT_TOKEN"\s*:|OWNER_ID"\s*:/.test(wrangler.replace(/\/\/.*$/gm, ''))) fail('wrangler.jsonc: secrets must not be listed under "vars"');

if (problems.length > 0) {
  console.error(`check-project: ${problems.length} problem(s)\n - ${problems.join('\n - ')}`);
  process.exit(1);
}
console.log(`check-project: OK (${all.length} files scanned, ${src.length} source files, no secrets, no import cycles)`);
