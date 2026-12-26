import fs from 'node:fs';
import path from 'node:path';

export type ComputeRouteName = 'cpu' | 'gpu';
export type ComputeTransport = 'ssh' | 'platform';

export interface ComputeBackendConfig {
  platform_skill: string;
  transport: ComputeTransport;
  connection?: string;
  remote_workspace: string;
  use_git: boolean;
  environment_paths?: Record<string, string>;
}

export interface ComputeStandaloneLocalCheck {
  command: string;
  scope: string;
  loads_workflow: boolean;
}

export interface ComputeManagedPixiLocalCheck {
  runtime: 'pixi';
  task: string;
  environment?: string;
  scope: string;
  loads_workflow: boolean;
}

export type ComputeLocalCheck = ComputeStandaloneLocalCheck | ComputeManagedPixiLocalCheck;

export interface ValidateComputeOptions {
  rejectLegacyPixiCommands?: boolean;
}

export interface ComputeConfig {
  routes: {
    cpu: string | null;
    gpu: string | null;
  };
  backends: Record<string, ComputeBackendConfig>;
  local_checks: ComputeLocalCheck[];
}

export interface ResolvedComputeBackend extends ComputeBackendConfig {
  name: string;
}

const COMPUTE_TOP_KEYS = new Set(['routes', 'backends', 'local_checks']);
const ROUTE_KEYS: readonly ComputeRouteName[] = ['cpu', 'gpu'];
const ROUTE_KEY_SET = new Set<string>(ROUTE_KEYS);
const BACKEND_KEYS = new Set([
  'platform_skill',
  'transport',
  'connection',
  'remote_workspace',
  'use_git',
  'environment_paths',
]);
const STANDALONE_LOCAL_CHECK_KEYS = new Set(['command', 'scope', 'loads_workflow']);
const MANAGED_LOCAL_CHECK_KEYS = new Set(['runtime', 'task', 'environment', 'scope', 'loads_workflow']);
const MANAGED_LOCAL_CHECK_INDICATORS = ['runtime', 'task', 'environment'] as const;
const ENV_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;
const LEGACY_PIXI_COMMAND_PATTERN =
  /(?:^|(?:&&|\|\||[;|]))\s*(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*(?:(?:\S+\/)?pixi)(?=\s|$)/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validatePlatformSkill(value: unknown, backendName: string): string | null {
  if (!isNonEmptyString(value)) {
    return `Compute backend '${backendName}' field 'platform_skill' must be a non-empty string`;
  }
  if (!path.isAbsolute(value)) {
    return `Compute backend '${backendName}' field 'platform_skill' must be an absolute path, received '${value}'`;
  }
  if (path.basename(value) !== 'SKILL.md') {
    return `Compute backend '${backendName}' field 'platform_skill' must point to a SKILL.md file, received '${value}'`;
  }
  try {
    if (!fs.statSync(value).isFile()) {
      return `Compute backend '${backendName}' field 'platform_skill' is not a file: '${value}'`;
    }
  } catch {
    return `Compute backend '${backendName}' field 'platform_skill' does not exist: '${value}'`;
  }
  return null;
}

function validateBackend(name: string, rawBackend: unknown): string[] {
  const errors: string[] = [];
  if (!name.trim()) {
    errors.push('Compute backend name must be a non-empty string');
  }
  if (!isRecord(rawBackend)) {
    errors.push(`Compute backend '${name}' must be a JSON object`);
    return errors;
  }

  for (const key of Object.keys(rawBackend)) {
    if (!BACKEND_KEYS.has(key)) {
      errors.push(`Unknown key '${key}' in compute backend '${name}'`);
    }
  }

  const skillError = validatePlatformSkill(rawBackend.platform_skill, name);
  if (skillError) {
    errors.push(skillError);
  }

  const transport = rawBackend.transport;
  const validTransport = transport === 'ssh' || transport === 'platform';
  if (!validTransport) {
    errors.push(`Compute backend '${name}' field 'transport' must be 'ssh' or 'platform'`);
  } else if (transport === 'ssh') {
    if (!isNonEmptyString(rawBackend.connection)) {
      errors.push(`Compute backend '${name}' requires non-empty string 'connection' when transport is 'ssh'`);
    }
  } else if ('connection' in rawBackend && rawBackend.connection !== undefined) {
    errors.push(`Compute backend '${name}' must not define 'connection' when transport is 'platform'`);
  }

  const rw = rawBackend.remote_workspace;
  if (!isNonEmptyString(rw)) {
    errors.push(`Compute backend '${name}' field 'remote_workspace' must be a non-empty string`);
  } else if (transport === 'ssh') {
    if (!rw.startsWith('/') || rw.trim() !== rw) {
      errors.push(
        `Compute backend '${name}' field 'remote_workspace' must be an absolute POSIX path when transport is 'ssh', received '${rw}'`,
      );
    } else if (rw.endsWith('/')) {
      errors.push(
        `Compute backend '${name}' field 'remote_workspace' must not have a trailing slash when transport is 'ssh', received '${rw}'`,
      );
    }
  }

  if (typeof rawBackend.use_git !== 'boolean') {
    errors.push(`Compute backend '${name}' field 'use_git' must be a boolean`);
  }

  if ('environment_paths' in rawBackend && rawBackend.environment_paths !== undefined) {
    const envPaths = rawBackend.environment_paths;
    if (!isRecord(envPaths)) {
      errors.push(`Compute backend '${name}' field 'environment_paths' must be an object mapping labels to paths`);
    } else {
      for (const [label, target] of Object.entries(envPaths)) {
        if (!label.trim()) {
          errors.push(`Compute backend '${name}' field 'environment_paths' contains an empty label`);
        }
        if (!isNonEmptyString(target)) {
          errors.push(
            `Compute backend '${name}' field 'environment_paths.${label}' must be a non-empty string`,
          );
        }
      }
    }
  }

  return errors;
}

function isValidTaskToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    !/\s/.test(value) &&
    !value.startsWith('-')
  );
}

/**
 * Detect legacy raw `pixi` executable invocations in command position
 * without matching filename substrings such as `src/pixi_helper.py`.
 */
export function isLegacyRawPixiCommand(command: string): boolean {
  return LEGACY_PIXI_COMMAND_PATTERN.test(command);
}

function validateLocalChecks(rawChecks: unknown, options?: ValidateComputeOptions): string[] {
  if (!Array.isArray(rawChecks)) {
    return ["Field 'compute.local_checks' must be an array"];
  }
  const errors: string[] = [];
  for (let i = 0; i < rawChecks.length; i += 1) {
    const item = rawChecks[i];
    if (!isRecord(item)) {
      errors.push(`Field 'compute.local_checks[${i}]' must be a JSON object`);
      continue;
    }
    const hasCommand = 'command' in item;
    const hasManagedField = MANAGED_LOCAL_CHECK_INDICATORS.some((key) => key in item);
    if (hasCommand && hasManagedField) {
      errors.push(
        `Field 'compute.local_checks[${i}]' must not mix 'command' with 'runtime', 'task', or 'environment'`,
      );
      continue;
    }
    const allowedKeys = hasManagedField ? MANAGED_LOCAL_CHECK_KEYS : STANDALONE_LOCAL_CHECK_KEYS;
    for (const key of Object.keys(item)) {
      if (!allowedKeys.has(key)) {
        errors.push(`Unknown key '${key}' in 'compute.local_checks[${i}]'`);
      }
    }
    if (hasManagedField) {
      if (item.runtime !== 'pixi') {
        errors.push(`Field 'compute.local_checks[${i}].runtime' must be 'pixi'`);
      }
      if (!isValidTaskToken(item.task)) {
        errors.push(
          `Field 'compute.local_checks[${i}].task' must be a non-empty task name without whitespace or leading '-'`,
        );
      }
      if (
        item.environment !== undefined &&
        (typeof item.environment !== 'string' || !ENV_NAME_PATTERN.test(item.environment))
      ) {
        errors.push(
          `Field 'compute.local_checks[${i}].environment' must match /^[a-zA-Z0-9_-]+$/`,
        );
      }
    } else if (!isNonEmptyString(item.command)) {
      errors.push(`Field 'compute.local_checks[${i}].command' must be a non-empty string`);
    } else if (options?.rejectLegacyPixiCommands && isLegacyRawPixiCommand(item.command)) {
      errors.push(
        `Field 'compute.local_checks[${i}].command' invokes raw 'pixi' ('${item.command}'); declare { runtime: 'pixi', task, environment?, scope, loads_workflow } instead or use a non-Pixi standalone tool`,
      );
    }
    if (!isNonEmptyString(item.scope)) {
      errors.push(`Field 'compute.local_checks[${i}].scope' must be a non-empty string`);
    }
    if (typeof item.loads_workflow !== 'boolean') {
      errors.push(`Field 'compute.local_checks[${i}].loads_workflow' must be a boolean`);
    }
  }
  return errors;
}

/**
 * Validate raw `compute` configuration against the canonical compute schema.
 */
export function validateCompute(raw: unknown, options?: ValidateComputeOptions): string[] {
  if (!isRecord(raw)) {
    return ["Field 'compute' must be a JSON object"];
  }

  const errors: string[] = [];
  for (const key of Object.keys(raw)) {
    if (!COMPUTE_TOP_KEYS.has(key)) {
      errors.push(`Unknown key '${key}' in 'compute'`);
    }
  }

  const backendsRaw = raw.backends;
  const hasBackendsRecord = isRecord(backendsRaw);
  if (!hasBackendsRecord) {
    errors.push("Field 'compute.backends' must be a JSON object");
  } else {
    for (const [name, backend] of Object.entries(backendsRaw)) {
      errors.push(...validateBackend(name, backend));
    }
  }

  const routesRaw = raw.routes;
  if (!isRecord(routesRaw)) {
    errors.push("Field 'compute.routes' must be a JSON object with 'cpu' and 'gpu'");
  } else {
    for (const key of Object.keys(routesRaw)) {
      if (!ROUTE_KEY_SET.has(key)) {
        errors.push(`Unknown route '${key}' in 'compute.routes'`);
      }
    }
    for (const route of ROUTE_KEYS) {
      if (!(route in routesRaw)) {
        errors.push(`Missing route '${route}' in 'compute.routes' (must be a backend name or null)`);
        continue;
      }
      const target = routesRaw[route];
      if (target === null) {
        continue;
      }
      if (!isNonEmptyString(target)) {
        errors.push(`Field 'compute.routes.${route}' must be a non-empty backend name or null`);
        continue;
      }
      if (hasBackendsRecord && !Object.prototype.hasOwnProperty.call(backendsRaw, target)) {
        errors.push(`Compute route '${route}' references undefined backend '${target}'`);
      }
    }
  }

  errors.push(...validateLocalChecks(raw.local_checks, options));

  return errors;
}

/**
 * Resolve a compute route (`cpu` or `gpu`) to its configured backend definition.
 */
export function resolveRoute(compute: ComputeConfig, route: ComputeRouteName): ResolvedComputeBackend {
  const backendName = compute.routes[route];
  if (backendName === null) {
    throw new Error(`route ${route} is unconfigured; run /pc-config`);
  }
  if (!Object.prototype.hasOwnProperty.call(compute.backends, backendName)) {
    throw new Error(`route ${route} references undefined backend '${backendName}'; run /pc-config`);
  }
  return {
    name: backendName,
    ...compute.backends[backendName],
  };
}

/**
 * Check whether a command string exactly matches a configured authorized standalone local check.
 */
export function isLocalCheckAllowed(compute: ComputeConfig, command: string): boolean {
  return compute.local_checks.some((entry) => 'command' in entry && entry.command === command);
}

/**
 * Check whether a managed Pixi task matches a configured authorized local check.
 */
export function isLocalRuntimeTaskAllowed(
  compute: ComputeConfig,
  query: { runtime: 'pixi'; task: string; environment?: string },
): boolean {
  const targetEnv = query.environment ?? 'default';
  return compute.local_checks.some(
    (entry) =>
      'runtime' in entry &&
      entry.runtime === query.runtime &&
      entry.task === query.task &&
      (entry.environment ?? 'default') === targetEnv,
  );
}

/**
 * Return true when any remote compute route (cpu or gpu) is configured.
 */
export function hasRemoteComputeRoutes(compute: ComputeConfig): boolean {
  return compute.routes.cpu !== null || compute.routes.gpu !== null;
}
