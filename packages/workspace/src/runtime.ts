import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson } from './config.js';
import { findPrimaryCheckout, resolvePath, runGit } from './git.js';

const PIXI_ENVS = '.pixi/envs';

function digest(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

interface PixiInfo {
  platform: string;
  version: string;
  environments_info: { name: string; prefix: string }[];
}

// Never infer package identity from name/version alone. Unknown formats and
// incomplete records use the whole lock, conservatively invalidating more often.
function fingerprint(packages: Record<string, unknown>[], lock: string): string {
  const identities: string[] = [];
  for (const pkg of packages) {
    const { kind, name, version, build, url, sha256 } = pkg;
    if (![kind, name, version, build, url].every(Boolean) || !/^[a-f0-9]{64}$/.test(String(sha256))) {
      return lock;
    }
    identities.push(JSON.stringify([kind, name, version, build, url, sha256]));
  }
  return digest(JSON.stringify(identities.sort()));
}

export interface RuntimeRequest {
  operation: string;
  directory: string;
  primary?: string;
  environment?: string;
  token?: string;
  maintenance?: string;
  pixi?: string;
}

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

const maintenanceFile = (root: string) => path.join(root, '.pixi', 'pc-runtime-maintenance.json');

interface MaintenanceWindow {
  version: 1;
  maintenance: string;
  state: 'draining' | 'exclusive';
  pending: string[];
}

function loadWindow(file: string): MaintenanceWindow | undefined {
  if (!fs.existsSync(file)) return;
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (record?.version !== 1 || !['draining', 'exclusive'].includes(record.state) ||
      !/^[a-f0-9-]{36}$/.test(record.maintenance) || !Array.isArray(record.pending)) {
    fail('RUNTIME_MAINTENANCE', 'Invalid maintenance state: reconcile before resuming');
  }
  return record;
}

function requireIdle(root: string) {
  const state = path.join(root, '.pixi', 'pc-runtime');
  for (const environment of fs.readdirSync(state)) {
    if (fs.readdirSync(path.join(state, environment, 'users')).length) {
      fail('RUNTIME_BUSY', 'Active runtime consumers: wait for all environments to release');
    }
  }
}

function transition<T>(root: string, action: () => T): T {
  const gate = path.join(root, '.pixi', 'pc-runtime.busy');
  try {
    fs.mkdirSync(gate);
  } catch (error) {
    fail('RUNTIME_BUSY', 'Cannot acquire runtime operation gate: ' + (error as Error).message);
  }
  try {
    return action();
  } finally {
    fs.rmdirSync(gate);
  }
}

// Git may advance unrelated source while jobs run. A manifest or lock change
// must serialize with admission, since later child jobs activate via this root.
export function withRuntimeSafeUpdate<T>(root: string, target: string, update: () => T): T {
  const state = path.join(root, '.pixi', 'pc-runtime');
  if (!fs.existsSync(state) ||
      runGit(root, 'diff', '--quiet', 'HEAD', target, '--', 'pixi.toml', 'pixi.lock').code === 0) {
    return update();
  }
  return transition(root, () => {
    if (loadWindow(maintenanceFile(root))) fail('RUNTIME_MAINTENANCE', 'Maintenance prevents automatic manifest changes');
    requireIdle(root);
    return update();
  });
}

/**
 * Mutations and admission share one gate per primary root. User records
 * outlive both this process and the submitting checkout (including queue time).
 * An interrupted operation leaves a visible gate for operator reconciliation.
 */
export function runtime({ operation, directory, primary, environment = 'default', token, maintenance, pixi: executable = 'pixi' }: RuntimeRequest) {
  if (!['begin', 'enter', 'end', 'install', 'acquire', 'release'].includes(operation) || !/^[a-zA-Z0-9_-]+$/.test(environment)) {
    throw new Error('Expected a runtime operation and a valid environment name');
  }
  const cwd = fs.realpathSync(directory);
  const root = fs.realpathSync(primary ?? findPrimaryCheckout(cwd));
  if (primary && [cwd, root].some((dir) => fs.existsSync(path.join(dir, '.git')) && findPrimaryCheckout(dir) !== root)) {
    throw new Error('A linked worktree cannot own runtime state');
  }
  if (!['acquire', 'release'].includes(operation) && cwd !== root) {
    throw new Error('Manage shared environments only from the primary checkout');
  }
  const prefix = path.join(root, PIXI_ENVS, environment);
  const state = path.join(root, '.pixi', 'pc-runtime', environment);
  const users = path.join(state, 'users');
  if (resolvePath(users) !== users || resolvePath(prefix) !== prefix) {
    throw new Error('Runtime state and environment must reside under the primary root');
  }
  const installed = path.join(state, 'installed.json');
  fs.mkdirSync(path.join(root, '.pixi', 'pc-runtime'), { recursive: true });
  return transition(root, () => {
    const file = maintenanceFile(root);
    const current = loadWindow(file);
    if (operation === 'release') {
      if (!token || !/^[a-f0-9-]{36}$/.test(token)) throw new Error('Expected a valid --token');
      fs.rmSync(path.join(users, token), { force: true });
      return { environment, released: token };
    }

    // Drain outside this operation. Queue, worker and acceptance leases can
    // always release while a maintenance window bars new ordinary consumers.
    if (operation === 'begin') {
      if (current) fail('RUNTIME_MAINTENANCE', 'Maintenance already in progress');
      const record: MaintenanceWindow = { version: 1, maintenance: randomUUID(), state: 'draining', pending: [] };
      atomicWriteJson(file, record);
      return record;
    }
    if (operation !== 'acquire' || current || maintenance !== undefined) {
      if (!current || maintenance !== current.maintenance) {
        fail('RUNTIME_MAINTENANCE', 'Expected the active --maintenance identifier');
      }
      if (operation === 'enter') {
        requireIdle(root);
        current.state = 'exclusive';
        atomicWriteJson(file, current);
        return current;
      }
      if (current.state !== 'exclusive') fail('RUNTIME_MAINTENANCE', 'Drain all users and enter maintenance first');
      if (operation === 'end') {
        requireIdle(root);
        if (current.pending.length) fail('RUNTIME_MAINTENANCE', 'Pending installation or acceptance: ' + current.pending.join(', '));
        fs.unlinkSync(file);
        return { state: 'open' };
      }
      if (operation === 'install') requireIdle(root);
    }

    fs.mkdirSync(users, { recursive: true });
    const manifest = path.join(cwd, 'pixi.toml');
    const ownerManifest = path.join(root, 'pixi.toml');
    const pixi = (dir: string, ...args: string[]) => execFileSync(executable, [...args, '--manifest-path', path.join(dir, 'pixi.toml')], {
      cwd: dir, encoding: 'utf8', stdio: 'pipe', maxBuffer: 64 * 1024 * 1024,
    });
    const lock = () => digest(fs.readFileSync(path.join(cwd, 'pixi.lock')));
    const lockSha = lock();
    const info: PixiInfo = JSON.parse(pixi(root, 'info', '--json'));
    const selected = info.environments_info.find((entry) => entry.name === environment);
    if (!selected || resolvePath(selected.prefix) !== prefix) {
      fail('ENVIRONMENT_MISSING', 'Pixi must use the selected environment under the primary root');
    }
    if (operation === 'install') {
      // Only the authenticated owner can reach install.
      const owner = current!;
      if (!owner.pending.includes(environment)) owner.pending.push(environment);
      atomicWriteJson(file, owner);
      fs.rmSync(installed, { force: true });
      pixi(root, 'install', '--locked', '-e', environment);
    }

    if (!fs.existsSync(path.join(prefix, 'conda-meta'))) {
      fail('ENVIRONMENT_MISSING', 'Pixi must select the installed primary environment');
    }
    const packages = JSON.parse(pixi(cwd, 'list', '--locked', '--no-install', '--json', '-e', environment));
    if (lock() !== lockSha) fail('RUNTIME_CONFLICT', 'Lock changed during runtime preparation');
    const receipt = {
      environment, platform: info.platform, pixi_version: info.version,
      lock_sha256: lockSha, environment_sha256: fingerprint(packages, lockSha),
    };
    if (operation === 'install') {
      atomicWriteJson(installed, receipt);
      return receipt;
    }

    if (!fs.existsSync(installed)) fail('RECEIPT_MISSING', 'Missing managed installation receipt: ' + installed);
    const previous = JSON.parse(fs.readFileSync(installed, 'utf8'));
    if (previous.platform !== info.platform || previous.environment_sha256 !== receipt.environment_sha256) {
      fail('RUNTIME_CONFLICT', 'Shared runtime mismatch: reconcile the primary environment with the requested revision');
    }
    // Pixi prefixes are not relocatable. Activate via the owner's manifest,
    // never through a symlink. Named tasks additionally need identical definitions.
    const use = {
      ...receipt, token: randomUUID(), manifest_path: ownerManifest,
      same_manifest: fs.readFileSync(manifest).equals(fs.readFileSync(ownerManifest)),
    };
    atomicWriteJson(path.join(users, use.token), { ...use, directory: cwd });
    if (current) {
      current.pending = current.pending.filter(name => name !== environment);
      atomicWriteJson(file, current);
    }
    return use;
  });
}
