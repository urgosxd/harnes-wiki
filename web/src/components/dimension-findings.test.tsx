import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { DIMENSION_FINDINGS_TESTID, DimensionFindings } from "./dimension-findings.tsx";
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

/** A rendered section, failing loudly when the component drew nothing at all. */
function drawn(name: "wiki" | "kg" = "wiki"): HTMLElement {
  const root = section(name);
  if (root === null) throw new Error(`the ${name} section was not rendered`);
  return root;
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

    const root = drawn();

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
});

describe("DimensionFindings: a capped page declares itself", () => {
  it("states shown-of-total in words and digits for a capped page", () => {
    /*
      198 of the dimension's 200 findings were cut by the producer. A list of two rows drawn
      silently would read as "the dimension found two things" — the exact lie this line prevents.
    */
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={200}
        page={page({
          findings: [finding({ rule: "first" }), finding({ rule: "second" })],
          truncated: true,
          omittedCount: 198,
        })}
      />,
    );

    const line = screen.getByTestId(`${ID}-truncation`);
    // The sentence is the module's, and it states BOTH numbers. Asserted exactly, so a reworded
    // module moves the expectation with it while a lost number fails here.
    expect(line.textContent).toBe(ingestText("dimensionFindingsTruncated")(2, 200));
    // Words AND digits: the count words are spelled out around the two numerals.
    expect(line.textContent).toContain("2 de 200 findings");
    // And the rows themselves are still drawn: declared, not withheld.
    expect(rows(drawn())).toHaveLength(2);
  });

  it("declares omissions the producer reports without the truncated flag", () => {
    // Two facts, and NEITHER alone is the complete signal: the producer omitted two entries and
    // did not call the list truncated. What reached the screen is two of three, and it says so.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={3}
        page={page({ findings: [finding({ rule: "only" })], truncated: false, omittedCount: 2 })}
      />,
    );

    expect(screen.getByTestId(`${ID}-truncation`).textContent).toBe(
      ingestText("dimensionFindingsTruncated")(1, 3),
    );
  });

  it("declares a truncated page that reports no omissions", () => {
    // The opposite shape, and it is still a declared cap: `truncated: true` with nothing omitted.
    // Showing 2 of 2 while the payload calls the list truncated is a claim the reader has to see.
    render(
      <DimensionFindings
        dimension="wiki"
        findingCount={2}
        page={page({
          findings: [finding({ rule: "a" }), finding({ rule: "b" })],
          truncated: true,
          omittedCount: 0,
        })}
      />,
    );

    expect(screen.getByTestId(`${ID}-truncation`).textContent).toBe(
      ingestText("dimensionFindingsTruncated")(2, 2),
    );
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
          omittedCount: 2,
        })}
      />,
    );

    const root = drawn();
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
    ["an unknown threat", { rule: "broken-citation", message: "m", threat: "CRITICAL" }],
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
    });
  }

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
    expect(rows(drawn("kg")).map((row) => row.getAttribute("data-rule"))).toEqual(["kg-only"]);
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

    const row = rows(drawn())[0] as HTMLElement;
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

    expect(rows(drawn())[0]?.querySelector(`[data-testid="${ID}-location"]`)?.textContent).toBe(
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

    const root = drawn();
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

    const row = rows(drawn())[0] as HTMLElement;
    expect(row.textContent).toBe(
      "broken-citation Links to a page that does not exist web/docs/a.md:12",
    );
    expect(row.getAttribute("data-rule")).toBe("broken-citation");
    // No Spanish rendering of a wire value, and no severity hook or word anywhere in the section.
    const root = drawn();
    expect(root.querySelector("[data-severity]")).toBeNull();
    expect(root.innerHTML).not.toContain("warning");
    expect(root.innerHTML).not.toContain("advertencia");
    expect(root.innerHTML).not.toContain("hallazgo");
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
    expect(rows(drawn("wiki"))).toHaveLength(1);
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
            byDimension: { wiki: dim({ findingCount: 1, findingsByThreat: { HIGH: 1 } }), kg: kg() },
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

function lint(overrides: Partial<JobLintState> = {}): JobLintState {
  return { verdict: "proceed", findingsByThreat: {}, findingCount: 0, blocked: false, ...overrides };
}

/** One dimension, as `byDimension` reports it. */
function dim(overrides: Partial<DimensionLintState> = {}): DimensionLintState {
  return { findingCount: 0, findingsByThreat: {}, blocked: false, ...overrides };
}

/** The dimension that found nothing: the shape the other box of a payload has. */
function kg(): DimensionLintState {
  return { findingCount: 0, findingsByThreat: {}, blocked: false };
}
