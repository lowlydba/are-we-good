/**
 * are-we-good — job outcome evaluation
 *
 * Pure business logic with no side effects. The GitHub Actions runtime
 * (core.getInput / core.setOutput / core.summary) lives in main.ts so this
 * module stays trivially testable without mocks.
 */

import type { WorkflowJob } from "@octokit/webhooks-types";

/** ─── Types ─────────────────────────────────────────────────────────────── */

/** Upstream GitHub workflow-job conclusions (excluding null while in-progress). */
type JobResult = NonNullable<WorkflowJob["conclusion"]>;

const VALID_JOB_RESULTS = [
  "success",
  "failure",
  "cancelled",
  "skipped",
] as const satisfies ReadonlyArray<JobResult>;

/** One entry in the object returned by `toJSON(needs)`. */
interface JobStatus {
  readonly result: JobResult;
}

/**
 * The full `needs` context as serialised by `toJSON(needs)`.
 * Keys are job names; values are their statuses.
 */
type JobsContext = Readonly<Record<string, JobStatus>>;

/**
 * Explains why a job result was accepted or rejected.
 * Used to populate the step summary table and debug log.
 */
export type AcceptanceReason =
  | "success" // job completed successfully
  | "skipped-wildcard" // skipped; all skips allowed (no allowlist set)
  | "skipped-allowlisted" // skipped; this job is in allowed-to-skip
  | "cancelled-allowlisted" // cancelled; this job is in allowed-to-cancel
  | "failure-allowlisted" // failed; this job is in allowed-to-fail
  | "rejected"; // result was not acceptable under any rule

/** Per-job evaluation detail — used for the step summary and debug log. */
export interface JobDetail {
  readonly name: string;
  readonly result: JobResult;
  readonly acceptable: boolean;
  readonly reason: AcceptanceReason;
}

/** What this action reports back to the calling workflow. */
export interface Outcome {
  readonly result: "success" | "failure";
  readonly message: string;
  /** Per-job breakdown, in the same order as the input. */
  readonly details: ReadonlyArray<JobDetail>;
}

/** ─── Runner detection ──────────────────────────────────────────────────── */

/** The subset of `process.env` needed to detect the runner environment. */
export interface RunnerEnv {
  readonly RUNNER_ENVIRONMENT?: string;
  readonly RUNNER_OS?: string;
  readonly ImageOS?: string;
}

/**
 * Detects whether the workflow is running on a GitHub-hosted Ubuntu runner
 * (any variant — full VM or slim container). There's no direct
 * "ubuntu-latest" signal exposed to actions, so this infers it from
 * `RUNNER_ENVIRONMENT` being "github-hosted" plus the Linux `ImageOS` value
 * GitHub sets on its hosted Ubuntu images (e.g. "ubuntu24", "ubuntu22").
 * `ImageOS` alone can't distinguish `ubuntu-latest` from `ubuntu-slim` —
 * both report the same value — so callers must additionally rule out the
 * slim container runtime (see `isGithubHostedUbuntuRunner`'s caller in
 * main.ts, which checks for `/run/.containerenv`).
 */
export function isGithubHostedUbuntuRunner(env: RunnerEnv): boolean {
  return (
    env.RUNNER_ENVIRONMENT === "github-hosted" &&
    env.RUNNER_OS === "Linux" &&
    !!env.ImageOS?.startsWith("ubuntu")
  );
}

/**
 * Combines the hosted-Ubuntu check with a container-runtime signal to decide
 * whether to recommend switching to `ubuntu-slim`. `hasContainerEnvFile`
 * should reflect whether `/run/.containerenv` exists — that file is only
 * present inside `ubuntu-slim`'s containerized runtime, not on the
 * `ubuntu-latest` VM, so its presence means the runner is already slim and
 * no recommendation is needed.
 */
export function shouldRecommendUbuntuSlim(env: RunnerEnv, hasContainerEnvFile: boolean): boolean {
  return isGithubHostedUbuntuRunner(env) && !hasContainerEnvFile;
}

/** ─── Check run naming ──────────────────────────────────────────────────── */

/** The subset of `process.env` needed to derive a default check run name. */
export interface CheckNameEnv {
  readonly GITHUB_WORKFLOW?: string;
}

/**
 * Derives the name for the optional custom check run created via the Checks
 * API (see `create-check-run` in main.ts).
 *
 * Two (or more) workflows that each run this action from a job named the
 * same thing (e.g. `are-we-good`) produce colliding native job-level checks —
 * GitHub treats them as the same required status check, so either one
 * succeeding satisfies branch protection. Prefixing with the workflow name
 * (always available via `GITHUB_WORKFLOW`, no user input required) makes the
 * default name unique per workflow without any extra configuration.
 *
 * An explicit `overrideName` always wins, letting callers opt into their own
 * naming scheme (e.g. to keep a stable name across a workflow rename).
 */
export function deriveCheckName(overrideName: string, env: CheckNameEnv): string {
  const trimmed = overrideName.trim();
  if (trimmed) return trimmed;

  const workflow = env.GITHUB_WORKFLOW?.trim();
  return workflow ? `${workflow} / are-we-good` : "are-we-good";
}

/** ─── Check run target SHA ──────────────────────────────────────────────── */

/** The subset of `process.env` needed to derive the check run's target SHA. */
export interface HeadShaEnv {
  readonly GITHUB_SHA?: string;
  readonly GITHUB_EVENT_NAME?: string;
}

/**
 * Derives the `head_sha` to attach the custom check run to (see
 * `maybeCreateCheckRun` in main.ts).
 *
 * For `pull_request`-triggered workflows, `GITHUB_SHA` is the ephemeral
 * merge-preview commit created by GitHub for the run — not the PR's actual
 * head commit — so a check posted there never shows up on the PR and can
 * never satisfy branch protection. `pullRequestHeadSha` (read from the
 * `pull_request` webhook payload by the caller) is the real head commit and
 * takes precedence whenever the event is `pull_request` and it's available;
 * every other event falls back to `GITHUB_SHA`, which already points at the
 * commit being built.
 */
export function deriveHeadSha(env: HeadShaEnv, pullRequestHeadSha?: string): string | undefined {
  if (env.GITHUB_EVENT_NAME === "pull_request" && pullRequestHeadSha) {
    return pullRequestHeadSha;
  }
  return env.GITHUB_SHA;
}

/** ─── Final banner ──────────────────────────────────────────────────────── */

/** 5-row pixel font, covering only the letters in "GOOD" and "NOT GOOD". */
const FONT: Readonly<Record<string, ReadonlyArray<string>>> = {
  G: [".###", "#...", "#.##", "#..#", ".###"],
  O: [".##.", "#..#", "#..#", "#..#", ".##."],
  D: ["###.", "#..#", "#..#", "#..#", "###."],
  N: ["#..#", "##.#", "#.##", "#..#", "#..#"],
  T: ["#####", "..#..", "..#..", "..#..", "..#.."],
  " ": [".", ".", ".", ".", "."],
};

/** xterm-256 colours: one per font row, lit from the top, plus the shadow. */
const BANNER_COLORS = {
  success: { rows: [120, 83, 46, 40, 34], shadow: 22 },
  failure: { rows: [217, 210, 203, 196, 160], shadow: 52 },
} as const;

/**
 * Renders the pass/fail banner using the `solid` target of the pixel sprite
 * format (https://lowlysre.github.io/gh-pixel-editor/): each filled cell is
 * `▀` with foreground = background, so the log viewer paints it as a gapless
 * block. Each pixel is two cells wide to keep it roughly square.
 *
 * The shadow sits only below the letters; anywhere else it closes up their
 * centres.
 */
export function renderBanner(result: Outcome["result"]): string {
  const text = result === "success" ? "GOOD" : "NOT GOOD";
  const { rows, shadow } = BANNER_COLORS[result];

  const paint = (y: number, color: number) =>
    [...text]
      .map((ch) => FONT[ch][y])
      .join(".")
      .replace(/#+|\./g, (run) =>
        run === "."
          ? "  "
          : `\x1b[38;5;${color}m\x1b[48;5;${color}m${"▀▀".repeat(run.length)}\x1b[0m`,
      );

  const letters = rows.map((color, y) => paint(y, color));
  // Offset the shadow one cell right, and pad the letters to match its width.
  return [...letters.map((line) => `${line} `), ` ${paint(rows.length - 1, shadow)}`].join("\n");
}

/** ─── Public API ─────────────────────────────────────────────────────────── */

/**
 * Evaluates all jobs and returns a single pass/fail outcome with per-job details.
 *
 * @param jobsJson           Raw JSON string from `toJSON(needs)`.
 * @param allowedToSkipRaw   Comma-separated job names whose `skipped` status is
 *                           acceptable. Empty string → all jobs may be skipped.
 * @param allowedToCancelRaw Comma-separated job names whose `cancelled` status
 *                           is acceptable. Empty string → none allowed.
 * @param allowedToFailRaw   Comma-separated job names whose `failure` status is
 *                           acceptable. Empty string → none allowed.
 * @throws {Error} when `jobsJson` cannot be parsed as a JSON object.
 */
export function evaluateJobs(
  jobsJson: string,
  allowedToSkipRaw: string,
  allowedToCancelRaw: string,
  allowedToFailRaw: string,
): Outcome {
  const jobs = parseJobsContext(jobsJson);

  const allowedToSkip = parseAllowlist(allowedToSkipRaw);
  const allowedToCancel = parseAllowlist(allowedToCancelRaw);
  const allowedToFail = parseAllowlist(allowedToFailRaw);

  const details = Object.entries(jobs).map(([name, { result }]) =>
    evaluateJob(name, result, allowedToSkip, allowedToCancel, allowedToFail),
  );

  const violations = details.filter((d) => !d.acceptable);

  if (violations.length > 0) {
    const list = violations.map((d) => `'${d.name}' was ${d.result}`).join(", ");
    return {
      result: "failure",
      message: `are-we-good: ❌ Unacceptable job result(s): ${list}`,
      details,
    };
  }

  return { result: "success", message: "are-we-good: ✅ All jobs passed.", details };
}

/** ─── Helpers ───────────────────────────────────────────────────────────── */

/**
 * Parses and validates the raw `jobs` JSON input.
 * @throws {Error} when the value is not valid JSON or not a plain object.
 */
function parseJobsContext(raw: string): JobsContext {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`'jobs' input is not valid JSON: ${cause}`);
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("'jobs' input must be a JSON object mapping job names to their statuses.");
  }

  const jobs = parsed as Record<string, unknown>;
  const normalized: Record<string, JobStatus> = {};

  for (const [name, value] of Object.entries(jobs)) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error(`'jobs.${name}' must be an object with a string 'result' field.`);
    }

    const result = (value as { result?: unknown }).result;
    if (typeof result !== "string" || !isJobResult(result)) {
      throw new Error(`'jobs.${name}.result' must be one of: ${VALID_JOB_RESULTS.join(", ")}.`);
    }

    normalized[name] = { result };
  }

  return normalized;
}

function isJobResult(value: string): value is JobResult {
  return VALID_JOB_RESULTS.includes(value as JobResult);
}

/**
 * Splits a comma-separated allowlist string into a trimmed, non-empty array.
 * Returns an empty array for a blank or all-whitespace input.
 */
export function parseAllowlist(raw: string): ReadonlyArray<string> {
  if (!raw.trim()) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Evaluates a single job against the allowlist rules and returns a detailed result.
 *
 * | result    | acceptable when                                              |
 * |-----------|--------------------------------------------------------------|
 * | success   | always                                                       |
 * | skipped   | allowedToSkip is empty (wildcard) OR includes this job       |
 * | cancelled | allowedToCancel includes this job                            |
 * | failure   | allowedToFail includes this job                              |
 */
function evaluateJob(
  name: string,
  result: JobResult,
  allowedToSkip: ReadonlyArray<string>,
  allowedToCancel: ReadonlyArray<string>,
  allowedToFail: ReadonlyArray<string>,
): JobDetail {
  switch (result) {
    case "success":
      return { name, result, acceptable: true, reason: "success" };

    case "skipped":
      if (allowedToSkip.length === 0)
        return { name, result, acceptable: true, reason: "skipped-wildcard" };
      if (allowedToSkip.includes(name))
        return { name, result, acceptable: true, reason: "skipped-allowlisted" };
      /* falls through */ return { name, result, acceptable: false, reason: "rejected" };

    case "cancelled":
      return allowedToCancel.includes(name)
        ? { name, result, acceptable: true, reason: "cancelled-allowlisted" }
        : { name, result, acceptable: false, reason: "rejected" };

    case "failure":
      return allowedToFail.includes(name)
        ? { name, result, acceptable: true, reason: "failure-allowlisted" }
        : { name, result, acceptable: false, reason: "rejected" };
  }
}
