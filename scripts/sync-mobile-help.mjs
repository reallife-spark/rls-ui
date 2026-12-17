// Refresh the read-only RLS Mobile user-guide snapshot used by RLS UI chat.
// Source of truth: rls-mobile docs/help/user. Run with --check to detect drift.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE =
  process.env.RLS_MOBILE_HELP_DIR ||
  resolve(ROOT, '..', 'rls-mobile', '06_Projects', 'opencode-mobile', 'docs', 'help', 'user');
const TARGET = join(ROOT, 'docs', 'help', 'rls-mobile');

function fail(message) {
  console.error(`sync-mobile-help: ${message}`);
  process.exit(1);
}

let names;
try {
  names = readdirSync(SOURCE).filter((name) => name.endsWith('.md')).sort();
} catch {
  fail(`RLS Mobile help source not found: ${SOURCE}`);
}
if (names.length === 0) fail('no RLS Mobile help pages found');

const pages = names.map((name) => ({
  name,
  body: readFileSync(join(SOURCE, name), 'utf8').replace(/\r\n/g, '\n'),
}));
const index = `# RLS Mobile help snapshot\n\nGenerated from \`${SOURCE}\` by \`scripts/sync-mobile-help.mjs\`. Do not edit these files by hand.\n\nUse this snapshot only when the user explicitly asks about the RLS Mobile app. For all other app questions, use the RLS UI help pages in \`docs/help/user/\`.\n\n${pages.map((page) => `- [${page.name}](${page.name})`).join('\n')}\n`;

if (process.argv.includes('--check')) {
  let current = [];
  try {
    current = readdirSync(TARGET).filter((name) => name.endsWith('.md')).sort();
  } catch {
    fail('docs/help/rls-mobile is missing; run npm run sync:help');
  }
  const expected = ['README.md', ...names].sort();
  if (current.join('\n') !== expected.join('\n')) fail('snapshot file list differs; run npm run sync:help');
  for (const page of pages) {
    if (readFileSync(join(TARGET, page.name), 'utf8') !== page.body) {
      fail(`${page.name} differs from the RLS Mobile source; run npm run sync:help`);
    }
  }
  if (readFileSync(join(TARGET, 'README.md'), 'utf8') !== index) {
    fail('README.md differs; run npm run sync:help');
  }
  console.log(`sync-mobile-help: ${pages.length} page(s) match the RLS Mobile source`);
  process.exit(0);
}

rmSync(TARGET, { recursive: true, force: true });
mkdirSync(TARGET, { recursive: true });
writeFileSync(join(TARGET, 'README.md'), index);
for (const page of pages) writeFileSync(join(TARGET, page.name), page.body);
console.log(`sync-mobile-help: wrote ${pages.length} page(s) to ${TARGET}`);
