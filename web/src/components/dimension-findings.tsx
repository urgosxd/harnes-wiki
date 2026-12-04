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
 * palette is a different axis and is not touched from here. A HIGH ROW ALSO WEARS THAT PALETTE, as
 * a chip carrying the word `HIGH`: the colour comes from `--threat-high`, the same variable
 * `.lint-tier[data-threat="HIGH"]` uses, so HIGH keeps one meaning. MEDIUM and LOW rows wear no
 * chip and no `data-threat`: their heading already said it, and repeating it per row is noise.
 *
 * ## A tier this build cannot place is DECLARED, and it is never LOW
 *
 * The wire can send no tier at all, or a token a build does not know (`CRITICAL`, from a newer
 * producer). Neither is a malformed entry, and neither may be softened into `LOW` - the wire never
 * said LOW - nor may either void the list: a real job carries 889 findings in the wiki, and one odd
 * row used to hide every one of them. So each such row lands in a bucket that is DRAWN and COUNTED,
 * after LOW:
 *
 *   1. one bucket PER UNKNOWN TOKEN, carrying the token verbatim (`sin tier (CRITICAL): 2`), ordered
 *      ascending by code unit. Merging two tokens into one bucket would delete one of them, and the
 *      token is the only thing the producer said about that row's tier;
 *   2. LAST, the plain `sin tier` bucket, for a `threat` that is absent, `null` or blank - the wire
 *      saying nothing, which is the least specific statement of the two.
 *
 * A token bucket is therefore NOT the same bucket as the plain one, and neither wears a tier
 * colour: there is no fourth hue, and reusing LOW's would make exactly the claim this file refuses.
 * The plain bucket is drawn only when it has rows, like the three tiers.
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
 *    (or with a `file`/`line` of the wrong type, or a `threat` that is not even a string) makes the
 *    LIST unreadable: the remaining rows would be a subset presented as the payload's, and the
 *    missing one looks exactly like a finding the producer never reported. Nothing is claimed and
 *    the totals above the list are untouched. A MISSING or UNKNOWN-BUT-STRING tier is not this
 *    case: it is declared in its own bucket, above.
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

/**
 * THE TOGGLE'S TEST ID, AND IT IS EXPORTED BECAUSE IT IS A CROSS-COMPONENT CONTRACT.
 *
 * The control lives in this file, but it is RESOLVED from another one: the KG's index reads this
 * section's state off its own control (`IngestJobView`, `useSectionOpen`), and it has to find the
 * control by a STABLE IDENTITY rather than by a loose `[aria-expanded]` attribute - any future
 * collapsible control rendered inside the section would match the attribute too, and its state would
 * be read as this section's.
 *
 * Once the selector is a test id, the string lives on two sides, and a bare literal written in both
 * would be the same lax coupling one level down - except it would fail at RUNTIME, on a click,
 * instead of at the compiler. So there is ONE declaration and both sides import it: renaming or
 * reshaping this id must break `tsc`, never a click.
 */
export function dimensionFindingsToggleTestId(dimension: DimensionName): string {
  return `${DIMENSION_FINDINGS_TESTID}-${dimension}-toggle`;
}

/**
 * The fields of a finding this section DRAWS. `severity` is not among them, by design.
 *
 * THE TIER IS TWO FIELDS, because the wire has THREE distinct facts here and not two: a threat this
 * build groups by (`threat`), a token it cannot place (`unknownThreat`, kept verbatim), and no tier
 * at all (neither field). Collapsing the last two would delete the token; collapsing any of them
 * into `threat: "LOW"` is the defect this file exists to stop.
 */
interface ListedFinding {
  readonly rule: string;
  readonly message: string;
  /** One of `THREAT_ORDER`, present only when the wire named a tier this build groups by. */
  readonly threat?: Threat;
  /** The wire's OWN token when it named a tier outside `THREAT_ORDER`. Never translated or merged. */
  readonly unknownThreat?: string;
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

/** The bucket a finding with no usable `threat` at all is drawn in. */
const UNTIERED = "untiered";

/**
 * One group this section draws, decided before a single node exists.
 *
 * `suffix` is what the group's test ids end with and what React keys on, so it must be unique per
 * bucket: the tier name, `untiered` for the plain bucket, and `untiered-<token>` for a token this
 * build cannot place.
 */
interface Bucket {
  readonly suffix: string;
  readonly label: string;
  readonly rows: readonly ListedFinding[];
  /** The tier whose palette the heading may wear. Absent for BOTH untiered kinds: no fourth hue. */
  readonly tone?: Threat;
}

/**
 * The groups of one page, in the ONLY order this build declares.
 *
 * HIGH, MEDIUM, LOW through `THREAT_ORDER`; then ONE bucket per unknown token, ascending by code
 * unit (not `localeCompare`, so the order is not a property of the reader's locale); then the plain
 * `sin tier` bucket LAST, because "the wire said nothing" is the least specific statement of the
 * three and belongs after the two that name something.
 *
 * Empty buckets are dropped HERE and nowhere else, which is what makes "a group is drawn only when
 * it has rows" one rule instead of five. Nothing is re-sorted inside a bucket: those rows keep the
 * producer's arrival order.
 */
function bucketsOf(findings: readonly ListedFinding[]): readonly Bucket[] {
  const buckets: Bucket[] = [];

  for (const threat of THREAT_ORDER) {
    const rows = findings.filter((finding) => finding.threat === threat);
    buckets.push({
      suffix: threat,
      label: ingestText("threatRow")(threat, rows.length),
      rows,
      tone: threat,
    });
  }

  // ONE BUCKET PER TOKEN, never one merged bucket: `CRITICAL` and `BLOCKER` are two different words
  // the producer published, and merging them would delete one of them from the screen.
  const tokens = [
    ...new Set(
      findings.flatMap((finding) =>
        finding.unknownThreat === undefined ? [] : [finding.unknownThreat],
      ),
    ),
  ].sort(compareCodeUnits);
  for (const token of tokens) {
    const rows = findings.filter((finding) => finding.unknownThreat === token);
    buckets.push({
      suffix: `${UNTIERED}-${token}`,
      label: ingestText("untieredTokenRow")(token, rows.length),
      rows,
    });
  }

  // THE PLAIN BUCKET, last: no `threat` and no token at all, which is the wire saying nothing.
  const unplaced = findings.filter(
    (finding) => finding.threat === undefined && finding.unknownThreat === undefined,
  );
  buckets.push({
    suffix: UNTIERED,
    label: ingestText("untieredRow")(unplaced.length),
    rows: unplaced,
  });

  return buckets.filter((bucket) => bucket.rows.length > 0);
}

/** Code-unit order, the way `a < b` compares: the order is NOT a property of the reader's locale. */
function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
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
        data-testid={dimensionFindingsToggleTestId(dimension)}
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
            THE BUCKETS, in the order `bucketsOf` declares and nothing else: HIGH, MEDIUM, LOW,
            then one bucket per unknown token ascending, then the plain `sin tier` last. Empty
            buckets are dropped before markup, so a stylesheet can hide a row but cannot move one,
            and the DOM order is what a screen reader reads and a copy-paste carries. The heading
            wears the tier hook ONLY when a tier is what it names.
          */}
          {bucketsOf(reading.findings).map((bucket) => (
            <div
              className="lint-findings__group"
              key={bucket.suffix}
              data-testid={testId(`group-${bucket.suffix}`)}
              data-threat-count={String(bucket.rows.length)}
            >
              {/*
                The bucket's word and the number of rows under it, composed by the texts module:
                `HIGH: 2` for a tier, `sin tier: 2` for the plain bucket, `sin tier (CRITICAL): 2`
                for a token this build cannot place. `data-threat` + `.lint-tier` is the SAME colour
                hook the strip's rows wear, and it sits on a TIERED heading only - there is no
                fourth hue, and reusing LOW's would assert a tier the payload never published.
              */}
              <h4
                className={
                  bucket.tone === undefined
                    ? "lint-findings__heading"
                    : "lint-tier lint-findings__heading"
                }
                data-testid={testId(`heading-${bucket.suffix}`)}
                {...(bucket.tone === undefined ? {} : { "data-threat": bucket.tone })}
              >
                {bucket.label}
              </h4>
              <ul className="lint-findings__rows">
                {bucket.rows.map((finding, index) => (
                  <FindingRow
                    // The producer's order is the list's identity here: two entries can share a
                    // rule and a message and still be two findings, so the position is part of
                    // the key.
                    key={`${bucket.suffix}:${index}:${finding.rule}`}
                    finding={finding}
                  />
                ))}
              </ul>
            </div>
          ))}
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
 *
 * ## The tier chip is HIGH's alone
 *
 * A row under the MEDIUM heading is already labelled MEDIUM by the group above it; a chip repeating
 * that on every row is exactly the noise this list was cleaned of. HIGH is the exception: it is the
 * tier a reader acts on, and it gets its own word on the row (`HIGH`, in TEXT - the channel that
 * survives a colourblind reader, a printout and a copy-paste) plus the stylesheet hook below.
 *
 * The key is `finding.threat`, the ONE field the producer publishes as a tier this build groups by.
 * It is NOT `rowTier(finding)`, which falls back to `unknownThreat` and then `untiered`: a `threat`
 * that is absent, blank or a token this build cannot place is a DECLARED row, and a chip there would
 * claim a tier the payload never published.
 */
function FindingRow({ finding }: { finding: ListedFinding }) {
  const location = locationOf(finding);
  return (
    <SpacedParts
      as="li"
      className="lint-findings__finding"
      data-testid={`${DIMENSION_FINDINGS_TESTID}-row`}
      data-rule={finding.rule}
      data-threat-row={rowTier(finding)}
    >
      {finding.threat === "HIGH" && (
        <span
          className="lint-findings__tier"
          data-tier-chip="HIGH"
          data-testid={testId("tier")}
        >
          {finding.threat}
        </span>
      )}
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
 * What a row declares about its own bucket: a tier, the plain untiered bucket, or the wire's token.
 *
 * A row with NO declared bucket used to be impossible, and the silence is exactly what let one odd
 * entry hide the list. So this attribute always carries a value, and `untiered` is one of them.
 */
function rowTier(finding: ListedFinding): string {
  return finding.threat ?? finding.unknownThreat ?? UNTIERED;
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
 *
 * `threat` gets THREE answers and only one of them can void the list (see `readTier`): a threat this
 * build groups by, a token it cannot place but KEEPS, or no tier at all. A value that is not even a
 * string is the one threat shape that is malformed.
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

  // A TIER THIS BUILD CANNOT PLACE IS NOT A MALFORMED ENTRY, and it is no reason to void the list.
  const tier = readTier(threat);
  if (tier === undefined) return undefined;

  if (file !== undefined && (typeof file !== "string" || file.trim() === "")) return undefined;
  if (line !== undefined && (typeof line !== "number" || !Number.isFinite(line))) return undefined;

  // Spread rather than `file: undefined`: with `exactOptionalPropertyTypes` an absent field and a
  // field set to `undefined` are different shapes, and the wire has no "present but null" location.
  return {
    rule,
    message,
    ...(tier.kind === "tier" ? { threat: tier.threat } : {}),
    ...(tier.kind === "unknown" ? { unknownThreat: tier.token } : {}),
    ...(typeof file === "string" ? { file } : {}),
    ...(typeof line === "number" ? { line } : {}),
  };
}

/** The three answers `readTier` can give about one entry's `threat` field. */
type TierReading =
  | { readonly kind: "tier"; readonly threat: Threat }
  | { readonly kind: "unknown"; readonly token: string }
  | { readonly kind: "none" };

/**
 * The bucket one entry's `threat` puts it in, or `undefined` when the value is not a tier slot at all.
 *
 * THREE FACTS, THREE ANSWERS. A threat this build groups by is a tier. A token outside
 * HIGH|MEDIUM|LOW is KEPT - it is the producer's own word, and it gets a bucket that names it, since
 * two distinct tokens must stay two buckets. Absent, `null` and blank are the wire saying nothing,
 * and all three get the plain bucket.
 *
 * A value that is not a string at all is a DIFFERENT fact: the wire declares a string here, so `12`
 * or an array is a shape this build cannot read, and the LIST is unreadable rather than shipped with
 * a guessed bucket. Missing tier and malformedness stay two things.
 */
function readTier(value: unknown): TierReading | undefined {
  if (value === undefined || value === null) return { kind: "none" };
  if (typeof value !== "string") return undefined;
  // Blank is the wire saying nothing, not a token: `sin tier (): 2` would claim a word nobody sent.
  if (value.trim() === "") return { kind: "none" };
  return isThreat(value) ? { kind: "tier", threat: value } : { kind: "unknown", token: value };
}

/** Whether a string is one of the threats this build groups by. */
function isThreat(value: string): value is Threat {
  return THREAT_ORDER.includes(value as Threat);
}
