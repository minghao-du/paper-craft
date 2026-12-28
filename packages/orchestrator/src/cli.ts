/** Skill-internal command entry point; workflow policy selects deterministic transitions. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  buildRunInspection,
  initWorkflow,
  dispatchTask,
  completeDispatch,
  resolveDecision,
  inspectState,
  type InitOptions,
  type DispatchOptions,
  type ResolveOptions,
} from "./run-operations/index.js";

type CliOptions = Record<string, string | boolean | string[] | number | undefined>;

function optStr(o: CliOptions, key: string): string | undefined {
  const value = o[key];
  return typeof value === "string" ? value : undefined;
}

function optStrArray(o: CliOptions, key: string): string[] | undefined {
  const value = o[key];
  return Array.isArray(value) ? value : undefined;
}

export function loadDispatchRequest(filename: string): unknown {
  if (!path.isAbsolute(filename)) {
    throw new Error(`Request path must be absolute, received '${filename}'`);
  }
  const content = fs.readFileSync(filename, "utf8");
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`Invalid dispatch request JSON: ${String(error)}`, {
      cause: error,
    });
  }
}

/**
 * Reads a compact report payload from an inline JSON object string or file path.
 * Decoding and schema validation stay in Lifecycle/Protocol so protocol errors
 * correlate with the target dispatch on the same path as programmatic callers.
 */
export function readReportText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    return trimmed;
  }
  const filePath = path.resolve(trimmed);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Report file not found: ${filePath}`);
  }
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(
      `Failed to read report file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

type ArgOption =
  | { type: "boolean" }
  | { type: "string"; valueLabel: string; required?: true; multiple?: true };

const CLI_INVOCATION = "node --import tsx packages/orchestrator/src/cli.ts";
const HELP_OPTION = { type: "boolean", short: "h" } as const;
const VALID_DECISIONS = ["wait_user", "continue", "halt", "finish"];

const INIT_OPTIONS: Record<string, ArgOption> = {
  "receipt-root": { type: "string", valueLabel: "directory" },
  "root-issue": { type: "string", valueLabel: "issue-id", required: true },
  "repo-dir": { type: "string", valueLabel: "directory" },
  workflow: { type: "string", valueLabel: "default|workflow-json-path" },
  force: { type: "boolean" },
  "require-config": { type: "boolean" },
  "delivery-attempts-max": { type: "string", valueLabel: "integer" },
  "replans-max": { type: "string", valueLabel: "integer" },
  "delivery-target": { type: "string", valueLabel: "owner/repo" },
  "base-remote": { type: "string", valueLabel: "remote" },
  "push-remote": { type: "string", valueLabel: "remote" },
  "base-branch": { type: "string", valueLabel: "branch" },
  "worktree-container": { type: "string", valueLabel: "directory" },
  json: { type: "boolean" },
};

const DISPATCH_OPTIONS: Record<string, ArgOption> = {
  compact: { type: "boolean" },
  "receipt-root": {
    type: "string",
    valueLabel: "absolute-directory",
    required: true,
  },
  request: { type: "string", valueLabel: "absolute-json-path", required: true },
  json: { type: "boolean" },
};

const COMPLETE_OPTIONS: Record<string, ArgOption> = {
  compact: { type: "boolean" },
  "receipt-root": { type: "string", valueLabel: "directory", required: true },
  "dispatch-id": { type: "string", valueLabel: "id" },
  report: { type: "string", valueLabel: "inline-json|file-path", required: true },
  decision: { type: "string", valueLabel: VALID_DECISIONS.join("|") },
  reason: { type: "string", valueLabel: "text" },
  "next-stage": { type: "string", valueLabel: "stage" },
  "plan-dispatch-id": { type: "string", valueLabel: "id" },
  "no-change-dispatch-id": { type: "string", valueLabel: "id" },
  "landing-dispatch-id": { type: "string", valueLabel: "id" },
  "skip-stage": { type: "string", valueLabel: "stage", multiple: true },
  option: { type: "string", valueLabel: "text", multiple: true },
  json: { type: "boolean" },
};

const RESOLVE_OPTIONS: Record<string, ArgOption> = {
  "receipt-root": { type: "string", valueLabel: "directory", required: true },
  decision: {
    type: "string",
    valueLabel: VALID_DECISIONS.join("|"),
    required: true,
  },
  reason: { type: "string", valueLabel: "text", required: true },
  "next-stage": { type: "string", valueLabel: "stage" },
  "plan-dispatch-id": { type: "string", valueLabel: "id" },
  "no-change-dispatch-id": { type: "string", valueLabel: "id" },
  "landing-dispatch-id": { type: "string", valueLabel: "id" },
  "skip-stage": { type: "string", valueLabel: "stage", multiple: true },
  "suspend-owned-path": { type: "string", valueLabel: "path", multiple: true },
  option: { type: "string", valueLabel: "text", multiple: true },
  json: { type: "boolean" },
};

const INSPECT_OPTIONS: Record<string, ArgOption> = {
  "receipt-root": { type: "string", valueLabel: "directory", required: true },
  field: { type: "string", valueLabel: "field-path" },
  json: { type: "boolean" },
};

const COMMAND_OPTIONS: Record<string, Record<string, ArgOption>> = {
  init: INIT_OPTIONS,
  dispatch: DISPATCH_OPTIONS,
  complete: COMPLETE_OPTIONS,
  resolve: RESOLVE_OPTIONS,
  inspect: INSPECT_OPTIONS,
};

const COMMAND_NAMES = Object.keys(COMMAND_OPTIONS).join(" | ");

function formatUsage(command?: string): string {
  if (command === undefined) {
    return [
      `Usage: ${CLI_INVOCATION} <command> [options]`,
      `Commands: ${COMMAND_NAMES}`,
      "Run from the repository root. Use <command> --help for command options.",
    ].join("\n");
  }

  const required: string[] = [];
  const optional = ["  -h, --help"];
  for (const [name, option] of Object.entries(COMMAND_OPTIONS[command])) {
    const flag = `--${name}`;
    if (option.type === "boolean") {
      optional.push(`  ${flag}`);
    } else {
      const labeledFlag = `${flag} <${option.valueLabel}>`;
      if (option.required) {
        required.push(labeledFlag);
      } else {
        optional.push(
          `  ${labeledFlag}${option.multiple ? " (repeatable)" : ""}`,
        );
      }
    }
  }

  return [
    `Usage: ${CLI_INVOCATION} ${command} ${required.join(" ")} [options]`,
    "",
    "Options:",
    ...optional,
  ].join("\n");
}

export function runCli(
  argv: string[] = process.argv.slice(2),
): number {
  try {
    const [command, ...args] = argv;
    if (args.length === 0 && (command === "-h" || command === "--help")) {
      process.stdout.write(`${formatUsage()}\n`);
      return 0;
    }
    if (!command || !Object.hasOwn(COMMAND_OPTIONS, command)) {
      throw new Error(`Expected command: ${COMMAND_NAMES}`);
    }

    const { values } = parseArgs({
      args,
      options: { ...COMMAND_OPTIONS[command], help: HELP_OPTION },
      strict: true,
      allowPositionals: false,
    });
    if (values.help) {
      process.stdout.write(`${formatUsage(command)}\n`);
      return 0;
    }

    const o: CliOptions = {};
    for (const [key, value] of Object.entries(values)) {
      o[key.replaceAll("-", "_")] = value;
    }
    if (command === "resolve" || command === "complete") {
      o.options = o.option;
    }
    for (const key of ["delivery_attempts_max", "replans_max"]) {
      const raw = o[key];
      if (raw !== undefined) {
        if (typeof raw !== "string" || !/^-?\d+$/.test(raw)) {
          throw new Error(`--${key.replaceAll("_", "-")} must be an integer`);
        }
        o[key] = Number(raw);
      }
    }

    const receiptRoot = optStr(o, "receipt_root");
    if (command !== "init" && !receiptRoot) {
      throw new Error("--receipt-root is required");
    }

    let result: unknown;
    if (command === "init") {
      const rootIssue = optStr(o, "root_issue");
      if (!rootIssue) throw new Error("--root-issue is required");
      const repoDir = optStr(o, "repo_dir");
      const workflow = optStr(o, "workflow");
      const deliveryTarget = optStr(o, "delivery_target");
      const baseRemote = optStr(o, "base_remote");
      const pushRemote = optStr(o, "push_remote");
      const baseBranch = optStr(o, "base_branch");
      const worktreeContainer = optStr(o, "worktree_container");
      const initOpts: InitOptions = {
        root_issue: rootIssue,
        ...(receiptRoot ? { receipt_root: receiptRoot } : {}),
        ...(repoDir ? { repo_dir: repoDir } : {}),
        ...(workflow ? { workflow } : {}),
        ...(o.force !== undefined ? { force: Boolean(o.force) } : {}),
        ...(o.require_config !== undefined
          ? { require_config: Boolean(o.require_config) }
          : {}),
        ...(typeof o.delivery_attempts_max === "number"
          ? { delivery_attempts_max: o.delivery_attempts_max }
          : {}),
        ...(typeof o.replans_max === "number"
          ? { replans_max: o.replans_max }
          : {}),
        ...(deliveryTarget ? { delivery_target: deliveryTarget } : {}),
        ...(baseRemote ? { base_remote: baseRemote } : {}),
        ...(pushRemote ? { push_remote: pushRemote } : {}),
        ...(baseBranch ? { base_branch: baseBranch } : {}),
        ...(worktreeContainer ? { worktree_container: worktreeContainer } : {}),
      };
      result = buildRunInspection(initWorkflow(initOpts));
    } else if (command === "dispatch") {
      if (!receiptRoot || !path.isAbsolute(receiptRoot)) {
        throw new Error(
          `Receipt root must be absolute, received '${receiptRoot ?? ""}'`,
        );
      }
      const requestPath = optStr(o, "request");
      if (!requestPath) throw new Error("--request is required");
      const decodedRequest = loadDispatchRequest(requestPath);
      if (
        !decodedRequest ||
        typeof decodedRequest !== "object" ||
        Array.isArray(decodedRequest)
      ) {
        throw new Error("Dispatch request must be a JSON object");
      }
      const requestRecord = decodedRequest as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(requestRecord, "receipt_root")) {
        throw new Error(
          "Dispatch request cannot specify 'receipt_root'; use CLI --receipt-root.",
        );
      }
      result = dispatchTask({
        ...requestRecord,
        receipt_root: receiptRoot,
      } as DispatchOptions, { compact: o.compact === true });
    } else if (command === "complete") {
      const reportArg = optStr(o, "report");
      if (!reportArg) throw new Error("--report is required");
      const reportText = readReportText(reportArg);
      const decision = optStr(o, "decision");
      const reason = optStr(o, "reason");
      const nextStage = optStr(o, "next_stage");
      const planDispatchId = optStr(o, "plan_dispatch_id");
      const noChangeDispatchId = optStr(o, "no_change_dispatch_id");
      const landingDispatchId = optStr(o, "landing_dispatch_id");
      const skipStage = optStrArray(o, "skip_stage");
      const optionList = optStrArray(o, "options");
      const hasInlineResolveFlags =
        decision !== undefined ||
        reason !== undefined ||
        nextStage !== undefined ||
        planDispatchId !== undefined ||
        noChangeDispatchId !== undefined ||
        landingDispatchId !== undefined ||
        skipStage !== undefined ||
        optionList !== undefined;

      let inlineResolve: Omit<ResolveOptions, "receipt_root"> | undefined;
      if (hasInlineResolveFlags) {
        if (!decision || !reason) {
          throw new Error(
            "--decision and --reason are required when inline resolve flags are supplied",
          );
        }
        if (!VALID_DECISIONS.includes(decision)) {
          throw new Error(
            `Invalid decision '${decision}'. Must strictly be one of 'wait_user' | 'continue' | 'halt' | 'finish'.`,
          );
        }
        inlineResolve = {
          decision: decision as "wait_user" | "continue" | "halt" | "finish",
          reason,
          options: optionList,
          next_stage: nextStage ?? null,
          plan_dispatch_id: planDispatchId,
          no_change_dispatch_id: noChangeDispatchId,
          landing_dispatch_id: landingDispatchId,
          ...(skipStage ? { skip_stages: skipStage } : {}),
        };
      }

      result = completeDispatch({
        receipt_root: receiptRoot!,
        dispatch_id: optStr(o, "dispatch_id"),
        report: reportText,
        ...(inlineResolve ? { inline_resolve: inlineResolve } : {}),
      }, { compact: o.compact === true });
    } else if (command === "resolve") {
      const decision = optStr(o, "decision");
      const reason = optStr(o, "reason");
      if (!decision || !reason) {
        throw new Error("--decision and --reason are required");
      }
      if (!VALID_DECISIONS.includes(decision)) {
        throw new Error(
          `Invalid decision '${decision}'. Must strictly be one of 'wait_user' | 'continue' | 'halt' | 'finish'.`,
        );
      }
      const skipStage = optStrArray(o, "skip_stage");
      const suspendOwnedPaths = optStrArray(o, "suspend_owned_path");
      result = resolveDecision({
        receipt_root: receiptRoot!,
        decision: decision as "wait_user" | "continue" | "halt" | "finish",
        reason,
        options: optStrArray(o, "options"),
        next_stage: optStr(o, "next_stage") ?? null,
        plan_dispatch_id: optStr(o, "plan_dispatch_id"),
        no_change_dispatch_id: optStr(o, "no_change_dispatch_id"),
        landing_dispatch_id: optStr(o, "landing_dispatch_id"),
        ...(skipStage ? { skip_stages: skipStage } : {}),
        ...(suspendOwnedPaths ? { suspend_owned_paths: suspendOwnedPaths } : {}),
      });
    } else if (command === "inspect") {
      result = inspectState({
        receipt_root: receiptRoot!,
        field: optStr(o, "field"),
      });
    }

    console.log(
      (typeof result === "object" && result !== null) || o.json
        ? JSON.stringify(result, null, 2)
        : String(result),
    );
    return 0;
  } catch (error) {
    process.stderr.write(
      `Error: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

/* v8 ignore start -- direct CLI process bootstrap is covered by tests/e2e/built-cli-smoke.test.ts */
export async function main(
  argv: string[] = process.argv.slice(2),
): Promise<number> {
  return runCli(argv);
}

function isMainEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(path.resolve(process.argv[1])) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(String(err) + "\n");
      process.exitCode = 1;
    });
}
/* v8 ignore stop */
