import path from 'node:path';
import { parseArgs } from 'node:util';
import { runRuntimeTask, runtime } from './runtime.js';

export const runtimeUsage = '<begin|enter|install|acquire|release|end|run> --repo-dir <path> [--primary <remote-root>] [--pixi <absolute-path>] [--environment <name>] [--task <name>] [--maintenance <id>] [--token <id>]';

// Keep the source CLI and the portable launcher's argument and error contracts together.
export function runRuntimeCli(argv: string[], portable = false): number {
  let phase = 'USAGE_ERROR';
  try {
    const { values } = parseArgs({
      args: argv.slice(1),
      options: {
        'repo-dir': { type: 'string' }, primary: { type: 'string' }, pixi: { type: 'string' },
        environment: { type: 'string' }, task: { type: 'string' }, token: { type: 'string' }, maintenance: { type: 'string' },
      },
    });
    if (!values['repo-dir']) throw new Error('runtime requires --repo-dir');
    if (values.pixi !== undefined && !path.isAbsolute(values.pixi)) throw new Error('--pixi must be absolute');
    if (portable && (!values.pixi || !values.primary || !path.isAbsolute(values.primary))) {
      throw new Error('Portable runtime requires absolute --primary and --pixi');
    }
    if (argv[0] === 'run') {
      if (!values.task) throw new Error('runtime run requires --task <name>');
      phase = 'RUNTIME_ERROR';
      return runRuntimeTask({
        directory: values['repo-dir'], primary: values.primary,
        environment: values.environment, task: values.task, pixi: values.pixi,
      }).exitCode;
    }
    phase = 'RUNTIME_ERROR';
    console.log(JSON.stringify(runtime({
      operation: argv[0], directory: values['repo-dir'], primary: values.primary,
      environment: values.environment, token: values.token, maintenance: values.maintenance, pixi: values.pixi,
    })));
    return 0;
  } catch (error) {
    const { code, syscall, message } = error as NodeJS.ErrnoException;
    const failure = syscall?.startsWith('spawnSync ') ? 'PIXI_UNAVAILABLE' : code ?? phase;
    console.error(JSON.stringify({ code: failure, message }));
    return 1;
  }
}
