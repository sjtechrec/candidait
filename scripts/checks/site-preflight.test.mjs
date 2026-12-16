import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const script = fileURLToPath(new URL('./site-preflight.mjs', import.meta.url));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'candidait-preflight-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const checkout = join(root, 'checkout');
  const output = join(root, 'site');
  execFileSync('git', ['clone', '--quiet', '--no-hardlinks', '--no-tags', '--', repo, checkout]);
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();
  const run = ci => spawnSync(process.execPath, [script, output], {
    cwd: checkout, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: String(ci) },
  });
  const manifest = async () => JSON.parse(await readFile(join(output, 'release-manifest.json'), 'utf8'));
  const edit = () => appendFile(join(checkout, 'index.html'), '\n<!-- local fixture edit -->\n');
  return { checkout, output, revision, run, manifest, edit };
}

test('preflight packages and serves clean committed files in CI', async t => {
  const { checkout, output, revision, run, manifest } = await fixture(t);
  const result = run(true);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Site preflight passed/);
  const record = await manifest();
  assert.equal(record.sourceRevision, revision);
  assert.equal(record.sourceMatchesCheckout, true);
  assert.match(record.payloadDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(await readFile(join(output, 'index.html')), await readFile(join(checkout, 'index.html')));
});

test('CI preflight rejects modified tracked files before writing a package', async t => {
  const { output, run, edit } = await fixture(t);
  await edit();
  const result = run(true);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /must match the exact checked-out commit/);
  await assert.rejects(access(output), { code: 'ENOENT' });
});

test('local preflight packages modified tracked files and flags the mismatch', async t => {
  const { output, revision, run, manifest, edit } = await fixture(t);
  await edit();
  const result = run(false);
  assert.equal(result.status, 0, result.stderr);
  const record = await manifest();
  assert.equal(record.sourceRevision, revision);
  assert.equal(record.sourceMatchesCheckout, false);
  assert.match(await readFile(join(output, 'index.html'), 'utf8'), /local fixture edit/);
});

test('preflight refuses an existing destination without changing its contents', async t => {
  const { output, run } = await fixture(t);
  await mkdir(output);
  const existing = join(output, 'existing.txt');
  await writeFile(existing, 'Preserve this file.');
  const result = run(false);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /EEXIST/);
  assert.equal(await readFile(existing, 'utf8'), 'Preserve this file.');
  await assert.rejects(access(join(output, 'release-manifest.json')), { code: 'ENOENT' });
});
