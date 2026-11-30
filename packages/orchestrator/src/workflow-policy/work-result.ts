import path from "node:path";
import { isNonEmptyString, isObject, type CompactReport } from "../protocol/index.js";
import { isValidCommitSha } from "../../../workspace/src/git.js";
import type { WorkflowStage } from "./types.js";


const inFlightOutcomes = new Set(["submitted", "pending", "running", "in_flight"]);

/** New job handoffs include the durable root and how the current job produced or reused its outputs. */
function hasDurableDelivery(job: Record<string, unknown>, checked: string[]): boolean {
  const delivery = job.artifact_delivery;
  if (!isObject(delivery) || delivery.outcome !== "delivered" ||
      !isNonEmptyString(delivery.provenance) ||
      !Number.isSafeInteger(delivery.verified_files) || Number(delivery.verified_files) < 1) return false;
  const root = delivery.project_root;
  if (!isNonEmptyString(root) || !path.posix.isAbsolute(root) || root === "/" ||
      path.posix.normalize(root) !== root) return false;
  return checked.every(file => path.posix.isAbsolute(file) && file.startsWith(root + "/") &&
    path.posix.normalize(file) === file);
}

function hasVerifiedJob(job: unknown, recorded: boolean): boolean {
  if (!isObject(job) || job.status !== "completed" || !isNonEmptyString(job.job_id)) return false;
  return (job.exit_code === 0 || job.exit_code === "0" || job.exit_code === "0:0")
    && Array.isArray(job.checked_artifacts)
    && job.checked_artifacts.length > 0
    && job.checked_artifacts.every(isNonEmptyString)
    && ((recorded && job.artifact_delivery === undefined) || hasDurableDelivery(job, job.checked_artifacts));
}

/** Evidence required to settle a successful implementation delivery. Other conclusions route normally. */
export function missingWorkEvidence(stage: WorkflowStage, report: Pick<CompactReport, "result" | "execution_status">,
  { recorded = false } = {}): string[] {
  const result = report.result;
  if (stage.logical_task !== "issue_work" || report.execution_status !== "succeeded"
      || result.outcome === "rework_needed" || result.outcome === "out_of_scope") return [];

  const missing: string[] = [];
  if (typeof result.outcome === "string" && inFlightOutcomes.has(result.outcome)) missing.push("terminal_outcome");
  if (!isNonEmptyString(result.commit) || !isValidCommitSha(result.commit)) missing.push("commit");
  const gates = result.quality_gates;
  if (gates !== "passed" && !(isObject(gates) && gates.status === "passed")) missing.push("quality_gates");
  if (result.self_review !== "completed") missing.push("self_review");
  const compute = result.external_compute;
  if (compute !== "none") {
    const jobs = Array.isArray(compute) ? compute : [compute];
    if (!jobs.length || !jobs.every(job => hasVerifiedJob(job, recorded))) missing.push("external_compute");
  }
  return missing;
}
