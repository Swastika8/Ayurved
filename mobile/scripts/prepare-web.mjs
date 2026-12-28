import { cp, lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileRoot = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const repoRoot = path.dirname(mobileRoot);
const sharedWeb = path.join(repoRoot, 'frontend', 'public');
const output = path.join(mobileRoot, 'www');
const requireFromRepo = createRequire(path.join(repoRoot, 'package.json'));
const { build } = requireFromRepo('esbuild');

// Clean only the generated mobile bundle. The shared frontend is the source.
const existing = await lstat(output).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
if (existing) {
  if (!existing.isDirectory() || existing.isSymbolicLink() || await realpath(output) !== output) {
    throw new Error('Expected mobile/www to be a generated directory inside mobile.');
  }
  await rm(output, { recursive: true });
}

await mkdir(output, { recursive: true });
await cp(sharedWeb, output, {
  recursive: true,
  filter: source => !['_headers', 'neon-auth-client.mjs'].includes(path.basename(source))
});
// Use the same Neon Auth SDK entry and dependency versions as the website.
await build({
  absWorkingDir: repoRoot,
  entryPoints: ['frontend/clinic-auth.mjs'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  outfile: path.join(output, 'neon-auth-client.mjs')
});

console.log('Shared frontend bundled into mobile/www');
