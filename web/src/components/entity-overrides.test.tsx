import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EntityOverrides } from "./entity-overrides.tsx";
import { IngestJobsPanel } from "./IngestJobsPanel.tsx";
import { ApiClient } from "../lib/api.ts";
import type { SourceDocument, StackRelationship } from "../lib/relationships.ts";
import { INGEST_TEXTS, entityOverridesUpdateWikiStateMessage, ingestText } from "../lib/ingest-texts.ts";
import type { UseIngestResult } from "../lib/use-ingest.ts";

/**
 * WHAT THESE TESTS ARE ALLOWED TO CATCH
 *
 * The entity-override surface (S6/S7) is a set of WIRE EXACT statements, and every assertion here
 * fails if it stops being one:
 *
 *  - a listing that is not the contract's GET path, or that asks for `include_retired` before the
 *    toggle says so;
 *  - a body carrying a key the contract never asked for, or missing one it requires;
 *  - a blank field that still leaves the browser: the local validation must send NOTHING;
 *  - a retire that fires without its confirmation step;
 *  - a 409/404 whose server sentence is replaced by a status code;
 *  - a label fallback that drops the entity ids, or a state that is guessed instead of derived;
 *  - a token this build does not know being swallowed instead of drawn verbatim;
 *  - an acting control on an already retired or superseded row;
 *  - a pending state that is not visible, so a second click can fire while the first is out;
 *  - an honest notice that is not on screen as text.
 */

// ---------------------------------------------------------------------------
// The transport and the payloads
// ---------------------------------------------------------------------------

const STACK_ID = "stack-a";
const REL_ID = "rel-1";
const OTHER_REL_ID = "rel-2";
const DOC_ID = "doc-1";
const OTHER_DOC_ID = "doc-2";

interface Seen {
  method: string;
  url: string;
  body: string | undefined;
  /** The multipart body a source-update PUT sends; absent for every JSON or GET request. */
  form?: FormData;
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
    const form = init?.body instanceof FormData ? init.body : undefined;
    const request: Seen = {
      method: init?.method ?? "GET",
      url,
      body: typeof init?.body === "string" ? init.body : undefined,
      ...(form === undefined ? {} : { form }),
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

function rel(overrides: Partial<StackRelationship> = {}): StackRelationship {
  return {
    relationshipId: REL_ID,
    fromEntityId: "ent-1",
    toEntityId: "ent-2",
    fromLabel: "Entidad A",
    toLabel: "Entidad B",
    type: "depends_on",
    polarity: "positive",
    modality: "asserted",
    retiredAt: null,
    supersededBy: null,
    ...overrides,
  };
}

function doc(overrides: Partial<SourceDocument> = {}): SourceDocument {
  return {
    id: DOC_ID,
    stack_id: STACK_ID,
    filename: "informe.md",
    ...overrides,
  };
}

/**
 * A transport that routes on the URL instead of a call index, so an assertion failure is about
 * the CONTRACT (a missing `include_retired=true`, a wrong segment) and not about stub ordering.
 */
function surface(options: {
  relationships?: readonly StackRelationship[];
  documents?: readonly SourceDocument[];
  onRelationshipList?: (request: Seen) => Response | Promise<Response>;
  onDocumentList?: (request: Seen) => Response | Promise<Response>;
  onWrite?: (request: Seen) => Response | Promise<Response>;
}) {
  return transport((request) => {
    if (request.method === "GET" && request.url.includes("/relationships")) {
      return options.onRelationshipList
        ? options.onRelationshipList(request)
        : json({ relationships: options.relationships ?? [] });
    }
    if (request.method === "GET" && request.url.includes("/documents")) {
      return options.onDocumentList
        ? options.onDocumentList(request)
        : json(options.documents ?? []);
    }
    return options.onWrite
      ? options.onWrite(request)
      : json({ detail: `unexpected ${request.method} ${request.url}` }, 500);
  });
}

function relationshipFieldEntries(row: HTMLElement): Array<[string | null, string | null]> {
  return [...row.querySelectorAll('[data-testid="entity-overrides-relationship-field"]')].map(
    (node) => [node.getAttribute("data-field"), node.textContent],
  );
}

function documentFieldEntries(row: HTMLElement): Array<[string | null, string | null]> {
  return [...row.querySelectorAll('[data-testid="entity-overrides-document-field"]')].map(
    (node) => [node.getAttribute("data-field"), node.textContent],
  );
}

function relationshipRows(): HTMLElement[] {
  return screen.queryAllByTestId("entity-overrides-relationship-row");
}

function documentRows(): HTMLElement[] {
  return screen.queryAllByTestId("entity-overrides-document-row");
}

function input(container: HTMLElement, testId: string): HTMLInputElement {
  return within(container).getByTestId(testId) as HTMLInputElement;
}

function select(container: HTMLElement, testId: string): HTMLSelectElement {
  return within(container).getByTestId(testId) as HTMLSelectElement;
}

// ---------------------------------------------------------------------------
// 1. The listings on mount
// ---------------------------------------------------------------------------

describe("EntityOverrides: the listings on mount", () => {
  it("lists relationships and documents on mount with the contract's GET paths and no query", async () => {
    const { client, seen } = surface({ relationships: [rel()], documents: [doc()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    await screen.findByTestId("entity-overrides-relationship-row");
    await screen.findByTestId("entity-overrides-document-row");

    expect(seen).toEqual([
      {
        method: "GET",
        url: `/api/stacks/${STACK_ID}/relationships`,
        body: undefined,
        contentType: undefined,
      },
      {
        method: "GET",
        url: `/api/stacks/${STACK_ID}/documents`,
        body: undefined,
        contentType: undefined,
      },
    ]);
  });

  it("draws a relationship row through the tolerant readers: labels, type, polarity, modality, state and relationshipId", async () => {
    const { client } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("entity-overrides-relationship-row");
    expect(relationshipFieldEntries(row)).toEqual([
      ["relationshipId", `relationshipId: ${REL_ID}`],
      ["from", "from: Entidad A"],
      ["to", "to: Entidad B"],
      ["type", "type: depends_on"],
      ["polarity", "polarity: positive"],
      ["modality", "modality: asserted"],
      ["estado", "estado: active"],
    ]);
  });

  it("falls back to the entity ids when a label is null", async () => {
    const { client } = surface({
      relationships: [rel({ fromLabel: null, toLabel: null })],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("entity-overrides-relationship-row");
    expect(relationshipFieldEntries(row)).toEqual([
      ["relationshipId", `relationshipId: ${REL_ID}`],
      ["from", "from: ent-1"],
      ["to", "to: ent-2"],
      ["type", "type: depends_on"],
      ["polarity", "polarity: positive"],
      ["modality", "modality: asserted"],
      ["estado", "estado: active"],
    ]);
  });

  it("draws a type, polarity or modality token this build does not know, verbatim", async () => {
    const { client } = surface({
      relationships: [
        rel({ type: "teleports_to", polarity: "negative", modality: "hypothetical" }),
      ],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("entity-overrides-relationship-row");
    expect(relationshipFieldEntries(row)).toEqual([
      ["relationshipId", `relationshipId: ${REL_ID}`],
      ["from", "from: Entidad A"],
      ["to", "to: Entidad B"],
      ["type", "type: teleports_to"],
      ["polarity", "polarity: negative"],
      ["modality", "modality: hypothetical"],
      ["estado", "estado: active"],
    ]);
  });

  it("draws filename and id for each document row", async () => {
    const { client } = surface({ documents: [doc()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("entity-overrides-document-row");
    expect(documentFieldEntries(row)).toEqual([
      ["filename", "filename: informe.md"],
      ["id", `id: ${DOC_ID}`],
    ]);
  });

  it("says so when a listing is empty, and draws no row", async () => {
    const { client } = surface({ relationships: [], documents: [] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-relationships-empty").textContent).toBe(
        ingestText("entityOverridesRelationshipsEmpty"),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-documents-empty").textContent).toBe(
        ingestText("entityOverridesDocumentsEmpty"),
      ),
    );
    expect(relationshipRows()).toHaveLength(0);
    expect(documentRows()).toHaveLength(0);
  });

  it("shows the server's 404 sentence verbatim when the relationship listing fails", async () => {
    const said = `Stack '${STACK_ID}' not found`;
    const { client } = surface({
      onRelationshipList: () => json({ detail: said }, 404),
      documents: [doc()],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-relationships-load-error").textContent).toBe(
        ingestText("entityOverridesRelationshipsLoadError")(said),
      ),
    );
    expect(relationshipRows()).toHaveLength(0);
    // The document listing beside it still answers for itself.
    expect(documentRows()).toHaveLength(1);
  });

  it("shows the backend's 422 detail[0].msg verbatim when the relationship listing is refused", async () => {
    const said = "Input should be a valid boolean, unable to interpret input";
    let release: ((response: Response) => void) | undefined;
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { client } = surface({
      onRelationshipList: () => deferred,
      documents: [doc()],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    // Still loading: the service has not answered yet.
    await screen.findByTestId("entity-overrides-relationships-loading");

    release?.(
      json(
        {
          detail: [
            {
              type: "bool_parsing",
              loc: ["query", "include_retired"],
              msg: said,
              input: "maybe",
            },
          ],
        },
        422,
      ),
    );

    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-relationships-load-error").textContent).toBe(
        ingestText("entityOverridesRelationshipsLoadError")(said),
      ),
    );
    expect(screen.getByTestId("entity-overrides-relationships-load-error").textContent).toContain(
      said,
    );
    expect(relationshipRows()).toHaveLength(0);
    // The document listing beside it still answers for itself.
    expect(documentRows()).toHaveLength(1);
  });

  it("shows the server's sentence verbatim when the document listing fails", async () => {
    const said = `Stack '${STACK_ID}' not found`;
    const { client } = surface({
      relationships: [rel()],
      onDocumentList: () => json({ detail: said }, 404),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-documents-load-error").textContent).toBe(
        ingestText("entityOverridesDocumentsLoadError")(said),
      ),
    );
    expect(documentRows()).toHaveLength(0);
  });

  it("renders the honest notice as a visible element", async () => {
    const { client } = surface({ relationships: [rel()], documents: [doc()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const notice = await screen.findByTestId("entity-overrides-honest-notice");
    expect(notice.textContent).toBe(ingestText("entityOverridesHonestNotice"));
    // The three effects a reader must not guess, in whatever words they are written.
    expect(notice.textContent).toContain("SACA");
    expect(notice.textContent).toContain("NO");
    expect(notice.textContent).toContain("solo marca el documento");
  });
});

// ---------------------------------------------------------------------------
// 2. The include_retired toggle drives the exact query
// ---------------------------------------------------------------------------

describe("EntityOverrides: the include_retired toggle", () => {
  it("sends include_retired=true when switched on and include_retired=false when switched back off", async () => {
    const { client, seen } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    await screen.findByTestId("entity-overrides-relationship-row");
    const relationshipUrls = (): string[] =>
      seen.filter((entry) => entry.url.includes("/relationships")).map((entry) => entry.url);
    expect(relationshipUrls()).toEqual([`/api/stacks/${STACK_ID}/relationships`]);

    const toggle = screen.getByTestId("entity-overrides-include-retired") as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(relationshipUrls()).toEqual([
        `/api/stacks/${STACK_ID}/relationships`,
        `/api/stacks/${STACK_ID}/relationships?include_retired=true`,
      ]),
    );

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(relationshipUrls()).toEqual([
        `/api/stacks/${STACK_ID}/relationships`,
        `/api/stacks/${STACK_ID}/relationships?include_retired=true`,
        `/api/stacks/${STACK_ID}/relationships?include_retired=false`,
      ]),
    );
  });
});

// ---------------------------------------------------------------------------
// 3. A row that is no longer active carries no control
// ---------------------------------------------------------------------------

describe("EntityOverrides: actions are hidden on an inactive or unidentifiable row", () => {
  it("hides every control on a retired or superseded row and keeps them on the active one", async () => {
    const { client } = surface({
      relationships: [
        rel(),
        rel({ relationshipId: "rel-retired", retiredAt: "2026-12-20T10:00:00.000Z" }),
        rel({ relationshipId: "rel-superseded", supersededBy: "rel-other" }),
      ],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const rows = await waitFor(() => {
      const found = relationshipRows();
      expect(found).toHaveLength(3);
      return found;
    });

    const active = rows[0] as HTMLElement;
    const retired = rows[1] as HTMLElement;
    const superseded = rows[2] as HTMLElement;

    expect(relationshipFieldEntries(retired)).toContainEqual(["estado", "estado: retired"]);
    expect(relationshipFieldEntries(superseded)).toContainEqual([
      "estado",
      "estado: superseded",
    ]);

    expect(retired.querySelectorAll("form, button, input, select, textarea")).toHaveLength(0);
    expect(superseded.querySelectorAll("form, button, input, select, textarea")).toHaveLength(0);
    expect(active.querySelectorAll("form")).toHaveLength(2);
  });

  it("hides every control on a row that published no relationshipId", async () => {
    const { client, seen } = surface({
      relationships: [{ fromEntityId: "ent-1", toEntityId: "ent-2", fromLabel: null, toLabel: null }],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("entity-overrides-relationship-row");
    expect(row.querySelectorAll("form, button, input, select, textarea")).toHaveLength(0);
    const before = seen.length;
    expect(before).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 4. The retire action: confirmation, exact request, validation, states
// ---------------------------------------------------------------------------

describe("EntityOverrides: the retire action", () => {
  it("needs the confirmation step and then sends POST retire with exactly {reason, actor}", async () => {
    const said = `relationship '${REL_ID}' retired`;
    const { client, seen } = surface({
      relationships: [rel()],
      onWrite: () => json({ outcome: "retired", relationshipId: REL_ID, message: said }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-relationship-row");
    const before = seen.length;

    fireEvent.change(input(row, "entity-overrides-retire-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(row, "entity-overrides-retire-actor"), { target: { value: "ana" } });
    fireEvent.click(within(row).getByTestId("entity-overrides-retire-submit"));

    // The first click only asks: nothing has left the browser yet.
    const prompt = await within(row).findByTestId("entity-overrides-retire-confirm-prompt");
    expect(prompt.textContent).toBe(ingestText("entityOverridesRetireConfirmPrompt"));
    expect(seen).toHaveLength(before);

    fireEvent.click(within(row).getByTestId("entity-overrides-retire-confirm-button"));

    await waitFor(() => expect(seen.filter((e) => e.method === "POST")).toHaveLength(1));
    const posts = seen.filter((entry) => entry.method === "POST");
    expect(posts).toEqual([
      {
        method: "POST",
        url: `/api/stacks/${STACK_ID}/relationships/${encodeURIComponent(REL_ID)}/retire`,
        body: JSON.stringify({ reason: "la fuente manda", actor: "ana" }),
        contentType: "application/json",
      },
    ]);
    expect(Object.keys(JSON.parse(posts[0]!.body as string))).toEqual(["reason", "actor"]);
  });

  it("cancels without any request", async () => {
    const { client, seen } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-relationship-row");
    const before = seen.length;

    fireEvent.change(input(row, "entity-overrides-retire-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(row, "entity-overrides-retire-actor"), { target: { value: "ana" } });
    fireEvent.click(within(row).getByTestId("entity-overrides-retire-submit"));
    await within(row).findByTestId("entity-overrides-retire-confirm");
    fireEvent.click(within(row).getByTestId("entity-overrides-retire-cancel"));

    await waitFor(() =>
      expect(within(row).queryByTestId("entity-overrides-retire-confirm")).toBeNull(),
    );
    expect(seen).toHaveLength(before);
  });

  it("refuses a blank or whitespace-only reason or actor locally with ZERO requests", async () => {
    const { client, seen } = surface({
      relationships: [rel()],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-relationship-row");
    const before = seen.length;
    expect(before).toBe(2);

    const cases: Array<{ reason: string; actor: string }> = [
      { reason: "", actor: "ana" },
      { reason: "   ", actor: "ana" },
      { reason: "la fuente manda", actor: "" },
      { reason: "la fuente manda", actor: "   " },
      { reason: "   ", actor: "   " },
    ];

    for (const values of cases) {
      fireEvent.change(input(row, "entity-overrides-retire-reason"), {
        target: { value: values.reason },
      });
      fireEvent.change(input(row, "entity-overrides-retire-actor"), {
        target: { value: values.actor },
      });
      fireEvent.click(within(row).getByTestId("entity-overrides-retire-submit"));

      await waitFor(() =>
        expect(within(row).getByTestId("entity-overrides-retire-validation").textContent).toBe(
          ingestText("entityOverridesRetireValidation"),
        ),
      );
      expect(seen).toHaveLength(before);
      expect(within(row).queryByTestId("entity-overrides-retire-confirm")).toBeNull();
      expect(within(row).queryByTestId("entity-overrides-retire-pending")).toBeNull();
    }
  });

  it("shows the pending state and disables the row while the request is out", async () => {
    let release: (response: Response) => void = () => {};
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { client } = surface({
      relationships: [rel()],
      onWrite: () => deferred,
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-relationship-row");

    fireEvent.change(input(row, "entity-overrides-retire-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(row, "entity-overrides-retire-actor"), { target: { value: "ana" } });
    fireEvent.click(within(row).getByTestId("entity-overrides-retire-submit"));
    fireEvent.click(await within(row).findByTestId("entity-overrides-retire-confirm-button"));

    const pending = await within(row).findByTestId("entity-overrides-retire-pending");
    expect(pending.textContent).toBe(ingestText("entityOverridesRetiring"));
    expect((within(row).getByTestId("entity-overrides-retire-submit") as HTMLButtonElement).disabled).toBe(true);
    expect((within(row).getByTestId("entity-overrides-supersede-relationship-submit") as HTMLButtonElement).disabled).toBe(true);

    release(json({ outcome: "retired", relationshipId: REL_ID, message: "retirada" }));

    await waitFor(() =>
      expect(within(row).queryByTestId("entity-overrides-retire-pending")).toBeNull(),
    );
    expect((within(row).getByTestId("entity-overrides-retire-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows the 200 message and re-lists the relationships after a successful retire", async () => {
    const said = `relationship '${REL_ID}' retired`;
    let releaseRelist: (response: Response) => void = () => {};
    const relist = new Promise<Response>((resolve) => {
      releaseRelist = resolve;
    });
    let relationshipsAsked = 0;
    const { client, seen } = surface({
      relationships: [rel()],
      onRelationshipList: () => {
        relationshipsAsked += 1;
        return relationshipsAsked === 1 ? json({ relationships: [rel()] }) : relist;
      },
      onWrite: () => json({ outcome: "retired", relationshipId: REL_ID, message: said }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-relationship-row");

    fireEvent.change(input(row, "entity-overrides-retire-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(row, "entity-overrides-retire-actor"), { target: { value: "ana" } });
    fireEvent.click(within(row).getByTestId("entity-overrides-retire-submit"));
    fireEvent.click(await within(row).findByTestId("entity-overrides-retire-confirm-button"));

    // The outcome is the server's own sentence, drawn verbatim.
    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-retire-outcome").textContent).toBe(said),
    );
    // And the listing is re-read, so what is on screen is what the server now holds.
    await waitFor(() =>
      expect(
        seen.filter(
          (entry) =>
            entry.method === "GET" &&
            entry.url === `/api/stacks/${STACK_ID}/relationships`,
        ),
      ).toHaveLength(2),
    );

    releaseRelist(json({ relationships: [] }));
    await waitFor(() => expect(relationshipRows()).toHaveLength(0));
    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-relationships-empty").textContent).toBe(
        ingestText("entityOverridesRelationshipsEmpty"),
      ),
    );
  });

  const refusals: ReadonlyArray<readonly [number, string]> = [
    [409, `relationship '${REL_ID}' is already retired`],
    [404, `relationship '${REL_ID}' not found`],
  ];

  for (const [status, said] of refusals) {
    it(`shows the server's ${status} sentence verbatim and re-lists nothing`, async () => {
      const { client, seen } = surface({
        relationships: [rel()],
        onWrite: () => json({ detail: said }, status),
      });
      render(<EntityOverrides client={client} stackId={STACK_ID} />);
      const row = await screen.findByTestId("entity-overrides-relationship-row");

      fireEvent.change(input(row, "entity-overrides-retire-reason"), {
        target: { value: "la fuente manda" },
      });
      fireEvent.change(input(row, "entity-overrides-retire-actor"), { target: { value: "ana" } });
      fireEvent.click(within(row).getByTestId("entity-overrides-retire-submit"));
      fireEvent.click(await within(row).findByTestId("entity-overrides-retire-confirm-button"));

      await waitFor(() =>
        expect(within(row).getByTestId("entity-overrides-retire-error").textContent).toBe(
          ingestText("entityOverridesActionError")(said),
        ),
      );
      expect(within(row).getByTestId("entity-overrides-retire-error").textContent).toContain(said);
      expect(within(row).queryByTestId("entity-overrides-retire-outcome")).toBeNull();
      // A refusal changed nothing, so nothing is re-read.
      expect(seen.map((entry) => entry.method)).toEqual(["GET", "GET", "POST"]);
    });
  }
});

// ---------------------------------------------------------------------------
// 5. The relationship supersede action
// ---------------------------------------------------------------------------

describe("EntityOverrides: the relationship supersede action", () => {
  it("offers the listed relationships by relationshipId as supersededBy", async () => {
    const { client } = surface({
      relationships: [rel(), rel({ relationshipId: OTHER_REL_ID })],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const rows = await waitFor(() => {
      const found = relationshipRows();
      expect(found).toHaveLength(2);
      return found;
    });
    const picker = select(rows[0] as HTMLElement, "entity-overrides-relationship-superseded-by");
    expect([...picker.options].map((option) => option.value)).toEqual([
      "",
      REL_ID,
      OTHER_REL_ID,
    ]);
    expect(picker.value).toBe("");
  });

  it("sends POST supersede relationship with exactly {supersededBy, reason, actor}", async () => {
    const said = `relationship '${REL_ID}' superseded by ${OTHER_REL_ID}`;
    const { client, seen } = surface({
      relationships: [rel(), rel({ relationshipId: OTHER_REL_ID })],
      onWrite: () =>
        json({
          outcome: "superseded",
          relationshipId: REL_ID,
          supersededBy: OTHER_REL_ID,
          message: said,
        }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const rows = await waitFor(() => {
      const found = relationshipRows();
      expect(found).toHaveLength(2);
      return found;
    });
    const row = rows[0] as HTMLElement;

    fireEvent.change(select(row, "entity-overrides-relationship-superseded-by"), {
      target: { value: OTHER_REL_ID },
    });
    fireEvent.change(input(row, "entity-overrides-supersede-relationship-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(row, "entity-overrides-supersede-relationship-actor"), {
      target: { value: "ana" },
    });
    fireEvent.click(within(row).getByTestId("entity-overrides-supersede-relationship-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-supersede-relationship-outcome").textContent).toBe(
        said,
      ),
    );

    const posts = seen.filter((entry) => entry.method === "POST");
    expect(posts).toEqual([
      {
        method: "POST",
        url: `/api/stacks/${STACK_ID}/relationships/${encodeURIComponent(REL_ID)}/supersede`,
        body: JSON.stringify({
          supersededBy: OTHER_REL_ID,
          reason: "la fuente manda",
          actor: "ana",
        }),
        contentType: "application/json",
      },
    ]);
    expect(Object.keys(JSON.parse(posts[0]!.body as string))).toEqual([
      "supersededBy",
      "reason",
      "actor",
    ]);
  });

  it("refuses a missing supersededBy or a blank reason or actor locally with ZERO requests", async () => {
    const { client, seen } = surface({
      relationships: [rel(), rel({ relationshipId: OTHER_REL_ID })],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const rows = await waitFor(() => {
      const found = relationshipRows();
      expect(found).toHaveLength(2);
      return found;
    });
    const row = rows[0] as HTMLElement;
    const before = seen.length;
    expect(before).toBe(2);

    const cases: Array<{ supersededBy: string; reason: string; actor: string }> = [
      { supersededBy: "", reason: "la fuente manda", actor: "ana" },
      { supersededBy: OTHER_REL_ID, reason: "   ", actor: "ana" },
      { supersededBy: OTHER_REL_ID, reason: "la fuente manda", actor: "" },
    ];

    for (const values of cases) {
      fireEvent.change(select(row, "entity-overrides-relationship-superseded-by"), {
        target: { value: values.supersededBy },
      });
      fireEvent.change(input(row, "entity-overrides-supersede-relationship-reason"), {
        target: { value: values.reason },
      });
      fireEvent.change(input(row, "entity-overrides-supersede-relationship-actor"), {
        target: { value: values.actor },
      });
      fireEvent.click(within(row).getByTestId("entity-overrides-supersede-relationship-submit"));

      await waitFor(() =>
        expect(
          within(row).getByTestId("entity-overrides-supersede-relationship-validation").textContent,
        ).toBe(ingestText("entityOverridesSupersedeValidation")),
      );
      expect(seen).toHaveLength(before);
      expect(within(row).queryByTestId("entity-overrides-supersede-relationship-pending")).toBeNull();
    }
  });

  it("shows the pending state and disables the supersede relationship submit while the request is out", async () => {
    let release: (response: Response) => void = () => {};
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const said = `relationship '${REL_ID}' superseded by ${OTHER_REL_ID}`;
    const { client } = surface({
      relationships: [rel(), rel({ relationshipId: OTHER_REL_ID })],
      onWrite: () => deferred,
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const rows = await waitFor(() => {
      const found = relationshipRows();
      expect(found).toHaveLength(2);
      return found;
    });
    const row = rows[0] as HTMLElement;

    fireEvent.change(select(row, "entity-overrides-relationship-superseded-by"), {
      target: { value: OTHER_REL_ID },
    });
    fireEvent.change(input(row, "entity-overrides-supersede-relationship-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(row, "entity-overrides-supersede-relationship-actor"), {
      target: { value: "ana" },
    });
    fireEvent.click(within(row).getByTestId("entity-overrides-supersede-relationship-submit"));

    const pending = await within(row).findByTestId("entity-overrides-supersede-relationship-pending");
    expect(pending.textContent).toBe(ingestText("entityOverridesSuperseding"));
    expect(
      (
        within(row).getByTestId(
          "entity-overrides-supersede-relationship-submit",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    release(
      json({
        outcome: "superseded",
        relationshipId: REL_ID,
        supersededBy: OTHER_REL_ID,
        message: said,
      }),
    );

    await waitFor(() =>
      expect(within(row).queryByTestId("entity-overrides-supersede-relationship-pending")).toBeNull(),
    );
    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-supersede-relationship-outcome").textContent).toBe(
        said,
      ),
    );
    expect(within(row).queryByTestId("entity-overrides-supersede-relationship-error")).toBeNull();
  });

  const refusals: ReadonlyArray<readonly [number, string]> = [
    [409, `relationship '${REL_ID}' is already superseded`],
    [404, `relationship '${REL_ID}' not found`],
  ];

  for (const [status, said] of refusals) {
    it(`shows the server's ${status} sentence verbatim for the relationship supersede`, async () => {
      const { client, seen } = surface({
        relationships: [rel(), rel({ relationshipId: OTHER_REL_ID })],
        onWrite: () => json({ detail: said }, status),
      });
      render(<EntityOverrides client={client} stackId={STACK_ID} />);
      const rows = await waitFor(() => {
        const found = relationshipRows();
        expect(found).toHaveLength(2);
        return found;
      });
      const row = rows[0] as HTMLElement;

      fireEvent.change(select(row, "entity-overrides-relationship-superseded-by"), {
        target: { value: OTHER_REL_ID },
      });
      fireEvent.change(input(row, "entity-overrides-supersede-relationship-reason"), {
        target: { value: "la fuente manda" },
      });
      fireEvent.change(input(row, "entity-overrides-supersede-relationship-actor"), {
        target: { value: "ana" },
      });
      fireEvent.click(within(row).getByTestId("entity-overrides-supersede-relationship-submit"));

      await waitFor(() =>
        expect(within(row).getByTestId("entity-overrides-supersede-relationship-error").textContent).toBe(
          ingestText("entityOverridesActionError")(said),
        ),
      );
      expect(
        within(row).getByTestId("entity-overrides-supersede-relationship-error").textContent,
      ).toContain(said);
      expect(within(row).queryByTestId("entity-overrides-supersede-relationship-outcome")).toBeNull();
      expect(seen.map((entry) => entry.method)).toEqual(["GET", "GET", "POST"]);
    });
  }
});

// ---------------------------------------------------------------------------
// 6. The document supersede action
// ---------------------------------------------------------------------------

describe("EntityOverrides: the document supersede action", () => {
  it("offers the listed documents by id as supersededBy", async () => {
    const { client } = surface({ documents: [doc(), doc({ id: OTHER_DOC_ID, filename: "otro.md" })] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const rows = await waitFor(() => {
      const found = documentRows();
      expect(found).toHaveLength(2);
      return found;
    });
    const picker = select(rows[0] as HTMLElement, "entity-overrides-document-superseded-by");
    expect([...picker.options].map((option) => option.value)).toEqual([
      "",
      DOC_ID,
      OTHER_DOC_ID,
    ]);
    expect(picker.value).toBe("");
  });

  it("sends POST supersede document with exactly {supersededBy, reason, actor}", async () => {
    const said = `document '${DOC_ID}' superseded by ${OTHER_DOC_ID}`;
    const { client, seen } = surface({
      documents: [doc(), doc({ id: OTHER_DOC_ID, filename: "otro.md" })],
      onWrite: () =>
        json({
          outcome: "superseded",
          documentId: DOC_ID,
          supersededBy: OTHER_DOC_ID,
          message: said,
        }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const rows = await waitFor(() => {
      const found = documentRows();
      expect(found).toHaveLength(2);
      return found;
    });
    const row = rows[0] as HTMLElement;

    fireEvent.change(select(row, "entity-overrides-document-superseded-by"), {
      target: { value: OTHER_DOC_ID },
    });
    fireEvent.change(input(row, "entity-overrides-supersede-document-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(row, "entity-overrides-supersede-document-actor"), {
      target: { value: "ana" },
    });
    fireEvent.click(within(row).getByTestId("entity-overrides-supersede-document-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-supersede-document-outcome").textContent).toBe(
        said,
      ),
    );

    const posts = seen.filter((entry) => entry.method === "POST");
    expect(posts).toEqual([
      {
        method: "POST",
        url: `/api/stacks/${STACK_ID}/documents/${encodeURIComponent(DOC_ID)}/supersede`,
        body: JSON.stringify({
          supersededBy: OTHER_DOC_ID,
          reason: "la fuente manda",
          actor: "ana",
        }),
        contentType: "application/json",
      },
    ]);
    expect(Object.keys(JSON.parse(posts[0]!.body as string))).toEqual([
      "supersededBy",
      "reason",
      "actor",
    ]);
  });

  it("refuses a missing supersededBy or a blank reason or actor locally with ZERO requests", async () => {
    const { client, seen } = surface({
      documents: [doc(), doc({ id: OTHER_DOC_ID, filename: "otro.md" })],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const rows = await waitFor(() => {
      const found = documentRows();
      expect(found).toHaveLength(2);
      return found;
    });
    const row = rows[0] as HTMLElement;
    const before = seen.length;
    expect(before).toBe(2);

    const cases: Array<{ supersededBy: string; reason: string; actor: string }> = [
      { supersededBy: "", reason: "la fuente manda", actor: "ana" },
      { supersededBy: OTHER_DOC_ID, reason: "", actor: "ana" },
      { supersededBy: OTHER_DOC_ID, reason: "la fuente manda", actor: "   " },
    ];

    for (const values of cases) {
      fireEvent.change(select(row, "entity-overrides-document-superseded-by"), {
        target: { value: values.supersededBy },
      });
      fireEvent.change(input(row, "entity-overrides-supersede-document-reason"), {
        target: { value: values.reason },
      });
      fireEvent.change(input(row, "entity-overrides-supersede-document-actor"), {
        target: { value: values.actor },
      });
      fireEvent.click(within(row).getByTestId("entity-overrides-supersede-document-submit"));

      await waitFor(() =>
        expect(
          within(row).getByTestId("entity-overrides-supersede-document-validation").textContent,
        ).toBe(ingestText("entityOverridesSupersedeValidation")),
      );
      expect(seen).toHaveLength(before);
      expect(within(row).queryByTestId("entity-overrides-supersede-document-pending")).toBeNull();
    }
  });

  it("shows the pending state and disables the submit while the request is out", async () => {
    let release: (response: Response) => void = () => {};
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { client } = surface({
      documents: [doc(), doc({ id: OTHER_DOC_ID, filename: "otro.md" })],
      onWrite: () => deferred,
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const rows = await waitFor(() => {
      const found = documentRows();
      expect(found).toHaveLength(2);
      return found;
    });
    const row = rows[0] as HTMLElement;

    fireEvent.change(select(row, "entity-overrides-document-superseded-by"), {
      target: { value: OTHER_DOC_ID },
    });
    fireEvent.change(input(row, "entity-overrides-supersede-document-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(row, "entity-overrides-supersede-document-actor"), {
      target: { value: "ana" },
    });
    fireEvent.click(within(row).getByTestId("entity-overrides-supersede-document-submit"));

    const pending = await within(row).findByTestId("entity-overrides-supersede-document-pending");
    expect(pending.textContent).toBe(ingestText("entityOverridesSuperseding"));
    expect(
      (within(row).getByTestId("entity-overrides-supersede-document-submit") as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    release(json({ outcome: "superseded", documentId: DOC_ID, message: "marcado" }));

    await waitFor(() =>
      expect(within(row).queryByTestId("entity-overrides-supersede-document-pending")).toBeNull(),
    );
    expect(
      (within(row).getByTestId("entity-overrides-supersede-document-submit") as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  const refusals: ReadonlyArray<readonly [number, string]> = [
    [409, `document '${DOC_ID}' is already superseded`],
    [404, `document '${DOC_ID}' not found`],
  ];

  for (const [status, said] of refusals) {
    it(`shows the server's ${status} sentence verbatim for the document supersede`, async () => {
      const { client, seen } = surface({
        documents: [doc(), doc({ id: OTHER_DOC_ID, filename: "otro.md" })],
        onWrite: () => json({ detail: said }, status),
      });
      render(<EntityOverrides client={client} stackId={STACK_ID} />);
      const rows = await waitFor(() => {
        const found = documentRows();
        expect(found).toHaveLength(2);
        return found;
      });
      const row = rows[0] as HTMLElement;

      fireEvent.change(select(row, "entity-overrides-document-superseded-by"), {
        target: { value: OTHER_DOC_ID },
      });
      fireEvent.change(input(row, "entity-overrides-supersede-document-reason"), {
        target: { value: "la fuente manda" },
      });
      fireEvent.change(input(row, "entity-overrides-supersede-document-actor"), {
        target: { value: "ana" },
      });
      fireEvent.click(within(row).getByTestId("entity-overrides-supersede-document-submit"));

      await waitFor(() =>
        expect(within(row).getByTestId("entity-overrides-supersede-document-error").textContent).toBe(
          ingestText("entityOverridesActionError")(said),
        ),
      );
      expect(
        within(row).getByTestId("entity-overrides-supersede-document-error").textContent,
      ).toContain(said);
      expect(within(row).queryByTestId("entity-overrides-supersede-document-outcome")).toBeNull();
      expect(seen.map((entry) => entry.method)).toEqual(["GET", "GET", "POST"]);
    });
  }
});

// ---------------------------------------------------------------------------
// 7. The document source update action (S6/S7/S8)
// ---------------------------------------------------------------------------

/**
 * A `File` living in `FormData`'s own realm, exactly like the browser gives us natively.
 *
 * Under this vitest/jsdom setup the global `FormData` is Node's while `new File(...)` is jsdom's,
 * and `form.append("file", file)` would coerce a jsdom File to the string `"[object File]"`.
 * Round-tripping one part through a scratch `FormData` reproduces the browser's single-realm
 * relation, so the transport can be asserted for the file's name, type and bytes.
 */
async function shapeUpdateFile(
  content = "# informe\n\ncontenido v2",
  name = "informe-v2.md",
  type = "text/markdown",
): Promise<File> {
  const seed = new FormData();
  const blank = await new Response(content, { headers: { "content-type": type } }).blob();
  seed.append("file", blank, name);
  return seed.get("file") as unknown as File;
}

/** Hands the input the chosen file the way a reader's file picker does, then fires `change`. */
function chooseFile(fileInput: HTMLInputElement, file: File): void {
  Object.defineProperty(fileInput, "files", { configurable: true, value: [file] });
  fireEvent.change(fileInput);
}

function updateResultFields(row: HTMLElement): Array<[string | null, string | null]> {
  return [...row.querySelectorAll('[data-testid="entity-overrides-update-result-field"]')].map(
    (node) => [node.getAttribute("data-field"), node.textContent],
  );
}

function retiredEdgeEntries(row: HTMLElement): Array<Array<[string | null, string | null]>> {
  return [...row.querySelectorAll('[data-testid="entity-overrides-update-retired-edge"]')].map(
    (edge) =>
      [...edge.querySelectorAll('[data-testid="entity-overrides-update-retired-edge-field"]')].map(
        (node) => [node.getAttribute("data-field"), node.textContent],
      ),
  );
}

/**
 * The S7 literal AS IT STOOD before S12-S14 superseded it, copied from the spec and not the key.
 *
 * It is pinned here only to prove it is GONE: the per-state copy replaced the single sentence, and
 * its surviving clause (`la arista retirada deja de servirse en el grafo`) is now the always-visible
 * retired-edges notice. Keeping the old sentence as a check is what makes a stale re-render fail.
 */
const SUPERSEDED_HONEST_LITERAL =
  "la arista retirada deja de servirse en el grafo; la prosa de la pagina se corrige por la via wiki";

/** The surviving clause S14 keeps, verbatim from the spec. */
const RETIRED_EDGES_NOTICE_LITERAL = "la arista retirada deja de servirse en el grafo";

describe("EntityOverrides: the document source update action (S6/S7/S8)", () => {
  it("renders the retired-edges notice as a visible paragraph, and the superseded literal is gone", async () => {
    const { client } = surface({ documents: [doc()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const row = await screen.findByTestId("entity-overrides-document-row");
    const notice = within(row).getByTestId("entity-overrides-update-retired-edges-notice");
    expect(notice.tagName).toBe("P");
    expect(notice.textContent).toBe(RETIRED_EDGES_NOTICE_LITERAL);
    expect(notice.textContent).toBe(ingestText("entityOverridesUpdateRetiredEdgesNotice"));
    // A visible paragraph, not a tooltip: no `title` carries the sentence instead.
    expect(notice.getAttribute("title")).toBeNull();
    // The old full S7 literal is gone from the row, and so are its element and its copy key.
    expect(row.textContent).not.toContain(SUPERSEDED_HONEST_LITERAL);
    expect(within(row).queryByTestId("entity-overrides-update-honest-notice")).toBeNull();
    expect("entityOverridesUpdateHonestNotice" in INGEST_TEXTS.es).toBe(false);
    // The surviving clause was the first half of what it replaced, and it is always visible.
    expect(SUPERSEDED_HONEST_LITERAL).toContain(RETIRED_EDGES_NOTICE_LITERAL);
  });

  it("refuses a submit with no file locally and sends ZERO requests", async () => {
    const { client, seen } = surface({
      documents: [doc()],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-document-row");
    expect(seen).toHaveLength(2);

    fireEvent.click(within(row).getByTestId("entity-overrides-update-submit"));

    await waitFor(() =>
      expect(within(row).getByTestId("entity-overrides-update-validation").textContent).toBe(
        ingestText("entityOverridesUpdateFileRequired"),
      ),
    );
    expect(seen).toHaveLength(2);
    expect(within(row).queryByTestId("entity-overrides-update-confirm")).toBeNull();
    expect(within(row).queryByTestId("entity-overrides-update-pending")).toBeNull();
  });

  it("needs the confirmation step and then sends ONE multipart PUT carrying the file", async () => {
    const { client, seen } = surface({
      documents: [doc()],
      onWrite: () =>
        json({
          documentId: DOC_ID,
          sourceHash: "b".repeat(64),
          chunks: 3,
          retiredEdges: [],
        }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-document-row");
    const before = seen.length;
    expect(before).toBe(2);

    const file = await shapeUpdateFile();
    chooseFile(input(row, "entity-overrides-update-file"), file);
    fireEvent.click(within(row).getByTestId("entity-overrides-update-submit"));

    // The first submit only asks: nothing has left the browser yet.
    const prompt = await within(row).findByTestId("entity-overrides-update-confirm-prompt");
    expect(prompt.textContent).toBe(ingestText("entityOverridesUpdateConfirmPrompt"));
    expect(prompt.textContent).toContain("REEMPLAZA");
    expect(prompt.textContent).toContain("mismo id");
    expect(prompt.textContent).toContain("RETIRA");
    expect(prompt.textContent).toContain("irreversible");
    expect(prompt.textContent).toContain("graph_events");
    expect(seen).toHaveLength(before);

    fireEvent.click(within(row).getByTestId("entity-overrides-update-confirm-button"));

    await waitFor(() => expect(seen.filter((entry) => entry.method === "PUT")).toHaveLength(1));
    const put = seen.find((entry) => entry.method === "PUT")!;
    expect(put.url).toBe(`/api/stacks/${STACK_ID}/documents/${encodeURIComponent(DOC_ID)}`);
    expect(put.body).toBeUndefined();
    expect(put.contentType).toBeUndefined();
    // Exactly ONE multipart field, named `file`: no `reason`, no `actor`.
    expect([...put.form!.keys()]).toEqual(["file"]);
    const sent = put.form!.get("file") as File;
    expect(sent).toBe(file);
    expect(sent.name).toBe("informe-v2.md");
    expect(sent.type).toBe("text/markdown");
    expect(await sent.text()).toBe("# informe\n\ncontenido v2");
    // One PUT and nothing else: no re-listing and no second request.
    expect(seen.filter((entry) => entry.method !== "GET")).toHaveLength(1);
  });

  it("cancels the confirmation without sending anything", async () => {
    const { client, seen } = surface({ documents: [doc()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-document-row");
    const before = seen.length;

    chooseFile(input(row, "entity-overrides-update-file"), await shapeUpdateFile());
    fireEvent.click(within(row).getByTestId("entity-overrides-update-submit"));
    await within(row).findByTestId("entity-overrides-update-confirm");
    fireEvent.click(within(row).getByTestId("entity-overrides-update-cancel"));

    await waitFor(() =>
      expect(within(row).queryByTestId("entity-overrides-update-confirm")).toBeNull(),
    );
    expect(seen).toHaveLength(before);
    expect(seen.filter((entry) => entry.method === "PUT")).toHaveLength(0);
  });

  it("shows the pending state while the PUT is in flight and the outcome once it answers", async () => {
    let release: (response: Response) => void = () => {};
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { client } = surface({ documents: [doc()], onWrite: () => deferred });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-document-row");

    chooseFile(input(row, "entity-overrides-update-file"), await shapeUpdateFile());
    fireEvent.click(within(row).getByTestId("entity-overrides-update-submit"));
    fireEvent.click(await within(row).findByTestId("entity-overrides-update-confirm-button"));

    const pending = await within(row).findByTestId("entity-overrides-update-pending");
    expect(pending.textContent).toBe(ingestText("entityOverridesUpdating"));
    expect(
      (within(row).getByTestId("entity-overrides-update-submit") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(within(row).queryByTestId("entity-overrides-update-outcome")).toBeNull();

    release(
      json({ documentId: DOC_ID, sourceHash: "c".repeat(64), chunks: 2, retiredEdges: [] }),
    );

    await within(row).findByTestId("entity-overrides-update-outcome");
    expect(within(row).queryByTestId("entity-overrides-update-pending")).toBeNull();
    expect(
      (within(row).getByTestId("entity-overrides-update-submit") as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("renders sourceHash, chunks and every retired edge with its five wire fields", async () => {
    const sourceHash = "a".repeat(64);
    const { client } = surface({
      documents: [doc()],
      onWrite: () =>
        json({
          documentId: DOC_ID,
          sourceHash,
          chunks: 7,
          retiredEdges: [
            {
              from: "ent-1",
              to: "ent-2",
              type: "depends_on",
              polarity: "positive",
              modality: "asserted",
            },
            { from: "ent-2", to: "ent-3", type: "mentions", polarity: null, modality: null },
          ],
        }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-document-row");

    chooseFile(input(row, "entity-overrides-update-file"), await shapeUpdateFile());
    fireEvent.click(within(row).getByTestId("entity-overrides-update-submit"));
    fireEvent.click(await within(row).findByTestId("entity-overrides-update-confirm-button"));

    await within(row).findByTestId("entity-overrides-update-outcome");
    expect(updateResultFields(row)).toEqual([
      ["sourceHash", `sourceHash: ${sourceHash}`],
      ["chunks", "chunks: 7"],
    ]);
    expect(retiredEdgeEntries(row)).toEqual([
      [
        ["from", "from: ent-1"],
        ["to", "to: ent-2"],
        ["type", "type: depends_on"],
        ["polarity", "polarity: positive"],
        ["modality", "modality: asserted"],
      ],
      [
        ["from", "from: ent-2"],
        ["to", "to: ent-3"],
        ["type", "type: mentions"],
        ["polarity", "polarity: sin valor"],
        ["modality", "modality: sin valor"],
      ],
    ]);
    // A null polarity/modality is drawn as the explicit empty value, never as the word `null`.
    const outcome = within(row).getByTestId("entity-overrides-update-outcome");
    expect(outcome.textContent).not.toContain("null");
  });

  it("renders a no-op idempotent 200 as a normal result: hash, chunks and 'sin aristas retiradas'", async () => {
    const sourceHash = "d".repeat(64);
    const { client } = surface({
      documents: [doc()],
      onWrite: () => json({ documentId: DOC_ID, sourceHash, chunks: 5, retiredEdges: [] }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-document-row");

    chooseFile(input(row, "entity-overrides-update-file"), await shapeUpdateFile());
    fireEvent.click(within(row).getByTestId("entity-overrides-update-submit"));
    fireEvent.click(await within(row).findByTestId("entity-overrides-update-confirm-button"));

    await within(row).findByTestId("entity-overrides-update-outcome");
    expect(updateResultFields(row)).toEqual([
      ["sourceHash", `sourceHash: ${sourceHash}`],
      ["chunks", "chunks: 5"],
    ]);
    expect(retiredEdgeEntries(row)).toEqual([]);
    const none = within(row).getByTestId("entity-overrides-update-no-retired-edges");
    expect(none.textContent).toBe("sin aristas retiradas");
    expect(within(row).queryByTestId("entity-overrides-update-error")).toBeNull();
  });

  interface ErrorCase {
    readonly name: string;
    readonly status: number;
    readonly body: unknown;
    readonly expected: string;
    readonly mustContain?: readonly string[];
  }

  const errorCases: readonly ErrorCase[] = [
    {
      name: "409 extension_mismatch",
      status: 409,
      body: { detail: "file extension does not match", code: "extension_mismatch" },
      expected: ingestText("entityOverridesUpdateErrorExtensionMismatch"),
      mustContain: ["MISMA"],
    },
    {
      name: "409 hash_conflict showing existingDocumentId",
      status: 409,
      body: {
        detail: "content already exists",
        code: "hash_conflict",
        existingDocumentId: "doc-existing-7",
      },
      expected: ingestText("entityOverridesUpdateErrorHashConflict")("doc-existing-7"),
      mustContain: ["doc-existing-7"],
    },
    {
      name: "413 payload_too_large",
      status: 413,
      body: { detail: "payload too large", code: "payload_too_large" },
      expected: ingestText("entityOverridesUpdateErrorPayloadTooLarge"),
      mustContain: ["tamaño"],
    },
    {
      name: "404 document_not_found",
      status: 404,
      body: { detail: "document not found", code: "document_not_found" },
      expected: ingestText("entityOverridesUpdateErrorDocumentNotFound"),
      mustContain: ["document_not_found"],
    },
    {
      name: "404 stack_not_found",
      status: 404,
      body: { detail: "stack not found", code: "stack_not_found" },
      expected: ingestText("entityOverridesUpdateErrorStackNotFound"),
      mustContain: ["stack_not_found"],
    },
    {
      name: "409 already_superseded",
      status: 409,
      body: { detail: "document already superseded", code: "already_superseded" },
      expected: ingestText("entityOverridesUpdateErrorAlreadySuperseded"),
      mustContain: ["already_superseded"],
    },
    {
      name: "400 invalid_file",
      status: 400,
      body: { detail: "malformed form", code: "invalid_file" },
      expected: ingestText("entityOverridesUpdateErrorInvalidFile"),
    },
    {
      name: "422 invalid_file",
      status: 422,
      body: { detail: "missing file", code: "invalid_file" },
      expected: ingestText("entityOverridesUpdateErrorInvalidFile"),
    },
    {
      name: "422 pydantic array",
      status: 422,
      body: {
        detail: [
          {
            type: "uuid_parsing",
            loc: ["path", "documentId"],
            msg: "Input should be a valid UUID",
            input: "not-a-uuid",
          },
        ],
      },
      expected: ingestText("entityOverridesUpdateErrorValidation")(
        "Input should be a valid UUID",
      ),
    },
    {
      name: "502 ingest_service_error",
      status: 502,
      body: { error: "ingest_service_error", message: "upstream unavailable" },
      expected: ingestText("entityOverridesUpdateErrorIngestService"),
      mustContain: ["ingest_service_error"],
    },
    {
      name: "401 auth",
      status: 401,
      body: { detail: "not authenticated" },
      expected: ingestText("entityOverridesUpdateErrorUnauthorized"),
    },
    {
      name: "an unknown code falls back to the server's own message",
      status: 500,
      body: { detail: "boom inesperado" },
      expected: ingestText("entityOverridesUpdateErrorUnknown")("boom inesperado"),
      mustContain: ["boom inesperado"],
    },
  ];

  for (const errorCase of errorCases) {
    it(`renders a clear Spanish message for ${errorCase.name}`, async () => {
      const { client, seen } = surface({
        documents: [doc()],
        onWrite: () => json(errorCase.body, errorCase.status),
      });
      render(<EntityOverrides client={client} stackId={STACK_ID} />);
      const row = await screen.findByTestId("entity-overrides-document-row");

      chooseFile(input(row, "entity-overrides-update-file"), await shapeUpdateFile());
      fireEvent.click(within(row).getByTestId("entity-overrides-update-submit"));
      fireEvent.click(await within(row).findByTestId("entity-overrides-update-confirm-button"));

      const error = await within(row).findByTestId("entity-overrides-update-error");
      expect(error.textContent).toBe(errorCase.expected);
      for (const fragment of errorCase.mustContain ?? []) {
        expect(error.textContent).toContain(fragment);
      }
      expect(within(row).queryByTestId("entity-overrides-update-outcome")).toBeNull();
      // A refusal changed nothing, so nothing is re-read: mount GETs plus the one PUT.
      expect(seen.map((entry) => entry.method)).toEqual(["GET", "GET", "PUT"]);
    });
  }
});

// ---------------------------------------------------------------------------
// 7b. The per-state copy of the source update result (S13/S14/S15/S16)
// ---------------------------------------------------------------------------

/**
 * The four sentences S14 fixes, copied character for character from the spec and NOT from the key.
 *
 * The four are separate keys on purpose: `unchanged` must never borrow the `not_linked` wording
 * (`no alimenta una página`), and neither may answer as the neutral unknown sentence.
 */
const WIKI_UPDATED_LITERAL =
  "actualizado; recompilá la página para regenerar la prosa con el botón «Recompilar»";
const WIKI_NOT_LINKED_LITERAL =
  "este documento no alimenta una página wiki; la prosa no se regenera desde acá";
const WIKI_UNCHANGED_LITERAL = "sin cambios: el contenido es idéntico al actual";
const WIKI_UNKNOWN_LITERAL =
  "sin estado informado: la respuesta no dice si el documento alimenta una página wiki";

/** The one write the source update is allowed to leave: a single PUT to the document's own path. */
const ONE_PUT = [`PUT /api/stacks/${STACK_ID}/documents/${encodeURIComponent(DOC_ID)}`];

/** Every recorded call that is not a read, as `METHOD url`, so the count is visible. */
function writeCalls(seen: readonly Seen[]): string[] {
  return seen
    .filter((entry) => entry.method !== "GET")
    .map((entry) => `${entry.method} ${entry.url}`);
}

/**
 * Any compile request at all: the POST an ingest/recompile travels by, the jobs path, or a URL
 * that names a compile. S15 forbids the surface from triggering one after the 200.
 */
function compileCalls(seen: readonly Seen[]): Seen[] {
  return seen.filter(
    (entry) =>
      entry.method === "POST" ||
      entry.url.includes("/ingest/jobs") ||
      entry.url.toLowerCase().includes("compile"),
  );
}

/** Drives the confirmed source update over a recording transport and answers the document row. */
async function runConfirmedUpdate(body: unknown): Promise<{ row: HTMLElement; seen: Seen[] }> {
  const { client, seen } = surface({ documents: [doc()], onWrite: () => json(body) });
  render(<EntityOverrides client={client} stackId={STACK_ID} />);
  const row = await screen.findByTestId("entity-overrides-document-row");
  // The BEFORE side of the write filter: only the two mount GETs have happened.
  expect(writeCalls(seen)).toEqual([]);
  expect(compileCalls(seen)).toEqual([]);

  chooseFile(input(row, "entity-overrides-update-file"), await shapeUpdateFile());
  fireEvent.click(within(row).getByTestId("entity-overrides-update-submit"));
  fireEvent.click(await within(row).findByTestId("entity-overrides-update-confirm-button"));
  return { row, seen };
}

describe("EntityOverrides: the source update result's per-state copy (S13/S14/S15/S16)", () => {
  interface StateCase {
    readonly name: string;
    readonly body: unknown;
    readonly literal: string;
    readonly key:
      | "entityOverridesUpdateWikiStateUpdated"
      | "entityOverridesUpdateWikiStateNotLinked"
      | "entityOverridesUpdateWikiStateUnchanged";
  }

  const stateCases: readonly StateCase[] = [
    {
      name: 'the wire token "updated"',
      body: {
        documentId: DOC_ID,
        sourceHash: "1".repeat(64),
        chunks: 3,
        retiredEdges: [],
        wikiSourceUpdated: true,
        wikiSource: "updated",
      },
      literal: WIKI_UPDATED_LITERAL,
      key: "entityOverridesUpdateWikiStateUpdated",
    },
    {
      name: 'the wire token "not_linked"',
      body: {
        documentId: DOC_ID,
        sourceHash: "2".repeat(64),
        chunks: 2,
        retiredEdges: [],
        wikiSourceUpdated: false,
        wikiSource: "not_linked",
      },
      literal: WIKI_NOT_LINKED_LITERAL,
      key: "entityOverridesUpdateWikiStateNotLinked",
    },
    {
      name: 'the wire token "unchanged"',
      body: {
        documentId: DOC_ID,
        sourceHash: "3".repeat(64),
        chunks: 5,
        retiredEdges: [],
        wikiSourceUpdated: false,
        wikiSource: "unchanged",
      },
      literal: WIKI_UNCHANGED_LITERAL,
      key: "entityOverridesUpdateWikiStateUnchanged",
    },
  ];

  for (const stateCase of stateCases) {
    it(`renders the ${stateCase.name} sentence after the result and sends no compile request`, async () => {
      const { row, seen } = await runConfirmedUpdate(stateCase.body);

      const line = await within(row).findByTestId("entity-overrides-update-wiki-state");
      expect(line.textContent).toBe(stateCase.literal);
      expect(ingestText(stateCase.key)).toBe(stateCase.literal);

      // AFTER the 200: exactly ONE PUT, and no compile request of any shape (S15).
      expect(writeCalls(seen)).toEqual(ONE_PUT);
      expect(compileCalls(seen)).toEqual([]);
      expect(seen.filter((entry) => entry.method === "PUT")).toHaveLength(1);
    });
  }

  interface FallbackCase {
    readonly name: string;
    readonly body: unknown;
    readonly literal: string;
  }

  const fallbackCases: readonly FallbackCase[] = [
    {
      name: "the boolean fallback true (wikiSource absent)",
      body: {
        documentId: DOC_ID,
        sourceHash: "4".repeat(64),
        chunks: 3,
        retiredEdges: [],
        wikiSourceUpdated: true,
      },
      literal: WIKI_UPDATED_LITERAL,
    },
    {
      name: "the boolean fallback false (wikiSource absent)",
      body: {
        documentId: DOC_ID,
        sourceHash: "5".repeat(64),
        chunks: 1,
        retiredEdges: [],
        wikiSourceUpdated: false,
      },
      literal: WIKI_NOT_LINKED_LITERAL,
    },
  ];

  for (const fallbackCase of fallbackCases) {
    it(`renders ${fallbackCase.name} and sends no compile request`, async () => {
      const { row, seen } = await runConfirmedUpdate(fallbackCase.body);

      const line = await within(row).findByTestId("entity-overrides-update-wiki-state");
      expect(line.textContent).toBe(fallbackCase.literal);
      expect(writeCalls(seen)).toEqual(ONE_PUT);
      expect(compileCalls(seen)).toEqual([]);
    });
  }

  it("shows the neutral unknown sentence when neither appended field is readable", async () => {
    const { row, seen } = await runConfirmedUpdate({
      documentId: DOC_ID,
      sourceHash: "6".repeat(64),
      chunks: 4,
      retiredEdges: [],
    });

    const line = await within(row).findByTestId("entity-overrides-update-wiki-state");
    expect(line.textContent).toBe(WIKI_UNKNOWN_LITERAL);
    expect(ingestText("entityOverridesUpdateWikiStateUnknown")).toBe(WIKI_UNKNOWN_LITERAL);
    expect(writeCalls(seen)).toEqual(ONE_PUT);
    expect(compileCalls(seen)).toEqual([]);
  });

  it("never says «no alimenta una página» for unchanged, and never tells the reader to recompile", async () => {
    const { row } = await runConfirmedUpdate({
      documentId: DOC_ID,
      sourceHash: "7".repeat(64),
      chunks: 5,
      retiredEdges: [],
      wikiSourceUpdated: false,
      wikiSource: "unchanged",
    });

    const line = await within(row).findByTestId("entity-overrides-update-wiki-state");
    expect(line.textContent).toBe(WIKI_UNCHANGED_LITERAL);
    expect(line.textContent).not.toContain("no alimenta una página");
    expect(line.textContent).not.toContain("Recompilar");
    expect(ingestText("entityOverridesUpdateWikiStateNotLinked")).not.toBe(
      ingestText("entityOverridesUpdateWikiStateUnchanged"),
    );
  });

  it("keeps the retired-edges notice visible before and after the result", async () => {
    const { client, seen } = surface({
      documents: [doc()],
      onWrite: () =>
        json({
          documentId: DOC_ID,
          sourceHash: "8".repeat(64),
          chunks: 1,
          retiredEdges: [],
          wikiSourceUpdated: true,
          wikiSource: "updated",
        }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    const row = await screen.findByTestId("entity-overrides-document-row");

    const noticeBefore = within(row).getByTestId("entity-overrides-update-retired-edges-notice");
    expect(noticeBefore.textContent).toBe(RETIRED_EDGES_NOTICE_LITERAL);

    chooseFile(input(row, "entity-overrides-update-file"), await shapeUpdateFile());
    fireEvent.click(within(row).getByTestId("entity-overrides-update-submit"));
    fireEvent.click(await within(row).findByTestId("entity-overrides-update-confirm-button"));

    await within(row).findByTestId("entity-overrides-update-outcome");
    const noticeAfter = within(row).getByTestId("entity-overrides-update-retired-edges-notice");
    expect(noticeAfter.textContent).toBe(RETIRED_EDGES_NOTICE_LITERAL);
    // The per-state line sits AFTER the result, not in place of the retired-edges notice.
    expect(await within(row).findByTestId("entity-overrides-update-wiki-state")).toBeDefined();
    expect(writeCalls(seen)).toEqual(ONE_PUT);
    expect(compileCalls(seen)).toEqual([]);
  });

  it("names the real per-document Recompilar control in the updated copy", () => {
    // The control lives in IngestJobsPanel, per document, which mounts this component.
    expect(ingestText("recompileDocument")).toBe("Recompilar");
    expect(WIKI_UPDATED_LITERAL).toContain(`«${ingestText("recompileDocument")}»`);
  });
});

describe("entityOverridesUpdateWikiStateMessage: the exhaustive tri-state dispatch (S14)", () => {
  it("answers each state's copy, and the unknown copy for an absent state", () => {
    expect(entityOverridesUpdateWikiStateMessage("updated")).toBe(WIKI_UPDATED_LITERAL);
    expect(entityOverridesUpdateWikiStateMessage("not_linked")).toBe(WIKI_NOT_LINKED_LITERAL);
    expect(entityOverridesUpdateWikiStateMessage("unchanged")).toBe(WIKI_UNCHANGED_LITERAL);
    expect(entityOverridesUpdateWikiStateMessage(undefined)).toBe(WIKI_UNKNOWN_LITERAL);
    // The dispatch reads the copy keys, so a key edited alone can never drift from the dispatch.
    expect(entityOverridesUpdateWikiStateMessage("updated")).toBe(
      ingestText("entityOverridesUpdateWikiStateUpdated"),
    );
    expect(entityOverridesUpdateWikiStateMessage("not_linked")).toBe(
      ingestText("entityOverridesUpdateWikiStateNotLinked"),
    );
    expect(entityOverridesUpdateWikiStateMessage("unchanged")).toBe(
      ingestText("entityOverridesUpdateWikiStateUnchanged"),
    );
    expect(entityOverridesUpdateWikiStateMessage(undefined)).toBe(
      ingestText("entityOverridesUpdateWikiStateUnknown"),
    );
  });
});

// ---------------------------------------------------------------------------
// 8. The mount point: the ingest panel hands over the hook's own client and Stack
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

describe("EntityOverrides: mounted beside the panels of the ingest surface", () => {
  it("lists with the hook's own client and the link's Stack", async () => {
    const LINKED_STACK = "stack-from-link";
    const { client, seen } = transport((request) => {
      if (request.url.includes("/relationships")) return json({ relationships: [rel()] });
      if (request.url.includes("/documents")) return json([doc({ stack_id: LINKED_STACK })]);
      if (request.url.includes("/contradictions")) return json([]);
      return json({ detail: `unexpected ${request.method} ${request.url}` }, 500);
    });
    render(
      <IngestJobsPanel
        ingest={fakeIngest({
          client,
          stackId: LINKED_STACK,
          resolvedStackId: LINKED_STACK,
          stackIds: [LINKED_STACK],
        })}
        onClose={() => {}}
      />,
    );

    await waitFor(() =>
      expect(screen.getAllByTestId("entity-overrides-relationship-row")).toHaveLength(1),
    );
    expect(screen.getByTestId("entity-overrides")).toBeDefined();
    expect(screen.getByTestId("entity-overrides-honest-notice")).toBeDefined();
    // Both listings reached the HOOK's client, scoped by the LINK's Stack.
    expect(
      seen.filter((entry) => entry.method === "GET" && entry.url.includes("/relationships")).map(
        (entry) => entry.url,
      ),
    ).toEqual([`/api/stacks/${LINKED_STACK}/relationships`]);
    expect(
      seen
        .filter((entry) => entry.method === "GET" && entry.url.includes("/documents"))
        .map((entry) => entry.url),
    ).toEqual([`/api/stacks/${LINKED_STACK}/documents`]);
  });

  it("mounts nothing and asks for nothing when the link names no Stack", () => {
    const { client, seen } = transport(() => json({ relationships: [], documents: [] }));
    render(
      <IngestJobsPanel
        ingest={fakeIngest({ client, stackId: null, resolvedStackId: null, stackIds: [] })}
        onClose={() => {}}
      />,
    );

    expect(screen.queryByTestId("entity-overrides")).toBeNull();
    expect(seen).toHaveLength(0);
  });
});
