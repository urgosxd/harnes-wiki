import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  CORPUS_LINT_AGE_TICK_MS,
  CorpusLintPanel,
  MAX_GROUP_MESSAGES,
  MAX_RULE_GROUPS,
} from "./corpus-lint-panel.tsx";
import { IngestJobsPanel } from "./IngestJobsPanel.tsx";
import { ApiClient } from "../lib/api.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import type { UseIngestResult } from "../lib/use-ingest.ts";

/**
 * WHAT THESE TESTS ARE ALLOWED TO CATCH
 *
 * The corpus lint is a POST-HOC, CORPUS-WIDE measurement, and every assertion here fails if the
 * panel starts being convenient instead of true:
 *
 *  - a run that happens by itself (on mount, on ingest) instead of when the user asks for one;
 *  - a stamp nobody re-reads, so an hour-old result reads as current;
 *  - two results on screen at once, or a stale one surviving a refusal;
 *  - a flat `results` array drawn as a per-rule list without saying what was cut;
 *  - `results` missing drawn as `results: []` (absent is not empty, and neither is a zero);
 *  - a severity count adopted from the HIGH/MEDIUM/LOW `threat` axis, which is a different one;
 *  - `health`, which nothing here has verified, reaching the DOM;
 *  - a client of its own: a 401 mid-session has to run the SAME sign-out path as the rest of
 *    the app, not become an error sentence while every other surface asks for the password;
 *  - a refusal that leaves the previous run standing as if it were this one's answer.
 */

// ---------------------------------------------------------------------------
// The transport, the clock and the payloads
// ---------------------------------------------------------------------------

interface Seen {
  method: string;
  url: string;
}

interface Transport {
  client: ApiClient;
  seen: Seen[];
  fetchMock: ReturnType<typeof vi.fn>;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A real `ApiClient` over a stubbed transport: the panel's own call is what is under test. */
function transport(
  answer: () => Response | Promise<Response>,
  options: { onUnauthorized?: () => void } = {},
): Transport {
  const seen: Seen[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    seen.push({ method: init?.method ?? "GET", url });
    return answer();
  });
  const client = new ApiClient({
    baseUrl: "/api",
    headers: () => ({}),
    fetchImpl: fetchMock as unknown as typeof fetch,
    // `exactOptionalPropertyTypes`: only the handler is spread in, never an explicit `undefined`.
    ...(options.onUnauthorized ? { onUnauthorized: options.onUnauthorized } : {}),
  });
  return { client, seen, fetchMock };
}

/**
 * 34 results across 12 rules, deliberately in an order that is neither the sorted one nor
 * alphabetical: 1,6,3,6,1,3,4,4,1,2,1,2.
 *
 * The counts repeat on purpose — 6/6, 4/4, 3/3, 2/2 and 1/1/1/1 — because a tie is the only
 * place the second half of the ordering rule (rule id ascending) can be observed at all.
 */
const RULE_GROUPS: ReadonlyArray<readonly [string, number]> = [
  ["wiki/orphans", 1],
  ["kg/entities", 6],
  ["wiki/citations", 3],
  ["kg/relations", 6],
  ["wiki/links", 1],
  ["kg/chunks", 3],
  ["wiki/frontmatter", 4],
  ["kg/duplicates", 4],
  ["wiki/headings", 1],
  ["kg/provenance", 2],
  ["wiki/tags", 1],
  ["kg/embeddings", 2],
];

/**
 * The same 34 findings, flattened and ROUND-ROBIN: arrival order is never the display order, so a
 * panel that simply preserved the wire's order could not pass the ordering assertion below.
 */
function entriesFrom(
  groups: ReadonlyArray<readonly [string, number]>,
): Array<{ rule: string; message: string }> {
  const entries: Array<{ rule: string; message: string }> = [];
  const depth = Math.max(...groups.map(([, count]) => count));
  for (let index = 0; index < depth; index += 1) {
    for (const [rule, count] of groups) {
      if (index < count) entries.push({ rule, message: `${rule} mensaje ${index + 1}` });
    }
  }
  return entries;
}

/**
 * The 10 rule groups the surface may draw, in count-descending-then-id-ascending order: the top ten
 * of the twelve above, which leaves `wiki/orphans` and `wiki/tags` out.
 */
const ORDERED_RULES = [
  "kg/entities",
  "kg/relations",
  "kg/duplicates",
  "wiki/frontmatter",
  "kg/chunks",
  "wiki/citations",
  "kg/embeddings",
  "kg/provenance",
  "wiki/headings",
  "wiki/links",
];

function bigReport(ranAt = new Date().toISOString()) {
  return {
    ranAt,
    summary: { errors: 4, warnings: 9, info: 1, results: entriesFrom(RULE_GROUPS) },
  };
}

function smallReport(ranAt = new Date().toISOString()) {
  return {
    ranAt,
    summary: {
      errors: 1,
      warnings: 2,
      info: 0,
      results: [
        { rule: "kg/entities", message: "primero" },
        { rule: "kg/entities", message: "segundo" },
        { rule: "wiki/links", message: "tercero" },
      ],
    },
  };
}

/**
 * The transport the fake surface carries: a client that REFUSES to be used.
 *
 * The panel mounts with the hook's own client (`UseIngestResult.client`), so the fake has to carry
 * one. It throws when reached, so a test that accidentally performs a run through it fails loudly
 * instead of quietly reaching the network.
 */
function inertClient(): ApiClient {
  return new ApiClient({
    baseUrl: "/api",
    headers: () => ({}),
    fetchImpl: (async () => {
      throw new Error("this fake ingest client must not be used: pass one to the test");
    }) as unknown as typeof fetch,
  });
}

/** A hand-built result object, so the mount point is testable without a live client. */
function fakeIngest(overrides: Partial<UseIngestResult> = {}): UseIngestResult {
  return {
    stackId: "0f8b1e42-1111-2222-3333-444455556666",
    resolvedStackId: "0f8b1e42-1111-2222-3333-444455556666",
    stackIds: ["0f8b1e42-1111-2222-3333-444455556666"],
    chooseStackId: vi.fn(),
    blockedProblem: null,
    client: inertClient(),
    documents: [],
    uploading: false,
    listDocuments: vi.fn(async () => {}),
    upload: vi.fn(async () => null),
    removeDocument: vi.fn(async () => {}),
    retractDocument: vi.fn(async () => {}),
    ingestDocument: vi.fn(async () => {}),
    recompileDocument: vi.fn(async () => {}),
    recompilingIds: new Set<string>(),
    recompileJobIds: {},
    recompileOutcomes: {},
    documentsNotice: null,
    jobs: [],
    activeJob: null,
    activeId: null,
    loadingList: false,
    listNotice: null,
    pollNotice: null,
    starting: false,
    following: false,
    setListLive: vi.fn(),
    start: vi.fn(async () => {}),
    follow: vi.fn(),
    stopFollowing: vi.fn(),
    refreshList: vi.fn(async () => {}),
    deleteJob: vi.fn(async () => {}),
    retryJob: vi.fn(async () => {}),
    deletingIds: new Set<string>(),
    retryingIds: new Set<string>(),
    retractingIds: new Set<string>(),
    clearPollNotice: vi.fn(),
    ...overrides,
  };
}

function panel(): HTMLElement {
  return screen.getByTestId("corpus-lint-panel");
}

function button(): HTMLButtonElement {
  return screen.getByTestId("corpus-lint-run") as HTMLButtonElement;
}

async function clickRun(): Promise<void> {
  await act(async () => {
    fireEvent.click(button());
  });
}

function severityRow(severity: "errors" | "warnings" | "info"): string {
  return screen.getByTestId(`corpus-lint-severity-${severity}`).textContent ?? "";
}

function truncations(): string[] {
  return screen
    .queryAllByTestId("corpus-lint-truncation")
    .map((node) => node.textContent ?? "");
}

function ruleIds(): Array<string | null> {
  return screen.queryAllByTestId("corpus-lint-rule").map((node) => node.getAttribute("data-rule"));
}

// ---------------------------------------------------------------------------
// 1. Explicit trigger only
// ---------------------------------------------------------------------------

describe("CorpusLintPanel: it runs when it is asked to, and never before", () => {
  it("issues ZERO requests on mount, and draws no result it was not given", () => {
    const transportSpy = transport(() => json(bigReport()));

    render(<CorpusLintPanel stackId="stack-a" client={transportSpy.client} />);

    expect(transportSpy.fetchMock).not.toHaveBeenCalled();
    expect(panel()).toBeDefined();
    // The control exists, and nothing behind it has happened yet: no stamp, no counts, no groups.
    expect(button().textContent).toBe(ingestText("corpusLintRun"));
    expect(screen.queryByTestId("corpus-lint-ran-at")).toBeNull();
    expect(screen.queryByTestId("corpus-lint-severity-errors")).toBeNull();
    expect(ruleIds()).toHaveLength(0);
    // The scope line is permanent, so it is on screen before the first run too.
    expect(screen.getByTestId("corpus-lint-scope").textContent).toBe(ingestText("corpusLintScope"));
  });

  it("issues exactly ONE POST /api/lint/corpus per click, and disables itself while it runs", async () => {
    let release: (response: Response) => void = () => {};
    const transportSpy = transport(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );

    render(<CorpusLintPanel stackId="stack-a" client={transportSpy.client} />);
    fireEvent.click(button());

    // The method and the path are the contract: one POST to our own API prefix.
    expect(transportSpy.seen).toHaveLength(1);
    expect(transportSpy.seen[0]).toEqual({ method: "POST", url: "/api/lint/corpus" });

    // Own loading state: the button disables and its label says what is happening.
    expect(button().disabled).toBe(true);
    expect(button().textContent).toBe(ingestText("corpusLintRunning"));

    /*
      A SECOND CLICK IS NOT A SECOND RUN, and the assertion is made through a raw dispatch rather
      than a helper: `fireEvent.click` on a disabled control can be swallowed by the DOM, which
      would make this pass for the wrong reason. The guard that has to hold is the in-flight one.
    */
    button().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(transportSpy.seen).toHaveLength(1);

    await act(async () => {
      release(json(bigReport()));
    });

    expect(button().disabled).toBe(false);
    expect(button().textContent).toBe(ingestText("corpusLintRun"));
    expect(screen.getByTestId("corpus-lint-ran-at")).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// 2. When it ran
// ---------------------------------------------------------------------------

describe("CorpusLintPanel: a result is always dated, and the age keeps moving", () => {
  it("says the instant AND how long ago it was, for a run 90 minutes old", async () => {
    const base = Date.parse("2026-03-12T10:00:00.000Z");
    vi.useFakeTimers({ now: base });
    try {
      const ranAt = new Date(base - 90 * 60_000).toISOString();
      const transportSpy = transport(() => json(bigReport(ranAt)));

      render(<CorpusLintPanel client={transportSpy.client} />);
      await clickRun();

      const row = screen.getByTestId("corpus-lint-ran-at");
      const time = row.querySelector("time");
      // The machine-readable absolute: the one instant this result belongs to, unrounded.
      expect(time?.getAttribute("dateTime")).toBe(ranAt);
      // And a human absolute, so the reader is not asked to decode an ISO string.
      expect(time?.textContent ?? "").not.toBe(ranAt);
      expect(time?.textContent ?? "").toMatch(/\d{1,2}:\d{2}/);
      // The age, in the payload's own relation to now: 90 minutes is said as 90 minutes.
      expect(row.textContent).toContain(
        ingestText("corpusLintAge")(ingestText("durationMinutes")(90)),
      );

      // Time passes, and the age follows it: the stamp cannot go stale on screen.
      await act(async () => {
        vi.advanceTimersByTime(CORPUS_LINT_AGE_TICK_MS);
      });
      expect(screen.getByTestId("corpus-lint-ran-at").textContent).toContain(
        ingestText("corpusLintAge")(ingestText("durationMinutesSeconds")(90, 30)),
      );

      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByTestId("corpus-lint-ran-at").textContent).toContain(
        ingestText("corpusLintAge")(ingestText("durationMinutesSeconds")(91, 30)),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("replaces the previous run instead of stacking a second one beside it", async () => {
    const first = {
      ranAt: "2026-03-12T09:00:00.000Z",
      summary: {
        errors: 7,
        warnings: 0,
        info: 0,
        results: [{ rule: "kg/entities", message: "anterior" }],
      },
    };
    const second = {
      ranAt: "2026-03-12T10:00:00.000Z",
      summary: { errors: 2, warnings: 5, info: 1, results: [] },
    };
    let answer: () => Response = () => json(first);
    const transportSpy = transport(() => answer());

    render(<CorpusLintPanel client={transportSpy.client} />);
    await clickRun();
    expect(severityRow("errors")).toContain("7");
    expect(ruleIds()).toEqual(["kg/entities"]);

    answer = () => json(second);
    await clickRun();

    // ONE stamp and ONE set of counts: a reader can never see two results as simultaneous.
    expect(screen.queryAllByTestId("corpus-lint-ran-at")).toHaveLength(1);
    expect(screen.queryAllByTestId("corpus-lint-severity-errors")).toHaveLength(1);
    expect(severityRow("errors")).toContain("2");
    expect(severityRow("warnings")).toContain("5");
    expect(severityRow("info")).toContain("1");
    // The previous finding is gone, not kept beside the new empty result.
    expect(ruleIds()).toHaveLength(0);
    expect(screen.getByTestId("corpus-lint-ran-at").querySelector("time")?.getAttribute("dateTime")).toBe(
      "2026-03-12T10:00:00.000Z",
    );
  });
});

// ---------------------------------------------------------------------------
// 3. The counts and the grouped results
// ---------------------------------------------------------------------------

describe("CorpusLintPanel: the summary is drawn in its own terms", () => {
  it("draws the three severity counts, the rule groups ordered, and both truncation numbers", async () => {
    const transportSpy = transport(() => json(bigReport()));
    render(<CorpusLintPanel client={transportSpy.client} />);
    await clickRun();

    // Three severities, each with its own row and hook, and the NUMBER IN TEXT.
    expect(severityRow("errors")).toBe(
      ingestText("corpusLintSeverityRow")(ingestText("corpusLintSeverityErrors"), "4"),
    );
    expect(severityRow("warnings")).toBe(
      ingestText("corpusLintSeverityRow")(ingestText("corpusLintSeverityWarnings"), "9"),
    );
    expect(severityRow("info")).toBe(
      ingestText("corpusLintSeverityRow")(ingestText("corpusLintSeverityInfo"), "1"),
    );

    // Grouped by the rule the flat array carries, ordered count-descending then id-ascending.
    expect(ruleIds()).toEqual(ORDERED_RULES);
    expect(ruleIds()).toHaveLength(MAX_RULE_GROUPS);

    // Each group states its own count, and shows at most three example messages.
    const first = screen.getAllByTestId("corpus-lint-rule")[0] as HTMLElement;
    expect(first.textContent).toContain(ingestText("corpusLintRuleRow")("kg/entities", 6));
    expect(first.querySelectorAll(".corpus-lint__message")).toHaveLength(MAX_GROUP_MESSAGES);

    // Truncation is said in words, with BOTH numbers on each line.
    const said = truncations();
    expect(said).toContain(ingestText("corpusLintTruncationRules")(MAX_RULE_GROUPS, 12));
    expect(said).toContain(ingestText("corpusLintTruncationMessages")(MAX_GROUP_MESSAGES, 6));
    expect(said.every((line) => /\d/.test(line))).toBe(true);
  });

  it("says NOTHING about truncation when the payload fits under both caps", async () => {
    const transportSpy = transport(() => json(smallReport()));
    render(<CorpusLintPanel client={transportSpy.client} />);
    await clickRun();

    // Two rules, three messages: nothing was cut, so no "mostrando 3 de 3" may appear.
    expect(ruleIds()).toEqual(["kg/entities", "wiki/links"]);
    expect(truncations()).toHaveLength(0);
    expect(panel().textContent ?? "").not.toMatch(/mostrando/i);
  });

  it("reads an ABSENT results array as unreadable, never as zero findings", async () => {
    const payloads: Array<[string, unknown]> = [
      ["absent", { errors: 0, warnings: 0, info: 0 }],
      ["not an array", { errors: 1, warnings: 0, info: 0, results: "ninguno" }],
      ["an object instead of a list", { errors: 1, warnings: 0, info: 0, results: { rule: "kg/x" } }],
      [
        "an entry with no rule",
        { errors: 1, warnings: 0, info: 0, results: [{ severity: "errors" }] },
      ],
      // A rule that is PRESENT and blank is not an attributability claim either: rendering it as
      // one empty `: 2 findings` group would publish a list the payload never had.
      [
        "a blank rule",
        { errors: 1, warnings: 0, info: 0, results: [{ rule: "   ", message: "suelto" }] },
      ],
    ];

    for (const [label, summary] of payloads) {
      const transportSpy = transport(() =>
        json({ ranAt: "2026-03-12T10:00:00.000Z", summary }),
      );
      const { unmount } = render(<CorpusLintPanel client={transportSpy.client} />);
      await clickRun();

      expect(screen.getByTestId("corpus-lint-unreadable").textContent, label).toBe(
        ingestText("corpusLintUnreadable"),
      );
      // Not a single count is drawn in this state: nothing about this payload was verified.
      expect(screen.queryByTestId("corpus-lint-severity-errors")).toBeNull();
      expect(screen.queryByTestId("corpus-lint-severity-warnings")).toBeNull();
      expect(screen.queryByTestId("corpus-lint-severity-info")).toBeNull();
      expect(ruleIds()).toHaveLength(0);
      expect(truncations()).toHaveLength(0);
      // The stamp is still shown: the run happened, whatever its body turned out to be.
      expect(screen.getByTestId("corpus-lint-ran-at")).toBeDefined();
      unmount();
    }
  });

  it("draws the zeros of an EMPTY BUT PRESENT result, and says it ran and found nothing", async () => {
    const transportSpy = transport(() =>
      json({
        ranAt: "2026-03-12T10:00:00.000Z",
        summary: { errors: 0, warnings: 0, info: 0, results: [] },
      }),
    );
    render(<CorpusLintPanel client={transportSpy.client} />);
    await clickRun();

    // A measurement, stated: three explicit zeros…
    for (const severity of ["errors", "warnings", "info"] as const) {
      expect(severityRow(severity)).toContain("0");
    }
    // …and the sentence that says the run happened and found nothing.
    expect(panel().textContent ?? "").toContain(ingestText("corpusLintFoundNothing"));
    // No groups, and no truncation of a list that is not there.
    expect(ruleIds()).toHaveLength(0);
    expect(truncations()).toHaveLength(0);
    expect(screen.queryByTestId("corpus-lint-unreadable")).toBeNull();
  });

  it("says an unpublishable count as SIN DATO, with no severity tone and no zero", async () => {
    /*
      Three shapes that are NOT counts, in one answer:

        - `"3"`, a string: a coerced count is a measurement nobody took;
        - `null`: absent, which is not zero;
        - `1e999`: valid JSON that parses to `Infinity`, i.e. the non-finite case, which cannot be
          built with `JSON.stringify` and is the reason this response is written as raw text.

      All three become `data-severity-unreported` and the words `sin dato`, and none of them may
      wear `data-severity` (the tone hook) or `data-severity-zero` (a measured zero).
    */
    const body =
      '{"ranAt":"2026-03-12T10:00:00.000Z","summary":' +
      '{"errors":"3","warnings":null,"info":1e999,"results":[]}}';
    const transportSpy = transport(
      () => new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
    );
    const { container } = render(<CorpusLintPanel client={transportSpy.client} />);
    await clickRun();

    const labels = {
      errors: ingestText("corpusLintSeverityErrors"),
      warnings: ingestText("corpusLintSeverityWarnings"),
      info: ingestText("corpusLintSeverityInfo"),
    } as const;

    for (const severity of ["errors", "warnings", "info"] as const) {
      const row = screen.getByTestId(`corpus-lint-severity-${severity}`);
      expect(row.getAttribute("data-severity-unreported")).toBe("true");
      expect(row.getAttribute("data-severity")).toBeNull();
      expect(row.getAttribute("data-severity-zero")).toBeNull();
      // The row states its own fact in words, and never a digit it did not receive.
      expect(row.textContent).toBe(
        ingestText("corpusLintSeverityRow")(
          labels[severity],
          ingestText("corpusLintCountUnknown"),
        ),
      );
      expect(row.textContent).not.toMatch(/\d/);
    }

    // Not one measured zero was invented for the three severities that could not be read.
    expect(container.querySelectorAll("[data-severity-zero]")).toHaveLength(0);
    // The empty `results` is still an answer, so the run says it found nothing.
    expect(panel().textContent ?? "").toContain(ingestText("corpusLintFoundNothing"));
  });

  it("never draws health in the DOM, which nothing in this build has verified", async () => {
    const transportSpy = transport(() =>
      json({
        ranAt: "2026-03-12T10:00:00.000Z",
        summary: {
          errors: 1,
          warnings: 0,
          info: 0,
          results: [{ rule: "kg/entities", message: "una" }],
          health: { score: 0.42, status: "degraded" },
        },
      }),
    );
    const { container } = render(<CorpusLintPanel client={transportSpy.client} />);
    await clickRun();

    //
    // Measured on `innerHTML` and not on `textContent`: `health` could reach the DOM as an
    // attribute, a class or a `data-*` hook and never appear in the text, so the text alone would
    // pass over exactly the leak this rules out. Nothing here has verified what `health` means —
    // not its scale, not its direction, not whether a low number is good — so no part of it is
    // drawn, named or keyed. Asserting it did NOT swallow the real content either is what keeps
    // this from passing on an empty panel.
    const html = container.innerHTML;
    expect(html).not.toMatch(/health/i);
    expect(html).not.toContain("0.42");
    expect(html).not.toContain("degraded");
    expect(html).not.toContain("score");
    expect(ruleIds()).toEqual(["kg/entities"]);
    expect(severityRow("errors")).toContain("1");
  });
});

// ---------------------------------------------------------------------------
// 4. A refusal is shown in the server's own words, and leaves nothing behind
// ---------------------------------------------------------------------------

describe("CorpusLintPanel: a failed run is not a result", () => {
  it("shows the 503 body verbatim and clears the previous result", async () => {
    const said = "this deployment has no INGEST_API_BASE_URL, so it cannot lint a corpus";
    let answer: () => Response = () => json(bigReport());
    const transportSpy = transport(() => answer());

    render(<CorpusLintPanel client={transportSpy.client} />);
    await clickRun();
    // A good run is on screen first, which is what makes the "no stale result" half meaningful.
    expect(screen.getByTestId("corpus-lint-ran-at")).toBeDefined();
    expect(ruleIds().length).toBeGreaterThan(0);

    answer = () => json({ error: "ingest_not_configured", message: said }, 503);
    await clickRun();

    const error = screen.getByTestId("corpus-lint-error");
    expect(error.textContent).toContain(said);
    expect(error.getAttribute("role")).toBe("alert");
    // No counts and no groups: the refusal replaced the result instead of sitting beside it.
    expect(screen.queryByTestId("corpus-lint-ran-at")).toBeNull();
    expect(screen.queryByTestId("corpus-lint-severity-errors")).toBeNull();
    expect(ruleIds()).toHaveLength(0);
    expect(truncations()).toHaveLength(0);
    // The control is usable again: one click, one request, no retry loop.
    expect(button().disabled).toBe(false);
    expect(transportSpy.seen).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 5. The session rule is the app's, not this panel's
// ---------------------------------------------------------------------------

describe("CorpusLintPanel: a dead session signs out like the rest of the app", () => {
  it("a 401 on the panel's client runs the SAME sign-out path, and leaves no result standing", async () => {
    /*
      THE RULE: this panel is part of the session, not a surface of its own. A 401 mid-run means the
      session is gone — expired, or signed out from another tab — and the answer the rest of the app
      gives is `onUnauthorized`, which asks for the password again (`App.tsx`'s `Session` builds the
      client with it). A panel that built its OWN `ApiClient` had no handler, so the same event
      rendered as `No se pudo ejecutar el lint del corpus… request failed with 401`: one screen
      reporting a failure the app had already answered.

      Both halves are asserted, because either one alone would pass over the defect: the callback
      FIRES (so the client in use carries the session's handler), and the previous run does NOT
      survive (so the refusal is not drawn beside a result that is no longer this session's).
    */
    let answer: () => Response = () => json(bigReport());
    const signedOut = vi.fn();
    const transportSpy = transport(() => answer(), { onUnauthorized: signedOut });

    render(<CorpusLintPanel stackId="stack-a" client={transportSpy.client} />);
    await clickRun();

    // A good run is on screen first: that is what makes the "no stale result" half meaningful.
    expect(screen.getByTestId("corpus-lint-ran-at")).toBeDefined();
    expect(ruleIds().length).toBeGreaterThan(0);
    expect(signedOut).not.toHaveBeenCalled();

    answer = () => json({ error: "unauthorized", message: "session expired" }, 401);
    await clickRun();

    // The session path, not a local sentence: the client's own handler ran, once.
    expect(signedOut).toHaveBeenCalledTimes(1);
    // Nothing from the earlier run stands beside the refusal.
    expect(screen.queryByTestId("corpus-lint-ran-at")).toBeNull();
    expect(screen.queryByTestId("corpus-lint-severity-errors")).toBeNull();
    expect(ruleIds()).toHaveLength(0);
    expect(truncations()).toHaveLength(0);
    // And the refusal is still stated in the server's words while the app signs the user out.
    expect(screen.getByTestId("corpus-lint-error").textContent).toContain("session expired");
  });

  it("mounts on the ingest surface with the HOOK's client, so its runs share that session", async () => {
    /*
      The mount point, not the prop: `IngestJobsPanel` has to hand over `ingest.client`, the client
      `useIngest` was built with, and not construct one of its own. Proven by the transport — the
      click must reach THAT client's `fetch`, and its `onUnauthorized` must be the one called —
      because a locally built client would answer the same URL with a stubbed request nobody here
      can see.
    */
    const signedOut = vi.fn();
    const seen: Seen[] = [];
    const client = new ApiClient({
      baseUrl: "/api",
      headers: () => ({}),
      fetchImpl: (async (url: string, init?: RequestInit) => {
        seen.push({ method: init?.method ?? "GET", url });
        return json({ error: "unauthorized", message: "session expired" }, 401);
      }) as unknown as typeof fetch,
      onUnauthorized: signedOut,
    });

    render(<IngestJobsPanel ingest={fakeIngest({ client })} onClose={() => {}} />);
    await clickRun();

    expect(seen).toEqual([
      {
        method: "GET",
        url: "/api/stacks/0f8b1e42-1111-2222-3333-444455556666/contradictions",
      },
      {
        method: "GET",
        url: "/api/stacks/0f8b1e42-1111-2222-3333-444455556666/relationships?include_retired=false",
      },
      {
        method: "GET",
        url: "/api/stacks/0f8b1e42-1111-2222-3333-444455556666/documents",
      },
      { method: "POST", url: "/api/lint/corpus" },
    ]);
    expect(signedOut).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("corpus-lint-error").textContent).toContain("session expired");
  });
});

// ---------------------------------------------------------------------------
// 6. It is not the tier axis, and it is not the existing lint strip
// ---------------------------------------------------------------------------

describe("CorpusLintPanel: a different axis, a different panel", () => {
  it("puts no threat hook on anything it draws", async () => {
    const transportSpy = transport(() => json(bigReport()));
    const { container } = render(
      <CorpusLintPanel stackId="stack-a" client={transportSpy.client} />,
    );
    await clickRun();

    // Severities are `errors`/`warnings`/`info`, NOT HIGH/MEDIUM/LOW: no element may wear the
    // tier hook, and no measured zero may wear the tier's zero hook either.
    expect(container.querySelectorAll("[data-threat]")).toHaveLength(0);
    expect(container.querySelectorAll("[data-threat-zero]")).toHaveLength(0);
    // And none of the tier strip's classes or test ids leak into this panel.
    expect(container.querySelectorAll(".lint-tier, .lint-strip")).toHaveLength(0);
    expect(container.querySelectorAll('[data-testid^="lint-"]')).toHaveLength(0);
  });

  it("mounts on the ingest surface without disturbing its existing lint hooks", () => {
    const { container } = render(<IngestJobsPanel ingest={fakeIngest()} onClose={() => {}} />);

    expect(screen.getByTestId("corpus-lint-panel")).toBeDefined();
    // The panel asks for nothing until its own button is pressed.
    expect(screen.getByTestId("corpus-lint-run")).toBeDefined();
    expect(screen.queryByTestId("corpus-lint-ran-at")).toBeNull();
    // The job-level lint strip belongs to a job, and none is on screen: this panel adds none.
    expect(screen.queryAllByTestId("lint-strip")).toHaveLength(0);
    expect(container.querySelectorAll("[data-threat]")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 7. The vocabulary is the WIRE's: quoted in English, never translated
// ---------------------------------------------------------------------------

describe("CorpusLintPanel: the producer's vocabulary stays English", () => {
  it("draws `error`/`warning` findings and a `broken-citation` rule without translating them", async () => {
    /*
      THE RULE: prose is Spanish, VOCABULARY is not. `errors` / `warnings` / `info` are the
      summary's own keys and `broken-citation` is a rule id — a producer's identifier. A reader who
      reads `advertencias` on screen cannot match it against the payload, the server's log or any
      other surface, so translating one loses the only name that value has.

      Asserted as LITERALS and not through `ingestText`: reading the texts module back would pass
      for whatever that module says TODAY, which is exactly the defect this test exists to catch.
      The payload also carries a per-finding `severity` on the wire's own spelling, so a panel that
      ever starts drawing it has to draw it in English too.
    */
    const transportSpy = transport(() =>
      json({
        ranAt: "2026-03-12T10:00:00.000Z",
        summary: {
          errors: 2,
          warnings: 3,
          info: 1,
          results: [
            { rule: "broken-citation", severity: "error", message: "citation target missing" },
            { rule: "broken-citation", severity: "warning", message: "citation closes early" },
          ],
        },
      }),
    );
    render(<CorpusLintPanel client={transportSpy.client} />);
    await clickRun();

    // The three labels ARE the payload's keys, in the payload's own spelling.
    expect(severityRow("errors")).toBe("errors: 2");
    expect(severityRow("warnings")).toBe("warnings: 3");
    expect(severityRow("info")).toBe("info: 1");

    // The rule id reaches the DOM verbatim, and its count is stated as `findings`.
    expect(ruleIds()).toEqual(["broken-citation"]);
    const group = screen.getAllByTestId("corpus-lint-rule")[0] as HTMLElement;
    expect(group.textContent).toContain("broken-citation: 2 findings");

    // No Spanish rendering of a word the wire owns appears anywhere on this panel.
    const said = panel().textContent ?? "";
    expect(said).toMatch(/findings/i);
    for (const translated of [/hallazgo/i, /advertencia/i, /informativo/i, /errores/i]) {
      expect(said).not.toMatch(translated);
    }

    // The job-level strip names the same count with the same word: one defect, two surfaces.
    expect(ingestText("lintBadgeReported")).toBe("findings");
    // A count of ONE has its own shape: the copy module chooses it, so no call site can ship
    // `1 findings`. Asserted exactly, so a plural-only template fails here.
    expect(ingestText("lintReported")(1)).toBe("El lint se ejecutó e informó 1 finding.");
    expect(ingestText("lintReported")(1)).not.toMatch(/hallazgo/i);
  });
});
