import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { test, expect } from 'vitest';
import { REPO_ROOT, TSX_LOADER_PATH } from '../../../tests/support/index.js';

const script = resolve(REPO_ROOT, 'scripts/docs/docs-i18n.ts');
const tsx = TSX_LOADER_PATH;
function stagedFixture() {
  const root = mkdtempSync(join(tmpdir(), 'pc-docs-staged-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, timeout: 5000 });
  const put = (path: string, content: string) => writeFileSync(join(root, path), content);
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, ['--import', tsx, script, ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.error, result.stderr).toBeUndefined();
    expect(result.stderr).toBe('');
    return result;
  };
  const check = () => run('check', '--staged');

  const policy = (exclude: string[]) => JSON.stringify({ include: ['*.md'], exclude, backlog: {} });
  return { root, git, put, run, check, policy };
}

function initStagedFixture(git: ReturnType<typeof stagedFixture>['git']) {
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
}

const en = (content: string) =>
  `# Guide\n\n[中文](Guide.zh.md)\n\n${content}\n\n[Asset](asset.txt)\n`;
const zh = (content: string) =>
  `# 指南\n\n[English](Guide.md)\n\n${content}\n\n[附件](asset.txt)\n`;

function stageGuide({ git, put, run, policy }: ReturnType<typeof stagedFixture>) {
  initStagedFixture(git);
  put('docs-i18n.json', policy([]));
  put('Guide.md', en('First edition'));
  put('Guide.zh.md', zh('第一版'));
  put('asset.txt', 'asset');
  expect(run('record', 'Guide.md').status).toBe(0);
  git('add', '.');
  git('commit', '-qm', 'baseline');
}

test('staged checks read partially staged documents, records and link targets from the index', () => {
  const fixture = stagedFixture();
  const { root, git, put, run, check } = fixture;
  try {
    stageGuide(fixture);
    put('Guide.md', en('Second edition'));
    git('add', 'Guide.md');
    expect(check().stdout).toContain('stale or missing confirmation');
    expect(run('record', 'Guide.md').status).toBe(0);
    expect(check().status).toBe(1); // The refreshed record is still unstaged.
    git('add', 'Guide.i18n.json');
    put('Guide.zh.md', zh('第三版'));
    rmSync(join(root, 'asset.txt'));
    expect(check().status).toBe(0);
    git('add', 'Guide.zh.md');
    expect(check().status).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

test('staged checks detect orphaned pair artifacts after deletions and renames', () => {
  const fixture = stagedFixture();
  const { root, git, check } = fixture;
  try {
    stageGuide(fixture);
    git('rm', '--cached', 'Guide.i18n.json');
    expect(check().stdout).toContain('missing Guide.i18n.json');
    git('restore', '--staged', '--', 'Guide.i18n.json');
    git('rm', '--cached', 'Guide.zh.md');
    expect(check().stdout).toContain('missing Guide.zh.md');
    git('restore', '--staged', '--', 'Guide.zh.md');
    git('mv', 'Guide.md', 'Renamed.md');
    expect(check().stdout).toContain('Guide.md: missing Guide.md');
    git('restore', '--staged', '--worktree', '--', 'Guide.md', 'Renamed.md');
    git('rm', 'Guide.md', 'Guide.zh.md', 'Guide.i18n.json');
    expect(check().status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

test('a staged manifest change checks newly eligible unchanged documents', () => {
  const { root, git, put, check, policy } = stagedFixture();
  try {
    initStagedFixture(git);
    put('docs-i18n.json', policy(['Draft.md']));
    git('add', 'docs-i18n.json');
    git('commit', '-qm', 'baseline');
    put('Draft.md', '# Draft\n');
    git('add', 'Draft.md');
    expect(check().stdout).toBe('');
    git('commit', '-qm', 'Keep draft excluded');
    put('docs-i18n.json', policy([]));
    git('add', 'docs-i18n.json');
    put('docs-i18n.json', policy(['Draft.md']));
    expect(check().stdout).toContain('missing Draft.zh.md');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

test('reviewed pairs detect stale content, preserve unrelated sections and only record named pairs', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-docs-'));
  const put = (p: string, s: string) => {
    const counterpart = p.endsWith('.zh.md')
      ? p.replace(/\.zh\.md$/, '.md')
      : p.replace(/\.md$/, '.zh.md');
    writeFileSync(
      join(root, p),
      p.endsWith('.md') ? s.replace(/^(# [^\n]+)\n/, `$1\n\n[Language](${counterpart})\n`) : s,
    );
  };
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', tsx, script, ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
    });
  try {
    spawnSync('git', ['init', '-q'], { cwd: root });
    put('docs-i18n.json', JSON.stringify({ include: ['*.md'], exclude: ['AGENTS.md'], backlog: {} }));
    put('README.md', '# Project\n\nEnglish\n\n## Next\n\nMore\n');
    put('README.zh.md', '# 项目\n\n中文\n\n## 下一步\n\n更多\n');
    expect(run('check').status).toBe(1);
    expect(run('record').status).toBe(1);
    expect(run('record', 'README.md').status).toBe(0);
    expect(run('check').status).toBe(0);
    const before = readFileSync(join(root, 'README.i18n.json'), 'utf8');
    put('README.md', '# Project\n\nChanged\n\n## Next\n\nMore\n');
    expect(run('check').stdout).toContain('stale');
    expect(readFileSync(join(root, 'README.i18n.json'), 'utf8')).toBe(before);
    expect(run('record', 'README.md').status).toBe(0);
    const after = readFileSync(join(root, 'README.i18n.json'), 'utf8');
    expect(JSON.parse(after)['/project/next']).toEqual(JSON.parse(before)['/project/next']);
    put('README.zh.md', '# 项目\n\n变更\n\n## 下一步\n\n更多\n');
    expect(run('check').status).toBe(1);
    put('OTHER.md', '# Other\n');
    put('OTHER.zh.md', '# 其他\n');
    expect(run('record', 'OTHER.md').status).toBe(0);
    const other = readFileSync(join(root, 'OTHER.i18n.json'), 'utf8');
    put('OTHER.md', '# Other\n\nChanged\n');
    put('NEW.md', '# New\n');
    expect(run('record', 'README.md').status).toBe(0);
    expect(run('check').stdout).toContain('NEW.zh.md');
    expect(readFileSync(join(root, 'OTHER.i18n.json'), 'utf8')).toBe(other);
    put('AGENTS.md', '# Excluded\n');
    expect(run('check', 'README.md').status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

test('adoption backlog permits only existing unpaired documents and orphan artifacts fail', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-docs-'));
  const put = (p: string, s: string) => {
    const counterpart = p.endsWith('.zh.md')
      ? p.replace(/\.zh\.md$/, '.md')
      : p.replace(/\.md$/, '.zh.md');
    writeFileSync(
      join(root, p),
      p.endsWith('.md') ? s.replace(/^(# [^\n]+)\n/, `$1\n\n[Language](${counterpart})\n`) : s,
    );
  };
  const git = (...args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', tsx, script, ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
    });
  try {
    git('init', '-q');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.test');
    put('OLD.md', '# Old\n');
    git('add', '.');
    git('commit', '-qm', 'adoption');
    const adoption = git('rev-parse', 'HEAD').stdout.trim();
    const manifest = (backlog: Record<string, string>) =>
      JSON.stringify({ include: ['*.md'], exclude: ['AGENTS.md'], adoption, backlog });
    put('docs-i18n.json', manifest({ 'OLD.md': 'existing' }));
    put('OLD.md', '# Edited legacy document\n');
    expect(run('check').status).toBe(0);
    expect(run('list').stdout).toContain('backlog OLD.md');
    put('NEW.md', '# New\n');
    put('docs-i18n.json', manifest({ 'OLD.md': 'existing', 'NEW.md': 'existing' }));
    expect(run('check').status).toBe(1);
    put('docs-i18n.json', manifest({ 'OLD.md': 'existing' }));
    rmSync(join(root, 'NEW.md'));
    put('ORPHAN.zh.md', '# 孤立\n');
    expect(run('check').stdout).toContain('missing ORPHAN.md');
    rmSync(join(root, 'ORPHAN.zh.md'));
    put('OLD.zh.md', '# 旧文档\n');
    expect(run('check').status).toBe(1);
    put('docs-i18n.json', manifest({}));
    expect(run('record', 'OLD.md').status).toBe(0);
    expect(run('check').status).toBe(0);
    git('add', '.');
    git('commit', '-qm', 'migrate');
    put('OLD.zh.md', '# 旧文档\n\n审阅后的更新\n');
    expect(run('check').stdout).toContain('stale');
    expect(run('record', 'OLD.md').status).toBe(0);
    expect(run('check').status).toBe(0);
    rmSync(join(root, 'OLD.zh.md'));
    rmSync(join(root, 'OLD.i18n.json'));
    put('docs-i18n.json', manifest({ 'OLD.md': 'existing' }));
    expect(run('check').status).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

test('adoption snapshot cannot move forward to exempt newly introduced documents', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-docs-adoption-'));
  const git = (...args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  const put = (p: string, text: string) => writeFileSync(join(root, p), text);
  const check = () =>
    spawnSync(process.execPath, ['--import', tsx, script, 'check'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
    });
  try {
    git('init', '-q');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.test');
    put('OLD.md', '# Old\n');
    git('add', '.');
    git('commit', '-qm', 'legacy');
    const adoption = git('rev-parse', 'HEAD').stdout.trim();
    const manifest = (revision: string, backlog: Record<string, string>) =>
      JSON.stringify({ include: ['*.md'], exclude: [], adoption: revision, backlog });
    put('docs-i18n.json', manifest(adoption, { 'OLD.md': 'existing' }));
    git('add', '.');
    git('commit', '-qm', 'adopt bilingual policy');
    put('OLD.md', '# Edited legacy\n');
    expect(check().status).toBe(0);
    put('NEW.md', '# New\n');
    git('add', '.');
    git('commit', '-qm', 'new unpaired document');
    const moved = git('rev-parse', 'HEAD').stdout.trim();
    put('docs-i18n.json', manifest(moved, { 'OLD.md': 'existing', 'NEW.md': 'existing' }));
    expect(check().status).toBe(1);
    expect(check().stderr).toContain('adoption snapshot');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
