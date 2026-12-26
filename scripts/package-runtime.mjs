// Run after tsc. Explicitly ship only the runtime's dependency closure.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const modules = ['config', 'compute-config', 'env-policy', 'git', 'runtime', 'runtime-cli', 'types'];
const files = new Map([
  ['package.json', '{"type":"module","private":true,"engines":{"node":">=22"}}\n'],
  ['cli.mjs', `import { runRuntimeCli, runtimeUsage } from './runtime-cli.js';
if (process.argv[2] === '--help') console.log('Usage: node cli.mjs ' + runtimeUsage + ' (requires --primary and --pixi)');
else process.exitCode = runRuntimeCli(process.argv.slice(2), true);
`],
]);
for (const name of modules) {
  const filename = name + '.js';
  files.set(filename, fs.readFileSync(path.join(dist, 'packages/workspace/src', filename)));
}
const sha = (data) => createHash('sha256').update(data).digest('hex');
const checksums = Array.from(files, ([name, data]) => sha(data) + '  ' + name + '\n').join('');
files.set('SHA256SUMS', checksums);
const digest = sha(checksums);
const parent = path.join(dist, 'runtime');
const directory = path.join(parent, digest);
fs.mkdirSync(parent, { recursive: true });
if (!fs.existsSync(directory)) {
  const staging = fs.mkdtempSync(path.join(parent, '.staging-'));
  try {
    for (const [name, data] of files) fs.writeFileSync(path.join(staging, name), data);
    fs.renameSync(staging, directory);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
if (!fs.lstatSync(directory).isDirectory() || fs.readdirSync(directory).length !== files.size ||
    Array.from(files).some(([name, data]) => {
      const file = path.join(directory, name);
      return !fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals(Buffer.from(data));
    })) {
  throw new Error('Unexpected content in immutable runtime directory ' + directory);
}
console.log(JSON.stringify({ digest, directory }));
