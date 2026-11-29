/**
 * @file src/components/dimension-findings.tsx
 * @description THE SEAM for a per-dimension list of findings. It draws nothing, and that is the
 * whole of its current contract.
 *
 * ## Why this file exists while it renders nothing
 *
 * The owner wants, under each dimension's box, the findings that dimension produced. The wire does
 * not carry them: `lint.byDimension[name]` carries `findingCount`, `findingsByThreat` and `blocked`
 * — counts only. There is no list to render, and the measurement that would make one safe to render
 * (how many a payload may carry, how it is truncated, in which order, at what payload size) is the
 * COMPILER's pending spec, not something a client may guess.
 *
 * So this component is a SEAM and not a feature: the box below is ready to receive the section, the
 * call site exists and is inert, and the day the spec lands the work is this file plus one sentence.
 *
 * ## What it refuses to do
 *
 *  - It INVENTS NO SHAPE. No `Finding`, no `findings: Finding[]` on `JobLintState`, no field added to
 *    any wire type and no decoder written ahead of the contract: a shape typed from a screenshot
 *    would typecheck exactly as well as the real one and no call site could tell the difference.
 *  - It CALLS NOTHING. No fetch, no poll, no derived payload: there is nothing to ask for, and a
 *    request here would be a second source of truth beside the job snapshot.
 *  - It emits NO ELEMENT while there is no data — not a wrapper waiting for content, not an
 *    `aria-hidden` placeholder, not a heading announcing a list. An empty container is a promise,
 *    and a screen reader reads a promise as content.
 *
 * ## What it already knows about the copy, and where that copy will live
 *
 * Two states are already decided and neither is implemented here:
 *
 *  - a list that arrives UNTRUNCATED is one sentence, with no count in it — the list is the
 *    evidence and a total would only repeat its length;
 *  - a list that arrives TRUNCATED is "showing N of M", because a partial list drawn as a whole one
 *    is the exact lie this project refuses.
 *
 * BOTH sentences belong to the texts module (`src/lib/ingest-texts.ts`), and the per-rule note
 * already owns its own key for the same reason: `lintPerRuleDetail` says today that the per-rule
 * detail is not exposed per job, and it STOPS being true the moment this seam is filled in. The
 * replacement is a one-line edit in that module — not a search across components — which is why
 * that sentence was given its own key before there was anything to replace it with. This file will
 * read its copy from there too, like every other surface sentence.
 *
 * ## What the seam still needs from the compiler
 *
 *  - the CAP: how many findings a payload carries before it truncates;
 *  - the TRUNCATION contract: whether the payload reports the total, so "showing N of M" has an M;
 *  - the ORDER: whether the list arrives already ordered, and by what — a client that re-sorts would
 *   impose a ranking nobody published;
 *  - the PAYLOAD SIZE: whether a job snapshot may grow by a findings list at all, which decides
 *    whether the list travels in the snapshot or behind its own read.
 *
 * Until every one of those is answered, rendering a finding is a guess about all four.
 */

import type { ReactElement } from "react";

/**
 * The test id this seam will use, exported so a test asserting its ABSENCE names the same string
 * the finished section will use. Today it appears in no DOM tree.
 */
export const DIMENSION_FINDINGS_TESTID = "lint-dimension-findings";

export interface DimensionFindingsProps {
  /**
   * The list, when a payload publishes one.
   *
   * `readonly unknown[]` on purpose: this build knows the section will hold a LIST and does not
   * know what one entry is. Typing an entry here would be the invented shape this seam exists to
   * avoid — the element type widens with the compiler's spec, and nothing at a call site has to
   * change when it does.
   *
   * Absent today, and absent is the only value that exists: no wire type in this build carries a
   * per-dimension findings list, so this component is unreachable with data.
   */
  findings?: readonly unknown[] | undefined;
}

/**
 * The per-dimension findings list, and today an inert seam.
 *
 * The emptiness rule below is REAL and is the part every future shape keeps: an absent list and an
 * empty one are the same fact — nothing was published — and both render nothing at all. Everything
 * past it is the compiler's pending spec, so it returns no element rather than a placeholder.
 */
export function DimensionFindings({ findings }: DimensionFindingsProps): ReactElement | null {
  // Nothing published: no data, no section. This is the only branch that is exercised today.
  if (findings === undefined || findings.length === 0) return null;

  /*
    AWAITING THE COMPILER'S SPEC — see the file header. A list is not rendered until the cap, the
    truncation contract, the ordering and the payload-size answer are known, because each of them
    decides an assertion the surface would be making: "these are all of them", "this is the order
    they were found in", "this fits in the snapshot the poller already reads".
  */
  return null;
}
