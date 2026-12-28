/** Internal skill helper; not a separate execution provider. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadEnvelope, selectViewField } from "./run-operations/index.js";
import { isObject, validateTaskInputEnvelope } from "./protocol/index.js";

export function runCli(
  argv: string[] = process.argv.slice(2),
): number {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { json: { type: "boolean" }, field: { type: "string" } },
    });
    const [command, filename] = positionals;
    if (
      !["validate", "show"].includes(command) ||
      !filename ||
      positionals.length !== 2
    ) {
      throw new Error(
        "Usage: envelope-cli.ts <validate|show> <envelope_path> [--json] [--field <path>]",
      );
    }
    const absolute = path.resolve(filename);
    const data = loadEnvelope(absolute, false);
    if (command === "validate") {
      const errors = validateTaskInputEnvelope(data);
      if (values.json) console.log(JSON.stringify(errors, null, 2));
      else if (errors.length)
        console.error(
          `Validation failed for ${absolute}:\n  - ${errors.join("\n  - ")}`,
        );
      else console.log(`Valid envelope: ${absolute}`);
      if (errors.length) return 1;
      return 0;
    }
    if (values.field !== undefined) {
      const value = selectViewField(data, values.field, "envelope");
      console.log(
        (typeof value === "object" && value !== null) || values.json
          ? JSON.stringify(value, null, 2)
          : String(value),
      );
      return 0;
    }
    if (values.json) {
      console.log(JSON.stringify(data, null, 2));
      return 0;
    }
    if (!isObject(data)) throw new Error("Envelope must be a JSON object");
    const section = (name: string) => (isObject(data[name]) ? data[name] : {});
    const t = section("task"),
      e = section("environment"),
      p = section("provider"),
      b = section("budgets");
    const inputs = section("inputs"),
      contract = section("contract");
    const criteria = inputs.acceptance_criteria;
    const asText = (v: unknown, fallback = ""): string =>
      typeof v === "string"
        ? v
        : typeof v === "number" || typeof v === "boolean"
          ? String(v)
          : fallback;
    console.log(
      `Envelope: ${absolute} (v${asText(data.schema_version, "1.0")})\nTask: ${asText(t.logical_stage, "unknown")} (step ${asText(t.step_index, "?")}, attempt ${asText(t.attempt, "?")}) | Root: #${asText(t.root_issue_id, "?")}, Current: #${asText(t.current_issue_id, "?")}\nProvider: ${asText(p.type, "unknown")} -> ${asText(p.target, "unknown")}\nEnvironment: ${asText(e.working_directory, "unknown")} (repo: ${asText(e.repository)}, base: ${asText(e.base_branch)}, branch: ${asText(e.branch)})\nInputs: Objective="${asText(inputs.objective)}", Criteria=${Array.isArray(criteria) ? criteria.length : 0}\nContract: Receipt=${asText(contract.receipt_path)}\nBudgets: Delivery=${asText(b.delivery_attempts_used, "0")}/${asText(b.delivery_attempts_max, "3")}, Replans=${asText(b.replans_used, "0")}/${asText(b.replans_max, "2")}`,
    );
    return 0;
  } catch (error) {
    console.error(
      `Error: ${error instanceof Error ? error.message : String(error)}`,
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
      console.error(String(err));
      process.exitCode = 1;
    });
}
/* v8 ignore stop */
