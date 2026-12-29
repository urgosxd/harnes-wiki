import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  DIMENSION_FINDINGS_TESTID,
  FINDING_QUESTIONS_FIELD,
  DimensionFindings,
} from "./dimension-findings.tsx";
import { IngestJobView } from "./IngestJobView.tsx";
import { ingestText } from "../lib/ingest-texts.ts";
import type {
  DimensionFindingsPage,
  DimensionLintState,
  IngestJob,
  JobLintFinding,
  JobLintState,
} from "../lib/ingest.ts";

/**
 * WHAT THESE TESTS ARE ALLOWED TO CATCH
 *
 * The producer ships a per-dimension findings list, capped at 200 per dimension, and it DECLARES
 * what it left out. This section is where a declaration becomes a claim about the payload, so the
 * defects pinned here are the ones that turn a partial list into a false one:
 *
 *   - a list drawn in a different order than the producer's, or re-ranked inside a threat group;
 *   - a capped list drawn AS IF IT WERE WHOLE (the lie the truncation line exists to prevent);
 *   - a list whose length does not add up to the dimension's own count, drawn anyway;
 *   - an unreadable entry read as "no findings";
 *   - a dimension that reported findings and shipped no list, painted as an empty, clean one;
 *   - a dimension's list POURED on mount instead of requested (889 findings are not a page);
 *   - a REFUSAL given a door, so the user can open a sentence that says nothing to open;
 *   - a location invented, or `undefined` printed where the payload named no file;
 *   - a wire value translated, or a `severity` this box does not speak drawn on the threat axis.
 *
 * Every assertion reads the DOM through the public interface: `textContent`, `data-*` hooks and
 * test ids. Nothing here reaches into a module's internal state.
 */

const ID = DIMENSION_FINDINGS_TESTID;

/** One finding as the wire sends it, with only the field under test overridden. */
function finding(overrides: Partial<JobLintFinding> = {}): JobLintFinding {
  return {
    rule: "broken-citation",
    severity: "warning",
    threat: "HIGH",
    message: "Page cites a page that does not exist",
    ...overrides,
  };
}

/** One dimension's page as the producer publishes it: all three fields required. */
function page(overrides: Partial<DimensionFindingsPage> = {}): DimensionFindingsPage {
  return { findings: [], truncated: false, omittedCount: 0, ...overrides };
}

/**
 * One entry as the wire COULD send it with no usable `threat`, typed `unknown` on purpose.
 *
 * `JobLintFinding` now types `threat` as OPTIONAL (the producer emits untiered rules without it),
 * but the raw wire can still carry shapes that type does not promise — `null`, blank, a
 * non-string or an out-of-vocabulary token — so the fixture stays typed `unknown` on purpose.
 */
function untiered(overrides: Record<string, unknown> = {}): unknown {
  return {
    rule: "untiered-rule",
    severity: "warning",
    message: "the wire gave no tier",
    ...overrides,
  };
}

/** A page carrying entries this build cannot type, for the same reason as `untiered`. */
function rawPage(
  findings: readonly unknown[],
  overrides: Partial<DimensionFindingsPage> = {},
): unknown {
  return { findings, truncated: false, omittedCount: 0, ...overrides };
}

/** The section a dimension draws, or `null` when it drew none. */
function section(name: "wiki" | "kg" = "wiki"): HTMLElement | null {
  return document.querySelector(`[data-testid="${ID}-${name}"]`);
}

/** The rows of one section, in DOM order. */
function rows(root: HTMLElement): Element[] {
  return [...root.querySelectorAll(`[data-testid="${ID}-row"]`)];
}

/** The threat groups of one section, in DOM order. */
function groups(root: HTMLElement): Element[] {
  return [...root.querySelectorAll(`[data-testid^="${ID}-group-"]`)];
}

/** The rows any section drew: the refusal states draw no section at all, so this is document-wide. */
function anyRows(): Element[] {
  return [...document.querySelectorAll(`[data-testid="${ID}-row"]`)];
}

/** The threat groups any section drew. */
function anyGroups(): Element[] {
  return [...document.querySelectorAll(`[data-testid^="${ID}-group-"]`)];
}

/** The group headings of one section, in DOM order: they carry the tier word and the colour hook. */
function headings(root: HTMLElement): Element[] {
  return [...root.querySelectorAll(`[data-testid^="${ID}-heading-"]`)];
}

/**
 * The tier chip a ROW may wear, or `null` when it wears none.
 *
 * The chip is not every row's property: only a HIGH finding carries it, because only HIGH has
 * something to say on a row that the group it sits under has already said. A MEDIUM row inside the
 * MEDIUM group repeating "MEDIUM" is the noise this list was cleaned of.
 */
function chipOf(row: Element): Element | null {
  return row.querySelector(`[data-testid="${ID}-tier"]`);
}

/** A rendered section, failing loudly when the component drew nothing at all. */
function drawn(name: "wiki" | "kg" = "wiki"): HTMLElement {
  const root = section(name);
  if (root === null) throw new Error(`the ${name} section was not rendered`);
  return root;
}

/**
 * The control that opens one dimension's findings, or `null` when the section drew none.
 *
 * The list is REQUESTED, never poured, so every positive case below opens it first. And a refusal
 * has NO door at all - which is why the refusal cases assert this is null: a button that opens a
 * sentence saying there is nothing to open is worse than the sentence.
 */
function toggleOf(name: "wiki" | "kg" = "wiki"): HTMLElement | null {
  return document.querySelector(`[data-testid="${ID}-${name}-toggle"]`);
}

/** Opens a dimension's list and returns its section, failing loudly when there is no control. */
function open(name: "wiki" | "kg" = "wiki"): HTMLElement {
  const button = toggleOf(name);
  if (button === null) throw new Error(`the ${name} findings toggle was not rendered`);
  fireEvent.click(button);
  return drawn(name);
}

describe("DimensionFindings: the producer's order survives being grouped", () => {
  it("groups HIGH, MEDIUM, LOW and never re-sorts inside a group", () => {
    /*
      THE ORDER IS TWO RULES AT ONCE. Between groups it is descending threat (HIGH, MEDIUM, LOW).
      INSIDE a group it is the producer's, who ordered by threat, rule and file — re-sorting here
      would impose a ranking nobody published. So the fixture arrives with the groups INTERLEAVED
      and the rules within HIGH deliberately out of alphabetical order (`zulu`, then `alfa`): an
      implementation that groups by threat and then sorts by rule would pass a "groups are in
      order" assertion and fail this one.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={4}
        page={page({
          findings: [
            finding({ rule: "zulu-rule", threat: "LOW", message: "low first in arrival" }),
            finding({ rule: "zulu-high", threat: "HIGH", message: "high first" }),
            finding({ rule: "medium-rule", threat: "MEDIUM", message: "medium" }),
            finding({ rule: "alfa-high", threat: "HIGH", message: "high second" }),
          ],
        })}
      />,
    );

    const root = open();

    // The groups, in DOM order. `data-threat` is the palette hook and the group's own word, and it
    // sits on the HEADING: the rows below it stay body text.
    expect(headings(root).map((heading) => heading.getAttribute("data-threat"))).toEqual([
      "HIGH",
      "MEDIUM",
      "LOW",
    ]);
    expect(groups(root)).toHaveLength(3);

    // And the rows, in DOM order across the whole section: the producer's HIGH pair keeps its own
    // arrival order, then MEDIUM, then LOW.
    expect(rows(root).map((row) => row.getAttribute("data-rule"))).toEqual([
      "zulu-high",
      "alfa-high",
      "medium-rule",
      "zulu-rule",
    ]);
  });

  it("uses the existing tier hook for a group and never invents a palette", () => {
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={page({ findings: [finding({ threat: "MEDIUM" })] })}
      />,
    );

    open();
    const heading = screen.getByTestId(`${ID}-heading-MEDIUM`);
    // `data-threat` + `.lint-tier` is the SAME hook the strip and the boxes already wear: findings
    // live on the threat axis, so they reuse it instead of adding a third palette.
    expect(heading.getAttribute("data-threat")).toBe("MEDIUM");
    expect(heading.classList.contains("lint-tier")).toBe(true);
    // The group's heading carries the tier word and its count, quoted.
    expect(heading.textContent).toBe(ingestText("threatRow")("MEDIUM", 1));
    // The colour hook sits on the HEADING only: a finding is not its threat, so the row does not
    // wear `data-threat` and cannot be painted by the tier palette.
    expect(rows(drawn())[0]?.hasAttribute("data-threat")).toBe(false);
  });

  it("keeps the group order and the arrival order on a mixed page", () => {
    // One mixed page, drawn unchanged: HIGH before MEDIUM before LOW, and inside each group the
    // producer's arrival order — `zeta` before `alpha` even though a sort would invert them.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={5}
        page={page({
          findings: [
            finding({ rule: "zeta", threat: "HIGH" }),
            finding({ rule: "alpha", threat: "HIGH" }),
            finding({ rule: "mike", threat: "MEDIUM" }),
            finding({ rule: "bravo", threat: "MEDIUM" }),
            finding({ rule: "lima", threat: "LOW" }),
          ],
        })}
      />,
    );

    const root = open();
    expect(headings(root).map((heading) => heading.getAttribute("data-threat"))).toEqual([
      "HIGH",
      "MEDIUM",
      "LOW",
    ]);
    expect(rows(root).map((row) => row.getAttribute("data-rule"))).toEqual([
      "zeta",
      "alpha",
      "mike",
      "bravo",
      "lima",
    ]);
  });
});

describe("DimensionFindings: the tier chip belongs to HIGH rows, and only to them", () => {
  it("S1: a HIGH row says HIGH as TEXT, and says it before the rule", () => {
    /*
      THE WORD IS THE POINT, NOT THE COLOUR. A reader who cannot see the hue, a copy-paste and a
      screen reader all get "HIGH" from `textContent`: the tier is a word on the row, and the chip's
      paint is a second, redundant channel over it.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={page({
          findings: [
            finding({ rule: "broken-citation", threat: "HIGH", message: "no such page" }),
          ],
        })}
      />,
    );

    const row = rows(open())[0];
    if (row === undefined) throw new Error("the HIGH row was not rendered");
    const chip = chipOf(row);
    expect(chip?.textContent).toBe("HIGH");
    // Reading order, asserted on the text a copy-paste carries: the tier comes first, then the rule.
    expect(row.textContent?.startsWith("HIGH broken-citation")).toBe(true);
    const rule = row.querySelector(".lint-findings__rule");
    if (rule === null) throw new Error("the rule part was not rendered");
    expect(
      (chip?.compareDocumentPosition(rule) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("S2: a MEDIUM row wears NO chip, not even the word it sits under", () => {
    /*
      MEDIUM AND LOW ARE ALREADY LABELLED BY THEIR HEADING. A chip repeating "MEDIUM" on every row
      of the MEDIUM group is the noise that was just removed from this list, so it is not drawn - and
      the row's text starts at the rule, not at a tier word.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={page({
          findings: [finding({ rule: "medium-rule", threat: "MEDIUM", message: "medium row" })],
        })}
      />,
    );

    const row = rows(open())[0];
    if (row === undefined) throw new Error("the MEDIUM row was not rendered");
    expect(chipOf(row)).toBeNull();
    expect(row.querySelector("[data-tier-chip]")).toBeNull();
    expect(row.textContent?.startsWith("MEDIUM")).toBe(false);
    expect(row.textContent?.startsWith("medium-rule")).toBe(true);
  });

  it("S3: the chip carries the stable hook the stylesheet targets", () => {
    /*
      THE COLOUR IS NOT WHAT A TEST CAN SEE HERE. jsdom applies no stylesheet, so what is pinned is
      the CONTRACT: an attribute and a class on the chip, and the CSS rule that keys on them.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={page({ findings: [finding({ rule: "hooked", threat: "HIGH", message: "high row" })] })}
      />,
    );

    const row = rows(open())[0];
    if (row === undefined) throw new Error("the HIGH row was not rendered");
    const chip = chipOf(row);
    expect(chip?.getAttribute("data-tier-chip")).toBe("HIGH");
    expect(chip?.classList.contains("lint-findings__tier")).toBe(true);
    // The row keeps `data-threat-row` as its own statement, and never borrows `data-threat`: that
    // hook is the palette's and it stays on the heading (see the grouping tests above).
    expect(row.getAttribute("data-threat-row")).toBe("HIGH");
    expect(row.hasAttribute("data-threat")).toBe(false);
  });

  it("a tier this build cannot place gets no chip: only the three tiers it groups by have one", () => {
    /*
      `CRITICAL` and a blank `threat` are DECLARED rows, not HIGH ones. A chip here would claim a
      tier the producer never published, which is the same defect the buckets refuse.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={2}
        page={rawPage([
          untiered({ rule: "critical-rule", threat: "CRITICAL" }),
          untiered({ rule: "blank-rule", threat: "" }),
        ])}
      />,
    );

    for (const row of rows(open())) {
      expect(chipOf(row)).toBeNull();
    }
  });
});

describe("DimensionFindings: a finding with no placeable tier is DECLARED, never LOW", () => {
  /*
    THE DEFECT THIS DESCRIBE EXISTS FOR. A real job carries 889 findings in the wiki; an entry whose
    `threat` this build could not place used to make the WHOLE list unreadable, so one odd row hid
    the other 888. A tier a build cannot place is now DECLARED, after LOW and counted like its
    siblings - and never softened into LOW, because LOW is a tier the payload did not publish for it.

    TWO BUCKETS, NOT ONE: absent/`null`/blank is the plain `sin tier` bucket, while a token the wire
    DID publish gets its own bucket that names it. Merging `CRITICAL` into the plain bucket would
    delete the only word the producer said about that row's tier.
  */
  it("draws the untiered bucket after LOW, with its own label and its own count", () => {
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={3}
        page={rawPage([
          finding({ rule: "high-one", threat: "HIGH", message: "a high finding" }),
          finding({ rule: "low-one", threat: "LOW", message: "a low finding" }),
          untiered({ rule: "no-tier", message: "the wire left this one untiered" }),
        ])}
      />,
    );

    const root = open();

    // THE ORDER, from the DOM: the three tiers this build groups by, then the declared bucket. A
    // bucket drawn between them, or `order:` in a stylesheet, would move what a screen reader reads.
    expect(groups(root).map((group) => group.getAttribute("data-testid"))).toEqual([
      `${ID}-group-HIGH`,
      `${ID}-group-LOW`,
      `${ID}-group-untiered`,
    ]);

    // Its heading wears the module's own label and the same `name: count` shape as its siblings.
    const heading = screen.getByTestId(`${ID}-heading-untiered`);
    expect(heading.textContent).toBe(ingestText("untieredRow")(1));
    expect(heading.textContent).toBe("sin tier: 1");
    // And no palette: there is no fourth hue, so the heading carries no tier colour hook.
    expect(heading.hasAttribute("data-threat")).toBe(false);
    expect(screen.getByTestId(`${ID}-group-untiered`).getAttribute("data-threat-count")).toBe("1");

    // The row lives INSIDE that bucket and declares which one it landed in.
    const unplaced = rows(root).find((row) => row.getAttribute("data-rule") === "no-tier");
    expect(unplaced).toBeDefined();
    expect(unplaced?.getAttribute("data-threat-row")).toBe("untiered");
    expect(screen.getByTestId(`${ID}-group-untiered`).contains(unplaced ?? null)).toBe(true);
  });

  it("counts only its own rows, so the bucket never borrows a sibling's number", () => {
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={4}
        page={rawPage([
          finding({ rule: "high-one", threat: "HIGH" }),
          finding({ rule: "high-two", threat: "HIGH" }),
          untiered({ rule: "unplaced-one" }),
          untiered({ rule: "unplaced-two" }),
        ])}
      />,
    );

    open();
    expect(screen.getByTestId(`${ID}-heading-untiered`).textContent).toBe(
      ingestText("untieredRow")(2),
    );
    expect(screen.getByTestId(`${ID}-heading-untiered`).textContent).toBe("sin tier: 2");
    expect(screen.getByTestId(`${ID}-group-untiered`).getAttribute("data-threat-count")).toBe("2");
    expect(screen.getByTestId(`${ID}-heading-HIGH`).textContent).toBe(
      ingestText("threatRow")("HIGH", 2),
    );
  });

  it("never renders an absent threat under LOW", () => {
    /*
      THE GUARD. Defaulting an untiered finding to LOW would be a claim the payload never made -
      the wire said nothing about this row's threat - and it would quietly move a row into the tier
      that reads as the mildest one. So the LOW bucket must not exist at all here: no heading, no
      group, no row claiming that tier.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={2}
        page={rawPage([
          finding({ rule: "high-one", threat: "HIGH" }),
          untiered({ rule: "no-tier-at-all" }),
        ])}
      />,
    );

    const root = open();
    expect(screen.queryByTestId(`${ID}-group-LOW`)).toBeNull();
    expect(screen.queryByTestId(`${ID}-heading-LOW`)).toBeNull();
    expect(rows(root).map((row) => row.getAttribute("data-threat-row"))).toEqual([
      "HIGH",
      "untiered",
    ]);
    // Both listed rows are still drawn, one bucket each: declared, not withheld.
    expect(rows(root)).toHaveLength(2);
    expect(groups(root)).toHaveLength(2);
  });

  it("reads a tier from a newer build as its own bucket, with the token on screen", () => {
    // `CRITICAL` is not a malformed entry: it is an entry whose tier this build cannot place. The
    // list stays readable, and the token the producer published reaches the screen instead of being
    // merged away - the heading NAMES it, so an operator can see what the wire actually said.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={2}
        page={rawPage([
          finding({ rule: "known", threat: "MEDIUM" }),
          untiered({ rule: "future-tier", threat: "CRITICAL" }),
        ])}
      />,
    );

    const root = open();
    expect(screen.queryByTestId(`${ID}-unreadable`)).toBeNull();
    expect(rows(root)).toHaveLength(2);

    // Its OWN group, whose test id and heading both carry the token verbatim.
    const group = screen.getByTestId(`${ID}-group-untiered-CRITICAL`);
    expect(group.getAttribute("data-threat-count")).toBe("1");
    const heading = screen.getByTestId(`${ID}-heading-untiered-CRITICAL`);
    expect(heading.textContent).toBe(ingestText("untieredTokenRow")("CRITICAL", 1));
    expect(heading.textContent).toBe("sin tier (CRITICAL): 1");
    // No palette invented for it: there is no fourth hue.
    expect(heading.hasAttribute("data-threat")).toBe(false);

    // A present token is NOT the plain bucket: nothing here was left untiered silently.
    expect(screen.queryByTestId(`${ID}-group-untiered`)).toBeNull();
    expect(screen.getByTestId(`${ID}-group-untiered-CRITICAL`).contains(
      rows(root).find((row) => row.getAttribute("data-rule") === "future-tier") ?? null,
    )).toBe(true);
    expect(rows(root).map((row) => row.getAttribute("data-threat-row"))).toEqual([
      "MEDIUM",
      "CRITICAL",
    ]);
  });

  it("draws two distinct unknown tokens as two groups, in code-unit order, plain bucket last", () => {
    /*
      MERGING TWO TOKENS WOULD DELETE ONE OF THEM. `CRITICAL` and `BLOCKER` are two different words
      from the producer, so they get two headings and two counts; the arrival order here is
      deliberately not the group order (`CRITICAL`, then the plain row, then `BLOCKER`), and the
      order that must survive is the DECLARED one: LOW, then the tokens ascending by code unit, then
      the plain `sin tier` bucket last.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={5}
        page={rawPage([
          untiered({ rule: "critical-one", threat: "CRITICAL" }),
          untiered({ rule: "plain-one" }),
          untiered({ rule: "blocker-one", threat: "BLOCKER" }),
          untiered({ rule: "blocker-two", threat: "BLOCKER" }),
          finding({ rule: "low-one", threat: "LOW" }),
        ])}
      />,
    );

    const root = open();
    expect(groups(root).map((group) => group.getAttribute("data-testid"))).toEqual([
      `${ID}-group-LOW`,
      `${ID}-group-untiered-BLOCKER`,
      `${ID}-group-untiered-CRITICAL`,
      `${ID}-group-untiered`,
    ]);
    // Each heading counts its OWN rows, and each row stays in the bucket it arrived in.
    expect(headings(root).map((heading) => heading.textContent)).toEqual([
      ingestText("threatRow")("LOW", 1),
      ingestText("untieredTokenRow")("BLOCKER", 2),
      ingestText("untieredTokenRow")("CRITICAL", 1),
      ingestText("untieredRow")(1),
    ]);
    expect(rows(root).map((row) => row.getAttribute("data-rule"))).toEqual([
      "low-one",
      "blocker-one",
      "blocker-two",
      "critical-one",
      "plain-one",
    ]);
  });

  const PLAIN_UNPLACEABLE: Array<[shape: string, threat: unknown]> = [
    ["an absent threat", undefined],
    ["a null threat", null],
    ["a blank threat", ""],
    ["a whitespace-only threat", "   "],
  ];

  for (const [shape, threat] of PLAIN_UNPLACEABLE) {
    it(`declares ${shape} in the plain untiered bucket` , () => {
      render(
        <DimensionFindings
          dimension="wiki"
          findingCount={2}
          page={rawPage([
            finding({ rule: "tiered", threat: "HIGH" }),
            untiered({ rule: "unplaced", threat }),
          ])}
        />,
      );

      const root = open();
      expect(screen.queryByTestId(`${ID}-unreadable`)).toBeNull();
      expect(rows(root)).toHaveLength(2);
      expect(groups(root)).toHaveLength(2);
      expect(screen.getByTestId(`${ID}-heading-untiered`).textContent).toBe(
        ingestText("untieredRow")(1),
      );
    });
  }

  const UNKNOWN_TOKENS = ["CRITICAL", "high"];

  for (const token of UNKNOWN_TOKENS) {
    it(`declares an unknown token \`${token}\` in a bucket that names it`, () => {
      // A token outside HIGH|MEDIUM|LOW is kept and stated, never translated, lowercased or merged
      // into the plain bucket: it is the only thing the producer said about this row's tier.
      render(
        <DimensionFindings
          dimension="wiki"
          findingCount={2}
          page={rawPage([
            finding({ rule: "tiered", threat: "HIGH" }),
            untiered({ rule: "unplaced", threat: token }),
          ])}
        />,
      );

      const root = open();
      expect(screen.queryByTestId(`${ID}-unreadable`)).toBeNull();
      expect(rows(root)).toHaveLength(2);
      expect(screen.getByTestId(`${ID}-heading-untiered-${token}`).textContent).toBe(
        ingestText("untieredTokenRow")(token, 1),
      );
      expect(screen.queryByTestId(`${ID}-group-untiered`)).toBeNull();
    });
  }

  it("draws no untiered bucket and no empty heading when every finding has a tier", () => {
    // A bucket of zero is not drawn, exactly like the three tiers: an empty `sin tier` heading under
    // a list of tiered findings would announce a category nobody is in.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={2}
        page={page({
          findings: [finding({ rule: "a", threat: "HIGH" }), finding({ rule: "b", threat: "LOW" })],
        })}
      />,
    );

    const root = open();
    expect(screen.queryByTestId(`${ID}-group-untiered`)).toBeNull();
    expect(screen.queryByTestId(`${ID}-heading-untiered`)).toBeNull();
    expect(headings(root)).toHaveLength(2);
    expect(root.textContent ?? "").not.toContain("sin tier");
  });
});

describe("DimensionFindings: a capped page declares itself", () => {
  it("counts the dimension's total, never the producer's cap constant", () => {
    /*
      THE CAP AND THE TOTAL ARE DIFFERENT NUMBERS, SO THE FIXTURE MUST NOT BE ABLE TO CONFUSE THEM.
      A page of two entries on a 200-finding dimension pins `2 de 200` — and the producer's cap
      constant is ALSO 200, so an implementation that printed the cap instead of the counted total
      passes that fixture unchanged. Here the total (40) differs from the cap in both numerals, so
      only the counted total can produce the expected sentence.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={40}
        page={page({
          findings: [
            finding({ rule: "first" }),
            finding({ rule: "second" }),
            finding({ rule: "third" }),
          ],
          truncated: true,
          omittedCount: 37,
        })}
      />,
    );

    open();
    // `toBe` on the composed sentence, not a substring: the whole line is pinned.
    expect(screen.getByTestId(`${ID}-truncation`).textContent).toBe(
      ingestText("dimensionFindingsTruncated")(3, 40),
    );
    // And the rows themselves are still drawn: declared, not withheld.
    expect(rows(drawn())).toHaveLength(3);
  });

  it("states 200 of 250 for a page that hit the cap on a larger dimension", () => {
    /*
      The OTHER end of the same discrimination: here the SHOWN count is the cap (200) and the total
      (250) is not, so a hardcoded 200 in the total slot fails while the counted total passes.
    */
    const findings = Array.from({ length: 200 }, (_, index) =>
      finding({ rule: `rule-${index}` }),
    );
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={250}
        page={page({ findings, truncated: true, omittedCount: 50 })}
      />,
    );

    open();
    expect(screen.getByTestId(`${ID}-truncation`).textContent).toBe(
      ingestText("dimensionFindingsTruncated")(200, 250),
    );
  });

  it("refuses a page the producer calls truncated while omitting nothing", () => {
    /*
      DIRECTION ONE OF THE CONTRADICTION. `truncated` and `omittedCount` are two statements about
      ONE fact, and the producer's own definition makes `truncated === (omittedCount > 0)`. A page
      that calls itself truncated and omits nothing is therefore internally inconsistent, and the
      sentence it would produce — `mostrando 3 de 3` — contradicts itself and teaches a reader to
      skip the very line that matters. Doctrine for an inconsistent payload: DECLARE it, never draw
      it.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={3}
        page={page({
          findings: [finding({ rule: "a" }), finding({ rule: "b" }), finding({ rule: "c" })],
          truncated: true,
          omittedCount: 0,
        })}
      />,
    );

    expect(anyRows()).toHaveLength(0);
    expect(anyGroups()).toHaveLength(0);
    expect(screen.getByTestId(`${ID}-unreadable`).textContent).toBe(
      ingestText("dimensionFindingsUnreadable"),
    );
    expect(screen.queryByTestId(`${ID}-truncation`)).toBeNull();
    // The self-contradicting line is nowhere on the page, in either numeral.
    expect(document.body.textContent ?? "").not.toMatch(/mostrando \d+ de \d+/);
  });

  it("refuses a page that omits entries without calling itself truncated", () => {
    // DIRECTION TWO, and the SAME policy: `omittedCount: 2` with `truncated: false` contradicts
    // itself exactly as much as the first direction, so it gets the same answer instead of a
    // second reading of the same pair of fields.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={3}
        page={page({ findings: [finding({ rule: "only" })], truncated: false, omittedCount: 2 })}
      />,
    );

    expect(anyRows()).toHaveLength(0);
    expect(anyGroups()).toHaveLength(0);
    expect(screen.getByTestId(`${ID}-unreadable`).textContent).toBe(
      ingestText("dimensionFindingsUnreadable"),
    );
    expect(screen.queryByTestId(`${ID}-truncation`)).toBeNull();
    expect(document.body.textContent ?? "").not.toMatch(/mostrando \d+ de \d+/);
  });

  it("says nothing about truncation for a whole page", () => {
    // No flag and no omissions: a truncation notice about a list nobody truncated teaches a
    // reader to skip the line that matters.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={2}
        page={page({ findings: [finding({ rule: "a" }), finding({ rule: "b" })] })}
      />,
    );

    open();
    expect(screen.queryByTestId(`${ID}-truncation`)).toBeNull();
    expect(rows(drawn())).toHaveLength(2);
  });
});

describe("DimensionFindings: a list that does not add up is not drawn", () => {
  it("refuses the list and names both numbers when the length does not close", () => {
    /*
      THE CLIENT'S OWN INVARIANT: `findings.length + omittedCount === byDimension[dim].findingCount`.
      Here the dimension reports five and the page accounts for two. Drawing the two rows would
      publish a list that contradicts the count directly above it, so NOTHING is drawn and both
      numbers are named: a wrong list is worse than a declared gap.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={5}
        page={page({ findings: [finding({ rule: "a" }), finding({ rule: "b" })], omittedCount: 0 })}
      />,
    );

    // No section, no rows and no groups: half a list is the shape of a claim this build cannot make.
    expect(anyRows()).toHaveLength(0);
    expect(anyGroups()).toHaveLength(0);

    const said = screen.getByTestId(`${ID}-mismatch`);
    expect(said.textContent).toBe(ingestText("dimensionFindingsMismatch")(2, 5));
    // Both numbers, in digits, in one sentence.
    expect(said.textContent).toContain("2");
    expect(said.textContent).toContain("5");
    // And it is an alert, not a quiet note.
    expect(said.getAttribute("role")).toBe("alert");
  });

  it("names the counted sum when the omissions overshoot the reported count", () => {
    // Two shown plus two omitted is FOUR, and the dimension reports five: the page accounts for a
    // different number than the one above it, and the sentence names the sum it counted and the
    // reported total, so a reader can see which side is short.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={5}
        page={page({
          findings: [finding({ rule: "a" }), finding({ rule: "b" })],
          truncated: true,
          omittedCount: 2,
        })}
      />,
    );

    expect(anyRows()).toHaveLength(0);
    expect(anyGroups()).toHaveLength(0);
    const said = screen.getByTestId(`${ID}-mismatch`);
    expect(said.textContent).toBe(ingestText("dimensionFindingsMismatch")(4, 5));
    expect(said.getAttribute("role")).toBe("alert");
    expect(screen.queryByTestId(`${ID}-truncation`)).toBeNull();
  });

  it("counts the omissions as part of the list's own total", () => {
    // Three shown plus two omitted is five, which is what the dimension reported: this one CLOSES,
    // so the rows are drawn and only the truncation line speaks.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={5}
        page={page({
          findings: [
            finding({ rule: "a" }),
            finding({ rule: "b" }),
            finding({ rule: "c" }),
          ],
          truncated: true,
          omittedCount: 2,
        })}
      />,
    );

    const root = open();
    expect(rows(root)).toHaveLength(3);
    expect(screen.queryByTestId(`${ID}-mismatch`)).toBeNull();
  });
});

describe("DimensionFindings: an unreadable entry makes the whole list unreadable", () => {
  /*
    One row this build cannot read spoils the LIST, not the row: the remaining rows would be a
    subset presented as the payload's, and the missing one is indistinguishable from a finding the
    producer never reported. So the dimension declares the list unreadable and claims nothing —
    while the totals ABOVE it (drawn by the box) stay exactly as they were.
  */
  const MALFORMED: Array<[shape: string, entry: unknown]> = [
    ["not an object", "broken-citation"],
    ["a null entry", null],
    ["an array", [{ rule: "broken-citation", message: "m" }]],
    ["no rule", { message: "m", threat: "HIGH" }],
    ["a blank rule", { rule: "   ", message: "m", threat: "HIGH" }],
    ["no message", { rule: "broken-citation", threat: "HIGH" }],
    ["a numeric message", { rule: "broken-citation", message: 7, threat: "HIGH" }],
    /*
      A THREAT SLOT THAT IS NOT EVEN A TIER IS STILL STRUCTURAL. `CRITICAL` used to be in this list
      and is not anymore: a string outside HIGH|MEDIUM|LOW is now the DECLARED untiered bucket (see
      the describe above), so it no longer voids the list. What still voids it is a value that
      cannot be a tier at all - a number, an array - because that is a shape this build cannot read
      as the wire's `threat` string, which is a different fact from the wire naming an unknown one.
    */
    ["a numeric threat", { rule: "broken-citation", message: "m", threat: 12 }],
    ["an array threat", { rule: "broken-citation", message: "m", threat: ["HIGH"] }],
    ["a non-string file", { rule: "broken-citation", message: "m", threat: "HIGH", file: 12 }],
    [
      "an unusable line",
      { rule: "broken-citation", message: "m", threat: "HIGH", file: "a.md", line: "12" },
    ],
  ];

  for (const [shape, entry] of MALFORMED) {
    it(`declares the list unreadable for ${shape}`, () => {
      render(
        <DimensionFindings
          dimension="wiki"
          findingCount={2}
          page={{
            findings: [
              finding({ rule: "readable-one" }),
              entry,
              finding({ rule: "readable-two" }),
            ] as readonly JobLintFinding[],
            truncated: false,
            omittedCount: 0,
          }}
        />,
      );

      expect(anyRows()).toHaveLength(0);
      expect(anyGroups()).toHaveLength(0);
      expect(screen.getByTestId(`${ID}-unreadable`).textContent).toBe(
        ingestText("dimensionFindingsUnreadable"),
      );
      expect(screen.queryByTestId(`${ID}-truncation`)).toBeNull();
      // Malformedness is NOT missing tier: no bucket is invented for a shape nobody can read.
      expect(screen.queryByTestId(`${ID}-group-untiered`)).toBeNull();
    });
  }

  it("declares a page whose omission count cannot be a count", () => {
    // `-1` is not "a few fewer than nothing": a negative omission makes the page's own total
    // incomputable, so the page is unreadable rather than trusted - and no `mostrando N de N` is
    // invented out of it.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={{ findings: [finding()], truncated: true, omittedCount: -1 }}
      />,
    );

    expect(anyRows()).toHaveLength(0);
    expect(anyGroups()).toHaveLength(0);
    expect(screen.getByTestId(`${ID}-unreadable`).textContent).toBe(
      ingestText("dimensionFindingsUnreadable"),
    );
    expect(screen.queryByTestId(`${ID}-truncation`)).toBeNull();
  });

  it("declares a page whose own flags cannot be read", () => {
    // `omittedCount` is what makes the total computable: a page that hides it cannot be checked
    // against the dimension's count, so it is unreadable rather than trusted.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={{ findings: [finding()], truncated: "yes", omittedCount: 0 }}
      />,
    );

    expect(anyRows()).toHaveLength(0);
    expect(screen.getByTestId(`${ID}-unreadable`).textContent).toBe(
      ingestText("dimensionFindingsUnreadable"),
    );
  });
});

describe("DimensionFindings: a dimension that reported findings and shipped no list", () => {
  it("says the list is not in this payload, and never draws an empty one", () => {
    /*
      THE ABSENCE THAT MATTERS. An empty list drawn under "it found 3" reads as "three findings,
      none worth listing". The truth is that this payload carries no list at all, so the sentence
      says so, with the count the dimension reported.
    */
    render(<DimensionFindings dimension="wiki" findingCount={3} page={undefined} />);

    expect(anyRows()).toHaveLength(0);
    expect(anyGroups()).toHaveLength(0);
    const said = screen.getByTestId(`${ID}-absent`);
    expect(said.textContent).toBe(ingestText("dimensionFindingsNotInPayload")(3));
    expect(said.textContent).toContain("3 findings");
  });

  it("says it per dimension at the call site, and only for the dimension that has findings", () => {
    // The page exists for the KG and names nothing for the wiki: the two boxes must not borrow one
    // another's list, and the wiki's own count decides its sentence.
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 3,
            findingsByThreat: { HIGH: 3 },
            byDimension: {
              wiki: dim({ findingCount: 2, findingsByThreat: { HIGH: 2 } }),
              kg: dim({ findingCount: 1, findingsByThreat: { HIGH: 1 } }),
            },
            findingsByDimension: {
              kg: page({ findings: [finding({ rule: "kg-only", message: "kg finding" })] }),
            },
          }),
        })}
      />,
    );

    expect(screen.getByTestId(`${ID}-absent`).textContent).toBe(
      ingestText("dimensionFindingsNotInPayload")(2),
    );
    expect(rows(open("kg")).map((row) => row.getAttribute("data-rule"))).toEqual(["kg-only"]);
  });

  it("draws nothing at all for a dimension that found nothing", () => {
    // `findingCount: 0` is a measurement of zero: no list, no empty heading, not even a wrapper.
    const absent = render(<DimensionFindings dimension="wiki" findingCount={0} page={undefined} />);
    expect(absent.container.innerHTML).toBe("");
    absent.unmount();

    // And a page that says zero in its own way is the same fact: nothing to draw.
    const emptyPage = render(
      <DimensionFindings dimension="wiki" findingCount={0} page={page({ findings: [] })} />,
    );
    expect(emptyPage.container.innerHTML).toBe("");

    // And a page that DOES carry entries is still nothing to draw: a measured zero needs no list,
    // and drawing one would contradict the count right above it.
    const nonEmptyPage = render(
      <DimensionFindings dimension="wiki" findingCount={0} page={page({ findings: [finding()] })} />,
    );
    expect(nonEmptyPage.container.innerHTML).toBe("");
  });
});

describe("DimensionFindings: the location is composed, never invented", () => {
  it("prints file alone when the payload names no line, and never the word undefined", () => {
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={page({ findings: [finding({ rule: "a", message: "m", file: "web/docs/a.md" })] })}
      />,
    );

    const row = rows(open())[0] as HTMLElement;
    expect(row.querySelector(`[data-testid="${ID}-location"]`)?.textContent).toBe("web/docs/a.md");
    // A placeholder would be a location nobody published; `undefined` would be the payload leaking.
    expect(row.textContent).not.toMatch(/undefined/);
    expect(row.textContent).not.toContain(":");
  });

  it("prints file:line when the payload names a finite line", () => {
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={page({
          findings: [finding({ rule: "a", message: "m", file: "web/docs/a.md", line: 12 })],
        })}
      />,
    );

    expect(rows(open())[0]?.querySelector(`[data-testid="${ID}-location"]`)?.textContent).toBe(
      "web/docs/a.md:12",
    );
  });

  it("prints no location element at all when the payload names no file", () => {
    // The finding carries no `file`: there is nothing to compose, and a placeholder would be a
    // location the payload never published.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={page({ findings: [finding({ rule: "a", message: "m", line: 12 })] })}
      />,
    );

    const root = open();
    expect(root.querySelector(`[data-testid="${ID}-location"]`)).toBeNull();
    expect(rows(root)[0]?.textContent).not.toMatch(/undefined/);
    // The line alone is NOT a location: a number with no file names nothing.
    expect(rows(root)[0]?.textContent).not.toContain("12");
  });
});

describe("DimensionFindings: wire values reach the screen verbatim", () => {
  it("draws rule, message and location exactly as the payload sent them, and no severity", () => {
    /*
      THE GLOSSARY, ON THE THREAT AXIS. `rule` is an identifier, `message` is the producer's
      sentence and the location is composed from `file` + `line` — all three reach the row
      byte-identical. `severity` is DELIBERATELY NOT DRAWN: this box speaks `threat`, the corpus
      panel speaks severity, and a row mixing the two axes would ask a reader to compare counts
      nobody compared. `toBe` on the whole row is the strongest form of that: any extra word, any
      translated value, any invented label fails here.

      THE ONE WORD THE ROW ADDS IS THE TIER IT ALREADY HAS. This fixture is HIGH, so the row opens
      with the chip's `HIGH` - the payload's own token, not a translation - and everything after it
      is the producer's text untouched.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={page({
          findings: [
            finding({
              rule: "broken-citation",
              severity: "warning",
              threat: "HIGH",
              message: "Links to a page that does not exist",
              file: "web/docs/a.md",
              line: 12,
            }),
          ],
        })}
      />,
    );

    const row = rows(open())[0] as HTMLElement;
    expect(row.textContent).toBe(
      "HIGH broken-citation Links to a page that does not exist web/docs/a.md:12",
    );
    expect(row.getAttribute("data-rule")).toBe("broken-citation");
    // No Spanish rendering of a wire value, and no severity hook or word anywhere in the section.
    const root = drawn();
    expect(root.querySelector("[data-severity]")).toBeNull();
    expect(root.innerHTML).not.toContain("warning");
    expect(root.innerHTML).not.toContain("advertencia");
    expect(root.innerHTML).not.toContain("hallazgo");
  });

  it("never reads severity, so a nonsense severity cannot spoil the list", () => {
    /*
      `severity` is not drawn, not validated and not a hook, so a field nobody reads must not be
      able to make a list unreadable either: two entries carrying values that are not even
      severity-shaped are still two rows.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={2}
        page={{
          findings: [
            { rule: "a", message: "m", threat: "HIGH", severity: { not: "a severity" } },
            { rule: "b", message: "m", threat: "LOW", severity: 4242 },
          ],
          truncated: false,
          omittedCount: 0,
        }}
      />,
    );

    expect(rows(open()).map((row) => row.getAttribute("data-rule"))).toEqual(["a", "b"]);
    expect(anyGroups()).toHaveLength(2);
    expect(screen.queryByTestId(`${ID}-unreadable`)).toBeNull();
  });
});

describe("DimensionFindings: what the surface says about the cap, and what it no longer says", () => {
  it("replaces the sentence that said the per-rule detail was not exposed", () => {
    /*
      THE LINE THIS DELIVERY INVALIDATES, asserted as GONE with its own bytes: the workspace used
      to say the per-rule detail was not exposed per job, and the list is now on screen. The
      literal lives here on purpose — reading it back from the module would make the assertion
      follow any future edit to the module instead of pinning what stopped being true.
    */
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 1,
            findingsByThreat: { HIGH: 1 },
            byDimension: { wiki: dim({ findingCount: 1, findingsByThreat: { HIGH: 1 } }), kg: kg() },
            findingsByDimension: { wiki: page({ findings: [finding()] }) },
          }),
        })}
      />,
    );

    const text = document.body.textContent ?? "";
    expect(text).not.toContain(
      "El detalle por regla no se expone por trabajo; aquí solo se informan los totales anteriores.",
    );
    // And the replacement says what is now true: the list is on screen, the producer caps it at
    // 200 per dimension and declares what it omitted, and an entry locates itself with file+line.
    const replaced = ingestText("lintPerRuleDetail");
    expect(text).toContain(replaced);
    expect(replaced).toContain("200");
    expect(replaced).toContain("file");
    expect(replaced).toContain("line");
    // The list itself is on screen, so the sentence and the rows agree.
    expect(rows(open("wiki"))).toHaveLength(1);
  });

  it("still links nowhere from the note", () => {
    // The note is a statement, not a control: it sends the reader to the boxes below, and a link
    // would promise a page this build does not have.
    render(
      <IngestJobView
        job={job({ lint: lint({ findingCount: 1, findingsByThreat: { HIGH: 1 } }) })}
      />,
    );

    expect(screen.getByTestId("lint-strip").querySelector("a")).toBeNull();
  });
});

describe("DimensionFindings: the list is requested, never poured", () => {
  /**
   * THE SHAPE A REAL JOB HAS: 889 findings in the wiki, of which the producer's page carries the
   * 200 it caps at and declares the other 689 omitted. That is exactly why dumping the list by
   * default is another way of showing nothing: the box would push a page of rows nobody asked for
   * into the middle of the panel.
   */
  const CAP = 200;
  const TOTAL = 889;
  const REAL_FINDINGS = Array.from({ length: CAP }, (_, index) =>
    finding({ rule: `rule-${index}`, threat: index % 2 === 0 ? "HIGH" : "LOW" }),
  );
  function realPage(): DimensionFindingsPage {
    return page({ findings: REAL_FINDINGS, truncated: true, omittedCount: TOTAL - CAP });
  }

  it("draws no list node on mount and draws the whole reading on the first click", () => {
    render(<DimensionFindings dimension="wiki" findingCount={TOTAL} page={realPage()} />);

    // MOUNT: the section is there, so the dimension is not silent - and the LIST is not.
    drawn();
    expect(anyRows()).toHaveLength(0);
    expect(anyGroups()).toHaveLength(0);
    expect(screen.queryByTestId(`${ID}-truncation`)).toBeNull();

    // THE ONE CONTROL, and the count it carries is the dimension's TOTAL, never the page's 200.
    const button = screen.getByTestId(`${ID}-wiki-toggle`);
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    // A real disclosure: announced collapsed, and pointed at the region it will draw.
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.textContent).toBe("ver findings (889)");
    expect(button.textContent).toBe(ingestText("dimensionFindingsToggle")(TOTAL));
    expect(button.textContent).not.toContain("200");

    // FIRST CLICK: exactly the page the producer published, with its own declaration above it.
    fireEvent.click(button);
    const root = drawn();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(rows(root)).toHaveLength(CAP);
    expect(groups(root)).toHaveLength(2);
    expect(screen.getByTestId(`${ID}-truncation`).textContent).toBe(
      "El productor declara esta lista incompleta: mostrando 200 de 889 findings.",
    );
    // The invariant, on screen: 200 shown + 689 omitted is the 889 the label accounted for.
    expect(rows(root)).toHaveLength(CAP);
    expect(CAP + 689).toBe(TOTAL);
    expect(rows(root)[0]?.getAttribute("data-rule")).toBe("rule-0");
    expect(rows(root)[CAP - 1]?.getAttribute("data-rule")).toBe(`rule-${CAP - 1}`);

    // SECOND CLICK: it leaves the DOM, not just the viewport.
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(anyRows()).toHaveLength(0);
    expect(anyGroups()).toHaveLength(0);
    expect(screen.queryByTestId(`${ID}-truncation`)).toBeNull();
  });

  it("gives a refusal NO door: the existing declaration, and no toggle to open", () => {
    /*
      A REFUSAL THAT CAN BE OPENED IS WORSE THAN THE REFUSAL. The three refusals already say what
      is wrong and that nothing below is drawn; a control beside them would promise a list that
      does not exist and turn a declaration into a dead end. So each renders its own sentence and
      NOT ONE button.
    */
    const refusals: Array<[says: string, reported: number, raw: unknown]> = [
      [
        "mismatch",
        5,
        page({ findings: [finding({ rule: "a" }), finding({ rule: "b" })], omittedCount: 0 }),
      ],
      [
        "unreadable",
        2,
        { findings: [finding({ rule: "a" }), null], truncated: false, omittedCount: 0 },
      ],
      ["absent", 3, undefined],
    ];

    for (const [says, reported, raw] of refusals) {
      const view = render(
        <DimensionFindings dimension="wiki" findingCount={reported} page={raw} />,
      );
      // The declaration that was already there, unchanged.
      expect(screen.getByTestId(`${ID}-${says}`)).not.toBeNull();
      // And no door anywhere: not beside it, not in the document.
      expect(toggleOf("wiki")).toBeNull();
      expect(view.container.querySelector("button")).toBeNull();
      expect(anyRows()).toHaveLength(0);
      view.unmount();
    }
  });

  it("issues no request on mount, and none on either click", () => {
    // Local state only: opening a list the payload already carries asks nobody for anything, so a
    // toggle that refetched would be a second source of the same page - and a slow one.
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      render(<DimensionFindings dimension="wiki" findingCount={TOTAL} page={realPage()} />);
      const button = screen.getByTestId(`${ID}-wiki-toggle`);
      fireEvent.click(button);
      expect(rows(drawn())).toHaveLength(CAP);
      fireEvent.click(button);
      expect(anyRows()).toHaveLength(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("ingest texts: a count of one has its own shape", () => {
  /*
    PLURAL-ONLY COPY IS A BUG AT THE FIRST NUMBER THE HUMAN READS. English has a singular and the
    copy module is where it is chosen, so no call site can pick the wrong shape. Asserted with
    `toBe` on the whole word: a plural-only template fails here instead of shipping "1 findings".
  */
  it("says `1 finding` and `2 findings`", () => {
    expect(ingestText("findingCountWord")(1)).toBe("1 finding");
    expect(ingestText("findingCountWord")(2)).toBe("2 findings");
    expect(ingestText("findingCountWord")(0)).toBe("0 findings");
  });

  it("says `1 chunk` and `1 request`, and keeps both words in English", () => {
    expect(ingestText("chunkCountWord")(1)).toBe("1 chunk");
    expect(ingestText("chunkCountWord")(14)).toBe("14 chunks");
    expect(ingestText("requestCountWord")(1)).toBe("1 request");
    expect(ingestText("requestCountWord")(6)).toBe("6 requests");
  });

  it("uses the singular in every sentence that can reach a count of one", () => {
    // Each of these is read on the job panel with a count a payload can legitimately make 1.
    expect(ingestText("lintReported")(1)).toBe("El lint se ejecutó e informó 1 finding.");
    expect(ingestText("lintDimensionFound")(1)).toBe("Se ejecutó y encontró 1 finding.");
    expect(ingestText("lintDimensionUnattributed")(1)).toContain("1 finding,");
    expect(ingestText("lintDimensionUnstamped")(1)).toContain("1 finding");
    expect(ingestText("dimensionFindingsNotInPayload")(1)).toContain("1 finding");
    expect(ingestText("dimensionFindingsTruncated")(1, 1)).toContain("1 finding");
  });

  it("renders a single chunk and a single request as such", () => {
    render(
      <IngestJobView
        job={job({ compile: { status: "running", stage: "extraction", progress: null, detail: { chunks: 1, requests: 1 } } })}
      />,
    );

    expect(screen.getByTestId("compile-detail").textContent).toBe(
      "Incrustado 1 chunk en 1 request",
    );
  });

  it("renders a dimension that found one finding in the singular", () => {
    render(
      <IngestJobView
        job={job({
          lint: lint({
            findingCount: 1,
            findingsByThreat: { HIGH: 1 },
            /*
              `measurement: { status: "complete" }` IS PART OF THE FIXTURE, not decoration. This test's subject is
              the SINGULAR inside an EXACT sentence (`1 finding`, never `1 findings`), and an exact
              sentence is only what a measured count may claim: with `measurement` absent the box
              reports the count instead of asserting it, and the morphology would move to a sentence
              this test does not own. So the state is declared here, in THIS case only - the shared
              `dim()` / `kg()` fixtures are untouched, because diluting the new rule through them
              would hide which state each remaining case is actually in.
            */
            byDimension: {
              wiki: dim({
                findingCount: 1,
                findingsByThreat: { HIGH: 1 },
                measurement: { status: "complete" },
              }),
              kg: kg(),
            },
            findingsByDimension: { wiki: page({ findings: [finding()] }) },
          }),
        })}
      />,
    );

    expect(screen.getByTestId("lint-dimension-sentence-wiki").textContent).toBe(
      "Se ejecutó y encontró 1 finding.",
    );
  });
});

// ---------------------------------------------------------------------------
// Fixtures: a job, a lint, and two dimensions as the producer publishes them
// ---------------------------------------------------------------------------

function job(overrides: Partial<IngestJob> = {}): IngestJob {
  return {
    id: "ing_01J8Z4Q7X3",
    source: "https://example.com/article",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:12.480Z",
    ingest: { status: "succeeded", stage: "journaling", attempts: [] },
    compile: { status: "succeeded", stage: "finalize", progress: null },
    ...overrides,
  };
}

/**
 * `untieredCount: 0` IS WHAT THESE FIXTURES MEAN, and leaving it out changed their subject.
 *
 * The producer ships the field at both levels and `0` says "measured, there are none". An ABSENT one
 * is UNKNOWN - never `0` - so a payload without it answers `incomplete` and the per-dimension boxes
 * are withheld (`IngestJobView`). These fixtures exist to draw boxes, buckets and lists, so they state
 * the datum that decides it: without it they would be asserting "boxes are drawn" over a payload that
 * cannot be checked. The job's own shape is typed, so this needs no cast.
 *
 * `unstampedCount: 0` IS DECLARED FOR THE SAME REASON. Where a fixture here models the arithmetic the
 * zero is TRUE rather than one that makes an assertion pass: such a fixture builds its per-dimension
 * half so that the dimensions account for the job's total (`sum(byDimension[*].findingCount) ===
 * findingCount` - the wiki's count plus the KG's), which leaves no finding unattributed. This is
 * deliberately narrower than "every fixture": one that sets `findingCount` with no `byDimension` at
 * all never reaches the total leg - `lintReconciliation` answers `ok` before it - so there the
 * inherited zero is INERT rather than justified, and never the reason that fixture was red. A fixture
 * that modelled unattributed findings would have to publish a POSITIVE count instead; writing `0`
 * there would fabricate a measurement, which is the defect this datum exists to expose one level
 * down.
 */
function lint(overrides: Partial<JobLintState> = {}): JobLintState {
  return {
    verdict: "proceed",
    findingsByThreat: {},
    findingCount: 0,
    untieredCount: 0,
    unstampedCount: 0,
    blocked: false,
    ...overrides,
  };
}

/**
 * A dimension that PUBLISHES its own `untieredCount`, and the ONE place that field is spelled.
 *
 * HERE THE CAST IS NECESSARY, and the type says why: `DimensionLintState` - what `byDimension` reports,
 * the shape these fixtures build - declares `findingCount`, `findingsByThreat`, `blocked`,
 * `skippedReason` and `measurement`, and NO `untieredCount`. The field exists one level down, on the
 * box the reader paints (`DimensionLintBox`'s found-findings variant: `readonly untieredCount?:
 * number`), which is what `readDimensionLint` reads off the raw record. So the fixture cannot reach it
 * through the declared shape without an assertion, and asserting it ONCE here beats casting every
 * fixture - `ingest-lint-view.test.tsx` spells the same helper for the same reason. Declaring
 * `untieredCount` on `DimensionLintState` belongs to the `web/src/lib/ingest.ts` unit, not here.
 */
function dimTiers(state: DimensionLintState, untieredCount: number): DimensionLintState {
  return { ...state, untieredCount } as DimensionLintState;
}

/** One dimension, as `byDimension` reports it. */
function dim(overrides: Partial<DimensionLintState> = {}): DimensionLintState {
  return dimTiers({ findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides }, 0);
}

/** The dimension that found nothing: the shape the other box of a payload has. */
function kg(): DimensionLintState {
  return dimTiers({ findingCount: 0, findingsByThreat: {}, blocked: false }, 0);
}

/**
 * THE THREE STATES A FINDING'S `questions` MEMBER CAN BE IN, AND THEY ARE THREE.
 *
 * A finding the producer did not ask anything about and a finding whose question list was published
 * EMPTY are two different facts: the first is UNKNOWN (nobody said), the second is a MEASURED ZERO
 * (the producer looked and asks nothing). Drawing the first as the second is the whole defect this
 * block exists to stop, so each state is asserted by its OWN sentence.
 *
 * THE FIELD NAME IS ONE DECLARATION. `FINDING_QUESTIONS_FIELD` is read from this build, never a
 * literal at a call site, so a producer rename is one line here - and the conformance pin below
 * fails loudly, with a message for a human, when a member that LOOKS like the questions list appears
 * under another name.
 */
describe("DimensionFindings: a finding's questions, in THREE different states", () => {
  /** Any member name that ends in `question` or `questions`, whatever it starts with. */
  const QUESTIONS_KEY = /questions?$/i;

  /** One finding exactly as the producer's page sends it, with only the member under test changed. */
  function canonical(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      rule: "broken-citation",
      severity: "warning",
      threat: "HIGH",
      message: "Page cites a page that does not exist",
      ...overrides,
    };
  }

  /** The questions block drawn for one ROW: the row and its questions share the entry above them. */
  function questionsOf(row: Element): Element | null {
    const entry = row.parentElement ?? row;
    for (const suffix of ["absent", "empty", "questions"]) {
      const node = entry.querySelector(`[data-testid="${ID}-questions-${suffix}"]`);
      if (node !== null) return node;
    }
    return null;
  }

  /** Every question drawn under one row, in the producer's order. */
  function questions(root: HTMLElement): Element[] {
    return [...root.querySelectorAll(`[data-testid="${ID}-question"]`)];
  }

  it("state 1: an ABSENT member says the producer publishes no questions, and never renders as empty", () => {
    /*
      UNKNOWN IS NOT EMPTY. The producer said nothing about this finding's questions, so the section
      says exactly that - with an `undefined` member, a member under another name, and a member that
      is simply not there, which are the same fact on the wire.
    */
    const probes: Array<[says: string, entry: Record<string, unknown>]> = [
      ["nothing at all", canonical()],
      ["undefined", canonical({ [FINDING_QUESTIONS_FIELD]: undefined })],
      ["another name", canonical({ findingQuestions: [] })],
    ];

    for (const [says, entry] of probes) {
      const view = render(
        <DimensionFindings dimension="wiki" findingCount={1} page={rawPage([entry])} />,
      );
      const root = open();
      expect(rows(root), says).toHaveLength(1);

      const absent = screen.getByTestId(`${ID}-questions-absent`);
      expect(absent.textContent, says).toBe(ingestText("dimensionFindingQuestionsNotPublished"));
      // The sentence reports a SILENCE, and it does not blame anyone for it: a finding that
      // publishes no questions is not a producer failure, it is a state.
      expect(absent.textContent, says).not.toMatch(/productor/i);
      // And it is not the measured zero either: a silence may not read as "nothing to do".
      expect(absent.textContent, says).not.toMatch(/no necesita|ninguna respuesta/i);
      // NOT the empty state's sentence, and not a list: unknown is not a measured zero.
      expect(absent.textContent, says).not.toBe(ingestText("dimensionFindingQuestionsEmpty"));
      expect(screen.queryByTestId(`${ID}-questions-empty`), says).toBeNull();
      expect(screen.queryByTestId(`${ID}-questions-questions`), says).toBeNull();
      expect(questions(root), says).toHaveLength(0);
      view.unmount();
    }
  });

  it("state 2: a PRESENT but EMPTY array is a measured zero, and says something else entirely", () => {
    /*
      The producer looked and asks nothing: THAT is a zero, and it is the only state that may read as
      one. Its sentence is a different sentence from the absent one - `toBe` on both sides is what
      keeps the two from collapsing into a single "no questions" wording.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={rawPage([canonical({ [FINDING_QUESTIONS_FIELD]: [] })])}
      />,
    );

    const root = open();
    const empty = screen.getByTestId(`${ID}-questions-empty`);
    expect(empty.textContent).toBe(ingestText("dimensionFindingQuestionsEmpty"));
    expect(empty.textContent).not.toBe(ingestText("dimensionFindingQuestionsNotPublished"));
    expect(empty.textContent).not.toBe("");
    // A measured zero draws no question and no empty list wrapper.
    expect(screen.queryByTestId(`${ID}-questions-absent`)).toBeNull();
    expect(screen.queryByTestId(`${ID}-questions-questions`)).toBeNull();
    expect(questions(root)).toHaveLength(0);
  });

  it("state 3: a PRESENT list draws every question with its findingId, and NO control", () => {
    /*
      Every question, in the producer's order, with the `findingId` it belongs to ON SCREEN - the
      identity an answer would have to be attributable to - and the question's own text verbatim.

      AND NO CONTROL. There is no server route that answers a question today, so a button here would
      post nowhere: it would be a door onto nothing, which is worse than the sentence. The run
      `token` on the FINDING is a HANDLE, not a destination, so it opens no door either. What the
      payload would need is an action target - the URL the answer is posted to - and until then this
      state renders text and no interactivity at all.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={1}
        page={rawPage([
          canonical({
            // THE DELIVERED CONTRACT: each item is EXACTLY `{ findingId, text }`, and the run
            // token `res_…` is its OWN member on the finding, never a member of the item.
            token: "res_0123456789abcdef",
            [FINDING_QUESTIONS_FIELD]: [
              { findingId: "finding-a", text: "Should this page be deleted?" },
              { findingId: "finding-b", text: "Is the citation wrong or the page?" },
            ],
          }),
        ])}
      />,
    );

    const root = open();
    const drawn = questions(root);
    expect(drawn).toHaveLength(2);

    // The findingId is TEXT on each question, not an attribute a reader cannot read.
    expect(drawn[0]?.textContent).toContain("finding-a");
    expect(drawn[0]?.textContent).toContain("Should this page be deleted?");
    expect(drawn[1]?.textContent).toContain("finding-b");
    expect(drawn[1]?.textContent).toContain("Is the citation wrong or the page?");
    expect(drawn[0]?.getAttribute("data-finding-id")).toBe("finding-a");
    expect(questionsOf(rows(root)[0] as Element)?.getAttribute("data-testid")).toBe(
      `${ID}-questions-questions`,
    );

    // NO DOOR: the only button in the section is the existing disclosure, and nothing here links.
    const buttons = [...root.querySelectorAll("button")];
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.getAttribute("data-testid")).toBe(`${ID}-wiki-toggle`);
    expect(root.querySelector("a[href]")).toBeNull();
    expect(root.querySelector("[disabled]")).toBeNull();
    // The questions do NOT weld into the row: the row's own reading is untouched.
    expect(rows(root)[0]?.textContent).toBe(
      "HIGH broken-citation Page cites a page that does not exist",
    );
  });

  it("conformance: a questions-looking member under ANOTHER name is ABSENT, and the name set is pinned", () => {
    /*
      THE CROSS-REPO PIN, and the cheapest place to have it.

      `findingQuestions`, `userQuestions`, `asks` - a producer rename is one word, and a reader that
      quietly ignores it would show EVERY finding as "the producer publishes no questions", which is
      a false claim about the payload that no other test can see. So the alias is asserted to read as
      the ABSENT state, and the known set of questions-looking members is pinned to exactly
      `{FINDING_QUESTIONS_FIELD}`: a new member that looks like the questions list under another name
      fails HERE, with a message telling the human to reconcile the contract rather than to edit the
      test.
    */
    const ALIAS = "findingQuestions";
    const aliasFinding = canonical({ [ALIAS]: ["Should this page be deleted?"] });

    // The fixture really does rename the member: a probe that matched the known name would prove
    // nothing about the reader.
    const aliasMembers = Object.keys(aliasFinding).filter((key) => QUESTIONS_KEY.test(key));
    expect(aliasMembers).toEqual([ALIAS]);
    expect(aliasMembers).not.toContain(FINDING_QUESTIONS_FIELD);

    // THE KNOWN SET, over the canonical fixture the surface is built against.
    const known = Object.keys(canonical({ [FINDING_QUESTIONS_FIELD]: [] })).filter((key) =>
      QUESTIONS_KEY.test(key),
    );
    expect(
      new Set(known),
      "the producer's questions member must be exactly `" +
        `${FINDING_QUESTIONS_FIELD}\`: a finding member that ends in question/questions under ` +
        "another name means the cross-repo contract changed. Reconcile the producer's field name " +
        "with this build (one constant, one word) before landing a fixture that renames it.",
    ).toEqual(new Set([FINDING_QUESTIONS_FIELD]));

    // AND THE READER IGNORES THE ALIAS: unknown, never a list of one question.
    render(<DimensionFindings dimension="wiki" findingCount={1} page={rawPage([aliasFinding])} />);
    const root = open();
    expect(screen.getByTestId(`${ID}-questions-absent`).textContent).toBe(
      ingestText("dimensionFindingQuestionsNotPublished"),
    );
    expect(questions(root)).toHaveLength(0);
    expect(root.textContent).not.toContain("Should this page be deleted?");
  });

  it("conformance: the item's text is read from `text`, and a legacy `message` is NOT tolerated", () => {
    /*
      THE DELIVERED CONTRACT SPELLS THE ITEM'S TEXT ONCE: `{ findingId, text }`. A second accepted
      spelling would keep a renamed wire looking healthy - the legacy name would read fine on one
      producer and the delivered one on the next, and no test could say which one the page drew. So
      the single name is preferred and the conformance pin below is what catches a rename: an item
      spelled `message` is a shape this build cannot read, which voids the LIST (the same sentence
      every unreadable page gets), rather than being softened into a question.
    */
    const legacy = canonical({
      [FINDING_QUESTIONS_FIELD]: [{ findingId: "finding-a", message: "Should this page be deleted?" }],
    });

    render(<DimensionFindings dimension="wiki" findingCount={1} page={rawPage([legacy])} />);

    expect(screen.getByTestId(`${ID}-unreadable`)).not.toBeNull();
    expect(screen.queryByTestId(`${ID}-questions-questions`)).toBeNull();
    expect(anyRows()).toHaveLength(0);
    // The legacy sentence is NOT drawn as if it were the question.
    expect(document.body.textContent).not.toContain("Should this page be deleted?");
  });

  it("conformance: the SHAPE is pinned, and an array of strings is NOT silently accepted", () => {
    /*
      `questions` is an ARRAY OF ITEMS THAT CARRY `findingId`, because an answer has to be
      attributable to one finding. A shape change - an array of strings, an object, a `null` - is not
      a list this build can read, and reading it as one would print a question nobody can attribute.
      So the LIST is declared unreadable, the same sentence every unreadable page already gets, and
      the payload's own words are NOT drawn as if they were questions.
    */
    const shapes: Array<[says: string, value: unknown]> = [
      ["an array of strings", ["Should this page be deleted?", "Is the citation wrong?"]],
      ["an object", { findingId: "finding-a" }],
      ["null", null],
      ["an item with no findingId", [{ text: "Should this page be deleted?" }]],
      ["an item with a blank findingId", [{ findingId: "  ", text: "why?" }]],
      ["an item with no question text", [{ findingId: "finding-a" }]],
    ];

    for (const [says, value] of shapes) {
      const view = render(
        <DimensionFindings
          dimension="wiki"
          findingCount={1}
          page={rawPage([canonical({ [FINDING_QUESTIONS_FIELD]: value })])}
        />,
      );
      // Declared, not silently dropped and not drawn.
      expect(screen.getByTestId(`${ID}-unreadable`), says).not.toBeNull();
      expect(screen.queryByTestId(`${ID}-questions-absent`), says).toBeNull();
      expect(screen.queryByTestId(`${ID}-questions-empty`), says).toBeNull();
      expect(anyRows(), says).toHaveLength(0);
      expect(document.body.textContent, says).not.toContain("Should this page be deleted?");
      view.unmount();
    }
  });
});
