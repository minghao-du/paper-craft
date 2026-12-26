import { collectDiffSummary, loadPrHygieneConfig } from '../../workspace/src/index.js';

const DEFAULT_MAX_BLOB_BYTES = 102400;
const FORBIDDEN_CRUFT_PATTERNS = [
  /(?:^|\/)__pycache__\//,
  /(?:^|\/)node_modules\//,
  /(?:^|\/)dist\//,
  /^output\//,
  /^results\//,
  /\.(?:pkl|npy|joblib|pt|html|gz|zip|tar)$/i,
];

export interface DiffHygieneOptions {
  workingDirectory: string;
  baseCommit: string;
  headCommit: string;
  maxBlobBytes?: number;
}

export interface HygieneResult {
  ok: boolean;
  defects: string[];
  changedPaths: string[];
  appliedBlobExceptions: Array<{ path: string; size: number; maxBytes: number }>;
}

/** Evaluate reviewed Git objects against the primary checkout's current policy. */
export function verifyDiffHygiene(options: DiffHygieneOptions): HygieneResult {
  const { workingDirectory, baseCommit, headCommit, maxBlobBytes } = options;
  if (maxBlobBytes !== undefined && (!Number.isSafeInteger(maxBlobBytes) || maxBlobBytes < 1)) {
    throw new Error('Expected a positive safe integer for --max-blob-bytes');
  }
  const limits = loadPrHygieneConfig(workingDirectory)?.max_blob_bytes_by_path ?? {};
  const { changedPaths, blobs } = collectDiffSummary(workingDirectory, baseCommit, headCommit);
  const defects: string[] = [];
  const appliedBlobExceptions: HygieneResult['appliedBlobExceptions'] = [];
  for (const { path, size } of blobs) {
    const projectLimit = Object.hasOwn(limits, path) ? limits[path] : DEFAULT_MAX_BLOB_BYTES;
    const maxBytes = Math.min(projectLimit, maxBlobBytes ?? projectLimit);
    const forbidden = FORBIDDEN_CRUFT_PATTERNS.some((pattern) => pattern.test(path));
    if (forbidden) defects.push(`Forbidden transient or binary cruft in diff: ${path}.`);
    if (size > maxBytes) {
      defects.push(`Oversized blob exceeds ${maxBytes} bytes: ${path} (${size} bytes).`);
    } else if (!forbidden && size > DEFAULT_MAX_BLOB_BYTES) {
      appliedBlobExceptions.push({ path, size, maxBytes });
    }
  }
  return { ok: defects.length === 0, defects, changedPaths, appliedBlobExceptions };
}
