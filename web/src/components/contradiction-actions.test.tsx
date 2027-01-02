import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  CONTRADICTION_ACTIONS_QUARANTINE_ID,
  ContradictionActions,
} from "./contradiction-actions.tsx";
import { IngestJobsPanel } from "./IngestJobsPanel.tsx";
import { ApiClient, ApiError } from "../lib/api.ts";
import {
  CONTRADICTION_BLOCK_RESOLUTIONS,
  CONTRADICTION_RESOLVE_STATUSES,
  type ContradictionBlock,
  type ContradictionFinding,
  type ContradictionResolveStatus,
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

/**
 * The SIX statuses the R2 contract published before the PROVISIONAL `refuted` literal was
 * appended to the enum (S2/D4). These two wire-exact loops are scoped to them: the label-is-the-
 * wire-token rule and the "body carries nothing but `status`" rule are the six statuses' contract,
 * and `refuted` sends its own body of `{status, reason, actor, refutedBy?}` instead.
 */
const EXISTING_RESOLVE_STATUSES = [
  "keep_both",
  "mark_disputed",
  "supersede",
  "reject_claim",
  "request_more_evidence",
  "human_review",
] as const;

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
    for (const status of EXISTING_RESOLVE_STATUSES) {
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
    for (const status of EXISTING_RESOLVE_STATUSES) {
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
// 5. S9/S16: the HIGH half — quarantine notice, block listing and the R5 form
// ---------------------------------------------------------------------------

const TOKEN = "tok:1";
const HIGH_FINDING_ID = "kgf:high";

/**
 * `message: undefined` means the payload did not publish the key: the key is omitted from the
 * object (and so from the JSON wire), matching the contract's absent-key convention.
 */
function highFinding(
  overrides: Omit<Partial<ContradictionFinding>, "message"> & { message?: string | undefined } = {},
): ContradictionFinding {
  const { message, ...rest } = overrides;
  const finding = mediumFinding({
    findingId: HIGH_FINDING_ID,
    threat: "HIGH",
    message: '"run npm install" contradicts "run npm ci"',
    ...rest,
  });
  if (!("message" in overrides)) return finding;
  if (message === undefined) {
    const { message: _absent, ...withoutMessage } = finding;
    return withoutMessage;
  }
  return { ...finding, message };
}

/** `findingId: undefined` means the payload did not publish the key (see `highFinding`). */
function openBlock(
  overrides: Omit<Partial<ContradictionBlock>, "findingId"> & { findingId?: string | undefined } = {},
): ContradictionBlock {
  const { findingId, ...rest } = overrides;
  const block: ContradictionBlock = {
    stackId: STACK_ID,
    token: TOKEN,
    findingId: HIGH_FINDING_ID,
    status: "open",
    note: null,
    createdAt: "2026-12-20T09:00:00.000Z",
    ...rest,
  };
  if (!("findingId" in overrides)) return block;
  if (findingId === undefined) {
    const { findingId: _absent, ...withoutFindingId } = block;
    return withoutFindingId;
  }
  return { ...block, findingId };
}

/**
 * The R2 resolve path: `/contradictions/<findingId>/resolve` and NEVER R5's
 * `/contradiction-blocks/<token>/resolve`, which only shares the `/resolve` tail.
 */
const R2_RESOLVE_URL = /\/contradictions\/[^/]+\/resolve$/;

/**
 * The BFF's own enum check for the R2 resolve body, extracted so it can be asserted directly
 * and so the write stub cannot accept a status the BFF would reject.
 *
 * Returns the 400 `{error, message}` answer the BFF sends for a status outside
 * `CONTRADICTION_RESOLVE_STATUSES`, or `null` when the status is one of the seven literals.
 * The parity of that imported web constant with the BFF `RESOLVE_STATUSES` is pinned
 * server-side by the S5 contract test (`server/test/contradiction-actions.test.ts`).
 */
function invalidResolveStatus(body: unknown): { error: "invalid_status"; message: string } | null {
  const status =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).status
      : undefined;
  if (
    typeof status === "string" &&
    (CONTRADICTION_RESOLVE_STATUSES as readonly string[]).includes(status)
  ) {
    return null;
  }
  const quoted = CONTRADICTION_RESOLVE_STATUSES.map((value) => JSON.stringify(value));
  const list = `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1) ?? ""}`;
  return {
    error: "invalid_status",
    message: `status must be exactly ${list} (case-sensitive, untrimmed), got ${JSON.stringify(status)}`,
  };
}

/**
 * A transport that routes by the contract's two GETs and hands every write to `onWrite`.
 *
 * Routing on the URL instead of a call index keeps an assertion failure about the CONTRACT (a
 * missing `?status=open`, a wrong finding segment) instead of about stub ordering.
 *
 * The R2 resolve write is validated against `CONTRADICTION_RESOLVE_STATUSES` first, exactly as
 * the BFF does: an out-of-enum status answers 400 `invalid_status` and `onWrite` is never
 * called. The R5 write path is untouched by that guard.
 */
function surface(options: {
  findings: readonly ContradictionFinding[];
  blocks?: readonly ContradictionBlock[];
  onWrite?: (request: Seen) => Response | Promise<Response>;
}) {
  return transport((request) => {
    if (request.method === "GET" && request.url.includes("/contradiction-blocks")) {
      return json(options.blocks ?? []);
    }
    if (request.method === "GET") return json(options.findings);
    if (request.method === "POST" && R2_RESOLVE_URL.test(request.url)) {
      const parsed: unknown = request.body === undefined ? null : JSON.parse(request.body);
      const invalid = invalidResolveStatus(parsed);
      if (invalid !== null) return json(invalid, 400);
    }
    return options.onWrite
      ? options.onWrite(request)
      : json({ detail: `unexpected ${request.method} ${request.url}` }, 500);
  });
}

function blockFieldEntries(block: HTMLElement): Array<[string | null, string | null]> {
  return [...block.querySelectorAll('[data-testid="contradiction-actions-block-field"]')].map(
    (node) => [node.getAttribute("data-field"), node.textContent],
  );
}

function fillForm(
  block: HTMLElement,
  values: { resolution?: string; reason?: string; actor?: string },
): void {
  if (values.resolution !== undefined) {
    fireEvent.click(
      within(block).getByTestId(`contradiction-actions-resolution-${values.resolution}`),
    );
  }
  if (values.reason !== undefined) {
    fireEvent.change(
      within(block).getByLabelText(ingestText("lintContradictionsActionsBlockReasonLabel"), {
        exact: false,
      }),
      { target: { value: values.reason } },
    );
  }
  if (values.actor !== undefined) {
    fireEvent.change(
      within(block).getByLabelText(ingestText("lintContradictionsActionsBlockActorLabel"), {
        exact: false,
      }),
      { target: { value: values.actor } },
    );
  }
}

describe("ContradictionActions: the R4 block listing", () => {
  it("asks for the open blocks with the contract's GET path when a HIGH finding is present", async () => {
    const { client, seen } = surface({
      findings: [highFinding(), mediumFinding()],
      blocks: [openBlock()],
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await screen.findByTestId("contradiction-actions-block");
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `GET /api/stacks/${STACK_ID}/contradictions`,
      `GET /api/stacks/${STACK_ID}/contradiction-blocks?status=open`,
    ]);
  });

  it("issues no R4 request and draws no quarantine section when no HIGH finding is present", async () => {
    const { client, seen } = surface({
      findings: [
        mediumFinding(),
        mediumFinding({ findingId: "kgf:low", threat: "LOW", message: "LOW claim pair" }),
      ],
      blocks: [openBlock()],
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await screen.findAllByTestId("contradiction-actions-row");
    expect(seen.map((entry) => entry.method)).toEqual(["GET"]);
    expect(screen.queryByTestId("contradiction-actions-quarantine")).toBeNull();
    expect(screen.queryByTestId("contradiction-actions-block")).toBeNull();
  });

  it("states the quarantine, its effect on progress, and where the answer token lives", async () => {
    const { client } = surface({ findings: [highFinding()], blocks: [openBlock()] });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const notice = await screen.findByTestId("contradiction-actions-quarantine-notice");
    expect(notice.textContent).toBe(ingestText("lintContradictionsActionsQuarantineNotice"));
    // The sentence has to say the three things a reader needs, in whatever words it uses.
    expect(notice.textContent?.toLowerCase()).toContain("cuarentena");
    expect(notice.textContent?.toLowerCase()).toContain("bloquea");
    expect(notice.textContent).toContain("token");
  });

  it("lists every field the block published and invents none it did not", async () => {
    // The second block published a token and nothing else: the keys are simply absent.
    const sparse: ContradictionBlock = { stackId: STACK_ID, token: "tok:2" };
    const { client } = surface({
      findings: [highFinding()],
      blocks: [openBlock(), sparse],
    });
    const view = render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const blocks = await screen.findAllByTestId("contradiction-actions-block");
    expect(blocks).toHaveLength(2);
    expect(blockFieldEntries(blocks[0] as HTMLElement)).toEqual([
      ["token", `token: ${TOKEN}`],
      ["findingId", `findingId: ${HIGH_FINDING_ID}`],
      ["status", "status: open"],
      ["note", "note: null"],
      ["createdAt", "createdAt: 2026-12-20T09:00:00.000Z"],
    ]);
    // The second block published a token and nothing else: that is the whole row.
    expect(blockFieldEntries(blocks[1] as HTMLElement)).toEqual([
      ["token", "token: tok:2"],
    ]);
    view.unmount();
  });

  it("resolves each block's finding message locally by findingId with no extra GET", async () => {
    const firstMessage = '"first claim" contradicts "second claim"';
    const secondMessage = '"other claim" contradicts "third claim"';
    const { client, seen } = surface({
      findings: [
        highFinding({ message: firstMessage }),
        highFinding({ findingId: "kgf:high-2", message: secondMessage }),
      ],
      blocks: [openBlock(), openBlock({ token: "tok:2", findingId: "kgf:high-2" })],
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const blocks = await screen.findAllByTestId("contradiction-actions-block");
    expect(blocks).toHaveLength(2);
    expect(
      within(blocks[0] as HTMLElement).getByTestId("contradiction-actions-block-finding-message")
        .textContent,
    ).toBe(firstMessage);
    // The second block's finding is NOT the first in the listing: the lookup is by findingId.
    expect(
      within(blocks[1] as HTMLElement).getByTestId("contradiction-actions-block-finding-message")
        .textContent,
    ).toBe(secondMessage);
    // Locally resolved from the R1 listing already in memory: no extra GET of any kind.
    expect(seen).toEqual([
      {
        method: "GET",
        url: `/api/stacks/${STACK_ID}/contradictions`,
        body: undefined,
        contentType: undefined,
      },
      {
        method: "GET",
        url: `/api/stacks/${STACK_ID}/contradiction-blocks?status=open`,
        body: undefined,
        contentType: undefined,
      },
    ]);
  });

  it("draws absence for absent findingId or finding without message and keeps wire message verbatim", async () => {
    const raw = '  "a < b & c" contradicts "d"  ';
    const { client, seen } = surface({
      findings: [
        highFinding({ findingId: "kgf:raw", message: raw }),
        highFinding({ findingId: "kgf:nomsg", message: undefined }),
      ],
      blocks: [
        openBlock({ token: "tok:raw", findingId: "kgf:raw" }),
        openBlock({ token: "tok:noid", findingId: undefined }),
        openBlock({ token: "tok:nomsg", findingId: "kgf:nomsg" }),
      ],
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const blocks = await screen.findAllByTestId("contradiction-actions-block");
    expect(blocks).toHaveLength(3);
    expect(
      within(blocks[0] as HTMLElement).getByTestId("contradiction-actions-block-finding-message")
        .textContent,
    ).toBe(raw);
    expect(
      within(blocks[1] as HTMLElement).queryByTestId("contradiction-actions-block-finding-message"),
    ).toBeNull();
    expect(
      within(blocks[2] as HTMLElement).queryByTestId("contradiction-actions-block-finding-message"),
    ).toBeNull();
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `GET /api/stacks/${STACK_ID}/contradictions`,
      `GET /api/stacks/${STACK_ID}/contradiction-blocks?status=open`,
    ]);
  });

  it("draws absence, not an invented message, when a block's findingId is absent from the listing", async () => {
    const firstMessage = "first finding message";
    const secondMessage = "second finding message";
    const { client, seen } = surface({
      findings: [
        highFinding({ message: firstMessage }),
        highFinding({ findingId: "kgf:high-2", message: secondMessage }),
      ],
      blocks: [openBlock({ token: "tok:orphan", findingId: "kgf:not-listed" })],
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const block = await screen.findByTestId("contradiction-actions-block");
    expect(within(block).queryByTestId("contradiction-actions-block-finding-message")).toBeNull();
    expect(block.textContent).not.toContain(firstMessage);
    expect(block.textContent).not.toContain(secondMessage);
    expect(blockFieldEntries(block)).toEqual([
      ["token", "token: tok:orphan"],
      ["findingId", "findingId: kgf:not-listed"],
      ["status", "status: open"],
      ["note", "note: null"],
      ["createdAt", "createdAt: 2026-12-20T09:00:00.000Z"],
    ]);
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `GET /api/stacks/${STACK_ID}/contradictions`,
      `GET /api/stacks/${STACK_ID}/contradiction-blocks?status=open`,
    ]);
  });

  it("shows the server's sentence verbatim when the block listing fails", async () => {
    const said = `Stack '${STACK_ID}' not found`;
    const { client } = transport((request) =>
      request.url.includes("/contradiction-blocks")
        ? json({ detail: said }, 404)
        : json([highFinding()]),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-blocks-error").textContent).toBe(
        ingestText("lintContradictionsActionsBlocksError")(said),
      ),
    );
    expect(screen.getByTestId("contradiction-actions-blocks-error").textContent).toContain(said);
  });
});

describe("ContradictionActions: the R5 form", () => {
  it("renders no form on a block that carries no token, and still lists it", async () => {
    const tokenless: ContradictionBlock = {
      stackId: STACK_ID,
      findingId: HIGH_FINDING_ID,
      status: "open",
      note: null,
      createdAt: "2026-12-20T09:00:00.000Z",
    };
    const { client } = surface({
      findings: [highFinding()],
      blocks: [tokenless],
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const block = await screen.findByTestId("contradiction-actions-block");
    expect(block.querySelectorAll("form, button, input, select, textarea")).toHaveLength(0);
    expect(blockFieldEntries(block)).toEqual([
      ["findingId", `findingId: ${HIGH_FINDING_ID}`],
      ["status", "status: open"],
      ["note", "note: null"],
      ["createdAt", "createdAt: 2026-12-20T09:00:00.000Z"],
    ]);
  });

  it("offers exactly the two wire resolutions and explains what each one does", async () => {
    const { client } = surface({ findings: [highFinding()], blocks: [openBlock()] });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const block = await screen.findByTestId("contradiction-actions-block");
    const radios = [...block.querySelectorAll('input[type="radio"]')];
    expect(radios.map((radio) => (radio as HTMLInputElement).value)).toEqual([
      ...CONTRADICTION_BLOCK_RESOLUTIONS,
    ]);
    expect((radios[0] as HTMLInputElement).checked).toBe(false);
    expect((radios[1] as HTMLInputElement).checked).toBe(false);
    // The wire values are the labels: translated, they would name nothing the payload knows.
    expect(block.textContent).toContain("justified");
    expect(block.textContent).toContain("rejected");

    const effect = within(block).getByTestId("contradiction-actions-effect");
    expect(effect.textContent).toBe(ingestText("lintContradictionsActionsEffect"));
    expect(effect.textContent).toContain("justified");
    expect(effect.textContent).toContain("rejected");
  });

  it("marks resolution, reason and actor as required with explanatory labels and no native required", async () => {
    const { client } = surface({ findings: [highFinding()], blocks: [openBlock()] });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const block = await screen.findByTestId("contradiction-actions-block");

    expect(ingestText("lintContradictionsActionsBlockReasonLabel")).toBe("Motivo (reason)");
    expect(ingestText("lintContradictionsActionsBlockActorLabel")).toBe("Quien responde (actor)");
    // The shared keys belong to the R2 refute form and stay exactly as at baseline.
    expect(ingestText("lintContradictionsActionsReasonLabel")).toBe("reason");
    expect(ingestText("lintContradictionsActionsActorLabel")).toBe("actor");

    const reason = within(block).getByTestId("contradiction-actions-reason") as HTMLInputElement;
    const actor = within(block).getByTestId("contradiction-actions-actor") as HTMLInputElement;
    expect(reason.getAttribute("aria-required")).toBe("true");
    expect(actor.getAttribute("aria-required")).toBe("true");
    // Native `required` would let jsdom's constraint validation suppress the custom message.
    expect(reason.hasAttribute("required")).toBe(false);
    expect(actor.hasAttribute("required")).toBe(false);
    expect(
      within(block).getByLabelText(ingestText("lintContradictionsActionsBlockReasonLabel"), {
        exact: false,
      }),
    ).toBe(reason);
    expect(
      within(block).getByLabelText(ingestText("lintContradictionsActionsBlockActorLabel"), {
        exact: false,
      }),
    ).toBe(actor);

    const radios = [...block.querySelectorAll('input[type="radio"]')] as HTMLInputElement[];
    expect(radios).toHaveLength(2);
    for (const radio of radios) {
      expect(radio.getAttribute("aria-required")).toBe("true");
      expect(radio.hasAttribute("required")).toBe(false);
    }

    const marks = within(block).getAllByTestId("contradiction-actions-required-mark");
    expect(marks).toHaveLength(3);
    for (const mark of marks) {
      expect(mark.textContent).toBe(ingestText("lintContradictionsActionsRequiredMark"));
    }
    const legend = block.querySelector("legend");
    expect(legend?.textContent).toContain(ingestText("lintContradictionsActionsRequiredMark"));
    expect(reason.closest("label")?.textContent).toContain(
      ingestText("lintContradictionsActionsRequiredMark"),
    );
    expect(actor.closest("label")?.textContent).toContain(
      ingestText("lintContradictionsActionsRequiredMark"),
    );
  });

  it("shows a guidance hint for justified/rejected and the compile not resuming", async () => {
    const { client } = surface({ findings: [highFinding()], blocks: [openBlock()] });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const block = await screen.findByTestId("contradiction-actions-block");

    const guidance = within(block).getByTestId("contradiction-actions-block-guidance");
    expect(guidance.textContent).toBe(ingestText("lintContradictionsActionsBlockGuidance"));
    expect(guidance.textContent).toContain("justified");
    expect(guidance.textContent).toContain("rejected");
    expect(guidance.textContent).toContain("no reanuda el compile");
    expect(guidance.textContent).toContain("withheld");
    expect(guidance.textContent).toContain("failed");
  });

  it("names exactly the missing fields in the validation message, with ZERO requests", async () => {
    const { client, seen } = surface({
      findings: [highFinding()],
      blocks: [openBlock()],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const block = await screen.findByTestId("contradiction-actions-block");
    const before = seen.length;
    const submit = () => fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));
    const expectMissing = async (missing: string) => {
      submit();
      await waitFor(() =>
        expect(within(block).getByTestId("contradiction-actions-validation").textContent).toBe(
          ingestText("lintContradictionsActionsBlockValidation")(missing),
        ),
      );
      const text =
        within(block).getByTestId("contradiction-actions-validation").textContent ?? "";
      for (const name of ["resolution", "reason", "actor"]) {
        expect(text.includes(name)).toBe(missing.includes(name));
      }
      expect(seen).toHaveLength(before);
      expect(
        (within(block).getByTestId("contradiction-actions-submit") as HTMLButtonElement).disabled,
      ).toBe(false);
      expect(within(block).queryByTestId("contradiction-actions-block-pending")).toBeNull();
    };

    // Untouched form: all three fields are missing.
    await expectMissing("resolution, reason, actor");
    // Only reason and actor still missing.
    fillForm(block, { reason: "la fuente manda" });
    await expectMissing("resolution, actor");
    // Only resolution still missing.
    fillForm(block, { actor: "ana" });
    await expectMissing("resolution");
    // Resolution chosen and actor filled, reason cleared: only reason missing.
    fillForm(block, { resolution: "justified", reason: "" });
    await expectMissing("reason");
    // Reason and actor both cleared: both missing, resolution still chosen.
    fillForm(block, { actor: "" });
    await expectMissing("reason, actor");
  });

  it("names actor alone and resolution, reason when those are the fields missing", async () => {
    const cases: Array<{
      values: { resolution?: string; reason?: string; actor?: string };
      missing: string;
    }> = [
      { values: { resolution: "justified", reason: "ok" }, missing: "actor" },
      { values: { actor: "ana" }, missing: "resolution, reason" },
    ];
    for (const entry of cases) {
      const { client, seen } = surface({
        findings: [highFinding()],
        blocks: [openBlock()],
        onWrite: () => json({ detail: "no debería llegar" }, 500),
      });
      const view = render(<ContradictionActions client={client} stackId={STACK_ID} />);
      const block = await screen.findByTestId("contradiction-actions-block");
      const before = seen.length;

      fillForm(block, entry.values);
      fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));
      await waitFor(() =>
        expect(within(block).getByTestId("contradiction-actions-validation").textContent).toBe(
          ingestText("lintContradictionsActionsBlockValidation")(entry.missing),
        ),
      );
      expect(
        within(block).getByTestId("contradiction-actions-validation").getAttribute("role"),
      ).toBe("status");
      expect(seen).toHaveLength(before);
      expect(seen.filter((request) => request.method === "POST")).toHaveLength(0);
      view.unmount();
    }
  });

  it("keeps validation per block: one block's missing fields never appear on another", async () => {
    const { client, seen } = surface({
      findings: [highFinding()],
      blocks: [openBlock({ token: "tok:1" }), openBlock({ token: "tok:2" })],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const blocks = await screen.findAllByTestId("contradiction-actions-block");
    const [first, second] = blocks as [HTMLElement, HTMLElement];
    const before = seen.length;

    fireEvent.click(within(first).getByTestId("contradiction-actions-submit"));
    await waitFor(() =>
      expect(within(first).getByTestId("contradiction-actions-validation").textContent).toBe(
        ingestText("lintContradictionsActionsBlockValidation")("resolution, reason, actor"),
      ),
    );
    expect(within(second).queryByTestId("contradiction-actions-validation")).toBeNull();
    expect(seen).toHaveLength(before);

    fillForm(second, { resolution: "rejected", reason: "ok" });
    fireEvent.click(within(second).getByTestId("contradiction-actions-submit"));
    await waitFor(() =>
      expect(within(second).getByTestId("contradiction-actions-validation").textContent).toBe(
        ingestText("lintContradictionsActionsBlockValidation")("actor"),
      ),
    );
    expect(within(first).getByTestId("contradiction-actions-validation").textContent).toBe(
      ingestText("lintContradictionsActionsBlockValidation")("resolution, reason, actor"),
    );
    expect(seen).toHaveLength(before);
  });

  it("trims the block form fields before sending the exact body", async () => {
    const { client, seen } = surface({
      findings: [highFinding()],
      blocks: [openBlock()],
      onWrite: () =>
        json({
          outcome: "resolved",
          token: TOKEN,
          findingId: HIGH_FINDING_ID,
          status: "justified",
          reason: "resolved",
          note: null,
          resolvedAt: null,
          message: "block resolved",
        }),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const block = await screen.findByTestId("contradiction-actions-block");

    fillForm(block, { resolution: "justified", reason: "  la fuente manda  ", actor: "  ana  " });
    fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));

    await waitFor(() => expect(seen.filter((entry) => entry.method === "POST")).toHaveLength(1));
    const post = seen.find((entry) => entry.method === "POST");
    expect(JSON.parse(post?.body as string)).toEqual({
      resolution: "justified",
      reason: "la fuente manda",
      actor: "ana",
    });
  });

  it("refuses a blank or whitespace-only reason, a blank actor and a missing resolution with NO request", async () => {
    const { client, seen } = surface({
      findings: [highFinding()],
      blocks: [openBlock()],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const block = await screen.findByTestId("contradiction-actions-block");
    const before = seen.length;
    expect(before).toBe(2);

    const cases: Array<{ values: { resolution?: string; reason?: string; actor?: string }; missing: string }> = [
      { values: { resolution: "justified", reason: "   ", actor: "ana" }, missing: "reason" },
      { values: { resolution: "justified", reason: "", actor: "ana" }, missing: "reason" },
      { values: { resolution: "rejected", reason: "porque sí", actor: "   " }, missing: "actor" },
    ];

    for (const entry of cases) {
      fillForm(block, entry.values);
      fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));
      await waitFor(() =>
        expect(within(block).getByTestId("contradiction-actions-validation").textContent).toBe(
          ingestText("lintContradictionsActionsBlockValidation")(entry.missing),
        ),
      );
      // The validation is LOCAL: nothing reached the transport, and nothing is pending.
      expect(seen).toHaveLength(before);
      expect(within(block).queryByTestId("contradiction-actions-block-pending")).toBeNull();
      expect((within(block).getByTestId("contradiction-actions-submit") as HTMLButtonElement).disabled).toBe(false);
    }
  });

  it("refuses a submit with no resolution chosen, with NO request", async () => {
    const { client, seen } = surface({
      findings: [highFinding()],
      blocks: [openBlock()],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const block = await screen.findByTestId("contradiction-actions-block");
    const before = seen.length;

    // Both text fields filled and neither radio chosen: nothing is decided on the user's behalf.
    fillForm(block, { reason: "porque sí", actor: "ana" });
    fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));

    await waitFor(() =>
      expect(within(block).getByTestId("contradiction-actions-validation").textContent).toBe(
        ingestText("lintContradictionsActionsBlockValidation")("resolution"),
      ),
    );
    expect(seen).toHaveLength(before);
  });

  for (const resolution of CONTRADICTION_BLOCK_RESOLUTIONS) {
    it(`sends POST resolve for ${resolution} with exactly {resolution, reason, actor}`, async () => {
      const said = `block '${TOKEN}' answered ${resolution}`;
      const { client, seen } = surface({
        findings: [highFinding()],
        blocks: [openBlock()],
        onWrite: () =>
          json({
            outcome: "resolved",
            token: TOKEN,
            findingId: HIGH_FINDING_ID,
            status: resolution === "justified" ? "justified" : "rejected",
            reason: "chosen",
            note: null,
            resolvedAt: null,
            message: said,
          }),
      });
      render(<ContradictionActions client={client} stackId={STACK_ID} />);
      const block = await screen.findByTestId("contradiction-actions-block");

      fillForm(block, { resolution, reason: "la fuente manda", actor: "ana" });
      fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));

      // The reload is issued by an effect AFTER the outcome line renders, so the outcome text
      // alone does not mean the reload has been reached. Wait until BOTH the outcome line and the
      // second R4 listing are on the transport before reading `seen`: the assertions below are
      // unchanged, only WHEN they run is.
      await waitFor(() => {
        expect(within(block).getByTestId("contradiction-actions-block-outcome").textContent).toBe(
          said,
        );
        expect(
          seen.filter(
            (entry) =>
              entry.method === "GET" &&
              entry.url === `/api/stacks/${STACK_ID}/contradiction-blocks?status=open`,
          ),
        ).toHaveLength(2);
      });

      const posts = seen.filter((entry) => entry.method === "POST");
      expect(posts).toEqual([
        {
          method: "POST",
          url: `/api/stacks/${STACK_ID}/contradiction-blocks/${encodeURIComponent(TOKEN)}/resolve`,
          body: JSON.stringify({ resolution, reason: "la fuente manda", actor: "ana" }),
          contentType: "application/json",
        },
      ]);
      expect(Object.keys(JSON.parse(posts[0]!.body as string))).toEqual([
        "resolution",
        "reason",
        "actor",
      ]);
      // The blocks are re-read after a successful answer, so the listing is never stale.
      expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
        `GET /api/stacks/${STACK_ID}/contradictions`,
        `GET /api/stacks/${STACK_ID}/contradiction-blocks?status=open`,
        `POST /api/stacks/${STACK_ID}/contradiction-blocks/${encodeURIComponent(TOKEN)}/resolve`,
        `GET /api/stacks/${STACK_ID}/contradiction-blocks?status=open`,
      ]);
    });
  }

  it("disables the submit and shows the pending state while the answer is in flight", async () => {
    let release: (response: Response) => void = () => {};
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { client } = surface({
      findings: [highFinding()],
      blocks: [openBlock()],
      onWrite: () => deferred,
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const block = await screen.findByTestId("contradiction-actions-block");

    fillForm(block, { resolution: "justified", reason: "la fuente manda", actor: "ana" });
    fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));

    const pending = await within(block).findByTestId("contradiction-actions-block-pending");
    expect(pending.textContent).toBe(ingestText("lintContradictionsActionsBlockSubmitting"));
    expect((within(block).getByTestId("contradiction-actions-submit") as HTMLButtonElement).disabled).toBe(true);

    release(
      json({
        outcome: "resolved",
        token: TOKEN,
        findingId: HIGH_FINDING_ID,
        status: "justified",
        reason: "chosen",
        note: null,
        resolvedAt: null,
        message: "quarantine lifted",
      }),
    );

    await waitFor(() =>
      expect(within(block).getByTestId("contradiction-actions-block-outcome").textContent).toBe(
        "quarantine lifted",
      ),
    );
    expect(within(block).queryByTestId("contradiction-actions-block-pending")).toBeNull();
    expect((within(block).getByTestId("contradiction-actions-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  const refusals: ReadonlyArray<readonly [number, string]> = [
    [404, "block_not_found: block 'tok:1' does not exist"],
    [409, "already_resolved: block 'tok:1' was already answered"],
    [409, "unanswerable: block 'tok:1' cannot be answered in its current state"],
  ];

  for (const [status, said] of refusals) {
    it(`shows the server's ${status} sentence verbatim (${said.split(":")[0]}) and re-enables the form`, async () => {
      const { client, seen } = surface({
        findings: [highFinding()],
        blocks: [openBlock()],
        onWrite: () => json({ detail: said }, status),
      });
      render(<ContradictionActions client={client} stackId={STACK_ID} />);
      const block = await screen.findByTestId("contradiction-actions-block");

      fillForm(block, { resolution: "rejected", reason: "la fuente manda", actor: "ana" });
      fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));

      await waitFor(() =>
        expect(within(block).getByTestId("contradiction-actions-block-error").textContent).toBe(
          ingestText("lintContradictionsActionsBlockError")(said),
        ),
      );
      expect(within(block).getByTestId("contradiction-actions-block-error").textContent).toContain(
        said,
      );
      expect(within(block).queryByTestId("contradiction-actions-block-outcome")).toBeNull();
      expect((within(block).getByTestId("contradiction-actions-submit") as HTMLButtonElement).disabled).toBe(false);
      // A refused answer changed nothing, so nothing is re-read.
      expect(seen.map((entry) => entry.method)).toEqual(["GET", "GET", "POST"]);
    });
  }

  it("shows the host's exact 409 unanswerable detail visibly in the block row with no outcome", async () => {
    const token = "res_430de8fa";
    const detail =
      `Contradiction block '${token}' cannot be answered: its finding names 3 affected rows, ` +
      "and a resolution records one or two sides.";
    const { client, seen } = surface({
      findings: [highFinding()],
      blocks: [openBlock({ token })],
      onWrite: () => json({ detail }, 409),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const block = await screen.findByTestId("contradiction-actions-block");

    fillForm(block, { resolution: "justified", reason: "la fuente manda", actor: "ana" });
    fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));

    await waitFor(() =>
      expect(within(block).getByTestId("contradiction-actions-block-error").textContent).toBe(
        ingestText("lintContradictionsActionsBlockError")(detail),
      ),
    );
    const error = within(block).getByTestId("contradiction-actions-block-error");
    expect(error.getAttribute("role")).toBe("status");
    expect(error.textContent).toContain(detail);
    expect(within(block).queryByTestId("contradiction-actions-block-outcome")).toBeNull();
    expect(
      (within(block).getByTestId("contradiction-actions-submit") as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(seen.map((entry) => entry.method)).toEqual(["GET", "GET", "POST"]);
  });

  const hostRefusals: ReadonlyArray<readonly [number, string]> = [
    [404, `Contradiction block '${TOKEN}' not found`],
    [409, `Contradiction block '${TOKEN}' is already resolved as justified`],
  ];

  for (const [status, detail] of hostRefusals) {
    it(`shows the host's ${status} detail verbatim in the block row (${detail.split(" ").slice(0, 3).join(" ")})`, async () => {
      const { client, seen } = surface({
        findings: [highFinding()],
        blocks: [openBlock()],
        onWrite: () => json({ detail }, status),
      });
      render(<ContradictionActions client={client} stackId={STACK_ID} />);
      const block = await screen.findByTestId("contradiction-actions-block");

      fillForm(block, { resolution: "rejected", reason: "la fuente manda", actor: "ana" });
      fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));

      await waitFor(() =>
        expect(within(block).getByTestId("contradiction-actions-block-error").textContent).toBe(
          ingestText("lintContradictionsActionsBlockError")(detail),
        ),
      );
      expect(
        within(block).getByTestId("contradiction-actions-block-error").textContent,
      ).toContain(detail);
      expect(within(block).queryByTestId("contradiction-actions-block-outcome")).toBeNull();
      expect(seen.map((entry) => entry.method)).toEqual(["GET", "GET", "POST"]);
    });
  }

  const hostValidationRefusals: ReadonlyArray<{
    status: number;
    body: unknown;
    expected: string;
  }> = [
    { status: 422, body: { detail: "reason must not be blank" }, expected: "reason must not be blank" },
    {
      status: 422,
      body: { detail: [{ msg: "reason must not be blank" }] },
      expected: "reason must not be blank",
    },
  ];

  for (const entry of hostValidationRefusals) {
    const shape = Array.isArray((entry.body as { detail: unknown }).detail) ? "array" : "string";
    it(`shows the host's 422 ${shape} detail verbatim in the block row`, async () => {
      const { client, seen } = surface({
        findings: [highFinding()],
        blocks: [openBlock()],
        onWrite: () => json(entry.body, entry.status),
      });
      render(<ContradictionActions client={client} stackId={STACK_ID} />);
      const block = await screen.findByTestId("contradiction-actions-block");

      fillForm(block, { resolution: "justified", reason: "ok", actor: "ana" });
      fireEvent.click(within(block).getByTestId("contradiction-actions-submit"));

      await waitFor(() =>
        expect(within(block).getByTestId("contradiction-actions-block-error").textContent).toBe(
          ingestText("lintContradictionsActionsBlockError")(entry.expected),
        ),
      );
      expect(within(block).getByTestId("contradiction-actions-block-error").textContent).toContain(
        entry.expected,
      );
      expect(within(block).queryByTestId("contradiction-actions-block-outcome")).toBeNull();
      expect(seen.map((entry) => entry.method)).toEqual(["GET", "GET", "POST"]);
      expect(
        (within(block).getByTestId("contradiction-actions-submit") as HTMLButtonElement).disabled,
      ).toBe(false);
    });
  }

  it("invents no answerability signal and disables nothing without one in the payload", async () => {
    const { client } = surface({ findings: [highFinding()], blocks: [openBlock()] });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const block = await screen.findByTestId("contradiction-actions-block");

    expect(block.textContent ?? "").not.toMatch(/\b(answerable|affectedRows|sides)\b/i);
    expect(
      (within(block).getByTestId("contradiction-actions-submit") as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(
      (within(block).getByTestId("contradiction-actions-reason") as HTMLInputElement).disabled,
    ).toBe(false);
    expect(
      (within(block).getByTestId("contradiction-actions-actor") as HTMLInputElement).disabled,
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 6. The mount point: the ingest panel hands over the hook's own client and Stack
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
    recompileOutcomes: {},
    recompileSettled: 0,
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
        {
          method: "GET",
          url: `/api/stacks/${STACK_ID}/relationships?include_retired=false`,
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

/**
 * THE ADDITIVE REFRESH TOKEN (recompile-todo S7).
 *
 * The panel still owns its own listing, its own error state and its own one read on mount. A
 * surface that CHANGES the findings elsewhere (the «Recompilar todo» sequence, a source update
 * whose assessment succeeded) hands it a counter instead of a second fetch: the counter moving is
 * the only thing that re-lists, and a mount with no counter is byte-for-byte the old behavior.
 */
describe("ContradictionActions: the additive refresh token (S7)", () => {
  const listingReads = (seen: readonly Seen[]) =>
    seen.filter(
      (entry) =>
        entry.method === "GET" && entry.url === `/api/stacks/${STACK_ID}/contradictions`,
    );

  it("asks once on mount and re-lists exactly once when the token moves", async () => {
    const { client, seen } = transport(() => json([mediumFinding()]));
    const view = render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await waitFor(() => expect(listingReads(seen)).toHaveLength(1));

    view.rerender(<ContradictionActions client={client} stackId={STACK_ID} refreshToken={1} />);

    await waitFor(() => expect(listingReads(seen)).toHaveLength(2));
    // The same Stack and the same path: the token adds a read, it changes no request.
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `GET /api/stacks/${STACK_ID}/contradictions`,
      `GET /api/stacks/${STACK_ID}/contradictions`,
    ]);
  });

  it("re-rendering with the SAME token re-lists nothing", async () => {
    const { client, seen } = transport(() => json([mediumFinding()]));
    const view = render(<ContradictionActions client={client} stackId={STACK_ID} refreshToken={3} />);

    await waitFor(() => expect(listingReads(seen)).toHaveLength(1));

    view.rerender(<ContradictionActions client={client} stackId={STACK_ID} refreshToken={3} />);

    expect(listingReads(seen)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 7. S6/S8: the PROVISIONAL refuted action — its own form, its own body, its own result
// ---------------------------------------------------------------------------

/** Fill the refuted form's two required fields, by their label keys. */
function fillRefute(form: HTMLElement, values: { reason?: string; actor?: string }): void {
  if (values.reason !== undefined) {
    fireEvent.change(
      within(form).getByLabelText(ingestText("lintContradictionsActionsReasonLabel")),
      { target: { value: values.reason } },
    );
  }
  if (values.actor !== undefined) {
    fireEvent.change(
      within(form).getByLabelText(ingestText("lintContradictionsActionsActorLabel")),
      { target: { value: values.actor } },
    );
  }
}

const REFUTE_URL = `/api/stacks/${STACK_ID}/contradictions/${encodeURIComponent(FINDING_ID)}/resolve`;

describe("ContradictionActions: the refuted action", () => {
  it("labels the refuted option in Spanish while the six older statuses keep their wire token", async () => {
    const { client } = surface({ findings: [mediumFinding()] });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const refuted = await screen.findByTestId("contradiction-actions-resolve-refuted");
    expect(refuted.textContent).toBe("Refutar la afirmación");
    expect(refuted.textContent).toBe(ingestText("lintContradictionsActionsRefute"));
    for (const status of EXISTING_RESOLVE_STATUSES) {
      expect(screen.getByTestId(`contradiction-actions-resolve-${status}`).textContent).toBe(status);
    }
  });

  it("keeps the refute form labels at baseline 'reason' and 'actor' (regression pin)", async () => {
    const { client } = surface({ findings: [mediumFinding()] });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");

    expect(ingestText("lintContradictionsActionsReasonLabel")).toBe("reason");
    expect(ingestText("lintContradictionsActionsActorLabel")).toBe("actor");
    const reason = within(form).getByTestId("contradiction-actions-refute-reason") as HTMLInputElement;
    const actor = within(form).getByTestId("contradiction-actions-refute-actor") as HTMLInputElement;
    expect(within(form).getByLabelText("reason")).toBe(reason);
    expect(within(form).getByLabelText("actor")).toBe(actor);
    expect(form.querySelectorAll('[data-testid="contradiction-actions-required-mark"]')).toHaveLength(
      0,
    );
    expect(reason.getAttribute("aria-required")).toBeNull();
    expect(actor.getAttribute("aria-required")).toBeNull();
  });

  it("opens the reason and actor form on the click and renders no refutedBy control for ONE affected edge", async () => {
    const { client, seen } = surface({
      findings: [mediumFinding({ affectedRelationshipIds: ["rel:only"] })],
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    const before = seen.length;

    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));

    const form = await screen.findByTestId("contradiction-actions-refute-form");
    expect(
      within(form).getByLabelText(ingestText("lintContradictionsActionsReasonLabel")),
    ).toBeDefined();
    expect(
      within(form).getByLabelText(ingestText("lintContradictionsActionsActorLabel")),
    ).toBeDefined();
    // One affected edge: the backend defaults to it, so there is NO refutedBy control at all.
    expect(within(form).queryByRole("checkbox")).toBeNull();
    expect(
      within(form).queryByText(ingestText("lintContradictionsActionsRefutedByLegend")),
    ).toBeNull();
    expect(within(form).getByTestId("contradiction-actions-refute-submit").textContent).toBe(
      ingestText("lintContradictionsActionsRefuteSubmit"),
    );
    // Opening the form asks the server nothing.
    expect(seen).toHaveLength(before);
    expect(seen.filter((entry) => entry.method === "POST")).toHaveLength(0);
  });

  it("refuses a blank or whitespace-only reason or actor locally, with ZERO requests", async () => {
    const { client, seen } = surface({
      findings: [mediumFinding({ affectedRelationshipIds: ["rel:only"] })],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");
    const before = seen.length;

    const cases: Array<{ reason: string; actor: string }> = [
      { reason: "   ", actor: "ana" },
      { reason: "", actor: "ana" },
      { reason: "la fuente manda", actor: "   " },
      { reason: "la fuente manda", actor: "" },
    ];

    for (const values of cases) {
      fillRefute(form, values);
      fireEvent.click(within(form).getByTestId("contradiction-actions-refute-submit"));
      await waitFor(() =>
        expect(
          within(form).getByTestId("contradiction-actions-refute-validation").textContent,
        ).toBe(ingestText("lintContradictionsActionsRefuteValidation")),
      );
      // The refusal is LOCAL: nothing reached the transport and nothing is pending.
      expect(seen).toHaveLength(before);
      expect(within(form).queryByTestId("contradiction-actions-refute-pending")).toBeNull();
      expect(
        (within(form).getByTestId("contradiction-actions-refute-submit") as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    }
  });

  it("renders one checkbox per affected relationship and refuses an empty selection with ZERO requests", async () => {
    const { client, seen } = surface({
      findings: [mediumFinding({ affectedRelationshipIds: ["rel:a", "rel:b"] })],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");
    const before = seen.length;

    const legend = within(form).getByText(ingestText("lintContradictionsActionsRefutedByLegend"));
    expect(legend.tagName).toBe("LEGEND");
    const boxes = within(form).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((box) => box.value)).toEqual(["rel:a", "rel:b"]);
    expect(boxes.map((box) => box.parentElement?.textContent)).toEqual(["rel:a", "rel:b"]);
    expect(boxes.every((box) => !box.checked)).toBe(true);

    fillRefute(form, { reason: "la fuente manda", actor: "ana" });
    fireEvent.click(within(form).getByTestId("contradiction-actions-refute-submit"));

    await waitFor(() =>
      expect(
        within(form).getByTestId("contradiction-actions-refute-selection-validation").textContent,
      ).toBe(ingestText("lintContradictionsActionsRefuteSelectionValidation")),
    );
    expect(seen).toHaveLength(before);
  });

  it("sends POST resolve for refuted with exactly {status, reason, actor} when ONE edge is affected", async () => {
    const said = `finding '${FINDING_ID}' refuted`;
    const { client, seen } = surface({
      findings: [mediumFinding({ affectedRelationshipIds: ["rel:only"] })],
      onWrite: () =>
        json({
          outcome: "resolved",
          findingId: FINDING_ID,
          status: "refuted",
          reason: "chosen",
          resolvedAt: null,
          refutedRelationshipIds: ["rel:only"],
          message: said,
        }),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");

    fillRefute(form, { reason: "  la fuente manda  ", actor: "  ana  " });
    fireEvent.click(within(form).getByTestId("contradiction-actions-refute-submit"));

    await waitFor(() => {
      expect(screen.getByTestId("contradiction-actions-refute-outcome").textContent).toBe(said);
      expect(seen.filter((entry) => entry.method === "GET")).toHaveLength(2);
    });

    const posts = seen.filter((entry) => entry.method === "POST");
    expect(posts).toEqual([
      {
        method: "POST",
        url: REFUTE_URL,
        body: JSON.stringify({ status: "refuted", reason: "la fuente manda", actor: "ana" }),
        contentType: "application/json",
      },
    ]);
    const body = JSON.parse(posts[0]!.body as string) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["status", "reason", "actor"]);
    expect(body).toEqual({ status: "refuted", reason: "la fuente manda", actor: "ana" });
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `GET /api/stacks/${STACK_ID}/contradictions`,
      `POST ${REFUTE_URL}`,
      `GET /api/stacks/${STACK_ID}/contradictions`,
    ]);
  });

  it("sends POST resolve for refuted with exactly {status, reason, actor, refutedBy} and only the chosen subset", async () => {
    const said = `finding '${FINDING_ID}' refuted`;
    const { client, seen } = surface({
      findings: [mediumFinding({ affectedRelationshipIds: ["rel:a", "rel:b"] })],
      onWrite: () =>
        json({
          outcome: "resolved",
          findingId: FINDING_ID,
          status: "refuted",
          reason: "chosen",
          resolvedAt: null,
          refutedRelationshipIds: ["rel:b"],
          message: said,
        }),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");

    fillRefute(form, { reason: "la fuente manda", actor: "ana" });
    // The SECOND edge only: a proper subset, so "all affected edges" cannot pass this test.
    fireEvent.click(within(form).getByTestId("contradiction-actions-refuted-by-rel:b"));
    fireEvent.click(within(form).getByTestId("contradiction-actions-refute-submit"));

    await waitFor(() => {
      expect(screen.getByTestId("contradiction-actions-refute-outcome").textContent).toBe(said);
      expect(seen.filter((entry) => entry.method === "GET")).toHaveLength(2);
    });

    const posts = seen.filter((entry) => entry.method === "POST");
    expect(posts).toEqual([
      {
        method: "POST",
        url: REFUTE_URL,
        body: JSON.stringify({
          status: "refuted",
          reason: "la fuente manda",
          actor: "ana",
          refutedBy: ["rel:b"],
        }),
        contentType: "application/json",
      },
    ]);
    const body = JSON.parse(posts[0]!.body as string) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["status", "reason", "actor", "refutedBy"]);
    expect(body).toEqual({
      status: "refuted",
      reason: "la fuente manda",
      actor: "ana",
      refutedBy: ["rel:b"],
    });
  });

  it("shows the pending sentence with role status and disables the submit while the refuted request is in flight", async () => {
    let release: (response: Response) => void = () => {};
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { client } = surface({
      findings: [mediumFinding({ affectedRelationshipIds: ["rel:only"] })],
      onWrite: () => deferred,
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");

    fillRefute(form, { reason: "la fuente manda", actor: "ana" });
    fireEvent.click(within(form).getByTestId("contradiction-actions-refute-submit"));

    const pending = await within(form).findByTestId("contradiction-actions-refute-pending");
    expect(pending.textContent).toBe(ingestText("lintContradictionsActionsPending"));
    expect(pending.getAttribute("role")).toBe("status");
    expect(
      (within(form).getByTestId("contradiction-actions-refute-submit") as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    release(
      json({
        outcome: "resolved",
        findingId: FINDING_ID,
        status: "refuted",
        reason: "chosen",
        resolvedAt: null,
        refutedRelationshipIds: ["rel:only"],
        message: "refuted done",
      }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-refute-outcome").textContent).toBe(
        "refuted done",
      ),
    );
    expect(screen.queryByTestId("contradiction-actions-refute-pending")).toBeNull();
    expect(
      (screen.getByTestId("contradiction-actions-refute-submit") as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  const refuteRefusals: ReadonlyArray<{ status: number; body: unknown; said: string }> = [
    {
      status: 409,
      body: { detail: `finding '${FINDING_ID}' is already resolved` },
      said: `finding '${FINDING_ID}' is already resolved`,
    },
    {
      status: 422,
      body: {
        detail: [
          { type: "value_error", loc: ["body", "reason"], msg: "reason must not be blank" },
        ],
      },
      said: "reason must not be blank",
    },
    {
      status: 422,
      body: { detail: "finding 'kgf:medium' has no affected relationship to retire" },
      said: "finding 'kgf:medium' has no affected relationship to retire",
    },
  ];

  for (const { status, body, said } of refuteRefusals) {
    it(`shows the server's ${status} detail verbatim and re-enables the form (${said})`, async () => {
      const { client, seen } = surface({
        findings: [mediumFinding({ affectedRelationshipIds: ["rel:only"] })],
        onWrite: () => json(body, status),
      });
      render(<ContradictionActions client={client} stackId={STACK_ID} />);
      fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
      const form = await screen.findByTestId("contradiction-actions-refute-form");

      fillRefute(form, { reason: "la fuente manda", actor: "ana" });
      fireEvent.click(within(form).getByTestId("contradiction-actions-refute-submit"));

      await waitFor(() =>
        expect(within(form).getByTestId("contradiction-actions-refute-error").textContent).toBe(
          ingestText("lintContradictionsActionsError")(said),
        ),
      );
      expect(within(form).getByTestId("contradiction-actions-refute-error").textContent).toContain(
        said,
      );
      expect(within(form).queryByTestId("contradiction-actions-refute-outcome")).toBeNull();
      expect(
        (within(form).getByTestId("contradiction-actions-refute-submit") as HTMLButtonElement)
          .disabled,
      ).toBe(false);
      // A refusal changed nothing, so nothing is re-read.
      expect(seen.map((entry) => entry.method)).toEqual(["GET", "POST"]);
    });
  }

  it("shows the retired relationships and reminds that a HIGH block is still pending after a 200", async () => {
    const said = `finding '${FINDING_ID}' refuted`;
    const { client } = surface({
      findings: [mediumFinding({ affectedRelationshipIds: ["rel:a", "rel:b"] })],
      onWrite: () =>
        json({
          outcome: "resolved",
          findingId: FINDING_ID,
          status: "refuted",
          reason: "chosen",
          resolvedAt: null,
          refutedRelationshipIds: ["rel:a"],
          message: said,
        }),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");

    fillRefute(form, { reason: "la fuente manda", actor: "ana" });
    fireEvent.click(within(form).getByTestId("contradiction-actions-refuted-by-rel:a"));
    fireEvent.click(within(form).getByTestId("contradiction-actions-refute-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-refute-outcome").textContent).toBe(said),
    );
    expect(screen.getByTestId("contradiction-actions-refute-retired").textContent).toBe(
      ingestText("lintContradictionsActionsRefuteRetired")("rel:a"),
    );
    expect(screen.getByTestId("contradiction-actions-refute-high-reminder").textContent).toBe(
      ingestText("lintContradictionsActionsRefuteHighReminder"),
    );
  });

  it("invents no retired line when the answer published no refutedRelationshipIds", async () => {
    const said = `finding '${FINDING_ID}' refuted`;
    const { client } = surface({
      findings: [mediumFinding({ affectedRelationshipIds: ["rel:only"] })],
      onWrite: () =>
        json({
          outcome: "resolved",
          findingId: FINDING_ID,
          status: "refuted",
          reason: "chosen",
          resolvedAt: null,
          message: said,
        }),
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");

    fillRefute(form, { reason: "la fuente manda", actor: "ana" });
    fireEvent.click(within(form).getByTestId("contradiction-actions-refute-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-refute-outcome").textContent).toBe(said),
    );
    expect(screen.queryByTestId("contradiction-actions-refute-retired")).toBeNull();
    expect(screen.getByTestId("contradiction-actions-refute-high-reminder").textContent).toBe(
      ingestText("lintContradictionsActionsRefuteHighReminder"),
    );
  });
});

// ---------------------------------------------------------------------------
// 8. S7/S8: the refuted listing badge and its evidence
// ---------------------------------------------------------------------------

/** The refuted badge a row carries, or `null` when the row carries none. */
function badgeOf(row: HTMLElement): string | null {
  return (
    row.querySelector('[data-testid="contradiction-actions-refuted-badge"]')?.textContent ?? null
  );
}

const BASE_FIELDS: ReadonlyArray<[string, string]> = [
  ["findingId", `findingId: ${FINDING_ID}`],
  ["subject", "subject: install"],
  ["threat", "threat: MEDIUM"],
  ["status", "status: reported"],
];

describe("ContradictionActions: the refuted listing badge and evidence", () => {
  it("renders the refutada badge and every published evidence row on a refuted finding", async () => {
    const { client } = transport(() =>
      json([
        mediumFinding({
          status: "refuted",
          documentId: "doc:handbook",
          affectedRelationshipIds: ["rel:a", "rel:b"],
          refutedRelationshipIds: ["rel:a", "rel:b"],
        }),
      ]),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    expect(badgeOf(row)).toBe("refutada");
    expect(badgeOf(row)).toBe(ingestText("lintContradictionsActionsRefutedBadge"));
    expect(fieldEntries(row)).toEqual([
      ["findingId", `findingId: ${FINDING_ID}`],
      ["subject", "subject: install"],
      ["threat", "threat: MEDIUM"],
      ["status", "status: refuted"],
      ["documentId", "documentId: doc:handbook"],
      ["affectedRelationshipIds", "affectedRelationshipIds: rel:a, rel:b"],
      ["refutedRelationshipIds", "refutedRelationshipIds: rel:a, rel:b"],
    ]);
  });

  it("renders no refutada badge and no evidence row on a finding that is not refuted", async () => {
    const { client } = transport(() => json([mediumFinding(), { message: "sin status" }]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await screen.findAllByTestId("contradiction-actions-row");
    const rows = screen.getAllByTestId("contradiction-actions-row");
    for (const row of rows) expect(badgeOf(row)).toBeNull();
    expect(screen.queryByTestId("contradiction-actions-refuted-badge")).toBeNull();
    expect(fieldEntries(rows[0]!)).toEqual(BASE_FIELDS);
    expect(fieldEntries(rows[1]!)).toEqual([]);
  });

  it("renders the refutada badge with no invented evidence rows when the payload omits the new fields", async () => {
    const { client } = transport(() => json([mediumFinding({ status: "refuted" })]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    expect(badgeOf(row)).toBe("refutada");
    expect(fieldEntries(row)).toEqual([
      ["findingId", `findingId: ${FINDING_ID}`],
      ["subject", "subject: install"],
      ["threat", "threat: MEDIUM"],
      ["status", "status: refuted"],
    ]);
  });

  it("draws an empty published list as an empty value and an absent one as no row at all", async () => {
    const { client } = transport(() =>
      json([
        mediumFinding({
          status: "refuted",
          affectedRelationshipIds: [],
          refutedRelationshipIds: [],
        }),
      ]),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    const entries = fieldEntries(row);
    // The payload DID publish both lists, and each one is empty: drawn as the empty value it is.
    expect(entries).toContainEqual(["affectedRelationshipIds", "affectedRelationshipIds: "]);
    expect(entries).toContainEqual(["refutedRelationshipIds", "refutedRelationshipIds: "]);
    // `documentId` was not published, so it has no row — never an empty string beside the others.
    expect(entries.some(([field]) => field === "documentId")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 9. S13: the FINAL backend contract — tolerant DTO null and verbatim domain refusals
// ---------------------------------------------------------------------------

describe("ContradictionActions: the FINAL backend contract (S13)", () => {
  it("renders no documentId row when the DTO publishes documentId as null, and no literal null anywhere", async () => {
    const { client } = transport(() =>
      json([{ ...mediumFinding(), status: "refuted", documentId: null }]),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    const entries = fieldEntries(row);
    expect(entries.some(([field]) => field === "documentId")).toBe(false);
    expect(entries).toEqual([
      ["findingId", `findingId: ${FINDING_ID}`],
      ["subject", "subject: install"],
      ["threat", "threat: MEDIUM"],
      ["status", "status: refuted"],
    ]);
    for (const [field, value] of entries) {
      expect(value).not.toBe("null");
      expect(value).not.toBe("undefined");
      expect(value).not.toBe(`${field}: null`);
      expect(value).not.toBe(`${field}: undefined`);
    }
  });

  const finalContractRefusals: ReadonlyArray<{ status: number; body: unknown; said: string }> = [
    {
      status: 422,
      body: {
        detail: "not_an_affected_relationship: relationship 'r-9' is not affected by finding 'f-1'",
      },
      said: "not_an_affected_relationship: relationship 'r-9' is not affected by finding 'f-1'",
    },
    {
      status: 422,
      body: { detail: "refuted_by_required: two or more affected relationships need refutedBy" },
      said: "refuted_by_required: two or more affected relationships need refutedBy",
    },
    {
      status: 409,
      body: { detail: "no_refutable_claim: finding 'f-1' has no affected relationship to retire" },
      said: "no_refutable_claim: finding 'f-1' has no affected relationship to retire",
    },
    {
      status: 409,
      body: { detail: "already_resolved: finding 'f-1' was already refuted" },
      said: "already_resolved: finding 'f-1' was already refuted",
    },
    { status: 404, body: { detail: "stack_not_found" }, said: "stack_not_found" },
    { status: 404, body: { detail: "finding_not_found" }, said: "finding_not_found" },
    {
      status: 422,
      body: { detail: [{ msg: "reason should not be empty" }] },
      said: "reason should not be empty",
    },
  ];

  for (const { status, body, said } of finalContractRefusals) {
    it(`shows the ${status} detail '${said}' verbatim as the refuted refusal`, async () => {
      const { client, seen } = surface({
        findings: [mediumFinding({ affectedRelationshipIds: ["rel:only"] })],
        onWrite: () => json(body, status),
      });
      render(<ContradictionActions client={client} stackId={STACK_ID} />);
      fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
      const form = await screen.findByTestId("contradiction-actions-refute-form");

      fillRefute(form, { reason: "la fuente manda", actor: "ana" });
      fireEvent.click(within(form).getByTestId("contradiction-actions-refute-submit"));

      await waitFor(() =>
        expect(within(form).getByTestId("contradiction-actions-refute-error").textContent).toBe(
          ingestText("lintContradictionsActionsError")(said),
        ),
      );
      expect(within(form).getByTestId("contradiction-actions-refute-error").textContent).toContain(
        said,
      );
      expect(screen.queryByTestId("contradiction-actions-refute-retired")).toBeNull();
      expect(screen.queryByTestId("contradiction-actions-refute-high-reminder")).toBeNull();
      expect(screen.queryByTestId("contradiction-actions-refute-outcome")).toBeNull();
      const posts = seen.filter((entry) => entry.method === "POST");
      expect(posts).toEqual([
        {
          method: "POST",
          url: REFUTE_URL,
          body: JSON.stringify({ status: "refuted", reason: "la fuente manda", actor: "ana" }),
          contentType: "application/json",
        },
      ]);
      expect(seen.map((entry) => entry.method)).toEqual(["GET", "POST"]);
    });
  }
});

// ---------------------------------------------------------------------------
// 10. S1/S2: a finding the backend already auto-retired is NOT actionable
// ---------------------------------------------------------------------------

const AUTO_RETIRED_BADGE = "contradiction-actions-auto-retired-badge";

describe("ContradictionActions: auto_retired findings are not actionable (S1/S2)", () => {
  it("offers no resolve, refute or accept control on a MEDIUM auto_retired finding", async () => {
    const { client } = transport(() => json([mediumFinding({ status: "auto_retired" })]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await screen.findByTestId("contradiction-actions-row");
    // The row is still drawn; only its controls are gone.
    expect(screen.getByTestId("contradiction-actions-message").textContent).toBe(MESSAGE);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryAllByTestId(/^contradiction-actions-resolve-/)).toHaveLength(0);
    expect(screen.queryByTestId("contradiction-actions-accept")).toBeNull();
    expect(screen.queryByTestId("contradiction-actions-refute-form")).toBeNull();
    expect(screen.queryByText(ingestText("lintContradictionsActionsAccept"))).toBeNull();
  });

  it("keeps the resolve and accept controls on a MEDIUM open finding (regression pin)", async () => {
    const { client } = transport(() => json([mediumFinding({ status: "open" })]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await screen.findByTestId("contradiction-actions-row");
    expect(screen.getAllByTestId(/^contradiction-actions-resolve-/)).toHaveLength(
      CONTRADICTION_RESOLVE_STATUSES.length,
    );
    expect(screen.getByTestId("contradiction-actions-accept").textContent).toBe(
      ingestText("lintContradictionsActionsAccept"),
    );
    expect(screen.queryByTestId(AUTO_RETIRED_BADGE)).toBeNull();
  });

  it("draws the auto-retired badge on the row and never the refuted badge", async () => {
    const { client } = transport(() => json([mediumFinding({ status: "auto_retired" })]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    const badge = within(row).getByTestId(AUTO_RETIRED_BADGE);
    expect(badge.textContent).toBe(ingestText("lintContradictionsActionsAutoRetiredBadge"));
    expect(screen.queryByTestId("contradiction-actions-refuted-badge")).toBeNull();
    expect(fieldEntries(row)).toEqual([
      ["findingId", `findingId: ${FINDING_ID}`],
      ["subject", "subject: install"],
      ["threat", "threat: MEDIUM"],
      ["status", "status: auto_retired"],
    ]);
  });

  it("draws no quarantine and issues no blocks GET for a HIGH auto_retired finding", async () => {
    const { client, seen } = surface({
      findings: [highFinding({ status: "auto_retired" })],
      blocks: [],
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await screen.findByTestId("contradiction-actions-row");
    expect(screen.queryByTestId("contradiction-actions-quarantine")).toBeNull();
    expect(screen.queryByTestId("contradiction-actions-quarantine-notice")).toBeNull();
    expect(screen.queryByTestId("contradiction-actions-blocks-empty")).toBeNull();
    // Only the contradictions GET left the browser: no quarantine means no blocks request.
    expect(seen).toEqual([
      {
        method: "GET",
        url: `/api/stacks/${STACK_ID}/contradictions`,
        body: undefined,
        contentType: undefined,
      },
    ]);
  });

  it("draws the quarantine section and notice for a HIGH open finding (regression pin)", async () => {
    const { client, seen } = surface({
      findings: [highFinding({ status: "open" })],
      blocks: [],
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await screen.findByTestId("contradiction-actions-blocks-empty");
    expect(screen.getByTestId("contradiction-actions-quarantine")).toBeTruthy();
    expect(screen.getByTestId("contradiction-actions-quarantine").getAttribute("id")).toBe(
      CONTRADICTION_ACTIONS_QUARANTINE_ID,
    );
    expect(screen.getByTestId("contradiction-actions-quarantine-notice").textContent).toBe(
      ingestText("lintContradictionsActionsQuarantineNotice"),
    );
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `GET /api/stacks/${STACK_ID}/contradictions`,
      `GET /api/stacks/${STACK_ID}/contradiction-blocks?status=open`,
    ]);
  });
});

// ---------------------------------------------------------------------------
// 11. S6: the resolve-status stub guard and the refuted provider flow
// ---------------------------------------------------------------------------

describe("ContradictionActions: the stub validates the resolve status enum (S6)", () => {
  it("accepts each of the seven literals, refuted included, and rejects an out-of-enum status directly", () => {
    expect([...CONTRADICTION_RESOLVE_STATUSES]).toEqual([
      "keep_both",
      "mark_disputed",
      "supersede",
      "reject_claim",
      "request_more_evidence",
      "human_review",
      "refuted",
    ]);
    for (const status of CONTRADICTION_RESOLVE_STATUSES) {
      expect(invalidResolveStatus({ status })).toBeNull();
    }
    for (const status of ["reported", "bogus"]) {
      const invalid = invalidResolveStatus({ status });
      expect(invalid).not.toBeNull();
      expect(invalid?.error).toBe("invalid_status");
      for (const literal of CONTRADICTION_RESOLVE_STATUSES) {
        expect(invalid?.message).toContain(JSON.stringify(literal));
      }
    }
  });

  it("answers 400 invalid_status for an out-of-enum status on /contradictions/<id>/resolve and never calls onWrite", async () => {
    const onWrite = vi.fn(() => json({ detail: "onWrite must not be reached" }, 500));
    const { client, seen } = surface({ findings: [mediumFinding()], onWrite });

    const failure = await client
      .resolveContradiction(STACK_ID, FINDING_ID, {
        status: "bogus" as ContradictionResolveStatus,
      })
      .then(
        () => undefined,
        (error: unknown) => error as ApiError,
      );

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure?.status).toBe(400);
    expect(failure?.code).toBe("invalid_status");
    for (const literal of CONTRADICTION_RESOLVE_STATUSES) {
      expect(failure?.message).toContain(JSON.stringify(literal));
    }
    expect(onWrite).not.toHaveBeenCalled();
    expect(seen.filter((entry) => entry.method === "POST")).toEqual([
      {
        method: "POST",
        url: REFUTE_URL,
        body: JSON.stringify({ status: "bogus" }),
        contentType: "application/json",
      },
    ]);
  });

  it("leaves the R5 /contradiction-blocks/<token>/resolve path untouched by the guard", async () => {
    const said = "block answered justified";
    const onWrite = vi.fn(() =>
      json({
        outcome: "resolved",
        token: TOKEN,
        findingId: HIGH_FINDING_ID,
        status: "justified",
        reason: "chosen",
        note: null,
        resolvedAt: null,
        message: said,
      }),
    );
    const { client, seen } = surface({
      findings: [highFinding()],
      blocks: [openBlock()],
      onWrite,
    });

    const answer = await client.resolveContradictionBlock(STACK_ID, TOKEN, {
      resolution: "justified",
      reason: "la fuente manda",
      actor: "ana",
    });

    expect(answer.message).toBe(said);
    expect(onWrite).toHaveBeenCalledTimes(1);
    expect(seen.filter((entry) => entry.method === "POST")).toEqual([
      {
        method: "POST",
        url: `/api/stacks/${STACK_ID}/contradiction-blocks/${encodeURIComponent(TOKEN)}/resolve`,
        body: JSON.stringify({ resolution: "justified", reason: "la fuente manda", actor: "ana" }),
        contentType: "application/json",
      },
    ]);
  });
});

describe("ContradictionActions: the refuted flow through the guarded stub (S6)", () => {
  it("submits {status, reason, actor} with no refutedBy key and consumes the provider payload with refutedRelationshipIds", async () => {
    const said = `finding '${FINDING_ID}' refuted`;
    const onWrite = vi.fn(() =>
      json({
        outcome: "resolved",
        findingId: FINDING_ID,
        status: "refuted",
        reason: "chosen",
        resolvedAt: "2026-12-28T10:00:00.000Z",
        message: said,
        refutedRelationshipIds: ["rel:only"],
      }),
    );
    const { client, seen } = surface({
      findings: [mediumFinding({ affectedRelationshipIds: ["rel:only"] })],
      onWrite,
    });
    render(<ContradictionActions client={client} stackId={STACK_ID} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");

    fillRefute(form, { reason: "la fuente manda", actor: "ana" });
    fireEvent.click(within(form).getByTestId("contradiction-actions-refute-submit"));

    await waitFor(() => {
      expect(screen.getByTestId("contradiction-actions-refute-outcome").textContent).toBe(said);
      expect(seen.filter((entry) => entry.method === "GET")).toHaveLength(2);
    });

    const posts = seen.filter((entry) => entry.method === "POST");
    expect(posts).toEqual([
      {
        method: "POST",
        url: REFUTE_URL,
        body: JSON.stringify({ status: "refuted", reason: "la fuente manda", actor: "ana" }),
        contentType: "application/json",
      },
    ]);
    const body = JSON.parse(posts[0]!.body as string) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["status", "reason", "actor"]);
    expect(Object.prototype.hasOwnProperty.call(body, "refutedBy")).toBe(false);
    expect(onWrite).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("contradiction-actions-refute-retired").textContent).toBe(
      ingestText("lintContradictionsActionsRefuteRetired")("rel:only"),
    );
    expect(screen.queryByTestId("contradiction-actions-refute-error")).toBeNull();
    expect(screen.queryByTestId("contradiction-actions-action-error")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 12. The prose provenance block (provider db2e29ca): copy, triggers and partial fields
// ---------------------------------------------------------------------------

const PROSE = {
  documentId: null,
  page: "policy",
  line: 3,
  claim: "La regla se cumple.",
  citation: "notes.md:4-5",
  fragment: "linea uno\nlinea dos",
};

const PROSE_FINDING_ID = "kgf:0123456789abcdef";

function proseFinding(overrides: Partial<ContradictionFinding> = {}): ContradictionFinding {
  return mediumFinding({
    findingId: PROSE_FINDING_ID,
    rule: "prose-contradiction",
    subject: "policy",
    prose: PROSE,
    ...overrides,
  });
}

const PROSE_BASE_FIELDS: ReadonlyArray<[string, string]> = [
  ["findingId", `findingId: ${PROSE_FINDING_ID}`],
  ["subject", "subject: policy"],
  ["threat", "threat: MEDIUM"],
  ["status", "status: reported"],
];

describe("ContradictionActions: the prose provenance block (provider db2e29ca)", () => {
  it("renders the wiki chip, page:line location, claim, citation and fragment on a prose finding", async () => {
    const { client } = transport(() => json([proseFinding()]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    const provenance = within(row).getByTestId("contradiction-actions-prose");

    expect(ingestText("lintContradictionsActionsProseChip")).toBe("wiki");
    const chip = within(provenance).getByTestId("contradiction-actions-prose-chip");
    expect(chip.textContent).toBe("wiki");
    expect(chip.textContent).toBe(ingestText("lintContradictionsActionsProseChip"));

    expect(within(provenance).getByTestId("contradiction-actions-prose-location").textContent).toBe(
      ingestText("lintContradictionsActionsProseLocation")("policy:3"),
    );
    expect(within(provenance).getByTestId("contradiction-actions-prose-claim").textContent).toBe(
      ingestText("lintContradictionsActionsProseClaim")("La regla se cumple."),
    );
    expect(within(provenance).getByTestId("contradiction-actions-prose-citation").textContent).toBe(
      ingestText("lintContradictionsActionsProseCitation")("notes.md:4-5"),
    );
    expect(within(provenance).getByTestId("contradiction-actions-prose-fragment").textContent).toBe(
      ingestText("lintContradictionsActionsProseFragment")("linea uno\nlinea dos"),
    );

    // The flat field rows are untouched: the provenance block never reuses their testid.
    expect(fieldEntries(row)).toEqual(PROSE_BASE_FIELDS);
    expect(provenance.textContent).not.toContain("null");
    expect(provenance.textContent).not.toContain("undefined");
  });

  it("renders no prose provenance on a KG finding", async () => {
    const { client } = transport(() => json([mediumFinding()]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    expect(within(row).queryByTestId("contradiction-actions-prose")).toBeNull();
    expect(within(row).queryByTestId("contradiction-actions-prose-chip")).toBeNull();
    expect(within(row).queryByTestId("contradiction-actions-prose-location")).toBeNull();
    expect(within(row).queryByTestId("contradiction-actions-prose-claim")).toBeNull();
    expect(within(row).queryByTestId("contradiction-actions-prose-citation")).toBeNull();
    expect(within(row).queryByTestId("contradiction-actions-prose-fragment")).toBeNull();
  });

  it("keeps exactly the existing action buttons on a prose finding and never calls prose-audit", async () => {
    const said = `finding '${PROSE_FINDING_ID}' accepted`;
    const { client, seen } = transport((request) =>
      request.method === "GET"
        ? json([proseFinding()])
        : json({
            outcome: "accepted",
            findingId: PROSE_FINDING_ID,
            rule: "prose-contradiction",
            reason: "kept",
            findingCount: 1,
            acceptedCount: 1,
            message: said,
          }),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    await screen.findByTestId("contradiction-actions-row");
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(CONTRADICTION_RESOLVE_STATUSES.length + 1);
    expect(screen.getAllByTestId(/^contradiction-actions-resolve-/)).toHaveLength(
      CONTRADICTION_RESOLVE_STATUSES.length,
    );
    expect(screen.getByTestId("contradiction-actions-accept").textContent).toBe(
      ingestText("lintContradictionsActionsAccept"),
    );
    for (const button of buttons) {
      expect(button.textContent ?? "").not.toMatch(/auditar prosa/i);
    }

    fireEvent.click(screen.getByTestId("contradiction-actions-accept"));
    await waitFor(() =>
      expect(screen.getByTestId("contradiction-actions-outcome").textContent).toBe(said),
    );
    expect(seen.some((entry) => entry.url.includes("prose-audit"))).toBe(false);
    expect(seen.map((entry) => entry.method).sort()).toEqual(["GET", "GET", "POST"]);
  });

  it("composes the location as page:line and handles the partial page/line cases", async () => {
    const cases: ReadonlyArray<{
      prose: NonNullable<ContradictionFinding["prose"]>;
      expected: string | null;
    }> = [
      { prose: { page: "policy", line: 3 }, expected: "policy:3" },
      { prose: { page: "policy" }, expected: "policy" },
      { prose: { line: 3 }, expected: "3" },
      { prose: { claim: "solo claim" }, expected: null },
    ];

    for (const { prose, expected } of cases) {
      const { client } = transport(() => json([proseFinding({ prose })]));
      const view = render(<ContradictionActions client={client} stackId={STACK_ID} />);
      const row = await screen.findByTestId("contradiction-actions-row");
      const location = within(row).queryByTestId("contradiction-actions-prose-location");
      if (expected === null) {
        expect(location).toBeNull();
        expect(
          within(row).getByTestId("contradiction-actions-prose-claim").textContent,
        ).toBe(ingestText("lintContradictionsActionsProseClaim")("solo claim"));
      } else {
        expect(location?.textContent).toBe(
          ingestText("lintContradictionsActionsProseLocation")(expected),
        );
        expect(location?.textContent).not.toContain("undefined");
        expect(location?.textContent).not.toContain("page:");
      }
      view.unmount();
    }
  });

  it("renders the provenance block for rule prose-contradiction even without a published prose object", async () => {
    const { client } = transport(() => json([mediumFinding({ rule: "prose-contradiction" })]));
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    const provenance = within(row).getByTestId("contradiction-actions-prose");
    expect(
      within(provenance).getByTestId("contradiction-actions-prose-chip").textContent,
    ).toBe("wiki");
    expect(within(provenance).queryByTestId("contradiction-actions-prose-location")).toBeNull();
    expect(within(provenance).queryByTestId("contradiction-actions-prose-claim")).toBeNull();
    expect(within(provenance).queryByTestId("contradiction-actions-prose-citation")).toBeNull();
    expect(within(provenance).queryByTestId("contradiction-actions-prose-fragment")).toBeNull();
  });

  it("renders the provenance block when prose is published on a non-prose rule", async () => {
    const { client } = transport(() =>
      json([mediumFinding({ prose: { claim: "solo claim" } })]),
    );
    render(<ContradictionActions client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("contradiction-actions-row");
    const provenance = within(row).getByTestId("contradiction-actions-prose");
    expect(within(provenance).getByTestId("contradiction-actions-prose-chip").textContent).toBe(
      "wiki",
    );
    expect(within(provenance).getByTestId("contradiction-actions-prose-claim").textContent).toBe(
      ingestText("lintContradictionsActionsProseClaim")("solo claim"),
    );
  });
});
