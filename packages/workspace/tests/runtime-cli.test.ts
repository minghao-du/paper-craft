import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { runRuntimeCli } from '../src/runtime-cli.js';

it('rejects incomplete backend bindings and reports missing configured Pixi without a PATH fallback', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-pixi-'));
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const common = ['acquire', '--repo-dir', root];
    const pixi = ['--pixi', path.join(root, 'absent')];
    for (const args of [[], ['--pixi', 'pixi'], pixi, [...pixi, '--primary', '.']]) {
      expect(runRuntimeCli([...common, ...args], true)).toBe(1);
      expect(JSON.parse(error.mock.lastCall![0])).toMatchObject({ code: 'USAGE_ERROR' });
    }
    expect(fs.existsSync(path.join(root, '.pixi'))).toBe(false);
    fs.writeFileSync(path.join(root, 'pixi.lock'), 'lock');
    expect(runRuntimeCli([...common, ...pixi, '--primary', root], true)).toBe(1);
    expect(JSON.parse(error.mock.lastCall![0])).toMatchObject({ code: 'PIXI_UNAVAILABLE' });

    // run subcommand requires --task and reports PIXI_UNAVAILABLE when configured pixi is absent
    expect(runRuntimeCli(['run', '--repo-dir', root, ...pixi, '--primary', root], true)).toBe(1);
    expect(JSON.parse(error.mock.lastCall![0])).toMatchObject({ code: 'USAGE_ERROR' });
    expect(runRuntimeCli(['run', '--repo-dir', root, ...pixi, '--primary', root, '--task', 'check'], true)).toBe(1);
    expect(JSON.parse(error.mock.lastCall![0])).toMatchObject({ code: 'PIXI_UNAVAILABLE' });
  } finally {
    error.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
