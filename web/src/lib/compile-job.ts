/**
 * @file src/lib/compile-job.ts
 * @description The cross-repository compile-job contract as the UI sees it, plus tolerant readers.
 *
 * ## The real host contract (engine `feat/compile-job` @ 04d17a4d, base db2e29ca)
 *
 * The provider (`llm-wiki-compiler`) now serves the compile-job family (feature document
 * `odd/tasks/compile-job-consumer.md`, `L2` and `L11`). Detail and list items carry `id`, while
 * the `202` accept body carries `jobId`; the reader accepts both (`id` wins, `jobId` stays the
 * tolerated legacy alias) and outputs the stable `CompileJob.jobId` field. The seam stays TOLERANT:
 * a key is written ONLY when the payload carried a readable value, closed vocabularies drop tokens
 * this build does not name, numbers are never read out of strings, and no section is turned into a
 * fabricated `0` or `[]`. Nothing here throws on a shape it did not expect.
 *
 * ## No transport lives here
 *
 * Like `relationships.ts` and `contradictions.ts`, this module declares the wire vocabulary and
 * reads payloads; it never fetches. Every request goes through `ApiClient` in `api.ts`.
 *
 * ## Missing is absent, never invented
 *
 * Every field below `jobId` is OPTIONAL on the read results. Counts (`counts`) are a map of
 * readable non-negative integers kept VERBATIM under the producer's own key names (pages/claims,
 * findings created/updated, pairs skipped by the ceiling, errors, and any later counter): this
 * module does not guess the producer's counter vocabulary and does not invent `0` for a counter
 * the payload never sent.
 *
 * ## Closed vocabularies and opaque strings
 *
 * `CompileStepName`, `CompileJobStatus`, `CompileStepStatus`, `kind`, the `name` of a
 * `DimensionOutcome` and the finding `severity` are CLOSED allow-lists: an unknown token is
 * DROPPED, never kept as an unbounded string. A finding TIER is read through the ONE shared
 * `readThreatTier`: a threat in `THREAT_ORDER` is kept in `threat`, a string outside it is kept
 * VERBATIM in `unknownThreat`, absent/null/blank stays untiered (both keys omitted), and a
 * non-string `threat` makes the page unreadable. Job statuses (`queued|running|done|partial|failed|busy`)
 * and step statuses (`ok|warning|skipped|failed|busy|running|queued`) are SEPARATE vocabularies:
 * a job never reads a step-only token (`ok`, `warning`, `skipped`, `unknown`) as its own status.
 * Free text (`summary`, `statusReason`, reasons) is kept verbatim when non-blank and dropped when
 * blank. A job id is NOT validated by prefix (no `cmp_` requirement here), only non-blank.
 *
 * `readCompileJobAccepted` answers `undefined` when the payload carries no readable non-blank
 * `jobId`. That is load-bearing: the `use-ingest` fallback treats "no accepted jobId" as the signal
 * that the compile-job route does not exist, so inventing one would break the 404/501 seam.
 */

import { DIMENSIONS, readThreatTier, THREAT_ORDER } from "./ingest.ts";
import type {
  DimensionFindingsPage,
  DimensionLintSkipReason,
  DimensionLintState,
  DimensionName,
  DimensionOutcome,
  DimensionSkipReason,
  FindingSeverity,
  JobLintFinding,
  Threat,
} from "./ingest.ts";

/** The five compile steps, in the producer's execution order. */
export const COMPILE_STEP_NAMES = ["wiki", "kg", "lintKg", "lintCorpus", "prose"] as const;

/** One of the five compile steps, as the contract names it. */
export type CompileStepName = (typeof COMPILE_STEP_NAMES)[number];

/** The status vocabulary a compile JOB publishes (`CompileJobView.status`). */
export const COMPILE_JOB_STATUSES = [
  "queued",
  "running",
  "done",
  "partial",
  "failed",
  "busy",
] as const;

/** A compile job's status token. Unknown tokens (and step-only tokens) are dropped by the reader. */
export type CompileJobStatus = (typeof COMPILE_JOB_STATUSES)[number];

/** The job statuses that END a compile job: polling stops and the findings surface settles. */
export const COMPILE_JOB_TERMINAL_STATUSES: ReadonlySet<CompileJobStatus> = new Set([
  "done",
  "partial",
  "failed",
  "busy",
]);

/** The status vocabulary a compile STEP publishes (`CompileJobView.steps[].status`). */
export const COMPILE_STEP_STATUSES = [
  "ok",
  "warning",
  "skipped",
  "failed",
  "busy",
  "running",
  "queued",
] as const;

/** A compile step's status token. Unknown tokens are dropped by the reader. */
export type CompileStepStatus = (typeof COMPILE_STEP_STATUSES)[number];

/** How a `statusReason` says it came to be, when the wire names it. */
export type CompileStatusReasonKind = "observed" | "derived";

/**
 * A `statusReason` as either shape the contract can carry.
 *
 * The engine's existing job reads attach `{ reason, kind }` (see `IngestJob.statusReason`); the
 * compile-job contract only names the key. Both are kept as published: a non-blank string stays a
 * string, and an object keeps its readable `reason` and, when readable, its `kind`.
 */
export type CompileStatusReason =
  | string
  | { readonly reason: string; readonly kind?: CompileStatusReasonKind };

/**
 * Readable counters keyed by the producer's own names, values non-negative integers only.
 *
 * Never recomputed here and never filled in: a counter the payload did not publish stays absent.
 */
export type CompileCounts = Readonly<Record<string, number>>;

/** One step of a compile job, field by field as published. */
export interface CompileStep {
  readonly name: CompileStepName;
  /** Absent when the payload carried none or a token outside the allow-list. */
  readonly status?: CompileStepStatus;
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly summary?: string;
  readonly counts?: CompileCounts;
  readonly reasons?: readonly string[];
  readonly statusReason?: CompileStatusReason;
}

/**
 * The lint half of a compile job, shaped so `DimensionFindings` can render it later.
 *
 * `byDimension[dim].findingCount` is the AUTHORITATIVE total beside
 * `findingsByDimension[dim]` (the `DimensionFindingsPage` with its cap, `truncated` and
 * `omittedCount`). Both maps are partial: a dimension the payload did not list stays absent.
 */
export interface CompileJobLint {
  readonly byDimension?: Readonly<Partial<Record<DimensionName, Partial<DimensionLintState>>>>;
  readonly findingsByDimension?: Readonly<
    Partial<Record<DimensionName, DimensionFindingsPage>>
  >;
}

/** One compile job as `GET /stacks/:stackId/compile-jobs/:jobId` reports it. */
export interface CompileJob {
  readonly jobId: string;
  readonly kind?: "compile";
  readonly stackId?: string;
  readonly status?: CompileJobStatus;
  readonly createdAt?: string;
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly summary?: string;
  readonly counts?: CompileCounts;
  readonly reasons?: readonly string[];
  readonly steps?: readonly CompileStep[];
  readonly dimensions?: readonly DimensionOutcome[];
  readonly lint?: CompileJobLint;
  readonly statusReason?: CompileStatusReason;
  readonly stalledSince?: string;
}

/** The `202` answer to `POST /stacks/:stackId/compile-jobs`. */
export interface CompileJobAccepted {
  readonly jobId: string;
  readonly kind?: "compile";
  readonly stackId?: string;
  readonly status?: CompileJobStatus;
  readonly createdAt?: string;
  readonly steps?: readonly CompileStep[];
}

// ---------------------------------------------------------------------------
// Readers
//
// Every reader takes `unknown`, reads positively, and writes a key only when the payload
// published a readable value. None throws.
// ---------------------------------------------------------------------------

const STEP_NAMES: ReadonlySet<string> = new Set<string>(COMPILE_STEP_NAMES);
const JOB_STATUSES: ReadonlySet<string> = new Set<string>(COMPILE_JOB_STATUSES);
const STEP_STATUSES: ReadonlySet<string> = new Set<string>(COMPILE_STEP_STATUSES);
const KINDS: ReadonlySet<string> = new Set<string>(["compile"]);
const DIMENSION_NAMES: ReadonlySet<string> = new Set<string>(DIMENSIONS);
const OUTCOME_STATUSES: ReadonlySet<string> = new Set<string>(["succeeded", "failed", "skipped"]);
const SKIP_REASONS: ReadonlySet<string> = new Set<string>([
  "not-in-route",
  "disabled",
  "declined",
  "not-attempted",
]);
const SEVERITIES: ReadonlySet<string> = new Set<string>(["error", "warning", "info"]);
const STATUS_REASON_KINDS: ReadonlySet<string> = new Set<string>(["observed", "derived"]);

/** One payload value as a plain record, or `undefined` when it is not one. */
function asFields(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** A non-blank string field, verbatim. Any other value, blank included, is unreadable. */
function textField(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** A finite number field. A numeric string is not a number anyone measured. */
function numberField(fields: Record<string, unknown>, key: string): number | undefined {
  const value = fields[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A count field: a finite non-negative INTEGER. A fraction or a negative is not a count. */
function countField(fields: Record<string, unknown>, key: string): number | undefined {
  const value = fields[key];
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

/** A boolean field. A `"false"` string is a claim about a flag, not the flag. */
function booleanField(fields: Record<string, unknown>, key: string): boolean | undefined {
  const value = fields[key];
  return typeof value === "boolean" ? value : undefined;
}

/** A closed-vocabulary field: only a token in the allow-list is readable. */
function enumField<T extends string>(
  fields: Record<string, unknown>,
  key: string,
  allowed: ReadonlySet<string>,
): T | undefined {
  const value = fields[key];
  return typeof value === "string" && allowed.has(value) ? (value as T) : undefined;
}

/** Every readable entry of an array payload; anything else is an empty list. */
function readEntries<T>(value: unknown, readEntry: (entry: unknown) => T | undefined): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const entry of value) {
    const read = readEntry(entry);
    if (read !== undefined) out.push(read);
  }
  return out;
}

/** Readable counters keyed verbatim; `undefined` when not one counter could be read. */
function readCounts(value: unknown): CompileCounts | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const counts: Record<string, number> = {};
  for (const [key, raw] of Object.entries(fields)) {
    if (key.trim() === "") continue;
    if (
      typeof raw !== "number" ||
      !Number.isFinite(raw) ||
      !Number.isInteger(raw) ||
      raw < 0
    ) {
      continue;
    }
    counts[key] = raw;
  }
  return Object.keys(counts).length > 0 ? counts : undefined;
}

/** Readable non-blank reason strings from an array payload, or `undefined` when not an array. */
function readReasons(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const reasons: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry.trim() !== "") reasons.push(entry);
  }
  return reasons;
}

/** A `statusReason`, string or `{ reason, kind? }`, or `undefined` when unreadable. */
function readStatusReason(value: unknown): CompileStatusReason | undefined {
  if (typeof value === "string") return value.trim() !== "" ? value : undefined;
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const reason = textField(fields, "reason");
  if (reason === undefined) return undefined;
  const kind = enumField<CompileStatusReasonKind>(fields, "kind", STATUS_REASON_KINDS);
  return kind === undefined ? { reason } : { reason, kind };
}

/** One compile step, or `undefined` when it carries no readable step name. */
function readCompileStep(value: unknown): CompileStep | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const name = enumField<CompileStepName>(fields, "name", STEP_NAMES);
  if (name === undefined) return undefined;

  const step: { -readonly [K in keyof CompileStep]: CompileStep[K] } = { name };

  const status = enumField<CompileStepStatus>(fields, "status", STEP_STATUSES);
  if (status !== undefined) step.status = status;
  const startedAt = textField(fields, "startedAt");
  if (startedAt !== undefined) step.startedAt = startedAt;
  const endedAt = textField(fields, "endedAt");
  if (endedAt !== undefined) step.endedAt = endedAt;
  const summary = textField(fields, "summary");
  if (summary !== undefined) step.summary = summary;
  const counts = readCounts(fields["counts"]);
  if (counts !== undefined) step.counts = counts;
  const reasons = readReasons(fields["reasons"]);
  if (reasons !== undefined) step.reasons = reasons;
  const statusReason = readStatusReason(fields["statusReason"]);
  if (statusReason !== undefined) step.statusReason = statusReason;

  return step;
}

/** One `dimensions[]` entry, or `undefined` when its shape cannot be read at all. */
function readDimensionOutcome(value: unknown): DimensionOutcome | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const name = enumField<DimensionName>(fields, "name", DIMENSION_NAMES);
  if (name === undefined) return undefined;
  const status = enumField<"succeeded" | "failed" | "skipped">(
    fields,
    "status",
    OUTCOME_STATUSES,
  );
  if (status === "succeeded") {
    const summary = textField(fields, "summary");
    return summary === undefined ? undefined : { name, status, summary };
  }
  if (status === "failed") {
    const error = textField(fields, "error");
    return error === undefined ? undefined : { name, status, error };
  }
  if (status === "skipped") {
    const reason = enumField<DimensionSkipReason>(fields, "reason", SKIP_REASONS);
    return reason === undefined ? undefined : { name, status, reason };
  }
  return undefined;
}

/** Per-threat buckets, only the known threats and only readable counts; absent when none. */
function readThreatCounts(value: unknown): Partial<Record<Threat, number>> | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const buckets: Partial<Record<Threat, number>> = {};
  for (const threat of THREAT_ORDER) {
    const count = countField(fields, threat);
    if (count !== undefined) buckets[threat] = count;
  }
  return Object.keys(buckets).length > 0 ? buckets : undefined;
}

/** One `lint.byDimension[name]` entry, field by field; `undefined` when nothing was readable. */
function readDimensionLint(value: unknown): Partial<DimensionLintState> | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const entry: { -readonly [K in keyof DimensionLintState]?: DimensionLintState[K] } = {};

  const findingCount = countField(fields, "findingCount");
  if (findingCount !== undefined) entry.findingCount = findingCount;
  const blocked = booleanField(fields, "blocked");
  if (blocked !== undefined) entry.blocked = blocked;
  const findingsByThreat = readThreatCounts(fields["findingsByThreat"]);
  if (findingsByThreat !== undefined) entry.findingsByThreat = findingsByThreat;
  const skippedReason = enumField<DimensionLintSkipReason>(
    fields,
    "skippedReason",
    SKIP_REASONS,
  );
  if (skippedReason !== undefined) entry.skippedReason = skippedReason;

  return Object.keys(entry).length > 0 ? entry : undefined;
}

/** One `questions[]` item, or `undefined` when either string is not readable. */
function readFindingQuestion(
  value: unknown,
): { findingId: string; text: string } | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const findingId = textField(fields, "findingId");
  const text = textField(fields, "text");
  if (findingId === undefined || text === undefined) return undefined;
  return { findingId, text };
}

/**
 * One finding entry, or `undefined` when it is malformed.
 *
 * PARITY WITH `DimensionFindings.readEntry`: `rule` must be a non-blank string, `message` must be a
 * string (blank allowed), and the tier slot is read through the ONE shared `readThreatTier` -
 * absent/null/blank is untiered (BOTH `threat` and `unknownThreat` omitted), a threat in
 * `THREAT_ORDER` is kept in `threat`, any other string is kept verbatim in `unknownThreat`, and a
 * non-string `threat` is malformed. `severity` is OPTIONAL: only a readable `error|warning|info`
 * token is written, and an absent or invalid one is dropped, never fatal (the render never reads it).
 */
function readCompileJobFinding(value: unknown): JobLintFinding | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const rule = textField(fields, "rule");
  const message = fields["message"];
  if (rule === undefined || typeof message !== "string") return undefined;
  const tier = readThreatTier(fields["threat"]);
  if (tier === undefined) return undefined;

  const finding: { -readonly [K in keyof JobLintFinding]: JobLintFinding[K] } = {
    rule,
    message,
  };
  const severity = enumField<FindingSeverity>(fields, "severity", SEVERITIES);
  if (severity !== undefined) finding.severity = severity;
  if (tier.kind === "tier") finding.threat = tier.threat;
  if (tier.kind === "unknown") finding.unknownThreat = tier.token;
  const file = textField(fields, "file");
  if (file !== undefined) finding.file = file;
  const line = numberField(fields, "line");
  if (line !== undefined) finding.line = line;
  if (Array.isArray(fields["questions"])) {
    finding.questions = readEntries(fields["questions"], readFindingQuestion);
  }
  const token = textField(fields, "token");
  if (token !== undefined) finding.token = token;
  return finding;
}

/**
 * One `findingsByDimension[name]` page, or `undefined` when any field or ANY entry is unreadable.
 *
 * ANTI-SILENT-DROP: one unreadable entry makes the WHOLE page unreadable (returning `undefined`),
 * never a quietly shortened list that contradicts the dimension's own `findingCount`. The skip
 * policy of `readEntries` stays contractual for compile-job LISTS (steps, dimensions, questions,
 * jobs), not for this page.
 */
function readFindingsPage(value: unknown): DimensionFindingsPage | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const rawFindings = fields["findings"];
  if (!Array.isArray(rawFindings)) return undefined;
  const truncated = booleanField(fields, "truncated");
  const omittedCount = countField(fields, "omittedCount");
  if (truncated === undefined || omittedCount === undefined) return undefined;
  const findings: JobLintFinding[] = [];
  for (const entry of rawFindings) {
    const finding = readCompileJobFinding(entry);
    if (finding === undefined) return undefined;
    findings.push(finding);
  }
  return { findings, truncated, omittedCount };
}

/** The per-dimension lint map, read for the known dimensions only; absent when none readable. */
function readLintByDimension(
  value: unknown,
): Partial<Record<DimensionName, Partial<DimensionLintState>>> | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const byDimension: Partial<Record<DimensionName, Partial<DimensionLintState>>> = {};
  for (const name of DIMENSIONS) {
    const entry = readDimensionLint(fields[name]);
    if (entry !== undefined) byDimension[name] = entry;
  }
  return Object.keys(byDimension).length > 0 ? byDimension : undefined;
}

/** The per-dimension findings pages, read for the known dimensions only; absent when none. */
function readFindingsByDimension(
  value: unknown,
): Partial<Record<DimensionName, DimensionFindingsPage>> | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const pages: Partial<Record<DimensionName, DimensionFindingsPage>> = {};
  for (const name of DIMENSIONS) {
    const page = readFindingsPage(fields[name]);
    if (page !== undefined) pages[name] = page;
  }
  return Object.keys(pages).length > 0 ? pages : undefined;
}

/** The lint container, or `undefined` when none of its members was readable. */
function readCompileJobLint(value: unknown): CompileJobLint | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const lint: { -readonly [K in keyof CompileJobLint]: CompileJobLint[K] } = {};
  const byDimension = readLintByDimension(fields["byDimension"]);
  if (byDimension !== undefined) lint.byDimension = byDimension;
  const findingsByDimension = readFindingsByDimension(fields["findingsByDimension"]);
  if (findingsByDimension !== undefined) lint.findingsByDimension = findingsByDimension;
  return Object.keys(lint).length > 0 ? lint : undefined;
}

/**
 * Read the `202` accepted-job body from a payload the compiler has NOT checked.
 *
 * Returns `undefined` when the payload carries no readable non-blank `jobId`: the caller uses
 * that absence as the signal that no compile job was accepted (the route may not exist).
 */
export function readCompileJobAccepted(value: unknown): CompileJobAccepted | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const jobId = textField(fields, "jobId");
  if (jobId === undefined) return undefined;

  const accepted: { -readonly [K in keyof CompileJobAccepted]: CompileJobAccepted[K] } = {
    jobId,
  };
  const kind = enumField<"compile">(fields, "kind", KINDS);
  if (kind !== undefined) accepted.kind = kind;
  const stackId = textField(fields, "stackId");
  if (stackId !== undefined) accepted.stackId = stackId;
  const status = enumField<CompileJobStatus>(fields, "status", JOB_STATUSES);
  if (status !== undefined) accepted.status = status;
  const createdAt = textField(fields, "createdAt");
  if (createdAt !== undefined) accepted.createdAt = createdAt;
  if (Array.isArray(fields["steps"])) {
    accepted.steps = readEntries(fields["steps"], readCompileStep);
  }
  return accepted;
}

/**
 * Read one compile job from a payload the compiler has NOT checked.
 *
 * Returns `undefined` when the payload carries no readable non-blank `id` or `jobId`; every other key
 * is written only when readable, and absent steps/dimensions/lint stay absent instead of `[]`/`{}`.
 * The real detail and list items carry `id`; `jobId` remains a tolerated alias (202 accept body).
 */
export function readCompileJob(value: unknown): CompileJob | undefined {
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const jobId = textField(fields, "id") ?? textField(fields, "jobId");
  if (jobId === undefined) return undefined;

  const job: { -readonly [K in keyof CompileJob]: CompileJob[K] } = { jobId };

  const kind = enumField<"compile">(fields, "kind", KINDS);
  if (kind !== undefined) job.kind = kind;
  const stackId = textField(fields, "stackId");
  if (stackId !== undefined) job.stackId = stackId;
  const status = enumField<CompileJobStatus>(fields, "status", JOB_STATUSES);
  if (status !== undefined) job.status = status;
  const createdAt = textField(fields, "createdAt");
  if (createdAt !== undefined) job.createdAt = createdAt;
  const startedAt = textField(fields, "startedAt");
  if (startedAt !== undefined) job.startedAt = startedAt;
  const endedAt = textField(fields, "endedAt");
  if (endedAt !== undefined) job.endedAt = endedAt;
  const summary = textField(fields, "summary");
  if (summary !== undefined) job.summary = summary;
  const counts = readCounts(fields["counts"]);
  if (counts !== undefined) job.counts = counts;
  const reasons = readReasons(fields["reasons"]);
  if (reasons !== undefined) job.reasons = reasons;
  if (Array.isArray(fields["steps"])) {
    job.steps = readEntries(fields["steps"], readCompileStep);
  }
  if (Array.isArray(fields["dimensions"])) {
    job.dimensions = readEntries(fields["dimensions"], readDimensionOutcome);
  }
  const lint = readCompileJobLint(fields["lint"]);
  if (lint !== undefined) job.lint = lint;
  const statusReason = readStatusReason(fields["statusReason"]);
  if (statusReason !== undefined) job.statusReason = statusReason;
  const stalledSince = textField(fields, "stalledSince");
  if (stalledSince !== undefined) job.stalledSince = stalledSince;

  return job;
}

/**
 * Read the `{ jobs }` list envelope from a payload the compiler has NOT checked.
 *
 * A bare array is accepted too, like `readStackRelationships`. Anything else — an unparseable
 * body, an object with no `jobs` array — answers `undefined`, NEVER a fabricated `[]`.
 * Unreadable entries inside the list are skipped.
 */
export function readCompileJobs(value: unknown): CompileJob[] | undefined {
  if (Array.isArray(value)) return readEntries(value, readCompileJob);
  const fields = asFields(value);
  if (fields === undefined) return undefined;
  const jobs = fields["jobs"];
  if (!Array.isArray(jobs)) return undefined;
  return readEntries(jobs, readCompileJob);
}
