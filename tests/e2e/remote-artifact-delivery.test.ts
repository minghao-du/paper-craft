import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { createTestDir, REPO_ROOT } from '../support/index.js';

it('publishes job scratch without Git and holds unknown, stale and conflicting results for resolution', () => {
  const fixture = createTestDir();
  try {
    const project = path.join(fixture.dir, 'remote-project');
    const scratch = path.join(fixture.dir, 'job-42');
    const declaration = path.join(fixture.dir, 'declaration.json');
    const relative = 'results/table.tsv';
    const source = path.join(scratch, relative);
    const target = path.join(project, relative);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'old');
    fs.writeFileSync(declaration, JSON.stringify({ outputs: ['results'], required: [relative] }));
    const deliver = () => {
      const result = spawnSync('python3', [
        path.join(REPO_ROOT, 'skills/pc-workspace/scripts/deliver-artifacts.py'),
        '--scratch', scratch, '--project', project, '--declaration', declaration,
      ], { encoding: 'utf8', timeout: 5_000 });
      if (result.error) throw result.error;
      return JSON.parse(result.stdout);
    };

    // A stale durable result cannot fulfill this job's missing output.
    expect(deliver()).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('Missing required') });
    fs.writeFileSync(source, 'new');
    fs.writeFileSync(declaration, JSON.stringify({ outputs: ['results'], required: [] }));
    expect(deliver()).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('required') });
    expect(fs.readFileSync(target, 'utf8')).toBe('old');
    expect(fs.readFileSync(source, 'utf8')).toBe('new');
    fs.writeFileSync(declaration, JSON.stringify({ outputs: ['results'], required: [relative] }));
    expect(deliver()).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining(relative) });
    expect(fs.readFileSync(target, 'utf8')).toBe('old');
    expect(fs.readFileSync(source, 'utf8')).toBe('new');

    fs.unlinkSync(target);
    fs.writeFileSync(path.join(scratch, 'unclassified'), 'preserve me');
    expect(deliver()).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('unclassified') });
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readFileSync(path.join(scratch, 'unclassified'), 'utf8')).toBe('preserve me');
    fs.renameSync(path.join(scratch, 'unclassified'), path.join(scratch, 'results', 'notes'));
    expect(deliver()).toMatchObject({ outcome: 'delivered', verified_files: 2 });
    expect(deliver()).toMatchObject({ outcome: 'delivered', verified_files: 2 });
    expect(fs.readFileSync(target, 'utf8')).toBe('new');

    // Reuse is tied to previously accepted bytes, even when the path still exists.
    fs.unlinkSync(source);
    fs.writeFileSync(declaration, JSON.stringify({
      outputs: ['results'], required: [relative],
      reuse: { [relative]: createHash('sha256').update('new').digest('hex') },
    }));
    expect(deliver()).toMatchObject({ outcome: 'delivered', checked_artifacts: [target] });
    fs.writeFileSync(target, 'modified');
    expect(deliver()).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining(relative) });
  } finally {
    fixture.cleanup();
  }
});

it('supports stdin declarations and disposable glob patterns while still blocking overlaps and unclassified files', () => {
  const fixture = createTestDir();
  try {
    const project = path.join(fixture.dir, 'remote-project');
    const scratch = path.join(fixture.dir, 'job-43');
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(path.join(scratch, 'results', '__pycache__'), { recursive: true });
    fs.mkdirSync(path.join(scratch, 'local'), { recursive: true });

    fs.writeFileSync(path.join(scratch, 'results', 'table.tsv'), 'col1\tcol2\n1\t2\n');
    fs.writeFileSync(path.join(scratch, 'results', '__pycache__', 'helper.cpython-312.pyc'), 'pyc');
    fs.writeFileSync(path.join(scratch, '.coverage.worker1'), 'cov');
    fs.writeFileSync(path.join(scratch, 'local', 'debug.tmp'), 'local-tmp');
    fs.writeFileSync(path.join(scratch, 'run.slurm'), '#!/bin/bash\n');

    const runStdin = (payload: Record<string, unknown>) => {
      const result = spawnSync('python3', [
        path.join(REPO_ROOT, 'skills/pc-workspace/scripts/deliver-artifacts.py'),
        '--scratch', scratch, '--project', project, '--declaration', '-',
      ], { input: JSON.stringify(payload), encoding: 'utf8', timeout: 5_000 });
      if (result.error) throw result.error;
      return { status: result.status, body: JSON.parse(result.stdout) };
    };

    const baseDisposable = ['__pycache__', '*.pyc', '.coverage.*', 'local/*.tmp', '*.slurm'];

    const privateDir = path.join(scratch, '_ignore');
    fs.mkdirSync(privateDir);
    const privateFile = path.join(privateDir, 'private.tsv');
    fs.writeFileSync(privateFile, 'private data');
    const blockedPrivate = runStdin({
      outputs: ['results'],
      required: ['results/table.tsv'],
      disposable: [...baseDisposable, '_ign*'],
    });
    expect(blockedPrivate.status).toBe(1);
    expect(blockedPrivate.body).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('_ignore') });
    expect(JSON.stringify(blockedPrivate.body)).not.toContain('private.tsv');
    expect(fs.readFileSync(privateFile, 'utf8')).toBe('private data');
    expect(fs.existsSync(path.join(project, 'results'))).toBe(false);
    fs.rmSync(privateDir, { recursive: true });

    // Overlapping disposable glob and required file must block.
    const overlap = runStdin({
      outputs: ['results'],
      required: ['results/out.pyc'],
      disposable: baseDisposable,
    });
    expect(overlap.status).toBe(1);
    expect(overlap.body).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('Overlapping') });

    // Unclassified file inside a directory matching only a disposable glob prefix must block.
    const unclassifiedNested = path.join(scratch, 'local', 'keep.txt');
    fs.writeFileSync(unclassifiedNested, 'unexpected');
    const blockedNested = runStdin({
      outputs: ['results'],
      required: ['results/table.tsv'],
      disposable: baseDisposable,
    });
    expect(blockedNested.status).toBe(1);
    expect(blockedNested.body).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('local/keep.txt') });
    fs.unlinkSync(unclassifiedNested);

    // Valid stdin delivery skips disposable globs/segments (including inside outputs) and delivers required files.
    const delivered = runStdin({
      outputs: ['results'],
      required: ['results/table.tsv'],
      disposable: baseDisposable,
    });
    expect(delivered.status).toBe(0);
    expect(delivered.body).toEqual({
      outcome: 'delivered',
      project_root: fs.realpathSync(project),
      verified_files: 1,
      checked_artifacts: [path.join(fs.realpathSync(project), 'results', 'table.tsv')],
    });
    expect(fs.existsSync(path.join(project, 'results', '__pycache__'))).toBe(false);
    expect(fs.existsSync(path.join(project, 'run.slurm'))).toBe(false);
  } finally {
    fixture.cleanup();
  }
});

it('switches only an accepted, unchanged, exclusively owned batch and retires obsolete members', () => {
  const fixture = createTestDir();
  try {
    const project = path.join(fixture.dir, 'remote');
    const scratch = path.join(fixture.dir, 'scratch');
    const batch = 'results/batch';
    const durable = path.join(project, batch);
    const source = path.join(scratch, batch);
    fs.mkdirSync(path.join(durable, 'prior'), { recursive: true });
    fs.mkdirSync(source, { recursive: true });
    const old = path.join(durable, 'prior', 'obsolete');
    fs.writeFileSync(old, 'old');
    fs.writeFileSync(path.join(durable, 'table'), 'before');
    fs.writeFileSync(path.join(project, 'results', 'sibling'), 'keep');
    fs.writeFileSync(path.join(source, 'table'), 'after');
    const policy = { outputs: ['results'], shared: [], required: [batch, batch + '/done'] };
    const run = (extra: Record<string, unknown> = {}, ...args: string[]) => {
      const result = spawnSync('python3', [
        path.join(REPO_ROOT, 'skills/pc-workspace/scripts/deliver-artifacts.py'),
        '--scratch', scratch, '--project', project, '--declaration', '-', ...args,
      ], { input: JSON.stringify({ ...policy, ...extra }), encoding: 'utf8', timeout: 5_000 });
      if (result.error) throw result.error;
      return JSON.parse(result.stdout);
    };
    const snapshot = () => run({}, '--snapshot', batch);
    const first = snapshot();
    expect(run(first)).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('Missing required') });
    expect(fs.readFileSync(old, 'utf8')).toBe('old');
    fs.writeFileSync(path.join(source, 'done'), 'ok');
    fs.writeFileSync(old, 'concurrent change');
    expect(run(first)).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('Changed') });
    const next = snapshot();
    expect(run({ ...next, shared: [batch + '/prior'] })).toMatchObject({ outcome: 'blocked' });
    fs.mkdirSync(path.join(source, 'coverage'));
    expect(run({ ...next, disposable: ['coverage'] })).toMatchObject({
      outcome: 'blocked', reason: expect.stringContaining('Disposable entry'),
    });
    fs.rmdirSync(path.join(source, 'coverage'));
    expect(fs.readFileSync(old, 'utf8')).toBe('concurrent change');
    expect(fs.readFileSync(path.join(durable, 'table'), 'utf8')).toBe('before');
    expect(run(next)).toMatchObject({ outcome: 'delivered', verified_files: 2 });
    expect(fs.readdirSync(durable).sort()).toEqual(['done', 'table']);
    expect(fs.readdirSync(path.dirname(durable)).sort()).toEqual(['batch', 'sibling']);
    expect(fs.readFileSync(path.join(durable, 'table'), 'utf8')).toBe('after');
    expect(fs.readFileSync(path.join(source, 'table'), 'utf8')).toBe('after');
    expect(run(next)).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('generation') });
    expect(run()).toMatchObject({ outcome: 'delivered', verified_files: 2 });
  } finally {
    fixture.cleanup();
  }
});
