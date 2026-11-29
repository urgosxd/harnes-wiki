/**
 * @file src/components/corpus-lint-panel.tsx
 * @description The WHOLE-CORPUS lint, on demand: a button of its own, a stamped result, and the
 * scope on screen.
 *
 * ## Why this panel exists beside the job lint strip
 *
 * They answer different questions and are produced by different runs. `IngestJobView`'s strip is
 * ONE job's aggregate verdict, taken after that ingest's compile. This panel is the compiler's
 * corpus lint: every rule, over everything the wiki holds, taken when the user asks for it. A
 * corpus-wide count drawn under a single job would be read as that job's verdict, which is why
 * the scope sentence is permanent, in place, and says what the result is NOT.
 *
 * ## The three things that make it honest
 *
 * 1. **An explicit trigger and nothing else.** Nothing here runs on mount, on panel open or on
 *    ingest. The measurement is post-hoc and corpus-wide, so the user asks for it; the button says
 *    what it does, disables itself with its own label while the request is out, and one click is
 *    one request — the in-flight guard is a ref, because a second click can arrive before the
 *    disabled state has re-rendered.
 * 2. **It says WHEN it ran.** The answer carries `ranAt` from our own server, and it is drawn as
 *    the absolute instant (in a `<time dateTime>` so the unrounded value survives) AND as an age
 *    that is recomputed on a timer, so a result from an hour ago cannot be read as current. A
 *    re-run REPLACES the previous result: the state holds one reading, never a list, so two results
 *    that look simultaneous cannot exist.
 * 3. **Scope on screen, not in a comment.** `corpusLintScope` says it is the whole corpus, taken
 *    after the fact, and not this ingest's lint.
 *
 * ## Severity is NOT threat, and the two palettes never touch
 *
 * The summary's counts are keyed `errors` / `warnings` / `info`. The rest of this product shows
 * HIGH / MEDIUM / LOW `threat`. Different axes, different producers. So nothing here carries
 * `data-threat` or a `.lint-tier` class, the rows carry `data-severity` instead, and the stylesheet
 * keys a palette of its own on it (`--severity-*`, distinct hues from `--threat-*`). COLOUR IS
 * NEVER THE ONLY CHANNEL: every row states its number in text.
 *
 * ## `health` is deliberately ignored
 *
 * The service's summary may carry a `health` field. NOTHING IN THIS BUILD HAS VERIFIED WHAT IT
 * MEANS — not its scale, not its direction, not whether a low number is good — so drawing it would
 * be an interpretation nobody made. It is not drawn, not mentioned, and not validated.
 *
 * ## The session rule is the APP's, not this panel's
 *
 * The client arrives as a required prop, carrying the `onUnauthorized` the rest of the session uses
 * (`App.tsx`'s `Session` builds it, `useIngest` exposes it as `ingest.client`). A panel that built
 * its own `ApiClient` would have no 401 handler, so a session that died mid-run would render as
 * "request failed with 401" here while every other surface asked for the password again — one
 * screen telling the user about a failure the app had already answered.
 *
 * ## Absent is not empty, and empty is not zero
 *
 * `results` missing (or not an array) is a shape this build cannot read: the panel declares it
 * unreadable rather than drawing three zeros, because "no findings" is a claim about the corpus and
 * an unreadable body is not evidence for it. `{errors: 0, warnings: 0, info: 0, results: []}` is the
 * opposite fact — the run happened, measured nothing, and that is an answer.
 */

import { useEffect, useRef, useState } from "react";
import { ApiClient } from "../lib/api.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import { SpacedParts } from "./spaced-parts.tsx";

/** The three counts the summary carries, in the order they are drawn. */
const SEVERITIES = ["errors", "warnings", "info"] as const;

type Severity = (typeof SEVERITIES)[number];

/** Each severity's own label, so no component decides a wording. */
const SEVERITY_LABEL_KEY = {
  errors: "corpusLintSeverityErrors",
  warnings: "corpusLintSeverityWarnings",
  info: "corpusLintSeverityInfo",
} as const;

/**
 * How many rule groups are drawn, and how many example messages per group.
 *
 * A cap rather than "everything", because a whole-corpus run can return thousands of findings and
 * a panel that renders all of them is a panel nobody reads. Both caps are STATED WHEN THEY BITE and
 * silent when they do not (see `corpusLintTruncationRules` / `corpusLintTruncationMessages`).
 */
export const MAX_RULE_GROUPS = 10;
export const MAX_GROUP_MESSAGES = 3;

/**
 * How often the age of a result is recomputed while one is on screen.
 *
 * Thirty seconds, because the smallest unit this panel prints is a second but nobody reads this
 * as a stopwatch: a stamp that is at most half a minute behind is honest, and a one-second timer
 * would re-render the panel 86 400 times a day for a number nobody is watching.
 */
export const CORPUS_LINT_AGE_TICK_MS = 30_000;

/** One rule's findings, as the flat `results` array is grouped here. */
interface RuleGroup {
  rule: string;
  count: number;
  /** The example messages the entries carried, in arrival order, uncapped. */
  messages: string[];
}

/**
 * What this build could vouch for in one answer.
 *
 * `counts` may hold `null`: a count the payload did not publish as a number is NOT a zero, and
 * drawing a zero there would be a measurement this panel never took.
 *
 * `groups: null` is the UNREADABLE findings list, and it is kept apart from an EMPTY one
 * (`groups: []`, the run measured nothing). Both facts survive here so the caller can state the
 * difference instead of choosing one of them for the reader.
 */
interface CorpusLintReading {
  ranAt: string;
  counts: Record<Severity, number | null>;
  groups: RuleGroup[] | null;
}

type Phase =
  | { kind: "idle" }
  | { kind: "running" }
  /** `reading: null` is the UNREADABLE body, kept apart from an empty one. */
  | { kind: "result"; reading: CorpusLintReading | null }
  | { kind: "error"; message: string };

export interface CorpusLintPanelProps {
  /**
   * The Stack whose corpus is measured, or `null` when the link named none.
   *
   * It travels as `x-stack-id`, exactly like every document and ingest call: which tenant's corpus
   * was linted is the one thing that must never be guessed.
   */
  stackId?: string | null;
  /**
   * The transport, and it is REQUIRED: this panel never builds one.
   *
   * The caller hands over the client the rest of the session already uses — `useIngest` exposes
   * its own as `ingest.client` — because that client carries `onUnauthorized`. A panel that built
   * its own would be a surface with no 401 handler, and a session that died mid-run would render
   * as "request failed with 401" here while every other surface asked for the password again.
   *
   * Required rather than optional on purpose: an optional prop with a locally built fallback is
   * how that gap comes back, silently, on the next mount. Tests pass a client whose `fetchImpl`
   * is stubbed, which is why no request is ever invented.
   */
  client: ApiClient;
}

/**
 * One count, or `null` when the payload published something that is not a count.
 *
 * `Number.isFinite` and a non-negative bound on purpose: `"3"`, `NaN`, `-1` and `Infinity` are all
 * shapes this build will not turn into a number, because a coerced count is a measurement nobody
 * took.
 */
function countOf(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

/**
 * The flat `results` array, grouped by `rule`, in the ONE order this surface draws.
 *
 * Count descending, then rule id ascending — with a plain code-unit comparison for the tie, not a
 * locale-aware one: the order has to be the same on every machine, and `localeCompare` makes it a
 * property of the reader's locale.
 *
 * `null` when the array itself cannot be read: a non-object entry, or one carrying no usable `rule`,
 * is a finding this panel cannot attribute. Attributing it to a made-up bucket or dropping it
 * silently are both worse than saying the list is unreadable, because either one ships a list that
 * is not the payload's.
 *
 * A `message` is optional: when an entry carries one it becomes an example, and a group whose
 * entries carry none is drawn without examples rather than with an invented sentence.
 */
function groupResults(results: readonly unknown[]): RuleGroup[] | null {
  const byRule = new Map<string, RuleGroup>();

  for (const entry of results) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const candidate = entry as { rule?: unknown; message?: unknown };
    if (typeof candidate.rule !== "string" || candidate.rule.trim() === "") return null;
    const rule = candidate.rule;
    const group = byRule.get(rule) ?? { rule, count: 0, messages: [] };
    group.count += 1;
    if (typeof candidate.message === "string" && candidate.message.trim() !== "") {
      group.messages.push(candidate.message);
    }
    byRule.set(rule, group);
  }

  return [...byRule.values()].sort(
    (left, right) =>
      right.count - left.count || (left.rule < right.rule ? -1 : left.rule > right.rule ? 1 : 0),
  );
}

/**
 * The whole answer, or `null` when this build cannot even DATE it.
 *
 * Two different refusals, kept apart:
 *
 *  - `null` — no readable `ranAt`. An undated result is exactly what this panel refuses to show as
 *    current, so nothing about this body is drawn;
 *  - `groups: null` — dated, but the findings list is missing or unreadable. The stamp IS drawn,
 *    because the run really happened and the reader is entitled to know when, while the list is
 *    declared unreadable instead of being counted down to three zeros.
 */
function readReport(payload: unknown): CorpusLintReading | null {
  if (!payload || typeof payload !== "object") return null;
  const { ranAt, summary } = payload as { ranAt?: unknown; summary?: unknown };
  if (typeof ranAt !== "string" || Number.isNaN(Date.parse(ranAt))) return null;

  const noCounts = { errors: null, warnings: null, info: null } as const;
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) {
    return { ranAt, counts: { ...noCounts }, groups: null };
  }

  const record = summary as Record<string, unknown>;
  const counts = {
    errors: countOf(record.errors),
    warnings: countOf(record.warnings),
    info: countOf(record.info),
  };

  // The absence that matters. `Array.isArray` and not "is it iterable": a string iterates, and a
  // `results: "none"` read as an empty list is the exact confusion this reader exists to stop.
  if (!Array.isArray(record.results)) return { ranAt, counts, groups: null };
  const groups = groupResults(record.results);
  if (groups === null) return { ranAt, counts, groups: null };

  return { ranAt, counts, groups };
}

/**
 * How long ago, in the units this product already prints.
 *
 * Seconds below a minute, then minutes, then minutes and seconds. Reuses the durations the poll
 * loop's copy already owns rather than adding a second vocabulary for the same units.
 */
function formatAge(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (totalSeconds < 60) return ingestText("durationSeconds")(totalSeconds);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds === 0
    ? ingestText("durationMinutes")(minutes)
    : ingestText("durationMinutesSeconds")(minutes, seconds);
}

/** The server's own sentence, because it is the part an operator can act on. */
function refusalOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function CorpusLintPanel({ stackId = null, client }: CorpusLintPanelProps) {
  /*
    No client is built here, and that is the fix this panel needed: a locally built `ApiClient`
    has no `onUnauthorized`, so a 401 mid-session rendered as an error sentence instead of the
    sign-out every other surface performs (`App.tsx`'s `Session`). The client the caller passes
    carries that handler, so this panel now fails the same way the rest of the app does.
  */

  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  /** The clock the age is read from, refreshed by the ticker below. */
  const [now, setNow] = useState(() => Date.now());
  /**
   * The in-flight guard, as a ref and not as the rendered state.
   *
   * A second click can arrive before the disabled state has been painted, and "one click is one
   * request" has to hold at the moment of the click, not at the next render.
   */
  const inFlight = useRef(false);

  const showingResult = phase.kind === "result";

  useEffect(() => {
    if (!showingResult) return;
    const ticker = setInterval(() => setNow(Date.now()), CORPUS_LINT_AGE_TICK_MS);
    return () => clearInterval(ticker);
  }, [showingResult]);

  const run = async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    /*
      The previous result leaves the screen WITH the click. Two rules follow from that: a reader
      never sees an old result beside a run that is happening, and a refusal never leaves a stale
      result standing as if it were the answer to this request.
    */
    setPhase({ kind: "running" });
    try {
      const payload = await client.lintCorpus(stackId ?? undefined);
      setPhase({ kind: "result", reading: readReport(payload) });
      // The age is read from the moment the answer arrived, not from a clock that was ticking
      // while the request was out.
      setNow(Date.now());
    } catch (error) {
      setPhase({ kind: "error", message: refusalOf(error) });
    } finally {
      inFlight.current = false;
    }
  };

  const running = phase.kind === "running";
  const reading = phase.kind === "result" ? phase.reading : null;
  /**
   * The one sentence for a body this build cannot draw, stated where it is needed.
   *
   * It is rendered in TWO places and is the same sentence in both, on purpose: a body with no
   * readable stamp and a body whose findings list is unreadable are the same fact for the reader —
   * nothing here can be reported — and giving them two wordings would suggest a distinction the
   * screen does not make.
   */
  const unreadable = (
    <p
      className="jobs-panel__notice jobs-panel__notice--warn"
      role="alert"
      data-testid="corpus-lint-unreadable"
    >
      {ingestText("corpusLintUnreadable")}
    </p>
  );

  return (
    <section
      className="corpus-lint"
      data-testid="corpus-lint-panel"
      aria-label={ingestText("corpusLintTitle")}
    >
      <header className="corpus-lint__header">
        <h3 className="jobs-panel__subtitle">{ingestText("corpusLintTitle")}</h3>
        <button
          type="button"
          className="button button--small"
          data-testid="corpus-lint-run"
          disabled={running}
          onClick={() => void run()}
        >
          {running ? ingestText("corpusLintRunning") : ingestText("corpusLintRun")}
        </button>
      </header>

      {/* Permanent, before the first run and after every one: the scope is a property of the
          measurement, not of a result. */}
      <p className="jobs-panel__hint" data-testid="corpus-lint-scope">
        {ingestText("corpusLintScope")}
      </p>

      {phase.kind === "error" && (
        <p className="jobs-panel__notice jobs-panel__notice--warn" role="alert" data-testid="corpus-lint-error">
          {ingestText("corpusLintError")(phase.message)}
        </p>
      )}

      {phase.kind === "result" && reading === null && unreadable}

      {phase.kind === "result" && reading !== null && (
        <>
          {/*
            WHEN it ran: both channels in one row. The `<time>` element carries the server's own
            ISO instant in `dateTime`, so the unrounded value survives the human rendering; the age
            beside it is recomputed by the ticker, so this line cannot silently age into a lie.
          */}
          <SpacedParts as="p" className="corpus-lint__ran-at" data-testid="corpus-lint-ran-at">
            <span>{ingestText("corpusLintRanAtLabel")}</span>
            <time dateTime={reading.ranAt}>{new Date(reading.ranAt).toLocaleString()}</time>
            <span>{ingestText("corpusLintAge")(formatAge(now - Date.parse(reading.ranAt)))}</span>
          </SpacedParts>

          {/* The findings list itself: unreadable is declared, and never drawn as zeros. */}
          {reading.groups === null && unreadable}

          {reading.groups !== null && (
            <>
              <ul className="corpus-lint__severities">
                {SEVERITIES.map((severity) => {
                  const count = reading.counts[severity];
                  /*
                    A measured zero does NOT wear the severity colour, exactly as the job strip's
                    tiers do not: `data-severity` is the tone hook, so a zero carries
                    `data-severity-zero` instead and keeps the inherited dim text. An
                    unpublishable count wears neither, and says so in words.
                  */
                  const hook =
                    count === null
                      ? { "data-severity-unreported": "true" }
                      : count === 0
                        ? { "data-severity-zero": "true" }
                        : { "data-severity": severity };
                  return (
                    <li
                      key={severity}
                      className="corpus-lint__severity"
                      data-testid={`corpus-lint-severity-${severity}`}
                      {...hook}
                    >
                      {ingestText("corpusLintSeverityRow")(
                        ingestText(SEVERITY_LABEL_KEY[severity]),
                        count === null ? ingestText("corpusLintCountUnknown") : String(count),
                      )}
                    </li>
                  );
                })}
              </ul>

              {reading.groups.length === 0 ? (
                // Present and empty: the run happened and measured nothing. An answer, not a silence.
                <p className="jobs-panel__hint">{ingestText("corpusLintFoundNothing")}</p>
              ) : (
                <>
                  <h4 className="corpus-lint__heading">{ingestText("corpusLintRulesHeading")}</h4>
                  <ul className="corpus-lint__groups">
                    {reading.groups.slice(0, MAX_RULE_GROUPS).map((group) => (
                      <li
                        key={group.rule}
                        className="corpus-lint__group"
                        data-testid="corpus-lint-rule"
                        data-rule={group.rule}
                      >
                        <span className="corpus-lint__rule">
                          {ingestText("corpusLintRuleRow")(group.rule, group.count)}
                        </span>
                        {group.messages.slice(0, MAX_GROUP_MESSAGES).map((message, position) => (
                          <span key={`${group.rule}-${position}`} className="corpus-lint__message">
                            {message}
                          </span>
                        ))}
                        {/* Only when a group actually lost examples: "mostrando 3 de 3" would
                            teach a reader to skip the line that matters. */}
                        {group.messages.length > MAX_GROUP_MESSAGES && (
                          <span
                            className="corpus-lint__truncation"
                            data-testid="corpus-lint-truncation"
                          >
                            {ingestText("corpusLintTruncationMessages")(
                              MAX_GROUP_MESSAGES,
                              group.messages.length,
                            )}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {/* And only when the rule list itself was cut, with both numbers. */}
                  {reading.groups.length > MAX_RULE_GROUPS && (
                    <p className="jobs-panel__hint" data-testid="corpus-lint-truncation">
                      {ingestText("corpusLintTruncationRules")(
                        MAX_RULE_GROUPS,
                        reading.groups.length,
                      )}
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
