import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ContradictionActions } from "./contradiction-actions.tsx";
import { IngestJobsPanel } from "./IngestJobsPanel.tsx";
import { ApiClient } from "../lib/api.ts";
import {
  CONTRADICTION_RESOLVE_STATUSES,
  type ContradictionFinding,
} from "../lib/contradictions.ts";
import { ingestText } from "../lib/ingest-texts.ts";
import type { UseIngestResult } from "../lib/use-ingest.ts";

/**
 * WHAT THESE TESTS ARE ALLOWED TO CATCH
 *
 * The MEDIUM half of the contradiction surface (R1 listing, R2 resolve, R3 accept) is a set of
 * WIRE EXACT statements, and every assertion here fails if it stops being one:
 *
 *  - a listing that is not the contract's GET path, or that never runs on mount;
 *  - an R2 body carrying a `reason` or an `actor` the contract never asked for, or a status that
 *    is not one of the six the backend accepts;
 *  - an R3 call that sends a body at all (`accept` takes none);
 *  - an acting control on a finding that carries no `findingId`, or on a threat that is not
 *    `MEDIUM` — availability is gated on the wire data, never on a guess;
 *  - a 409/404 whose server sentence is replaced by a status code;
 *  - a 200 `refused` drawn as a success, or an outcome line that drops the server's `message`;
 *  - an invented field: a key the payload did not publish must not appear on the row;
 *  - a request that is not visibly pending, so a second click can fire while the first is out.
 */

// ---------------------------------------------------------------------------
// The transport and the payloads
// ---------------------------------------------------------------------------

const STACK_ID = "stack-a";
const FINDING_ID = "kgf:medium";
const MESSAGE = '"run npm ci" contradicts "run npm install"';

interface Seen {
  method: string;
  url: string;
  body: string | undefined;
  contentType: string | undefined;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A real `ApiClient` over a recording transport: the component's own call is what is under test. */
function transport(answer: (request: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const request: Seen = {
      method: init?.method ?? "GET",
      url,
      body: typeof init?.body === "string" ? init.body : undefined,
      contentType: headers["content-type"],
    };
    seen.push(request);
    return answer(request);
  });
  const client = new ApiClient({
    baseUrl: "/api",
    headers: () => ({}),
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  return { client, seen };
}

function mediumFinding(overrides: Partial<ContradictionFinding> = {}): ContradictionFinding {
  return {
    stackId: STACK_ID,
    findingId: FINDING_ID,
    rule: "contradicts-command",
    threat: "MEDIUM",
    class: "entity",
    subject: "install",
    message: MESSAGE,
    status: "reported",
    ...overrides,
  };
}

function fieldEntries(row: HTMLElement): Array<[string | null, string | null]> {
  return [...row.querySelectorAll('[data-testid="contradiction-actions-field"]')].map((node) => [
    node.getAttribute("data-field"),
    node.textContent,
  ]);
}

function buttonsDisabled(): boolean[] {
  return screen.getAllByRole("button").map((node) => (node as HTMLButtonElement).disabled);
}

// ---------------------------------------------------------------------------
// 1. R1: the listing is loaded on mount and read through the wire's own fields
// ---------------------------------------------------------------------------

describe("ContradictionActions: the R1 listing", () => {
  it("loads on mount with the contract's GET path", async () => {
    const { client, seen } = transport(() => json([mediumFinding()]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await screen.findByTestId("contradiction-actions-row");
    expect(seen).toEqual([
      {
        method: "GET",
        url: `/api/stacks/${STACK_ID}/contradictions`,
        body: undefined,
        contentType: undefined,
      },
    ]);
  });

  it("draws the message verbatim and every field the payload published", async () => {
    const { client } = transport(() => json([mediumFinding()]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    expect(screen.getByTestId("contradiction-actions-message").textContent).toBe(MESSAGE);
    expect(fieldEntries(row)).toEqual([
      ["findingId", `findingId: ${FINDING_ID}`],
      ["subject", "subject: install"],
      ["threat", "threat: MEDIUM"],
      ["status", "status: reported"],
    ]);
  });

  it("invents nothing for a field the payload did not publish", async () => {
    const { client } = transport(() => json([{ message: "solo un mensaje" }]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    expect(screen.getByTestId("contradiction-actions-message").textContent).toBe(
      "solo un mensaje",
    );
    expect(fieldEntries(row)).toEqual([]);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("says so when the listing is empty, and draws no row", async () => {
    const { client } = transport(() => json([]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-empty").textContent).toBe(
        ingestText("lintContradictionsActionsEmpty"),
      ),
    );
    expect(screen.queryAllByTestId("contradiction-actions-row")).toHaveLength(0);
  });

  it("shows the server's 404 sentence verbatim when the listing fails", async () => {
    const said = `Stack '${STACK_ID}' not found`;
    const { client, seen } = transport(() => json({ detail: said }, 404));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-load-error").textContent).toBe(
        ingestText("lintContradictionsActionsLoadError")(said),
      ),
    );
    expect(screen.queryAllByTestId("contradiction-actions-row")).toHaveLength(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(seen).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 2. S8/S16: WHO gets controls. Threat MEDIUM and a findingId, or nobody
// ---------------------------------------------------------------------------

describe("ContradictionActions: acting controls are gated on the wire data", () => {
  it("offers the six R2 statuses and the R3 accept on a MEDIUM finding with a findingId", async () => {
    const { client } = transport(() => json([mediumFinding()]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await screen.findByTestId("contradiction-actions-row");
    for (const status of CONTRADICTION_RESOLVE_STATUSES) {
      const button = screen.getByTestId(`contradiction-actions-resolve-${status}`);
      // The label IS the wire value: translating it would lose the only name it has.
      expect(button.textContent).toBe(status);
    }
    expect(screen.getAllByTestId(/^contradiction-actions-resolve-/)).toHaveLength(
      CONTRADICTION_RESOLVE_STATUSES.length,
    );
    expect(screen.getByTestId("contradiction-actions-accept").textContent).toBe(
      ingestText("lintContradictionsActionsAccept"),
    );
    expect(screen.getAllByRole("button")).toHaveLength(
      CONTRADICTION_RESOLVE_STATUSES.length + 1,
    );
  });

  it("offers no control on a HIGH finding, and still draws its row", async () => {
    const { client } = transport(() =>
      json([
        mediumFinding({ findingId: "kgf:high", threat: "HIGH", message: "HIGH claim pair" }),
        mediumFinding(),
      ]),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const rows = await screen.findAllByTestId("contradiction-actions-row");
    expect(rows).toHaveLength(2);
    const highRow = rows.find((row) => row.textContent?.includes("HIGH claim pair"));
    expect(highRow).toBeDefined();
    expect((highRow as HTMLElement).querySelectorAll("button")).toHaveLength(0);
    expect(fieldEntries(highRow as HTMLElement)).toEqual([
      ["findingId", "findingId: kgf:high"],
      ["subject", "subject: install"],
      ["threat", "threat: HIGH"],
      ["status", "status: reported"],
    ]);
    // The MEDIUM row beside it keeps its own controls: the gate is per finding.
    expect((highRow as HTMLElement).textContent).not.toContain(
      ingestText("lintContradictionsActionsAccept"),
    );
  });

  it("offers no control on a MEDIUM finding that carries no findingId", async () => {
    const finding: ContradictionFinding = {
      threat: "MEDIUM",
      subject: "install",
      message: MESSAGE,
      status: "reported",
    };
    const { client } = transport(() => json([finding]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    expect(row.querySelectorAll("button")).toHaveLength(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByTestId("contradiction-actions-message").textContent).toBe(MESSAGE);
  });
});

// ---------------------------------------------------------------------------
// 3. R2 and R3: the exact requests the clicks send
// ---------------------------------------------------------------------------

describe("ContradictionActions: the clicks send the contract's exact requests", () => {
  it("sends POST resolve with a body of exactly {status} for every R2 status", async () => {
    for (const status of CONTRADICTION_RESOLVE_STATUSES) {
      const said = `finding '${FINDING_ID}' resolved as ${status}`;
      const { client, seen } = transport((request) =>
        request.method === "GET"
          ? json([mediumFinding()])
          : json({
              outcome: "resolved",
              findingId: FINDING_ID,
              status,
              reason: "chosen",
              resolvedAt: "2026-12-20T10:00:00.000Z",
              message: said,
            }),
      );
      const view = render(<ContradictionActions client={client} stackId={STACK_ID} />);

      fireEvent.click(await screen.findByTestId(`contradiction-actions-resolve-${status}`));
      await waitFor(() =>
        expect(screen.getByTestId("contradiction-actions-outcome").textContent).toBe(said),
      );

      const posts = seen.filter((entry) => entry.method === "POST");
      expect(posts).toEqual([
        {
          method: "POST",
          url: `/api/stacks/${STACK_ID}/contradictions/${encodeURIComponent(FINDING_ID)}/resolve`,
          body: JSON.stringify({ status }),
          contentType: "application/json",
        },
      ]);
      // NO reason and NO actor on R2: the contract asks for neither.
      const body = JSON.parse(posts[0]!.body as string) as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(["status"]);
      expect(body.status).toBe(status);
      view.unmount();
    }
  });

  it("sends POST accept with no body at all", async () => {
    const said = `finding '${FINDING_ID}' accepted`;
    const { client, seen } = transport((request) =>
      request.method === "GET"
        ? json([mediumFinding()])
        : json({
            outcome: "accepted",
            findingId: FINDING_ID,
            rule: "contradicts-command",
            reason: "accepted",
            findingCount: 2,
            acceptedCount: 1,
            message: said,
          }),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    fireEvent.click(await screen.findByTestId("contradiction-actions-accept"));
    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-outcome").textContent).toBe(said),
    );

    const posts = seen.filter((entry) => entry.method === "POST");
    expect(posts).toEqual([
      {
        method: "POST",
        url: `/api/stacks/${STACK_ID}/findings/${encodeURIComponent(FINDING_ID)}/accept`,
        body: undefined,
        contentType: undefined,
      },
    ]);
  });

  it("re-lists the findings after a successful action", async () => {
    const { client, seen } = transport((request) =>
      request.method === "GET"
        ? json([mediumFinding()])
        : json({
            outcome: "resolved",
            findingId: FINDING_ID,
            status: "keep_both",
            reason: "chosen",
            resolvedAt: null,
            message: "resolved",
          }),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-keep_both"));
    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-outcome").textContent).toBe("resolved"),
    );

    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `GET /api/stacks/${STACK_ID}/contradictions`,
      `POST /api/stacks/${STACK_ID}/contradictions/${encodeURIComponent(FINDING_ID)}/resolve`,
      `GET /api/stacks/${STACK_ID}/contradictions`,
    ]);
  });
});

// ---------------------------------------------------------------------------
// 4. S8: the pending state, the 409/404 errors, and the 200 outcome lines
// ---------------------------------------------------------------------------

describe("ContradictionActions: pending, error and outcome states", () => {
  it("disables the row's buttons and says it is pending while the request is out", async () => {
    let release: (response: Response) => void = () => {};
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { client } = transport((request) => (request.method === "GET" ? json([mediumFinding()]) : deferred));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-mark_disputed"));

    const pending = await screen.findByTestId("contradiction-actions-pending");
    expect(pending.textContent).toBe(ingestText("lintContradictionsActionsPending"));
    expect(buttonsDisabled()).toEqual(
      Array.from({ length: CONTRADICTION_RESOLVE_STATUSES.length + 1 }, () => true),
    );

    release(
      json({
        outcome: "resolved",
        findingId: FINDING_ID,
        status: "mark_disputed",
        reason: "chosen",
        resolvedAt: null,
        message: "marked as disputed",
      }),
    );

    await waitFor(() => expect(screen.queryByTestId("contradiction-actions-pending")).toBeNull());
    expect(screen.getByTestId("contradiction-actions-outcome").textContent).toBe(
      "marked as disputed",
    );
    expect(buttonsDisabled()).toEqual(
      Array.from({ length: CONTRADICTION_RESOLVE_STATUSES.length + 1 }, () => false),
    );
  });

  it("shows a 409's server sentence verbatim, re-enables the row and re-lists nothing", async () => {
    const said = `finding '${FINDING_ID}' is already resolved`;
    const { client, seen } = transport((request) =>
      request.method === "GET" ? json([mediumFinding()]) : json({ detail: said }, 409),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-supersede"));

    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-action-error").textContent).toBe(
        ingestText("lintContradictionsActionsError")(said),
      ),
    );
    expect(screen.getByTestId("contradiction-actions-action-error").textContent).toContain(said);
    expect(screen.queryByTestId("contradiction-actions-pending")).toBeNull();
    expect(screen.queryByTestId("contradiction-actions-outcome")).toBeNull();
    expect(buttonsDisabled()).toEqual(
      Array.from({ length: CONTRADICTION_RESOLVE_STATUSES.length + 1 }, () => false),
    );
    expect(seen.map((entry) => entry.method)).toEqual(["GET", "POST"]);
  });

  it("shows a 404's server sentence verbatim", async () => {
    const said = `finding '${FINDING_ID}' not found`;
    const { client } = transport((request) =>
      request.method === "GET" ? json([mediumFinding()]) : json({ detail: said }, 404),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    fireEvent.click(await screen.findByTestId("contradiction-actions-accept"));

    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-action-error").textContent).toBe(
        ingestText("lintContradictionsActionsError")(said),
      ),
    );
    expect(screen.getByTestId("contradiction-actions-action-error").textContent).toContain(said);
    expect(screen.queryByTestId("contradiction-actions-outcome")).toBeNull();
  });

  it("shows the 200 message for a resolved outcome", async () => {
    const said = `finding '${FINDING_ID}' resolved as reject_claim`;
    const { client } = transport((request) =>
      request.method === "GET"
        ? json([mediumFinding()])
        : json({
            outcome: "resolved",
            findingId: FINDING_ID,
            status: "reject_claim",
            reason: "chosen",
            resolvedAt: null,
            message: said,
          }),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-reject_claim"));

    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-outcome").textContent).toBe(said),
    );
    expect(screen.queryByTestId("contradiction-actions-action-error")).toBeNull();
  });

  it("shows the 200 message for a refused resolve, which is an answer and not a success", async () => {
    const said = `finding '${FINDING_ID}' was not resolved: only status 'reported' is writable`;
    const { client } = transport((request) =>
      request.method === "GET"
        ? json([mediumFinding()])
        : json({
            outcome: "refused",
            findingId: FINDING_ID,
            status: "human_review",
            reason: "not_writable",
            resolvedAt: null,
            message: said,
          }),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-human_review"));

    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-outcome").textContent).toBe(said),
    );
    expect(screen.queryByTestId("contradiction-actions-action-error")).toBeNull();
  });

  it("shows the 200 message for an accepted outcome and for a refused accept", async () => {
    const accepted = `finding '${FINDING_ID}' accepted`;
    const one = transport((request) =>
      request.method === "GET"
        ? json([mediumFinding()])
        : json({
            outcome: "accepted",
            findingId: FINDING_ID,
            rule: "contradicts-command",
            reason: "accepted",
            findingCount: 2,
            acceptedCount: 1,
            message: accepted,
          }),
    );
    const first = render(<ContradictionActions client={one.client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-accept"));
    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-outcome").textContent).toBe(accepted),
    );
    first.unmount();

    const refused = `Stack '${STACK_ID}' not found`;
    const two = transport((request) =>
      request.method === "GET"
        ? json([mediumFinding()])
        : json({
            outcome: "refused",
            findingId: FINDING_ID,
            rule: "contradicts-command",
            reason: "unknown_stack",
            findingCount: 0,
            acceptedCount: 0,
            message: refused,
          }),
    );
    render(<ContradictionActions client={two.client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-accept"));
    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-outcome").textContent).toBe(refused),
    );
    expect(screen.queryByTestId("contradiction-actions-action-error")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 5. The mount point: the ingest panel hands over the hook's own client and Stack
// ---------------------------------------------------------------------------

/** The hook's public surface, with nothing set: the panel is testable without a live client. */
function fakeIngest(overrides: Partial<UseIngestResult> = {}): UseIngestResult {
  return {
    stackId: STACK_ID,
    resolvedStackId: STACK_ID,
    stackIds: [STACK_ID],
    chooseStackId: vi.fn(),
    blockedProblem: null,
    client: new ApiClient({
      baseUrl: "/api",
      headers: () => ({}),
      fetchImpl: (async () => {
        throw new Error("this fake ingest client must not be used: pass one to the test");
      }) as unknown as typeof fetch,
    }),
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

describe("ContradictionActions: mounted beside the panels of the ingest surface", () => {
  it("lists with the hook's own client and the link's Stack", async () => {
    const { client, seen } = transport(() => json([mediumFinding()]));
    render(<IngestJobsPanel ingest={fakeIngest({ client })} onClose={() => {}} />);

    await waitFor(() =>
      expect(seen).toEqual([
        {
          method: "GET",
          url: `/api/stacks/${STACK_ID}/contradictions`,
          body: undefined,
          contentType: undefined,
        },
      ]),
    );
    expect(screen.getByTestId("contradiction-actions")).toBeDefined();
    expect(screen.getByTestId("contradiction-actions-row")).toBeDefined();
  });

  it("mounts nothing and asks for nothing when the link names no Stack", () => {
    const { client, seen } = transport(() => json([mediumFinding()]));
    render(
      <IngestJobsPanel
        ingest={fakeIngest({ client, stackId: null, resolvedStackId: null, stackIds: [] })}
        onClose={() => {}}
      />,
    );

    expect(screen.queryByTestId("contradiction-actions")).toBeNull();
    expect(seen).toHaveLength(0);
  });
});
