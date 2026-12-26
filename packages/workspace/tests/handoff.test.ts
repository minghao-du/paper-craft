import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { git } from '../src/git.js';
import { finishWork, inspectWork, resumeWork, suspendWork, type HandoffContext } from '../src/index.js';

let ctx: HandoffContext;
const run = (...args: string[]) => git(ctx.workingDirectory, ...args);
const file = (name: string) => path.join(ctx.workingDirectory, name);
const write = (name: string, content: string) => fs.writeFileSync(file(name), content);

beforeEach(() => {
  ctx = { scope: 'run-1', branch: 'work', commit: '', workingDirectory: fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-')) };
  run('init', '--initial-branch=work');
  run('config', 'user.name', 'Worker');
  run('config', 'user.email', 'worker@localhost');
  run('config', 'commit.gpgsign', 'false');
  write('code', 'base');
  run('add', 'code');
  run('commit', '-m', 'init');
  ctx.commit = run('rev-parse', 'HEAD');
});
afterEach(() => fs.rmSync(ctx.workingDirectory, { recursive: true, force: true }));

it('keeps index and working changes across repeated suspensions, restores once and releases after delivery', () => {
  write('code', 'personal');
  run('stash', 'push');
  const stash = run('rev-parse', 'stash');
  write('code', 'index');
  run('add', 'code');
  write('code', 'edit');
  const name = 'file [1]';
  write(name, 'draft');
  expect(suspendWork(ctx, ['code'])).toMatchObject({ status: 'preserved', reason: expect.stringContaining(name) });
  expect(fs.readFileSync(file('code'), 'utf8')).toBe('edit');
  expect(suspendWork(ctx, ['code', name])).toEqual({ status: 'saved' });
  expect(run('status', '--porcelain')).toBe('');
  expect(run('rev-parse', 'HEAD')).toBe(ctx.commit);
  expect(inspectWork({ ...ctx, scope: 'another' }).status).toBe('clean');
  expect(suspendWork(ctx, []).status).toBe('saved');
  expect(finishWork(ctx).status).toBe('preserved');
  write('foreign', 'personal');
  expect(suspendWork(ctx, ['foreign']).status).toBe('preserved');
  expect(resumeWork(ctx).status).toBe('preserved');
  fs.unlinkSync(file('foreign'));
  expect(resumeWork(ctx)).toEqual({ status: 'restored' });
  expect(run('show', ':code')).toBe('index');
  expect(fs.readFileSync(file('code'), 'utf8')).toBe('edit');
  expect(fs.readFileSync(file(name), 'utf8')).toBe('draft');
  write('code', 'updated');
  expect(resumeWork(ctx).status).toBe('restored');
  expect(fs.readFileSync(file('code'), 'utf8')).toBe('updated');
  expect(suspendWork(ctx, ['code', name]).status).toBe('saved');
  expect(resumeWork(ctx).status).toBe('restored');
  expect(fs.readFileSync(file('code'), 'utf8')).toBe('updated');
  run('add', 'code', name);
  run('commit', '-m', 'delivery');
  ctx.commit = run('rev-parse', 'HEAD');
  expect(inspectWork(ctx).status).toBe('restored');
  expect(finishWork(ctx)).toEqual({ status: 'clean' });
  expect(finishWork(ctx).status).toBe('clean');
  expect(run('for-each-ref', 'refs/paper-craft')).toBe('');
  expect(run('rev-parse', 'stash')).toBe(stash);
});

it('refuses stale assignments and never applies saved edits over an unrelated revision', () => {
  write('code', 'edit');
  expect(suspendWork({ ...ctx, branch: 'other' }, ['code']).status).toBe('preserved');
  expect(suspendWork(ctx, ['code'])).toEqual({ status: 'saved' });
  run('commit', '--allow-empty', '-m', 'unrelated');
  ctx.commit = run('rev-parse', 'HEAD');
  expect(resumeWork(ctx)).toMatchObject({ status: 'preserved', reason: expect.stringContaining('different HEAD') });
  expect(fs.readFileSync(file('code'), 'utf8')).toBe('base');
  expect(finishWork(ctx, true).status).toBe('clean');
  expect(inspectWork(ctx).status).toBe('clean');
});

it('preserves staged deletions across a retry that lost its edits without committing', () => {
  run('rm', 'code');
  expect(suspendWork(ctx, ['code'])).toEqual({ status: 'saved' });
  expect(fs.existsSync(file('code'))).toBe(true);
  expect(resumeWork(ctx).status).toBe('restored');
  expect(run('status', '--porcelain')).toBe('D  code');
  run('restore', '--staged', '--worktree', '--source=HEAD', '--', 'code');
  expect(suspendWork(ctx, []).status).toBe('saved');
  expect(resumeWork(ctx).status).toBe('restored');
  expect(fs.existsSync(file('code'))).toBe(false);
  run('commit', '-m', 'remove');
  ctx.commit = run('rev-parse', 'HEAD');
  expect(suspendWork(ctx, []).status).toBe('restored');
});

it('does not rewrite an index with a staged gitlink', () => {
  run('update-index', '--add', '--cacheinfo', '160000,' + ctx.commit + ',nested');
  expect(suspendWork(ctx, ['nested'])).toMatchObject({ status: 'preserved', reason: expect.stringContaining('Submodule') });
  expect(run('ls-files', '--stage', 'nested')).toContain('160000');
});

it('leaves an in-progress merge intact even after conflicts have been staged', () => {
  run('switch', '-c', 'other');
  write('code', 'incoming');
  run('commit', '-am', 'incoming');
  run('switch', 'work');
  write('code', 'local');
  run('commit', '-am', 'local');
  ctx.commit = run('rev-parse', 'HEAD');
  expect(() => run('merge', 'other')).toThrow();
  write('code', 'resolved');
  run('add', 'code');
  expect(suspendWork(ctx, ['code'])).toMatchObject({ status: 'preserved', reason: expect.stringContaining('MERGE_HEAD') });
  expect(run('show', ':code')).toBe('resolved');
  expect(run('rev-parse', 'MERGE_HEAD')).toBe(run('rev-parse', 'other'));
});

it('reports all unconfirmed files up to the cap and bounds overflow summaries', () => {
  write('code', 'edit');
  write('extra-a', 'a');
  write('extra-b', 'b');
  write('extra-c', 'c');
  expect(suspendWork(ctx, ['code'])).toEqual({
    status: 'preserved',
    reason: 'Preserved unconfirmed or unsupported changes at extra-a, extra-b, extra-c',
  });

  const overflowFiles = Array.from({ length: 12 }, (_, i) => `extra-${String(i + 1).padStart(2, '0')}`);
  for (const name of overflowFiles) {
    write(name, 'x');
  }
  const res = suspendWork(ctx, ['code', 'extra-a', 'extra-b', 'extra-c']);
  expect(res.status).toBe('preserved');
  expect(res.reason).toBe(
    `Preserved unconfirmed or unsupported changes at ${overflowFiles.slice(0, 10).join(', ')} (+2 more)`,
  );
});
