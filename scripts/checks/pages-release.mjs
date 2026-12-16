import { randomUUID } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { manifestName, sha256, siteFiles, smokeSite } from './site-preflight.mjs';

const production = 'https://www.candidait.com';

function checkIdentity(revision, digest) {
  if (!/^[0-9a-f]{40}$/.test(revision ?? '') || !/^[0-9a-f]{64}$/.test(digest ?? '')) {
    throw new Error('Provide the full approved commit SHA and payload SHA-256 digest.');
  }
}

function checkManifest(manifest, revision, digest) {
  if (manifest?.sourceMatchesCheckout !== true || manifest.sourceRevision !== revision
      || manifest.payloadDigest !== digest || manifest.fileCount !== siteFiles.length) {
    throw new Error('Release manifest does not match the approved identity.');
  }
}

async function listFiles(root, prefix = '') {
  const files = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...await listFiles(root, path));
    } else if (entry.isFile() && (await lstat(join(root, path))).nlink === 1) {
      files.push(path);
    } else {
      throw new Error('The release package must contain regular files with no links.');
    }
  }
  return files;
}

export async function verifyPackage(root, revision, digest) {
  checkIdentity(revision, digest);
  if (!(await lstat(root)).isDirectory()) throw new Error('Expected a release package directory.');
  const files = (await listFiles(root)).sort();
  const expected = [...siteFiles, manifestName].sort();
  if (files.length !== expected.length || files.some((path, index) => path !== expected[index])) {
    throw new Error('Release package paths do not match the website allowlist.');
  }
  const manifest = JSON.parse(await readFile(join(root, manifestName), 'utf8'));
  checkManifest(manifest, revision, digest);
  const payload = await Promise.all(siteFiles.map(async path => [path, sha256(await readFile(join(root, path)))]));
  if (sha256(JSON.stringify(payload)) !== digest) {
    throw new Error('Release package bytes do not match the approved payload digest.');
  }
}

async function getLive(path) {
  const url = new URL(path, production);
  url.searchParams.set('release-check', randomUUID());
  const response = await fetch(url, {
    redirect: 'error', headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}.`);
  return response;
}

async function verifyLive(revision, digest) {
  checkIdentity(revision, digest);
  for (let attempt = 1; ; attempt++) {
    try {
      const manifest = await getLive(`/${manifestName}`);
      checkManifest(await manifest.json(), revision, digest);
      const criticalFiles = [['/', 'index.html'], ['/resume-optimizer/', 'resume-optimizer/index.html'],
        ['/assets/site.css', 'assets/site.css']];
      for (const [route, file] of criticalFiles) {
        const response = await getLive(route);
        if (sha256(Buffer.from(await response.arrayBuffer())) !== sha256(await readFile(file))) {
          throw new Error(`${route} does not match the approved source bytes.`);
        }
      }
      return;
    } catch (error) {
      if (attempt === 6) throw error;
      await setTimeout(5000);
    }
  }
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'verify' && args.length === 3) {
    const [directory, revision, digest] = args;
    const root = resolve(directory);
    await verifyPackage(root, revision, digest);
    await smokeSite(root);
    console.log(`Verified release package ${revision} ${digest}`);
  } else if (mode === 'live' && args.length === 2) {
    await verifyLive(...args);
    console.log(`Verified live release ${args.join(' ')}`);
  } else {
    throw new Error('Usage: pages-release.mjs verify <dir> <sha> <digest> or live <sha> <digest>');
  }
}

if (import.meta.main) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
