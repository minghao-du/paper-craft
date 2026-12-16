import { isObject } from "../protocol/index.js";

type InvalidPlan = { kind: "invalid"; field: string; diagnostic: string };
type PlanningResult =
  | { kind: "direct" }
  | { kind: "decomposed"; taskIds: string[] }
  | { kind: "out_of_scope" }
  | InvalidPlan;

function invalid(field: string, diagnostic: string): InvalidPlan {
  return { kind: "invalid", field, diagnostic };
}

function issueNumber(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return String(raw);
  if (typeof raw === "string") {
    const value = raw.trim();
    if (/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) return value;
  }
  return undefined;
}

function dependencies(task: Record<string, unknown>, id: string): Set<string> | InvalidPlan {
  let deps: Set<string> | undefined;
  for (const name of ["blockedBy", "blocked_by"]) {
    const raw = task[name];
    if (raw === undefined) continue;
    if (!Array.isArray(raw)) {
      return invalid("plan.tasks", `Task '${id}' ${name} must be an array.`);
    }
    const current = new Set<string>();
    for (const [index, value] of raw.entries()) {
      const dep = issueNumber(value);
      if (!dep) {
        return invalid("plan.tasks", `Task '${id}' dependency at index ${index} must be a positive integer within the safe range.`);
      }
      current.add(dep);
    }
    if (deps && (deps.size !== current.size || [...deps].some((dep) => !current.has(dep)))) {
      return invalid("plan.tasks", `Task '${id}' has conflicting blockedBy and blocked_by dependencies.`);
    }
    deps = current;
  }
  return deps ?? new Set();
}

/** Interpret a compact planning result independently of dispatch history and acceptance. */
export function parsePlanningResult(result: Record<string, unknown>, rootIssueId: string): PlanningResult {
  const { outcome, plan } = result;
  if (outcome === "out_of_scope") return { kind: outcome };
  if (outcome === "direct") {
    const nested = isObject(plan) ? plan.tasks : plan;
    for (const [field, tasks] of [["plan", nested], ["tasks", result.tasks]] as const) {
      if (Array.isArray(tasks) && tasks.length > 0) {
        return invalid(field, "Direct planning outcome cannot contain tasks.");
      }
    }
    return { kind: outcome };
  }
  if (outcome !== "decomposed") {
    return invalid("outcome", `Planning outcome must be 'direct' or 'decomposed', got '${JSON.stringify(outcome)}'.`);
  }
  if (!isObject(plan)) {
    return invalid(
      "plan",
      "Decomposed planning result must contain a 'plan' object. " +
        "Include result.plan.tasks in the compact report even when the receipt contains the full plan.",
    );
  }
  if (!Array.isArray(plan.tasks) || plan.tasks.length < 2) {
    return invalid("plan.tasks", "Decomposed plan must contain an array of at least 2 tasks.");
  }

  const tasks = new Map<string, Set<string>>();
  for (const [index, task] of plan.tasks.entries()) {
    if (!isObject(task)) return invalid("plan.tasks", `Task at index ${index} must be an object.`);
    // GitHub's database id can differ from its issue number. Use id only as a fallback.
    const raw = task.number !== undefined
      ? task.number
      : task.issue_id !== undefined
        ? task.issue_id
        : task.id;
    if (raw == null) return invalid("plan.tasks", `Task at index ${index} is missing issue ID/number.`);
    const id = issueNumber(raw);
    if (!id) {
      return invalid("plan.tasks", `Task at index ${index} issue ID must be a positive integer within the safe range.`);
    }
    if (task.number !== undefined && task.issue_id !== undefined && issueNumber(task.issue_id) !== id) {
      return invalid("plan.tasks", `Task at index ${index} has conflicting number and issue_id.`);
    }
    if (id === rootIssueId.trim()) return invalid("plan.tasks", `Task '${id}' cannot be the root issue ID.`);
    if (tasks.has(id)) return invalid("plan.tasks", `Duplicate issue ID '${id}' in plan.`);
    const deps = dependencies(task, id);
    if (!(deps instanceof Set)) return deps;
    tasks.set(id, deps);
  }

  const resolved = new Set<string>();
  for (const [id, deps] of tasks) {
    for (const dep of deps) {
      if (dep === id) return invalid("plan.tasks", `Task '${id}' cannot depend on itself.`);
      if (!tasks.has(dep)) {
        return invalid("plan.tasks", `Plan dependency violation: task '${id}' depends on unknown issue '${dep}' not declared in plan.`);
      }
      if (!resolved.has(dep)) {
        return invalid("plan.tasks", `Plan dependency violation: task '${id}' depends on '${dep}', which does not precede it in the plan order.`);
      }
    }
    resolved.add(id);
  }
  return { kind: outcome, taskIds: [...resolved] };
}
