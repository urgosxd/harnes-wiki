/**
 * @file src/components/dimension-findings.tsx
 * @description ONE dimension's findings, under its box: the producer's page, drawn in the
 * producer's order, with its own declaration of what it left out - and only once the user asks
 * for it.
 *
 * ## The list is REQUESTED, never poured
 *
 * A real job carries 889 findings in the wiki, of which the producer's page carries the 200 it caps
 * at; the KG carries 200. Dumping that under every box by default is another way of showing
 * nothing: the panel becomes a wall of rows nobody asked for, and the counts above it stop being
 * the thing a reader looks at.
 *
 * So ONE control per dimension opens the list, and it starts COLLAPSED: on mount not a single row,
 * group or truncation line is in the DOM. Its label carries the dimension's TOTAL (`ver findings
 * (889)`), because that is the number that decides whether opening it is worth it. A second click
 * puts the list away, out of the DOM rather than behind a `display: none`.
 *
 * IT IS LOCAL STATE, AND ONLY THAT: the page is already in the payload this component received, so
 * opening it asks nobody for anything. Mount and either click issue zero requests.
 *
 * AND A REFUSAL HAS NO DOOR. The refusals below are sentences, not lists, so no control is drawn
 * beside them: a button that opens a sentence saying there is nothing to open is worse than the
 * sentence, because it promises a page and delivers a dead end.
 *
 * ## What the wire carries, and what this file therefore does
 *
 * `lint.findingsByDimension[name]` is a PAGE: `{ findings, truncated, omittedCount }`, every entry
 * `{ rule, severity, threat, message, file?, line? }`. The producer caps a page at 200 entries and
 * computes the two declarations itself, so this file CAPS NOTHING and COUNTS NOTHING of its own: it
 * repeats what the payload declared.
 *
 * There is NO `location` and NO `entityType` on the wire. A location is COMPOSED here from `file`
 * and `line` - `file:line` when a finite line was named, `file` alone otherwise - and a finding the
 * payload did not locate renders NO location at all. A placeholder, or the word `undefined`, would
 * be a location nobody published.
 *
 * ## The order: grouped by threat, and inside a group the producer's own
 *
 * Findings arrive flat, ordered by threat then rule then file. This section GROUPS them by
 * `threat`, descending (HIGH, MEDIUM, LOW) through `THREAT_ORDER` - the same single declaration the
 * strip and the boxes walk - and PRESERVES the arrival order inside each group. It never re-sorts
 * and never re-ranks: that ordering is the producer's decision, and a client that reordered it
 * would impose a ranking nobody published.
 *
 * The group heading wears the EXISTING tier hook (`data-threat` + `.lint-tier`). Findings live on
 * the threat axis, so they reuse the palette the strip already has; the corpus panel's severity
 * palette is a different axis and is not touched from here.
 *
 * ## `severity` is deliberately NOT drawn, and not even read
 *
 * Every entry carries `severity` (`error` / `warning` / `info`), and this box speaks `threat`. One
 * row showing both axes would ask a reader to compare counts nobody compared, so the field is not
 * drawn, not validated and not a hook. Anyone who wants severity per row needs its OWN panel, the
 * way the corpus lint has one - it is not a flag on this one.
 *
 * ## Four things it refuses to draw, each for a different reason
 *
 * 1. **A list whose length does not add up.** The client's invariant is
 *    `findings.length + omittedCount === byDimension[name].findingCount`. When it fails, NO rows
 *    and NO groups are drawn and BOTH numbers are named: a wrong list is worse than a declared gap,
 *    because a partial list presented as the whole one cannot be told apart from a complete one.
 * 2. **A list with an unreadable entry.** One entry without a string `rule` and a string `message`
 *    (or with a `threat` this build cannot group, or a `file`/`line` of the wrong type) makes the
 *    LIST unreadable: the remaining rows would be a subset presented as the payload's, and the
 *    missing one looks exactly like a finding the producer never reported. Nothing is claimed and
 *    the totals above the list are untouched.
 * 3. **A page that contradicts itself about its own completeness.** `truncated` and `omittedCount`
 *    are two statements about ONE fact, and the producer's own definition makes
 *    `truncated === (omittedCount > 0)`. When the two disagree — `truncated: true` with nothing
 *    omitted, or omissions with `truncated: false` — the page is internally inconsistent, so it is
 *    declared and never drawn. Drawing it would print `mostrando 3 de 3`: a truncation notice over
 *    a list nobody truncated, which trains a reader to skip the line that matters. ONE policy, both
 *    directions, and the same `unreadable` sentence every other unreadable page gets. The totals
 *    above the list are untouched.
 * 4. **Anything at all for a dimension that found nothing.** `findingCount === 0` is a measurement
 *    of zero: no list, no empty heading, no wrapper waiting for content.
 *
 * And a dimension that reported findings while the payload ships no page says exactly that — see
 * `not-in-payload` — because an empty list under "it found 3" reads as "three findings, none worth
 * listing".
 *
 * `health` is not a field of anything here, and nothing on this surface reads it.
 */

import { useState, type ReactElement } from "react";
import { THREAT_ORDER, type DimensionName, type Threat } from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import { SpacedParts } from "./spaced-parts.tsx";

/**
 * The test id PREFIX of one dimension's section: the section itself is
 * `lint-dimension-findings-wiki`, and its parts hang off the same prefix.
 *
 * A prefix and not a bare id, because there is one section per dimension and two sections sharing
 * an id would make "the findings list" ambiguous to every query that looks for it.
 */
export const DIMENSION_FINDINGS_TESTID = "lint-dimension-findings";

/** The fields of a finding this section DRAWS. `severity` is not among them, by design. */
interface ListedFinding {
  readonly rule: string;
  readonly message: string;
  readonly threat: Threat;
  /** Named by the producer or absent: absent renders no location, never a placeholder. */
  readonly file?: string;
  /** Only read beside a `file` - a line with no file names nothing. */
  readonly line?: number;
}

/** One page the payload shipped, once this build could read all of it. */
interface ReadablePage {
  readonly findings: readonly ListedFinding[];
  readonly truncated: boolean;
  readonly omittedCount: number;
}

/** What this section can say about one dimension, decided before a single row is drawn. */
type FindingsReading =
  /** A measured zero: nothing to list, so nothing is drawn at all. */
  | { readonly kind: "nothing-to-list" }
  /** The dimension reports findings and the payload ships no page for it. */
  | { readonly kind: "not-in-payload"; readonly reported: number }
  /** A page this build cannot read, entirely. */
  | { readonly kind: "unreadable" }
  /** A page whose own total contradicts the dimension's count. */
  | { readonly kind: "mismatch"; readonly listed: number; readonly reported: number }
  | {
      readonly kind: "list";
      readonly findings: readonly ListedFinding[];
      readonly shown: number;
      readonly total: number;
      /** Whether the payload declared this page incomplete, which it does by omitting entries. */
      readonly declaresGap: boolean;
    };

export interface DimensionFindingsProps {
  /** The dimension this section belongs to. It names the section's own test id. */
  dimension: DimensionName;
  /**
   * `byDimension[dimension].findingCount` - the AUTHORITATIVE total, from the box above.
   *
   * It arrives already guarded (`readDimensionLint` rejects a count that is not a finite,
   * non-negative number), so this section never re-checks it. What it does with it is the
   * invariant: the page has to account for exactly this many entries.
   */
  findingCount: number;
  /**
   * `findingsByDimension[dimension]`, or `undefined` when the payload ships no page.
   *
   * `unknown` on purpose: the value reaches this component from a payload the compiler has not
   * checked, so it is read through `readPage` instead of trusted. `undefined` and a malformed page
   * are different facts - no list shipped, and a list this build cannot read.
   */
  page?: unknown;
}

/**
 * One dimension's findings, or nothing at all.
 *
 * The section renders only when there is something to say; every refusal above is a SENTENCE rather
 * than a silence, because a reader who sees no list has to be able to tell "there are none" from
 * "this payload did not carry them" and from "this build could not read them".
 */
export function DimensionFindings({
  dimension,
  findingCount,
  page,
}: DimensionFindingsProps): ReactElement | null {
  // COLLAPSED, and only this component's business: the page is already here, so the control is
  // not a fetch, a route or a parent's flag.
  const [open, setOpen] = useState(false);
  const reading = readFindings(findingCount, page);

  // A measured zero: the box above already says it ran and found nothing.
  if (reading.kind === "nothing-to-list") return null;

  if (reading.kind === "not-in-payload") {
    return (
      <p className="dimension__hint" data-testid={testId("absent")}>
        {ingestText("dimensionFindingsNotInPayload")(reading.reported)}
      </p>
    );
  }

  if (reading.kind === "unreadable") {
    return (
      <p className="dimension__error" role="alert" data-testid={testId("unreadable")}>
        {ingestText("dimensionFindingsUnreadable")}
      </p>
    );
  }

  if (reading.kind === "mismatch") {
    return (
      <p className="dimension__error" role="alert" data-testid={testId("mismatch")}>
        {ingestText("dimensionFindingsMismatch")(reading.listed, reading.reported)}
      </p>
    );
  }

  return (
    <div className="lint-findings" data-testid={`${DIMENSION_FINDINGS_TESTID}-${dimension}`}>
      {/*
        THE ONE CONTROL. A real `button`, so Enter and Space open it for free, wearing
        `aria-expanded` so the state is announced and not just drawn. Its label carries the total
        the box above published - the page's own count is inside, declared, never in the label.

        The id it points at is derived from the dimension, which makes it stable across re-renders
        and unique between the two boxes; a generated id per mount would not survive a re-render.
      */}
      <button
        type="button"
        className="button button--small lint-findings__toggle"
        data-testid={testId(`${dimension}-toggle`)}
        aria-expanded={open}
        aria-controls={listId(dimension)}
        onClick={() => setOpen((current) => !current)}
      >
        {ingestText("dimensionFindingsToggle")(reading.total)}
      </button>

      {/* Closed is ABSENT, not hidden: no rows, no groups, no truncation line in the DOM. */}
      {open && (
        <div className="lint-findings__list" id={listId(dimension)}>
          {/*
            THE DECLARATION COMES FIRST, before the rows it qualifies. A reader who meets the list
            first and the "incomplete" line after has already counted it as the whole one; declared
            first, the sentence frames every row below it. It reads `omittedCount`, which is the
            ONLY field that can produce it: a page the producer called truncated while omitting
            nothing is inconsistent and never reaches this branch, so this line can never say
            `mostrando 3 de 3`.
          */}
          {reading.declaresGap && (
            <p
              className="dimension__hint lint-findings__truncation"
              data-testid={testId("truncation")}
            >
              {ingestText("dimensionFindingsTruncated")(reading.shown, reading.total)}
            </p>
          )}

          {/*
            HIGH, then MEDIUM, then LOW, through the ONE threat order this build declares. The
            filter removes nothing but empty groups, so it cannot reorder: a stylesheet can hide a
            row but cannot move one, and the DOM order is what a screen reader reads and a
            copy-paste carries.
          */}
          {THREAT_ORDER.map((threat) => {
            const rows = reading.findings.filter((finding) => finding.threat === threat);
            if (rows.length === 0) return null;
            return (
              <div
                className="lint-findings__group"
                key={threat}
                data-testid={testId(`group-${threat}`)}
                data-threat-count={String(rows.length)}
              >
                {/*
                  The tier word and the number of rows under it, in the format the strip and the
                  boxes already use (`threatRow`). `data-threat` + `.lint-tier` is the SAME colour
                  hook those rows wear - findings are on the threat axis - and it sits on the
                  heading only, so the rows themselves stay body text.
                */}
                <h4
                  className="lint-tier lint-findings__heading"
                  data-testid={testId(`heading-${threat}`)}
                  data-threat={threat}
                >
                  {ingestText("threatRow")(threat, rows.length)}
                </h4>
                <ul className="lint-findings__rows">
                  {rows.map((finding, index) => (
                    <FindingRow
                      // The producer's order is the list's identity here: two entries can share a
                      // rule and a message and still be two findings, so the position is part of
                      // the key.
                      key={`${threat}:${index}:${finding.rule}`}
                      finding={finding}
                    />
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * One finding, in the producer's own words.
 *
 * `rule` is an identifier and `message` is the producer's sentence, so both reach the screen
 * verbatim: nothing here translates, trims or reformats them. The row goes through `SpacedParts`,
 * the project's one mechanism for parts on a row, so the parts cannot weld - `textContent` is what a
 * copy-paste and a screen reader carry, and a flex `gap` would not fix it.
 */
function FindingRow({ finding }: { finding: ListedFinding }) {
  const location = locationOf(finding);
  return (
    <SpacedParts
      as="li"
      className="lint-findings__finding"
      data-testid={`${DIMENSION_FINDINGS_TESTID}-row`}
      data-rule={finding.rule}
      data-threat-row={finding.threat}
    >
      <span className="lint-findings__rule">{finding.rule}</span>
      <span className="lint-findings__message">{finding.message}</span>
      {/* No file named: no location element, no placeholder, nothing to read as one. */}
      {location !== undefined && (
        <span className="lint-findings__location" data-testid={testId("location")}>
          {location}
        </span>
      )}
    </SpacedParts>
  );
}

/**
 * `file:line`, `file`, or nothing - the ONLY composition this file performs.
 *
 * The producer names a `file` (and sometimes a finite `line`) and nothing else; there is no
 * `location` field to read and no other source of one. A line without a file composes nothing: a
 * bare number is not a place.
 */
function locationOf(finding: ListedFinding): string | undefined {
  if (finding.file === undefined) return undefined;
  if (typeof finding.line === "number" && Number.isFinite(finding.line)) {
    return `${finding.file}:${finding.line}`;
  }
  return finding.file;
}

/** The section's own test ids, so the prefix is written once. */
function testId(suffix: string): string {
  return `${DIMENSION_FINDINGS_TESTID}-${suffix}`;
}

/**
 * The id of one dimension's list region, derived and stable.
 *
 * `aria-controls` needs a target, and the target has to be the SAME string on every render of the
 * same box - which the dimension name already is. Unique between the two boxes because it carries
 * the dimension, the same way their section ids do.
 */
function listId(dimension: DimensionName): string {
  return `${DIMENSION_FINDINGS_TESTID}-${dimension}-list`;
}

/**
 * What this section can say about a dimension, decided in ONE place.
 *
 * The order of the checks is the precedence: a measured zero needs no page, an absent page is not a
 * malformed one, a malformed page is not a contradiction, and only a page whose own numbers close
 * may be drawn.
 */
function readFindings(findingCount: number, raw: unknown): FindingsReading {
  // `0` is a measurement, and the box above already states it in words. No list, no heading.
  if (findingCount === 0) return { kind: "nothing-to-list" };

  // No page at all: the payload does not carry this dimension's list. NOT an empty list.
  if (raw === undefined) return { kind: "not-in-payload", reported: findingCount };

  const page = readPage(raw);
  if (page === undefined) return { kind: "unreadable" };

  // THE CLIENT'S INVARIANT. `findings.length + omittedCount` is what the page accounts for, and it
  // has to be exactly what the dimension reported - no tolerance, in either direction.
  const listed = page.findings.length + page.omittedCount;
  if (listed !== findingCount) {
    return { kind: "mismatch", listed, reported: findingCount };
  }

  return {
    kind: "list",
    findings: page.findings,
    shown: page.findings.length,
    total: listed,
    // The line is drawn for the ONE fact the two fields both describe: entries were left out. A
    // page that declares no omissions is a whole page and says nothing about truncation.
    declaresGap: page.omittedCount > 0,
  };
}

/**
 * A page this build could read, or `undefined` for one it could not.
 *
 * Every check is POSITIVE, the way `readJobLint` and `readDimensionLint` are: a readable page has an
 * array of findings, a boolean `truncated`, a finite non-negative `omittedCount`, and the two
 * completeness fields AGREE with each other, and every entry has what the section needs to draw it.
 * Anything else is a page this build cannot read - which is NOT an empty page, and is never drawn
 * as one.
 *
 * `omittedCount` is checked even when `truncated` is false: it is the number that makes the total
 * computable, so a page that hides it cannot be reconciled against the dimension's count and is
 * therefore unreadable rather than trusted.
 *
 * THE TWO FIELDS ARE ONE FACT, and the producer's own definition is
 * `truncated === (omittedCount > 0)`. A page that disagrees with itself is not a page this build
 * may interpret: choosing one field over the other would be inventing a policy the producer never
 * published, and the reading it would draw - `mostrando 3 de 3` - contradicts itself on screen.
 * So EITHER direction is `unreadable`, declared and never drawn, and the totals above the list are
 * left exactly as the box drew them.
 */
function readPage(raw: unknown): ReadablePage | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const {
    findings: rawFindings,
    truncated,
    omittedCount,
  } = raw as Record<string, unknown>;

  if (!Array.isArray(rawFindings)) return undefined;
  if (typeof truncated !== "boolean") return undefined;
  if (typeof omittedCount !== "number" || !Number.isFinite(omittedCount) || omittedCount < 0) {
    return undefined;
  }
  // ONE policy for both directions of the contradiction: declare, never draw.
  if (truncated !== (omittedCount > 0)) return undefined;

  const findings: ListedFinding[] = [];
  for (const entry of rawFindings) {
    const finding = readEntry(entry);
    // One unreadable entry spoils the LIST, not the row: see the file header.
    if (finding === undefined) return undefined;
    findings.push(finding);
  }

  return { findings, truncated, omittedCount };
}

/**
 * One entry, or `undefined` for one this build cannot draw.
 *
 * `rule` and `message` must be strings and `rule` must not be blank - a blank identifier is not a
 * rule, and it would render an empty label beside a message with nothing to attribute it to.
 * `threat` must be one of the three this build groups by: an unknown threat has no group to sit in,
 * and dropping it silently would ship a list that is not the payload's.
 *
 * `severity` is NOT read here, so it is not validated: nothing on this surface draws it, and a field
 * nobody reads must not be able to make a list unreadable.
 */
function readEntry(entry: unknown): ListedFinding | undefined {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
  const {
    rule,
    message,
    threat,
    file,
    line,
  } = entry as Record<string, unknown>;

  if (typeof rule !== "string" || rule.trim() === "") return undefined;
  if (typeof message !== "string") return undefined;
  if (typeof threat !== "string" || !isThreat(threat)) return undefined;
  if (file !== undefined && (typeof file !== "string" || file.trim() === "")) return undefined;
  if (line !== undefined && (typeof line !== "number" || !Number.isFinite(line))) return undefined;

  // Spread rather than `file: undefined`: with `exactOptionalPropertyTypes` an absent field and a
  // field set to `undefined` are different shapes, and the wire has no "present but null" location.
  return {
    rule,
    message,
    threat,
    ...(typeof file === "string" ? { file } : {}),
    ...(typeof line === "number" ? { line } : {}),
  };
}

/** Whether a string is one of the threats this build groups by. */
function isThreat(value: string): value is Threat {
  return THREAT_ORDER.includes(value as Threat);
}
