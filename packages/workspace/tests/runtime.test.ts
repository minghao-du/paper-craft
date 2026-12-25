import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import { withRuntimeSafeUpdate } from '../src/runtime.js';
import { git } from '../src/git.js';

let sandbox: string;
let root: string;
let state: string;
const run = (op: string, dir: string, ...args: string[]) => main(['runtime', op, '--repo-dir', dir, ...args]);
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

const last = () => JSON.parse(vi.mocked(console.log).mock.lastCall![0]);

async function begin(...options: string[]) {
  expect(await run('begin', root, ...options)).toBe(0);
  return [...options, '--maintenance', last().maintenance];
}

async function install(...options: string[]) {
  const owner = await begin(...options);
  expect(await run('enter', root, ...owner)).toBe(0);
  expect(await run('install', root, ...owner)).toBe(0);
  expect(await run('acquire', root, ...owner)).toBe(0);
  expect(await run('release', root, ...options, '--token', last().token)).toBe(0);
  expect(await run('end', root, ...owner)).toBe(0);
}

beforeEach(() => {
  sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-')));
  root = path.join(sandbox, 'primary');
  state = path.join(root, '.pixi', 'pc-runtime', 'default');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'pixi.toml'), '[workspace]');
  fs.writeFileSync(path.join(root, 'pixi.lock'), 'original');
  // Exercise the process boundary offline and make an accidental unlocked write fail.
  fs.writeFileSync(path.join(sandbox, 'pixi'), `#!/bin/sh
set -eu
case "$1" in
  install)
    test "$2" = --locked
    test ! -f broken
    mkdir -p ".pixi/envs/$4/conda-meta"
    ;;
  info) cat info.json ;;
  list)
    test "$2 $3" = "--locked --no-install"
    if test -f change; then echo changed >> pixi.lock; fi
    cat packages.json ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'info.json'), JSON.stringify({
    platform: 'linux-64', version: '0.87.0',
    environments_info: [{ name: 'default', prefix: path.join(root, '.pixi/envs/default') }],
  }));
  fs.writeFileSync(path.join(root, 'packages.json'), '[{"kind":"pypi","name":"example"}]');
  vi.stubEnv('PATH', sandbox + path.delimiter + process.env.PATH);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

it('pins detached consumers to their lock and holds the shared installation until the last release', async () => {
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', 'commit', '-m', 'baseline');
  const checkout = path.join(sandbox, 'work');
  git(root, 'worktree', 'add', '--detach', checkout);
  expect(await run('install', checkout)).toBe(1);
  expect(await run('install', checkout, '--primary', checkout)).toBe(1);
  expect(fs.existsSync(path.join(checkout, '.pixi'))).toBe(false);
  await install();
  const installed = read(path.join(state, 'installed.json'));
  expect(installed.environment_sha256).toBe(installed.lock_sha256);
  const users = path.join(state, 'users');
  expect(await run('acquire', checkout)).toBe(0);
  expect(await run('acquire', checkout)).toBe(0);
  const [one, two] = fs.readdirSync(users);
  expect(read(path.join(users, one))).toMatchObject({
    token: one, directory: checkout, manifest_path: path.join(root, 'pixi.toml'), same_manifest: true,
  });
  expect(await run('release', root, '--token', one)).toBe(0);
  expect(await run('install', root)).toBe(1);
  expect(read(path.join(state, 'installed.json'))).toEqual(installed);
  expect(await run('release', checkout, '--token', two)).toBe(0);
  expect(fs.readdirSync(users)).toEqual([]);
  fs.writeFileSync(path.join(root, 'pixi.lock'), 'new version');
  await install();
  expect(await run('acquire', checkout)).toBe(1);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('runtime mismatch'));
  expect(fs.readdirSync(users)).toEqual([]);
});

it('allows unrelated lock changes on the execution host but rejects platform or artifact drift', async () => {
  const pkg = { name: 'zlib', kind: 'conda', version: '1', build: '0', url: 'channel/zlib', sha256: 'a'.repeat(64) };
  fs.writeFileSync(path.join(root, 'packages.json'), JSON.stringify([pkg]));
  const staged = path.join(sandbox, 'stage');
  fs.cpSync(root, staged, { recursive: true });
  const primary = ['--primary', root];
  await install(...primary);
  fs.writeFileSync(path.join(staged, 'pixi.lock'), 'different platform updated');
  fs.writeFileSync(path.join(staged, 'pixi.toml'), '[tasks]');
  expect(await run('acquire', staged, ...primary)).toBe(0);
  const receipt = JSON.parse(vi.mocked(console.log).mock.lastCall![0]);
  expect(receipt.same_manifest).toBe(false);
  expect(await run('release', root, ...primary, '--token', receipt.token)).toBe(0);
  fs.writeFileSync(path.join(staged, 'packages.json'), JSON.stringify([{ ...pkg, sha256: 'b'.repeat(64) }]));
  expect(await run('acquire', staged, ...primary)).toBe(1);
  const info = path.join(root, 'info.json');
  fs.writeFileSync(info, JSON.stringify({ ...read(info), platform: 'osx-arm64' }));
  expect(await run('acquire', root, ...primary)).toBe(1);
  expect(fs.readdirSync(path.join(state, 'users'))).toEqual([]);
});

it('invalidates failed installs and refuses untrusted prefixes, bad tokens or interrupted operations', async () => {
  const owner = await begin('--primary', root);
  const invoke = (op: string, ...args: string[]) => run(op, root, ...owner, ...args);
  expect(await invoke('enter')).toBe(0);
  expect(await main(['runtime', 'install'])).toBe(1);
  expect(await invoke('unknown')).toBe(1);
  expect(await invoke('install', '--environment', '../escape')).toBe(1);
  expect(await invoke('release')).toBe(1);
  expect(await invoke('release', '--token', '../installed.json')).toBe(1);
  expect(await invoke('install')).toBe(0);
  const installed = path.join(state, 'installed.json');
  const busy = path.join(root, '.pixi', 'pc-runtime.busy');
  fs.mkdirSync(busy);
  expect(await invoke('install')).toBe(1);
  expect(fs.existsSync(installed)).toBe(true);
  fs.rmdirSync(busy);
  fs.writeFileSync(path.join(root, 'broken'), '');
  expect(await invoke('install')).toBe(1);
  expect(fs.existsSync(installed)).toBe(false);
  expect(await invoke('acquire')).toBe(1);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('RECEIPT_MISSING'));
  expect(await invoke('end')).toBe(1);
  fs.unlinkSync(path.join(root, 'broken'));
  fs.writeFileSync(path.join(root, 'change'), '');
  expect(await invoke('install')).toBe(1);
  expect(fs.existsSync(installed)).toBe(false);
  expect(await invoke('acquire', '--environment', 'unknown')).toBe(1);
  const prefix = path.join(root, '.pixi/envs/default');
  fs.rmdirSync(path.join(prefix, 'conda-meta'));
  expect(await invoke('acquire')).toBe(1);
  const info = path.join(root, 'info.json');
  fs.writeFileSync(info, JSON.stringify({ ...read(info), environments_info: [{ name: 'default', prefix: sandbox }] }));
  expect(await invoke('acquire')).toBe(1);
  fs.rmdirSync(prefix);
  fs.symlinkSync(sandbox, prefix);
  expect(await invoke('install')).toBe(1);
  fs.symlinkSync(sandbox, path.join(root, '.pixi/pc-runtime/escape'));
  expect(await invoke('install', '--environment', 'escape')).toBe(1);
  expect(fs.existsSync(path.join(sandbox, 'users'))).toBe(false);
});

it('drains across environments without blocking releases and holds admissions through acceptance', async () => {
  const primary = ['--primary', root];
  const info = path.join(root, 'info.json');
  const data = read(info);
  data.environments_info.push({ name: 'explore', prefix: path.join(root, '.pixi/envs/explore') });
  fs.writeFileSync(info, JSON.stringify(data));
  const file = path.join(root, '.pixi/pc-runtime-maintenance.json');
  const explore = ['--environment', 'explore'];
  const invoke = (op: string, ...args: string[]) => run(op, root, ...primary, ...args);
  await install(...primary);
  expect(await invoke('acquire')).toBe(0);
  const job = last().token;
  const owner = await begin(...primary);
  const maintain = (op: string, ...args: string[]) => run(op, root, ...owner, ...args);
  expect(read(file)).toMatchObject({ state: 'draining', maintenance: owner.at(-1) });
  expect(await invoke('begin')).toBe(1);
  expect(await invoke('acquire')).toBe(1);
  expect(await maintain('enter')).toBe(1);
  expect(await maintain('install', ...explore)).toBe(1);
  expect(fs.existsSync(path.join(root, '.pixi/pc-runtime.busy'))).toBe(false);
  expect(await invoke('release', '--token', job)).toBe(0);
  expect(await invoke('enter', '--maintenance', 'stale')).toBe(1);
  expect(await maintain('enter')).toBe(0);
  expect(read(file).state).toBe('exclusive');
  expect(() => withRuntimeSafeUpdate(root, 'unknown', () => true)).toThrow('Maintenance');
  expect(await invoke('acquire')).toBe(1);
  expect(await maintain('install', ...explore)).toBe(0);
  expect(read(file).pending).toEqual(['explore']);
  expect(await maintain('end')).toBe(1);
  expect(await maintain('acquire', ...explore)).toBe(0);
  const probe = last().token;
  expect(read(path.join(root, '.pixi/pc-runtime/explore/users', probe)).directory).toBe(root);
  expect(await maintain('install')).toBe(1);
  expect(await maintain('end')).toBe(1);
  expect(await invoke('release', ...explore, '--token', probe)).toBe(0);
  expect(await maintain('end')).toBe(0);
  expect(fs.existsSync(file)).toBe(false);
  expect(await maintain('acquire')).toBe(1);
  expect(await invoke('acquire')).toBe(0);
});

it('blocks consumers on unreadable or incompatible persisted maintenance records', async () => {
  const file = path.join(root, '.pixi/pc-runtime-maintenance.json');
  const primary = ['--primary', root];
  await begin(...primary);
  const record = read(file);
  for (const bad of [null, { ...record, state: 'open' }, { ...record, maintenance: '' }, { ...record, pending: null }]) {
    fs.writeFileSync(file, JSON.stringify(bad));
    expect(await run('acquire', root, ...primary)).toBe(1);
    expect(console.error).toHaveBeenLastCalledWith(expect.stringContaining('RUNTIME_MAINTENANCE'));
    expect(read(file)).toEqual(bad);
  }
});
