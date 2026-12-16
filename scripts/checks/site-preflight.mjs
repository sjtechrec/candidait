import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, dirname, resolve } from 'node:path';

const pages = [
  '404.html',
  'candidates/index.html',
  'employers/index.html',
  'help/accommodations/index.html',
  'help/appeals/index.html',
  'help/contact/index.html',
  'help/faq/index.html',
  'help/index.html',
  'help/privacy-requests/index.html',
  'help/sitemap/index.html',
  'help/verification-support/index.html',
  'how-it-works/index.html',
  'index.html',
  'jobs/index.html',
  'legal/job-posting-policy/index.html',
  'legal/privacy/index.html',
  'legal/responsible-ai/index.html',
  'legal/terms/index.html',
  'personalized-search/index.html',
  'resume-optimizer/index.html',
  'search/index.html',
  'sign-in/index.html',
];

export const siteFiles = [
  '.nojekyll',
  'CNAME',
  'LICENSE',
  ...pages,
  'assets/candidait-logo.png',
  'assets/candidait-symbol.png',
  'assets/help.css',
  'assets/inter.woff2',
  'assets/nunito-sans.woff2',
  'assets/site.css',
  'assets/site.js',
].sort();

export const manifestName = 'release-manifest.json';
const contentTypes = new Map([
  ['.css', 'text/css'],
  ['.html', 'text/html'],
  ['.js', 'text/javascript'],
  ['.json', 'application/json'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
]);

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function publicRoute(file) {
  return `/${file.replace(/(^|\/)index\.html$/, '$1')}`;
}

async function packageSite(root, output) {
  const sourceRevision = git('rev-parse', 'HEAD');
  const objectFormat = git('rev-parse', '--show-object-format');
  const commitFiles = new Map(git('ls-tree', '-r', sourceRevision, '--', ...siteFiles)
    .split('\n').filter(Boolean).map((entry) => {
      const [metadata, filename] = entry.split('\t');
      return [filename, metadata.split(' ')[2]];
    }));

  const files = await Promise.all(siteFiles.map(async (file) => {
    const source = resolve(root, file);
    if (await realpath(source) !== source) throw new Error(`Site file must not be a symbolic link: ${file}`);
    const bytes = await readFile(source);
    const objectId = createHash(objectFormat).update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    return { file, bytes, sha256: sha256(bytes), matchesCommit: commitFiles.get(file) === objectId };
  }));

  const sourceMatchesCheckout = files.every((entry) => entry.matchesCommit);
  if (process.env.GITHUB_ACTIONS === 'true' && !sourceMatchesCheckout) {
    throw new Error('Packaged files must match the exact checked-out commit in GitHub Actions.');
  }

  // Digest the checked site paths and bytes, excluding the revision manifest itself.
  const payloadDigest = sha256(JSON.stringify(files.map(({ file, sha256 }) => [file, sha256])));
  const manifest = { sourceRevision, sourceMatchesCheckout, payloadDigest, fileCount: files.length };

  // Create a fresh destination so stale files cannot become part of the package.
  await mkdir(output);
  for (const { file, bytes } of files) {
    const destination = resolve(output, file);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
  await writeFile(resolve(output, manifestName), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

function checkReferences(origin, routes, pathname, contents) {
  // This static smoke check covers quoted href/src and CSS url(...) declarations.
  const isHtml = pathname.endsWith('/') || pathname.endsWith('.html');
  const references = isHtml
    ? [...contents.matchAll(/\b(?:href|src)\s*=\s*(['"])(.*?)\1/gi)].map((match) => match[2])
    : [...contents.matchAll(/\burl\(\s*(['"]?)([^'"()]*?)\1\s*\)/gi)].map((match) => match[2]);
  for (const reference of references) {
    if (!reference || reference.startsWith('#')) continue;
    const target = new URL(reference, `${origin}${pathname}`);
    if ((target.origin === origin || target.origin === 'https://www.candidait.com') && !routes.has(target.pathname)) {
      throw new Error(`${pathname} references an unpackaged path: ${reference}`);
    }
  }
}

export async function smokeSite(output) {
  const files = [...siteFiles, manifestName];
  const routes = new Map(files.flatMap((file) => [[publicRoute(file), file], [`/${file}`, file]]));
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const file = routes.get(pathname);
    try {
      const contents = await readFile(resolve(output, file ?? '404.html'));
      const type = file ? contentTypes.get(extname(file)) ?? 'text/plain' : 'text/html';
      response.writeHead(file ? 200 : 404, { 'Content-Type': type });
      response.end(contents);
    } catch {
      response.writeHead(500).end();
    }
  });
  await new Promise((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ready);
  });
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    for (const file of files) {
      const pathname = publicRoute(file);
      const response = await fetch(`${origin}${pathname}`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`${pathname} returned HTTP ${response.status}`);
      const contents = await response.text();
      if (pages.includes(file) || file.endsWith('.css')) checkReferences(origin, routes, pathname, contents);
    }
    const missing = await fetch(`${origin}/__candidait_preflight_missing__/`, { signal: AbortSignal.timeout(5000) });
    if (missing.status !== 404) throw new Error(`Missing route returned HTTP ${missing.status}, expected 404`);
    await missing.text();
  } finally {
    await new Promise((closed, reject) => server.close((error) => error ? reject(error) : closed()));
  }
}

async function main() {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/checks/site-preflight.mjs <new-output-directory>');
  const root = await realpath(git('rev-parse', '--show-toplevel'));
  const output = resolve(process.argv[2]);
  const manifest = await packageSite(root, output);
  await smokeSite(output);
  console.log(`Site preflight passed for ${manifest.fileCount} files. ${JSON.stringify(manifest)}`);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
