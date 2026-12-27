import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { IngestJobsPanel } from "./IngestJobsPanel.tsx";
import { ApiClient, type ListedDocument } from "../lib/api.ts";
import type { IngestJob } from "../lib/ingest.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import type { UseIngestResult } from "../lib/use-ingest.ts";
import { documentRecompileStepText, type DocumentRecompileOutcome } from "../lib/use-ingest.ts";

/**
 * WHY THESE ASSERTIONS
 *
 * The operator controls sit on a surface that could easily become convenient instead of
 * true, and two of those temptations are scope decisions, not styling:
 *
 *   - the panel must never pre-judge whether a job may be deleted. A working job is
 *     REFUSED by the host (`409 job_still_working`); deciding locally from the job's own
 *     status would hide the host's answer and invent a policy nobody asked for. So a
 *     running job keeps BOTH controls enabled, and the only thing that disables a row is
 *     that SAME id's request being in flight.
 *   - there is no cancel in this product, at any layer (S7). The upstream service cannot
 *     interrupt a job, so no control, label, `title` or `aria-label` may promise it, and
 *     the panel has to say out loud that a working job is refused rather than stopped.
 *
 * The hint itself is prose, not a control: it says "stopped" on purpose, which is why
 * the scope sweep below reads controls and their labels only, and why the hint's exact
 * sentence has its own assertion.
 */

const STACK_ID = "0f8b1e42-1111-2222-3333-444455556666";

/** A job the LOCAL view knows is still working — the case a `409` is the answer to. */
function runningJob(): IngestJob {
  return {
    id: "job_1",
    source: "https://example.com/a",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ingest: { status: "running", stage: "committing", attempts: [] },
    compile: { status: "running", progress: null },
  };
}

/**
 * The transport the fake surface carries: a client that REFUSES to be used.
 *
 * `useIngest` exposes the client it was built with (`UseIngestResult.client`), because a surface
 * mounted beside it — the corpus lint panel — must sign a dead session out the same way the rest of
 * the app does. So the fake has to carry one, and it is one that REFUSES to be used: a test here
 * that accidentally reaches the network fails with this sentence instead of a silent 404.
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

/** The hook's public surface, with the running job on screen and nothing else set. */
function fakeIngest(overrides: Partial<UseIngestResult> = {}): UseIngestResult {
  const active = runningJob();
  return {
    stackId: STACK_ID,
    resolvedStackId: STACK_ID,
    stackIds: [STACK_ID],
    chooseStackId: () => {},
    blockedProblem: null,
    client: inertClient(),
    documents: [],
    uploading: false,
    listDocuments: async () => {},
    upload: async () => null,
    removeDocument: async () => {},
    retractDocument: async () => {},
    ingestDocument: async () => {},
    recompileDocument: async () => {},
    recompilingIds: new Set<string>(),
    recompileOutcomes: {},
    recompileSettled: 0,
    documentsNotice: null,
    jobs: [active],
    activeJob: active,
    activeId: active.id,
    loadingList: false,
    listNotice: null,
    pollNotice: null,
    starting: false,
    following: false,
    setListLive: () => {},
    start: async () => {},
    follow: () => {},
    stopFollowing: () => {},
    refreshList: async () => {},
    deleteJob: async () => {},
    retryJob: async () => {},
    deletingIds: new Set<string>(),
    retryingIds: new Set<string>(),
    retractingIds: new Set<string>(),
    clearPollNotice: () => {},
    ...overrides,
  };
}

function panel(overrides: Partial<UseIngestResult> = {}) {
  return render(<IngestJobsPanel ingest={fakeIngest(overrides)} onClose={() => {}} />);
}

function deleteButton(): HTMLButtonElement {
  return screen.getByLabelText(ingestText("deleteJobLabel")("job_1")) as HTMLButtonElement;
}

function retryButton(): HTMLButtonElement {
  return screen.getByLabelText(ingestText("retryJobLabel")("job_1")) as HTMLButtonElement;
}

describe("IngestJobsPanel: the host decides whether a job may be deleted, not the panel", () => {
  it("keeps Delete and Retry enabled on a job that is still working", () => {
    // Nothing here reads the job's status: it is `running` in both dimensions and the
    // controls stay live, because the host's `409 job_still_working` is the authority on
    // whether this job may be deleted — and it is an answer the operator has to read.
    panel();
    expect(deleteButton().disabled).toBe(false);
    expect(retryButton().disabled).toBe(false);
  });

  it("disables the row while THAT id's delete is in flight, and names the request", () => {
    // One click, one request: while the DELETE for this id is out, a second click
    // cannot mean a second delete, and the label says which request is running.
    panel({ deletingIds: new Set(["job_1"]) });
    expect(deleteButton().disabled).toBe(true);
    expect(deleteButton().textContent).toBe(ingestText("deleting"));
    // The retry of the same id is refused locally for the same reason: one job, one
    // pending control.
    expect(retryButton().disabled).toBe(true);
  });

  it("leaves the row enabled when a DIFFERENT id is in flight", () => {
    // The in-flight state is per id, never global: another row's delete or retry must
    // not make this job look busy, and must not swallow a legitimate second action.
    panel({ deletingIds: new Set(["job_9"]), retryingIds: new Set(["job_9"]) });
    expect(deleteButton().disabled).toBe(false);
    expect(retryButton().disabled).toBe(false);
    expect(deleteButton().textContent).toBe(ingestText("delete"));
    expect(retryButton().textContent).toBe(ingestText("retry"));
  });
});

describe("IngestJobsPanel: nothing on this surface promises to cancel, stop, abort or interrupt", () => {
  it("names no control, label, title or aria-label after an interruption", () => {
    const { container } = panel({ following: true });

    // Controls and their labels only. The hint is prose and is asserted separately; a
    // control is what a user can press, and pressing one must never look like a stop.
    const controls = [
      ...container.querySelectorAll("button, a, input, select, label, [role='button']"),
    ];
    const surfaces = controls.flatMap((element) => [
      element.textContent ?? "",
      element.getAttribute("aria-label") ?? "",
      element.getAttribute("title") ?? "",
    ]);

    // The sweep has to have something to sweep, or a panel that rendered nothing would
    // pass this by accident.
    expect(controls.length).toBeGreaterThan(5);
    for (const surface of surfaces) {
      expect(surface).not.toMatch(/cancel|stop|deten|abort|interrump|parar/i);
    }
  });

  it("says that a working job is refused rather than stopped", () => {
    // S7 in words: the operator has to know the refusal is the outcome, not a stall.
    panel();
    expect(screen.getByText(ingestText("jobControlHint"))).toBeDefined();
  });
});

/**
 * THE PER-DOCUMENT RE-COMPILE ROW, as the panel draws it from the hook's state.
 *
 * Four states and one control, and the assertions are about what each state READS as: an
 * idle row offers the verb and says nothing else, a running row forbids a second click and
 * names the accepted job, a settled row states the result the backend returned, and a failed
 * one puts the backend's own words in an alert. Everything the panel says is read back from
 * the texts module, so a reworded sentence moves the expectation with it.
 */
describe("IngestJobsPanel: the re-compile row's four states", () => {
  function storedDocument(): ListedDocument {
    return {
      id: "d1",
      filename: "contrato.pdf",
      bytes: 2048,
      contentType: "application/pdf",
      createdAt: "2026-01-01T00:00:00.000Z",
      contentHash: "a3".repeat(32),
      ingest: null,
    };
  }

  function recompileButton(): HTMLButtonElement {
    return screen.getByRole("button", {
      name: ingestText("recompileDocumentLabel")("contrato.pdf"),
    }) as HTMLButtonElement;
  }

  function rowState(container: HTMLElement, state: string): HTMLElement | null {
    return container.querySelector(`[data-recompile-state="${state}"]`);
  }

  it("idle: offers the verb, says nothing else, and leaves the other controls alone", () => {
    const { container } = panel({ documents: [storedDocument()] });

    expect(recompileButton().disabled).toBe(false);
    expect(recompileButton().textContent).toBe(ingestText("recompileDocument"));
    expect(rowState(container, "running")).toBeNull();
    expect(rowState(container, "done")).toBeNull();
    expect(rowState(container, "failed")).toBeNull();
    // The two controls this row already had are untouched.
    expect(screen.getByRole("button", { name: ingestText("ingestDocument") })).toBeDefined();
    expect(
      (screen.getByRole("button", {
        name: ingestText("deleteDocumentLabel")("contrato.pdf"),
      }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("running: disables THIS row's control and says «Recompilando…»", () => {
    const running = panel({
      documents: [storedDocument()],
      recompilingIds: new Set(["d1"]),
    });
    expect(recompileButton().disabled).toBe(true);
    expect(recompileButton().textContent).toBe(ingestText("recompiling"));
    expect(rowState(running.container, "running")!.textContent).toBe(ingestText("recompiling"));
    // The retraction of the same row is NOT disabled by a recompile: they are different
    // requests with their own markers.
    expect(
      (screen.getByRole("button", {
        name: ingestText("deleteDocumentLabel")("contrato.pdf"),
      }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  /** One step of a settled sequence, by the step token it declares. */
  function stepNode(container: HTMLElement, step: string): HTMLElement {
    return container.querySelector(`[data-recompile-step="${step}"]`) as HTMLElement;
  }

  it("done: states each step and publishes the dimensions the wiki compile reported", () => {
    const wikiStep = {
      kind: "ok" as const,
      step: "wiki" as const,
      result: {
        compiled: true,
        status: "done",
        source: { status: "done", chunks: 7, requests: 2 },
      },
    };
    const outcome: DocumentRecompileOutcome = {
      documentId: "d1",
      kind: "done",
      steps: [wikiStep, { kind: "ok", step: "kg" }, { kind: "ok", step: "lintKg" }, { kind: "ok", step: "lintCorpus" }],
    };
    const { container } = panel({
      documents: [storedDocument()],
      recompileOutcomes: { d1: outcome },
    });

    const done = rowState(container, "done")!;
    const wiki = stepNode(container, "wiki");
    expect(wiki.textContent).toBe(documentRecompileStepText(wikiStep));
    expect(wiki.textContent).toContain(ingestText("recompileStepWiki"));
    expect(wiki.textContent).toContain("source done");
    expect(wiki.textContent).toContain(ingestText("chunkCountWord")(7));
    expect(wiki.getAttribute("role")).toBe("status");
    expect(stepNode(container, "kg").textContent).toBe(
      documentRecompileStepText({ kind: "ok", step: "kg" }),
    );
    expect(done.querySelectorAll("[data-recompile-step]")).toHaveLength(4);
    expect(recompileButton().disabled).toBe(false);
  });

  it("done without dimensions: states the wiki step without inventing a summary", () => {
    const wikiStep = { kind: "ok" as const, step: "wiki" as const, result: { compiled: true } };
    const outcome: DocumentRecompileOutcome = {
      documentId: "d1",
      kind: "done",
      steps: [wikiStep],
    };
    const { container } = panel({
      documents: [storedDocument()],
      recompileOutcomes: { d1: outcome },
    });

    const wiki = stepNode(container, "wiki");
    expect(wiki.textContent).toBe(documentRecompileStepText(wikiStep));
    expect(wiki.textContent).toContain(ingestText("recompileStepWiki"));
    expect(wiki.textContent).not.toContain("dimensions");
    expect(wiki.getAttribute("role")).toBe("status");
  });

  it("failed: puts the backend's own sentence in an alert, beside the steps that succeeded", () => {
    const kgStep = {
      kind: "failed" as const,
      step: "kg" as const,
      message: "another compile is in progress",
    };
    const outcome: DocumentRecompileOutcome = {
      documentId: "d1",
      kind: "failed",
      steps: [{ kind: "ok", step: "wiki" }, kgStep],
    };
    const { container } = panel({
      documents: [storedDocument()],
      recompileOutcomes: { d1: outcome },
    });

    const failed = rowState(container, "failed")!;
    const kg = stepNode(container, "kg");
    expect(kg.getAttribute("role")).toBe("alert");
    expect(kg.textContent).toBe(documentRecompileStepText(kgStep));
    expect(kg.textContent).toContain("another compile is in progress");
    expect(stepNode(container, "wiki").getAttribute("role")).toBe("status");
    expect(failed.querySelectorAll("[data-recompile-step]")).toHaveLength(2);
    expect(rowState(container, "done")).toBeNull();
  });

  /** The settled summary the row draws beside its steps (S4). */
  function summaryNode(container: HTMLElement): HTMLElement {
    return container.querySelector("[data-recompile-summary]") as HTMLElement;
  }

  it("the summary is drawn only once the sequence settled, and only an ok step is a status", () => {
    // Mid-sequence: the settled steps are shown under «Recompilando…», and no summary claims the
    // sequence is over.
    const running = panel({
      documents: [storedDocument()],
      recompilingIds: new Set(["d1"]),
      recompileOutcomes: {
        d1: {
          documentId: "d1",
          kind: "running",
          steps: [{ kind: "ok", step: "wiki", result: { compiled: 0, skipped: 1, deleted: 0 } }],
        },
      },
    });
    expect(summaryNode(running.container)).toBeNull();

    // Settled with a skipped-all KG compile: the summary states the real outcome instead of four
    // green oks, and every non-ok step announces as an alert.
    const outcome: DocumentRecompileOutcome = {
      documentId: "d1",
      kind: "done",
      steps: [
        { kind: "ok", step: "wiki", result: { compiled: 0, skipped: 1, deleted: 0 } },
        {
          kind: "skipped",
          step: "kg",
          kg: {
            documents: 2,
            compiled: 0,
            skipped: 2,
            failed: 0,
            skippedGroups: [{ count: 2, reason: "no_chunks" }],
            failedNotes: [],
          },
        },
        { kind: "ok", step: "lintKg" },
        { kind: "ok", step: "lintCorpus" },
      ],
    };
    const { container } = panel({
      documents: [storedDocument()],
      recompileOutcomes: { d1: outcome },
    });

    const done = rowState(container, "done")!;
    expect(summaryNode(container).textContent).toBe(
      "wiki ok · kg sin compilar (2 skipped) · lints ok",
    );
    const kg = stepNode(container, "kg");
    expect(kg.getAttribute("data-recompile-step-state")).toBe("skipped");
    expect(kg.getAttribute("role")).toBe("alert");
    expect(kg.textContent).toContain("2 documentos skipped (no_chunks)");
    expect(stepNode(container, "wiki").getAttribute("role")).toBe("status");
    expect(done.querySelectorAll("[data-recompile-step]")).toHaveLength(4);
  });

  it("warning, skipped and unknown steps all announce as alerts, and the wiki warning quotes «con errores (N)»", () => {
    const cases: Array<{ step: DocumentRecompileOutcome["steps"][number]; text: string }> = [
      {
        step: {
          kind: "warning",
          step: "wiki",
          result: { compiled: 0, skipped: 1, deleted: 0, errors: ["page boom"] },
        },
        text: "con errores (1)",
      },
      {
        step: {
          kind: "skipped",
          step: "kg",
          kg: {
            documents: 1,
            compiled: 0,
            skipped: 1,
            failed: 0,
            skippedGroups: [{ count: 1, reason: "no_chunks" }],
            failedNotes: [],
          },
        },
        text: "1 documento skipped (no_chunks)",
      },
      { step: { kind: "unknown", step: "kg" }, text: "estado desconocido" },
    ];
    for (const entry of cases) {
      const { container, unmount } = panel({
        documents: [storedDocument()],
        recompileOutcomes: { d1: { documentId: "d1", kind: "done", steps: [entry.step] } },
      });
      const node = stepNode(container, entry.step.step);
      expect(node.getAttribute("role")).toBe("alert");
      expect(node.textContent).toBe(documentRecompileStepText(entry.step));
      expect(node.textContent).toContain(entry.text);
      unmount();
    }
  });
});
