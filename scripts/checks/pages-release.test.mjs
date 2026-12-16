import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { verifyPackage } from './pages-release.mjs';
import { manifestName, sha256, siteFiles } from './site-preflight.mjs';

const revision = 'a'.repeat(40);

async function packageFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'candidait-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entries = [];
  for (const path of siteFiles) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, path);
    entries.push([path, sha256(path)]);
  }
  const digest = sha256(JSON.stringify(entries));
  const manifest = { sourceRevision: revision, sourceMatchesCheckout: true,
    payloadDigest: digest, fileCount: siteFiles.length };
  await writeFile(join(root, manifestName), JSON.stringify(manifest));
  return { root, digest };
}

test('accepts the approved package and rejects a different source or approval digest', async t => {
  const { root, digest } = await packageFixture(t);
  await verifyPackage(root, revision, digest);
  await assert.rejects(verifyPackage(root, 'b'.repeat(40), digest), /approved identity/);
  await assert.rejects(verifyPackage(root, revision, 'b'.repeat(64)), /approved identity/);
});

test('rejects changes to the approved files even with an unchanged manifest', async t => {
  const { root, digest } = await packageFixture(t);
  await writeFile(join(root, 'index.html'), 'Modified after approval');
  await assert.rejects(verifyPackage(root, revision, digest), /approved payload digest/);
});

test('rejects extra files regardless of the manifest digest', async t => {
  const { root, digest } = await packageFixture(t);
  await writeFile(join(root, 'unexpected.txt'), 'Synthetic fixture');
  await assert.rejects(verifyPackage(root, revision, digest), /website allowlist/);
});
