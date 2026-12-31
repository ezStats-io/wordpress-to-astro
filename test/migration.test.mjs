import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { hostRules, inventory, pathValue, plan } from '../src/migration.mjs';

const cli = fileURLToPath(new URL('../bin/migrate.mjs', import.meta.url));
test('offline route rehearsal catches the missing redirect', () => {
  for (const [scenario, code] of [['broken', 3], ['fixed', 0]]) {
    const run = spawnSync(process.execPath, [cli, 'demo', '--case', scenario], { encoding: 'utf8' });
    assert.equal(run.status, code, run.stderr);
    assert.equal(JSON.parse(run.stdout).scope, 'fixture');
  }
});
test('inventory excludes unpublished posts and plans a permanent redirect', async () => {
  const wxr = await readFile(new URL('../fixtures/accountant/export.xml', import.meta.url), 'utf8');
  const source = inventory(wxr);
  assert.equal(source.skipped, 1);
  assert.equal(source.records[0].blocks[0].text, 'Monthly close');
  assert.equal(hostRules(plan(source, { '/services/bookkeeping/': '/bookkeeping/' })),
    '/services/bookkeeping/ /bookkeeping/ 301\n');
  assert.throws(() => plan(source, { '/services/bookkeeping/': '/quote/' }), /collision/);
  assert.throws(() => inventory('<!DOCTYPE rss>' + wxr), /DOCTYPE/);
  assert.throws(() => pathValue('/one%2ftwo'), /local path/);
});
