import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EntityOverrides } from "./entity-overrides.tsx";
import { IngestJobsPanel } from "./IngestJobsPanel.tsx";
import { ApiClient, type ListedDocument } from "../lib/api.ts";
import { KNOWN_RELATIONSHIP_TYPES, type StackRelationship } from "../lib/relationships.ts";
import { INGEST_TEXTS, ingestText } from "../lib/ingest-texts.ts";
import type { UseIngestResult } from "../lib/use-ingest.ts";

/**
 * WHAT THESE TESTS ARE ALLOWED TO CATCH
 *
 * The entity-override surface (S6/S7) is a set of WIRE EXACT statements, and every assertion here
 * fails if it stops being one:
 *
 *  - a listing that is not the contract's GET path, or that does not name `include_retired`
 *    explicitly (`false` at mount, then whatever the checkbox states);
 *  - a counter, filter option list or pagination that reads a fixed list instead of the rows the
 *    listing returned, or a filter that fires a request of its own;
 *  - a body carrying a key the contract never asked for, or missing one it requires;
 *  - a blank field that still leaves the browser: the local validation must send NOTHING;
 *  - a retire that fires without its confirmation step;
 *  - a 409/404 whose server sentence is replaced by a status code;
 *  - a label fallback that drops the entity ids, or a state that is guessed instead of derived;
 *  - a token this build does not know being swallowed instead of drawn verbatim;
 *  - an acting control on an already retired or superseded row;
 *  - a pending state that is not visible, so a second click can fire while the first is out;
 *  - the documents list buried below the relationships list, or «Actualizar fuente» behind an
 *    interaction;
 *  - the advanced content rendered while «Acciones avanzadas» is closed, or hidden only by CSS;
 *  - more than one form per list, or a form rendered INSIDE a row;
 *  - any supersede button, form, select or label surviving anywhere in the panel;
 *  - a micro-explanation that is missing, duplicated, or reworded.
 */

// ---------------------------------------------------------------------------
// The transport and the payloads
// ---------------------------------------------------------------------------

const STACK_ID = "stack-a";
const REL_ID = "rel-1";
const OTHER_REL_ID = "rel-2";
const DOC_ID = "doc-1";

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

/**
 * A transport that routes on the URL instead of a call index, so an assertion failure is about
 * the CONTRACT (a missing `include_retired=true`, a wrong segment) and not about stub ordering.
 */
function surface(options: {
  relationships?: readonly StackRelationship[];
  onRelationshipList?: (request: Seen) => Response | Promise<Response>;
  onWrite?: (request: Seen) => Response | Promise<Response>;
}) {
  return transport((request) => {
    if (request.method === "GET" && request.url.includes("/relationships")) {
      return options.onRelationshipList
        ? options.onRelationshipList(request)
        : json({ relationships: options.relationships ?? [] });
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

function relationshipRows(): HTMLElement[] {
  return screen.queryAllByTestId("entity-overrides-relationship-row");
}

/** The relationshipId of every row on screen, in DOM order: the monospace `<code>` holds only the id. */
function visibleRelationshipIds(): Array<string | null> {
  return relationshipRows().map((row) => row.querySelector("code")?.textContent ?? null);
}

async function waitForRelationshipRows(count: number): Promise<void> {
  await waitFor(() => expect(relationshipRows()).toHaveLength(count));
}

function input(container: HTMLElement, testId: string): HTMLInputElement {
  return within(container).getByTestId(testId) as HTMLInputElement;
}

/** Toggles the «Acciones avanzadas» disclosure: the only way the relationships list reaches the DOM. */
function toggleAdvanced(): void {
  fireEvent.click(screen.getByTestId("entity-overrides-advanced-toggle"));
}

/**
 * Opens the ONE shared retire form from a row's «Retirar la relación» button and returns it.
 *
 * The button only OPENS the form: the form itself lives outside the rows, so every field and
 * every state line is read inside the returned container and never inside a row.
 */
function openRetireForm(row: HTMLElement): HTMLElement {
  fireEvent.click(within(row).getByTestId("entity-overrides-retire-open"));
  return screen.getByTestId("entity-overrides-relationship-shared-form");
}

// ---------------------------------------------------------------------------
// 1. The listings on mount
// ---------------------------------------------------------------------------

describe("EntityOverrides: the listings on mount", () => {
  it("lists relationships on mount with the contract's GET path and include_retired=false (S12/S10)", async () => {
    const { client, seen } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    toggleAdvanced();
    await screen.findByTestId("entity-overrides-relationship-row");

    // S10: the panel asks for the relationships listing ONLY — no document listing of its own.
    expect(seen).toEqual([
      {
        method: "GET",
        url: `/api/stacks/${STACK_ID}/relationships?include_retired=false`,
        body: undefined,
        contentType: undefined,
      },
    ]);
  });

  it("draws a relationship row through the tolerant readers: from, to, type, polarity, modality, state and relationshipId", async () => {
    const { client } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();

    const row = await screen.findByTestId("entity-overrides-relationship-row");
    expect(relationshipFieldEntries(row)).toEqual([
      ["from", "from: Entidad A"],
      ["to", "to: Entidad B"],
      ["type", "type: depends_on"],
      ["polarity", "polarity: positive"],
      ["modality", "modality: asserted"],
      ["estado", "estado: active"],
      ["relationshipId", `relationshipId: ${REL_ID}`],
    ]);
  });

  it("falls back to the entity ids when a label is null", async () => {
    const { client } = surface({
      relationships: [rel({ fromLabel: null, toLabel: null })],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();

    const row = await screen.findByTestId("entity-overrides-relationship-row");
    expect(relationshipFieldEntries(row)).toEqual([
      ["from", "from: ent-1"],
      ["to", "to: ent-2"],
      ["type", "type: depends_on"],
      ["polarity", "polarity: positive"],
      ["modality", "modality: asserted"],
      ["estado", "estado: active"],
      ["relationshipId", `relationshipId: ${REL_ID}`],
    ]);
  });

  it("draws a type, polarity or modality token this build does not know, verbatim", async () => {
    const { client } = surface({
      relationships: [
        rel({ type: "teleports_to", polarity: "negative", modality: "hypothetical" }),
      ],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();

    const row = await screen.findByTestId("entity-overrides-relationship-row");
    expect(relationshipFieldEntries(row)).toEqual([
      ["from", "from: Entidad A"],
      ["to", "to: Entidad B"],
      ["type", "type: teleports_to"],
      ["polarity", "polarity: negative"],
      ["modality", "modality: hypothetical"],
      ["estado", "estado: active"],
      ["relationshipId", `relationshipId: ${REL_ID}`],
    ]);
  });

  it("draws the relationshipId as a monospace copyable element carrying only the id", async () => {
    const { client } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();

    const row = await screen.findByTestId("entity-overrides-relationship-row");
    const idElement = row.querySelector("code");
    expect(idElement).not.toBeNull();
    expect(idElement!.textContent).toBe(REL_ID);
    // The field still reads as `relationshipId: <id>` in the one compact line.
    expect(relationshipFieldEntries(row)).toContainEqual([
      "relationshipId",
      `relationshipId: ${REL_ID}`,
    ]);
  });

  it("says so when a listing is empty, and draws no row", async () => {
    const { client } = surface({ relationships: [] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    toggleAdvanced();
    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-relationships-empty").textContent).toBe(
        ingestText("entityOverridesRelationshipsEmpty"),
      ),
    );
    expect(relationshipRows()).toHaveLength(0);
    // S3: the S6 panel keeps no document list at all, so a document row cannot appear here.
    expect(screen.queryByTestId("entity-overrides-documents")).toBeNull();
    expect(screen.queryByTestId("entity-overrides-document-row")).toBeNull();
  });

  it("shows the server's 404 sentence verbatim when the relationship listing fails", async () => {
    const said = `Stack '${STACK_ID}' not found`;
    const { client } = surface({
      onRelationshipList: () => json({ detail: said }, 404),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();

    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-relationships-load-error").textContent).toBe(
        ingestText("entityOverridesRelationshipsLoadError")(said),
      ),
    );
    expect(relationshipRows()).toHaveLength(0);
  });

  it("shows the backend's 422 detail[0].msg verbatim when the relationship listing is refused", async () => {
    const said = "Input should be a valid boolean, unable to interpret input";
    let release: ((response: Response) => void) | undefined;
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { client } = surface({
      onRelationshipList: () => deferred,
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();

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
  });
});

// ---------------------------------------------------------------------------
// 2. The include_retired toggle drives the exact query
// ---------------------------------------------------------------------------

describe("EntityOverrides: the include_retired toggle (S12)", () => {
  it("asks include_retired=false at mount, starts unchecked, and sends true/false from the checkbox", async () => {
    const { client, seen } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    const relationshipGets = (): Seen[] =>
      seen.filter((entry) => entry.method === "GET" && entry.url.includes("/relationships"));

    // The listing fires at mount, while «Acciones avanzadas» is still closed, and it names the
    // explicit value: the upstream default is true, so the parameter has to travel.
    await waitFor(() =>
      expect(relationshipGets()).toEqual([
        {
          method: "GET",
          url: `/api/stacks/${STACK_ID}/relationships?include_retired=false`,
          body: undefined,
          contentType: undefined,
        },
      ]),
    );
    expect(screen.queryByTestId("entity-overrides-include-retired")).toBeNull();

    // Opening the disclosure shows the listing that was already loaded and asks for nothing new.
    const afterMount = seen.length;
    toggleAdvanced();
    await screen.findByTestId("entity-overrides-relationship-row");
    expect(seen).toHaveLength(afterMount);

    const relationshipUrls = (): string[] => relationshipGets().map((entry) => entry.url);
    const toggle = screen.getByTestId("entity-overrides-include-retired") as HTMLInputElement;
    expect(toggle.checked).toBe(false);

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(relationshipUrls()).toEqual([
        `/api/stacks/${STACK_ID}/relationships?include_retired=false`,
        `/api/stacks/${STACK_ID}/relationships?include_retired=true`,
      ]),
    );
    expect(toggle.checked).toBe(true);

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(relationshipUrls()).toEqual([
        `/api/stacks/${STACK_ID}/relationships?include_retired=false`,
        `/api/stacks/${STACK_ID}/relationships?include_retired=true`,
        `/api/stacks/${STACK_ID}/relationships?include_retired=false`,
      ]),
    );
    expect(toggle.checked).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2b. The counter, the filters and the pagination of the relationships list (S13/S14/S29)
// ---------------------------------------------------------------------------

describe("EntityOverrides: the relationships counter (S14)", () => {
  it("counts the active and retired rows of the loaded listing", async () => {
    const { client } = surface({
      relationships: [
        rel({ relationshipId: "rel-active" }),
        rel({ relationshipId: "rel-retired-1", retiredAt: "2026-12-20T10:00:00.000Z" }),
        rel({ relationshipId: "rel-retired-2", retiredAt: "2026-12-21T10:00:00.000Z" }),
        rel({ relationshipId: "rel-superseded", supersededBy: "rel-active" }),
      ],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await waitForRelationshipRows(4);

    const counter = screen.getByTestId("entity-overrides-relationships-counter");
    // The superseded row is neither active nor retired, so it inflates neither count.
    expect(counter.textContent).toBe("activas: 1 · retiradas: 2");
    expect(counter.textContent).toBe(
      ingestText("entityOverridesRelationshipsCounter")("1", "2"),
    );
  });

  it("counts zero of each when the listing is empty", async () => {
    const { client } = surface({ relationships: [] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await screen.findByTestId("entity-overrides-relationships-empty");

    expect(screen.getByTestId("entity-overrides-relationships-counter").textContent).toBe(
      "activas: 0 · retiradas: 0",
    );
  });
});

/** Four rows, one per searchable field plus one with both labels null. */
const SEARCH_ROWS: readonly StackRelationship[] = [
  rel({
    relationshipId: "rel-alpha",
    fromLabel: "Entidad Alfa",
    toLabel: "Destino Uno",
    type: "depends_on",
  }),
  rel({
    relationshipId: "rel-beta",
    fromLabel: "Origen Dos",
    toLabel: "Mercado Beta",
    type: "mentions",
  }),
  rel({
    relationshipId: "rel-gamma",
    fromLabel: "Nodo Tres",
    toLabel: "Salida Tres",
    type: "teleports_to",
  }),
  rel({
    relationshipId: "rel-null",
    fromLabel: null,
    toLabel: null,
    type: "routes_to",
  }),
];

describe("EntityOverrides: the relationship text search (S14)", () => {
  it("matches fromLabel, toLabel, type and relationshipId case-insensitively, and null labels match nothing", async () => {
    const { client, seen } = surface({ relationships: SEARCH_ROWS });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await waitForRelationshipRows(4);
    const before = seen.length;
    expect(before).toBe(1);

    const search = input(
      screen.getByTestId("entity-overrides-relationships"),
      "entity-overrides-relationships-search",
    );

    const cases: ReadonlyArray<readonly [string, readonly string[]]> = [
      ["ALFA", ["rel-alpha"]],
      ["mercado", ["rel-beta"]],
      ["Teleports", ["rel-gamma"]],
      ["REL-BETA", ["rel-beta"]],
      ["", ["rel-alpha", "rel-beta", "rel-gamma", "rel-null"]],
    ];
    for (const [query, expected] of cases) {
      fireEvent.change(search, { target: { value: query } });
      await waitFor(() => expect(visibleRelationshipIds()).toEqual(expected));
    }

    // A null label is not a match and is never replaced by the entity id: `ent-1` is nobody's
    // searchable field here.
    fireEvent.change(search, { target: { value: "ent-1" } });
    await waitFor(() => expect(visibleRelationshipIds()).toEqual([]));

    // Typing in the search box asks the server for nothing.
    expect(seen).toHaveLength(before);
  });

  it("shows the empty-filter message, not the empty-listing one, with ZERO new requests", async () => {
    const { client, seen } = surface({ relationships: SEARCH_ROWS });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await waitForRelationshipRows(4);
    const before = seen.length;

    fireEvent.change(
      input(screen.getByTestId("entity-overrides-relationships"), "entity-overrides-relationships-search"),
      { target: { value: "no-existe-esta-relacion" } },
    );

    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-relationships-no-matches").textContent).toBe(
        ingestText("entityOverridesRelationshipsNoMatches"),
      ),
    );
    expect(screen.queryByTestId("entity-overrides-relationships-empty")).toBeNull();
    expect(relationshipRows()).toHaveLength(0);
    expect(seen).toHaveLength(before);
  });
});

describe("EntityOverrides: the relationship type filter (S14)", () => {
  it("derives its options from the loaded rows and filters by exact type", async () => {
    const { client, seen } = surface({
      relationships: [
        rel({ relationshipId: "rel-1", type: "mentions" }),
        rel({ relationshipId: "rel-2", type: "depends_on" }),
        rel({ relationshipId: "rel-3", type: "mentions" }),
        rel({ relationshipId: "rel-4", type: "routes_to" }),
      ],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await waitForRelationshipRows(4);
    const before = seen.length;

    const select = screen.getByTestId(
      "entity-overrides-relationships-type-filter",
    ) as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "todos",
      "depends_on",
      "mentions",
      "routes_to",
    ]);
    expect([...select.options].map((option) => option.textContent)).toContain(
      ingestText("entityOverridesRelationshipsFilterAll"),
    );

    fireEvent.change(select, { target: { value: "mentions" } });
    await waitFor(() => expect(visibleRelationshipIds()).toEqual(["rel-1", "rel-3"]));

    fireEvent.change(select, { target: { value: "" } });
    await waitFor(() =>
      expect(visibleRelationshipIds()).toEqual(["rel-1", "rel-2", "rel-3", "rel-4"]),
    );
    // Choosing a filter is local: no request leaves the browser.
    expect(seen).toHaveLength(before);
  });

  it("offers no option for a KNOWN type the loaded rows do not carry", async () => {
    const { client } = surface({ relationships: [rel({ type: "routes_to" })] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await screen.findByTestId("entity-overrides-relationship-row");

    const select = screen.getByTestId(
      "entity-overrides-relationships-type-filter",
    ) as HTMLSelectElement;
    const labels = [...select.options].map((option) => option.textContent);
    expect(labels).toEqual(["todos", "routes_to"]);
    // KNOWN_RELATIONSHIP_TYPES is a styling hint, never the source of the filter's options.
    expect(KNOWN_RELATIONSHIP_TYPES).toContain("depends_on");
    expect(labels).not.toContain("depends_on");
  });
});

describe("EntityOverrides: the relationship state filter (S14)", () => {
  it("filters active/retired/superseded/todos on the derived state, with retired rows arriving only under include_retired=true", async () => {
    const rows: readonly StackRelationship[] = [
      rel({ relationshipId: "rel-active" }),
      rel({ relationshipId: "rel-retired", retiredAt: "2026-12-20T10:00:00.000Z" }),
      rel({ relationshipId: "rel-superseded", supersededBy: "rel-active" }),
    ];
    const { client, seen } = surface({
      onRelationshipList: (request) =>
        json({
          relationships: request.url.includes("include_retired=true")
            ? rows
            : rows.filter((row) => row.retiredAt === null),
        }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await waitForRelationshipRows(2);

    const stateFilter = screen.getByTestId(
      "entity-overrides-relationships-state-filter",
    ) as HTMLSelectElement;
    expect([...stateFilter.options].map((option) => option.textContent)).toEqual([
      "todos",
      "active",
      "retired",
      "superseded",
    ]);

    // include_retired=false: no retired row was loaded, so `retired` matches nothing.
    fireEvent.change(stateFilter, { target: { value: "retired" } });
    await waitFor(() =>
      expect(screen.getByTestId("entity-overrides-relationships-no-matches")).toBeDefined(),
    );
    expect(relationshipRows()).toHaveLength(0);

    // Include retired: the listing is re-read and the retired row arrives under the same filter.
    fireEvent.click(screen.getByTestId("entity-overrides-include-retired"));
    await waitFor(() => expect(visibleRelationshipIds()).toEqual(["rel-retired"]));
    expect(
      seen
        .filter((entry) => entry.method === "GET" && entry.url.includes("/relationships"))
        .map((entry) => entry.url),
    ).toEqual([
      `/api/stacks/${STACK_ID}/relationships?include_retired=false`,
      `/api/stacks/${STACK_ID}/relationships?include_retired=true`,
    ]);

    fireEvent.change(stateFilter, { target: { value: "active" } });
    await waitFor(() => expect(visibleRelationshipIds()).toEqual(["rel-active"]));

    fireEvent.change(stateFilter, { target: { value: "superseded" } });
    await waitFor(() => expect(visibleRelationshipIds()).toEqual(["rel-superseded"]));

    fireEvent.change(stateFilter, { target: { value: "" } });
    await waitFor(() =>
      expect(visibleRelationshipIds()).toEqual(["rel-active", "rel-retired", "rel-superseded"]),
    );
  });

  it("composes search AND type AND state filters", async () => {
    const { client } = surface({
      relationships: [
        rel({
          relationshipId: "rel-match",
          fromLabel: "Alfa Uno",
          toLabel: "Beta",
          type: "mentions",
        }),
        rel({
          relationshipId: "rel-other-type",
          fromLabel: "Alfa Dos",
          toLabel: "Beta",
          type: "depends_on",
        }),
        rel({
          relationshipId: "rel-retired",
          fromLabel: "Alfa Tres",
          toLabel: "Beta",
          type: "mentions",
          retiredAt: "2026-12-20T10:00:00.000Z",
        }),
        rel({
          relationshipId: "rel-other-text",
          fromLabel: "Gamma",
          toLabel: "Delta",
          type: "mentions",
        }),
      ],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await waitForRelationshipRows(4);

    fireEvent.change(
      input(screen.getByTestId("entity-overrides-relationships"), "entity-overrides-relationships-search"),
      { target: { value: "alfa" } },
    );
    await waitFor(() =>
      expect(visibleRelationshipIds()).toEqual(["rel-match", "rel-other-type", "rel-retired"]),
    );

    fireEvent.change(screen.getByTestId("entity-overrides-relationships-type-filter"), {
      target: { value: "mentions" },
    });
    await waitFor(() => expect(visibleRelationshipIds()).toEqual(["rel-match", "rel-retired"]));

    fireEvent.change(screen.getByTestId("entity-overrides-relationships-state-filter"), {
      target: { value: "active" },
    });
    await waitFor(() => expect(visibleRelationshipIds()).toEqual(["rel-match"]));
  });
});

describe("EntityOverrides: the relationships pagination (S13/S29)", () => {
  const PAGE_SIZE = 25;
  const THIRTY_ROWS: readonly StackRelationship[] = Array.from({ length: 30 }, (_, index) => {
    const n = String(index + 1).padStart(2, "0");
    return rel({
      relationshipId: `rel-${n}`,
      fromLabel: `Entidad ${n}`,
      toLabel: "Destino",
      type: "depends_on",
    });
  });

  it("renders 25 rows at a time, counts shown/total, appends the rest and then drops the button", async () => {
    const { client } = surface({ relationships: THIRTY_ROWS });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await waitForRelationshipRows(PAGE_SIZE);

    const shownCount = (): string | null =>
      screen.getByTestId("entity-overrides-relationships-shown-count").textContent;
    expect(shownCount()).toBe("25/30");
    expect(shownCount()).toBe(
      ingestText("entityOverridesRelationshipsShownCount")(String(PAGE_SIZE), "30"),
    );
    expect(visibleRelationshipIds()[0]).toBe("rel-01");
    expect(visibleRelationshipIds()[PAGE_SIZE - 1]).toBe("rel-25");
    expect(visibleRelationshipIds()).not.toContain("rel-26");

    const showMore = screen.getByTestId("entity-overrides-relationships-show-more");
    expect(showMore.tagName).toBe("BUTTON");
    expect(showMore.textContent).toBe("Mostrar más");
    expect(showMore.textContent).toBe(ingestText("entityOverridesRelationshipsShowMore"));

    fireEvent.click(showMore);
    await waitForRelationshipRows(30);
    expect(visibleRelationshipIds()[PAGE_SIZE]).toBe("rel-26");
    expect(visibleRelationshipIds()[29]).toBe("rel-30");
    expect(shownCount()).toBe("30/30");
    // Every filtered row is on screen: the button is gone, not disabled.
    expect(screen.queryByTestId("entity-overrides-relationships-show-more")).toBeNull();
  });

  it("resets the visible count to 25 on a search, a type filter, a state filter or an include_retired change", async () => {
    const { client, seen } = surface({ relationships: THIRTY_ROWS });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await waitForRelationshipRows(PAGE_SIZE);

    const shownCount = (): string | null =>
      screen.getByTestId("entity-overrides-relationships-shown-count").textContent;
    const expandAll = async (): Promise<void> => {
      fireEvent.click(screen.getByTestId("entity-overrides-relationships-show-more"));
      await waitForRelationshipRows(30);
      expect(screen.queryByTestId("entity-overrides-relationships-show-more")).toBeNull();
    };

    // A search that keeps all 30 rows still resets the page to the first 25.
    await expandAll();
    fireEvent.change(
      input(screen.getByTestId("entity-overrides-relationships"), "entity-overrides-relationships-search"),
      { target: { value: "Entidad" } },
    );
    await waitForRelationshipRows(PAGE_SIZE);
    expect(shownCount()).toBe("25/30");
    expect(screen.getByTestId("entity-overrides-relationships-show-more")).toBeDefined();

    // A type filter that keeps all 30 rows resets it too.
    await expandAll();
    fireEvent.change(screen.getByTestId("entity-overrides-relationships-type-filter"), {
      target: { value: "depends_on" },
    });
    await waitForRelationshipRows(PAGE_SIZE);
    expect(shownCount()).toBe("25/30");

    // And a state filter that keeps all 30 rows.
    await expandAll();
    fireEvent.change(screen.getByTestId("entity-overrides-relationships-state-filter"), {
      target: { value: "active" },
    });
    await waitForRelationshipRows(PAGE_SIZE);
    expect(shownCount()).toBe("25/30");

    // And the re-listing an include_retired change triggers.
    await expandAll();
    const before = seen.length;
    fireEvent.click(screen.getByTestId("entity-overrides-include-retired"));
    await waitFor(() =>
      expect(seen.length).toBeGreaterThan(before),
    );
    await waitForRelationshipRows(PAGE_SIZE);
    expect(shownCount()).toBe("25/30");
    expect(screen.getByTestId("entity-overrides-relationships-show-more")).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// 3. A row that is no longer active carries no control
// ---------------------------------------------------------------------------

describe("EntityOverrides: actions are hidden on an inactive or unidentifiable row", () => {
  it("hides every control on a retired or superseded row and keeps the one button on the active one", async () => {
    const { client } = surface({
      relationships: [
        rel(),
        rel({ relationshipId: "rel-retired", retiredAt: "2026-12-20T10:00:00.000Z" }),
        rel({ relationshipId: "rel-superseded", supersededBy: "rel-other" }),
      ],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();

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
    // The active row carries ONE button that only opens the shared form: no form lives in a row.
    expect(active.querySelectorAll("form")).toHaveLength(0);
    expect(active.querySelectorAll("button")).toHaveLength(1);
    expect(within(active).getByTestId("entity-overrides-retire-open")).toBeDefined();
  });

  it("hides every control on a row that published no relationshipId", async () => {
    const { client, seen } = surface({
      relationships: [{ fromEntityId: "ent-1", toEntityId: "ent-2", fromLabel: null, toLabel: null }],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();

    const row = await screen.findByTestId("entity-overrides-relationship-row");
    expect(row.querySelectorAll("form, button, input, select, textarea")).toHaveLength(0);
    const before = seen.length;
    expect(before).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 4. The retire action: one shared form, confirmation, exact request, states
// ---------------------------------------------------------------------------

describe("EntityOverrides: the retire action", () => {
  it("needs the confirmation step and then sends POST retire with exactly {reason, actor}", async () => {
    const said = `relationship '${REL_ID}' retired`;
    const { client, seen } = surface({
      relationships: [rel()],
      onWrite: () => json({ outcome: "retired", relationshipId: REL_ID, message: said }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    const row = await screen.findByTestId("entity-overrides-relationship-row");
    const before = seen.length;

    const form = openRetireForm(row);
    // Opening the shared form is a local act: nothing has left the browser.
    expect(seen).toHaveLength(before);

    fireEvent.change(input(form, "entity-overrides-retire-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(form, "entity-overrides-retire-actor"), { target: { value: "ana" } });
    fireEvent.click(within(form).getByTestId("entity-overrides-retire-submit"));

    // The first click only asks: nothing has left the browser yet.
    const prompt = await within(form).findByTestId("entity-overrides-retire-confirm-prompt");
    expect(prompt.textContent).toBe(ingestText("entityOverridesRetireConfirmPrompt"));
    expect(seen).toHaveLength(before);

    fireEvent.click(within(form).getByTestId("entity-overrides-retire-confirm-button"));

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

  it("opens ONE shared form outside the rows, prefilled with the chosen relationship, and sends with THAT relationshipId", async () => {
    const other = rel({
      relationshipId: OTHER_REL_ID,
      fromLabel: "Entidad C",
      toLabel: "Entidad D",
      type: "mentions",
    });
    const { client, seen } = surface({
      relationships: [rel(), other],
      onWrite: () => json({ outcome: "retired", relationshipId: OTHER_REL_ID, message: "retirada" }),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    const rows = await waitFor(() => {
      const found = relationshipRows();
      expect(found).toHaveLength(2);
      return found;
    });
    const first = rows[0] as HTMLElement;
    const second = rows[1] as HTMLElement;

    // No shared form exists before a row opens it, and no row carries a form at all.
    expect(screen.queryByTestId("entity-overrides-relationship-shared-form")).toBeNull();
    expect(screen.queryByTestId("entity-overrides-retire-form")).toBeNull();
    expect(relationshipRows().every((row) => row.querySelector("form") === null)).toBe(true);

    const form = openRetireForm(second);

    // ONE shared form per list, rendered outside every row.
    expect(screen.getAllByTestId("entity-overrides-relationship-shared-form")).toHaveLength(1);
    expect(screen.getAllByTestId("entity-overrides-retire-form")).toHaveLength(1);
    expect(relationshipRows().some((row) => row.contains(form))).toBe(false);
    expect(within(first).queryByTestId("entity-overrides-retire-form")).toBeNull();

    // Prefilled with the CHOSEN relationship: from -> to · type · estado.
    const target = within(form).getByTestId("entity-overrides-shared-form-target");
    expect(target.textContent).toBe("Entidad C -> Entidad D · mentions · active");
    expect(target.textContent).toBe(
      ingestText("entityOverridesSharedRelationshipTarget")(
        "Entidad C",
        "Entidad D",
        "mentions",
        "active",
      ),
    );

    fireEvent.change(input(form, "entity-overrides-retire-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(form, "entity-overrides-retire-actor"), { target: { value: "ana" } });
    fireEvent.click(within(form).getByTestId("entity-overrides-retire-submit"));
    fireEvent.click(await within(form).findByTestId("entity-overrides-retire-confirm-button"));

    await waitFor(() => expect(seen.filter((e) => e.method === "POST")).toHaveLength(1));
    expect(seen.filter((e) => e.method === "POST")).toEqual([
      {
        method: "POST",
        url: `/api/stacks/${STACK_ID}/relationships/${encodeURIComponent(OTHER_REL_ID)}/retire`,
        body: JSON.stringify({ reason: "la fuente manda", actor: "ana" }),
        contentType: "application/json",
      },
    ]);
  });

  it("closes the shared form with its own Cancelar control and sends nothing", async () => {
    const { client, seen } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    const row = await screen.findByTestId("entity-overrides-relationship-row");
    const form = openRetireForm(row);
    const before = seen.length;

    fireEvent.click(within(form).getByTestId("entity-overrides-retire-form-close"));

    await waitFor(() =>
      expect(screen.queryByTestId("entity-overrides-relationship-shared-form")).toBeNull(),
    );
    expect(seen).toHaveLength(before);
  });

  it("cancels without any request", async () => {
    const { client, seen } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    const row = await screen.findByTestId("entity-overrides-relationship-row");
    const before = seen.length;
    const form = openRetireForm(row);

    fireEvent.change(input(form, "entity-overrides-retire-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(form, "entity-overrides-retire-actor"), { target: { value: "ana" } });
    fireEvent.click(within(form).getByTestId("entity-overrides-retire-submit"));
    await within(form).findByTestId("entity-overrides-retire-confirm");
    fireEvent.click(within(form).getByTestId("entity-overrides-retire-cancel"));

    await waitFor(() =>
      expect(within(form).queryByTestId("entity-overrides-retire-confirm")).toBeNull(),
    );
    expect(seen).toHaveLength(before);
  });

  it("refuses a blank or whitespace-only reason or actor locally with ZERO requests", async () => {
    const { client, seen } = surface({
      relationships: [rel()],
      onWrite: () => json({ detail: "no debería llegar" }, 500),
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    const row = await screen.findByTestId("entity-overrides-relationship-row");
    const before = seen.length;
    expect(before).toBe(1);
    const form = openRetireForm(row);

    const cases: Array<{ reason: string; actor: string }> = [
      { reason: "", actor: "ana" },
      { reason: "   ", actor: "ana" },
      { reason: "la fuente manda", actor: "" },
      { reason: "la fuente manda", actor: "   " },
      { reason: "   ", actor: "   " },
    ];

    for (const values of cases) {
      fireEvent.change(input(form, "entity-overrides-retire-reason"), {
        target: { value: values.reason },
      });
      fireEvent.change(input(form, "entity-overrides-retire-actor"), {
        target: { value: values.actor },
      });
      fireEvent.click(within(form).getByTestId("entity-overrides-retire-submit"));

      await waitFor(() =>
        expect(within(form).getByTestId("entity-overrides-retire-validation").textContent).toBe(
          ingestText("entityOverridesRetireValidation"),
        ),
      );
      expect(seen).toHaveLength(before);
      expect(within(form).queryByTestId("entity-overrides-retire-confirm")).toBeNull();
      expect(within(form).queryByTestId("entity-overrides-retire-pending")).toBeNull();
    }
  });

  it("shows the pending state and disables the shared form while the request is out", async () => {
    let release: (response: Response) => void = () => {};
    const deferred = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { client } = surface({
      relationships: [rel()],
      onWrite: () => deferred,
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    const row = await screen.findByTestId("entity-overrides-relationship-row");
    const form = openRetireForm(row);

    fireEvent.change(input(form, "entity-overrides-retire-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(form, "entity-overrides-retire-actor"), { target: { value: "ana" } });
    fireEvent.click(within(form).getByTestId("entity-overrides-retire-submit"));
    fireEvent.click(await within(form).findByTestId("entity-overrides-retire-confirm-button"));

    const pending = await within(form).findByTestId("entity-overrides-retire-pending");
    expect(pending.textContent).toBe(ingestText("entityOverridesRetiring"));
    expect(
      (within(form).getByTestId("entity-overrides-retire-submit") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(input(form, "entity-overrides-retire-reason").disabled).toBe(true);
    expect(input(form, "entity-overrides-retire-actor").disabled).toBe(true);

    release(json({ outcome: "retired", relationshipId: REL_ID, message: "retirada" }));

    await waitFor(() =>
      expect(within(form).queryByTestId("entity-overrides-retire-pending")).toBeNull(),
    );
    expect(
      (within(form).getByTestId("entity-overrides-retire-submit") as HTMLButtonElement).disabled,
    ).toBe(false);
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
    toggleAdvanced();
    const row = await screen.findByTestId("entity-overrides-relationship-row");
    const form = openRetireForm(row);

    fireEvent.change(input(form, "entity-overrides-retire-reason"), {
      target: { value: "la fuente manda" },
    });
    fireEvent.change(input(form, "entity-overrides-retire-actor"), { target: { value: "ana" } });
    fireEvent.click(within(form).getByTestId("entity-overrides-retire-submit"));
    fireEvent.click(await within(form).findByTestId("entity-overrides-retire-confirm-button"));

    // The outcome is the server's own sentence, drawn verbatim.
    await waitFor(() =>
      expect(within(form).getByTestId("entity-overrides-retire-outcome").textContent).toBe(said),
    );
    // And the listing is re-read, so what is on screen is what the server now holds.
    await waitFor(() =>
      expect(
        seen.filter(
          (entry) =>
            entry.method === "GET" &&
            entry.url === `/api/stacks/${STACK_ID}/relationships?include_retired=false`,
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
      toggleAdvanced();
      const row = await screen.findByTestId("entity-overrides-relationship-row");
      const form = openRetireForm(row);

      fireEvent.change(input(form, "entity-overrides-retire-reason"), {
        target: { value: "la fuente manda" },
      });
      fireEvent.change(input(form, "entity-overrides-retire-actor"), { target: { value: "ana" } });
      fireEvent.click(within(form).getByTestId("entity-overrides-retire-submit"));
      fireEvent.click(await within(form).findByTestId("entity-overrides-retire-confirm-button"));

      await waitFor(() =>
        expect(within(form).getByTestId("entity-overrides-retire-error").textContent).toBe(
          ingestText("entityOverridesActionError")(said),
        ),
      );
      expect(within(form).getByTestId("entity-overrides-retire-error").textContent).toContain(said);
      expect(within(form).queryByTestId("entity-overrides-retire-outcome")).toBeNull();
      // A refusal changed nothing, so nothing is re-read.
      expect(seen.map((entry) => entry.method)).toEqual(["GET", "POST"]);
    });
  }
});

// ---------------------------------------------------------------------------
// 5. The default panel and the «Acciones avanzadas» disclosure
// ---------------------------------------------------------------------------

describe("EntityOverrides: the default panel and the «Acciones avanzadas» disclosure", () => {
  it("keeps «Acciones avanzadas» closed by default: the toggle says so and the advanced content is NOT in the DOM", async () => {
    const { client, seen } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    // The listing is read at mount, while the disclosure is still closed.
    await waitFor(() => expect(seen).toHaveLength(1));

    const toggle = screen.getByTestId("entity-overrides-advanced-toggle");
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.textContent).toBe("Acciones avanzadas");
    expect(ingestText("entityOverridesAdvancedToggle")).toBe("Acciones avanzadas");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe("entity-overrides-advanced-content");

    // Not hidden with CSS: simply not rendered while closed.
    expect(screen.queryByTestId("entity-overrides-advanced-content")).toBeNull();
    expect(screen.queryByTestId("entity-overrides-relationships")).toBeNull();
    expect(screen.queryByTestId("entity-overrides-relationship-row")).toBeNull();
    expect(screen.queryByTestId("entity-overrides-include-retired")).toBeNull();
    // S3: no document listing left in the panel, so no document row either.
    expect(screen.queryByTestId("entity-overrides-documents")).toBeNull();
    expect(screen.queryByTestId("entity-overrides-document-row")).toBeNull();
  });

  it("opens the disclosure to show the relationships list and emits NO new request", async () => {
    const { client, seen } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    await waitFor(() => expect(seen).toHaveLength(1));
    const before = seen.length;
    expect(before).toBe(1);
    // The relationship GET already fired at mount, while the disclosure was closed.
    expect(
      seen.filter((entry) => entry.url.includes("/relationships")).map((entry) => entry.url),
    ).toEqual([`/api/stacks/${STACK_ID}/relationships?include_retired=false`]);

    toggleAdvanced();

    const content = screen.getByTestId("entity-overrides-advanced-content");
    expect(content.id).toBe("entity-overrides-advanced-content");
    expect(
      screen.getByTestId("entity-overrides-advanced-toggle").getAttribute("aria-expanded"),
    ).toBe("true");
    // The relationships section is the first thing inside the advanced content.
    expect(content.firstElementChild).toBe(screen.getByTestId("entity-overrides-relationships"));
    expect(screen.getByTestId("entity-overrides-relationships-title").textContent).toBe(
      ingestText("entityOverridesRelationshipsTitle"),
    );
    // The listing was loaded at mount, while the disclosure was closed: opening asks again for nothing.
    await screen.findByTestId("entity-overrides-relationship-row");
    expect(seen).toHaveLength(before);
  });

  it("closes the disclosure again, taking the relationships out of the DOM without asking again", async () => {
    const { client, seen } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();
    await screen.findByTestId("entity-overrides-relationship-row");
    const before = seen.length;

    toggleAdvanced();

    expect(screen.queryByTestId("entity-overrides-advanced-content")).toBeNull();
    expect(screen.queryByTestId("entity-overrides-relationships")).toBeNull();
    expect(
      screen.getByTestId("entity-overrides-advanced-toggle").getAttribute("aria-expanded"),
    ).toBe("false");
    expect(seen).toHaveLength(before);
  });

  it("renders the retire micro-explanation once, as visible text beside its action", async () => {
    const { client } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);

    // The «Actualizar fuente» explanation moved with the action, out of this panel.
    expect(screen.queryByTestId("entity-overrides-update-source-hint")).toBeNull();

    // «Retirar la relación» explanation: rendered once, inside the relationships section.
    toggleAdvanced();
    await screen.findByTestId("entity-overrides-relationship-row");
    const retireHint = screen.getByTestId("entity-overrides-retire-hint");
    expect(retireHint.textContent).toBe("la saca de lo servido");
    expect(retireHint.textContent).toBe(ingestText("entityOverridesRetireHint"));
    expect(screen.getAllByTestId("entity-overrides-retire-hint")).toHaveLength(1);
    expect(screen.getByTestId("entity-overrides-relationships").contains(retireHint)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5b. The panel heading names only relationships (S11)
// ---------------------------------------------------------------------------

describe("EntityOverrides: the panel heading (S11)", () => {
  it("reads «Acciones sobre relaciones»: the panel no longer lists documents", async () => {
    const { client, seen } = surface({ relationships: [rel()] });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    await waitFor(() => expect(seen).toHaveLength(1));

    const region = screen.getByTestId("entity-overrides");
    const heading = within(region).getByRole("heading", { level: 3 });

    expect(heading.textContent).toBe("Acciones sobre relaciones");
    expect(region.getAttribute("aria-label")).toBe("Acciones sobre relaciones");
    expect(ingestText("entityOverridesTitle")).toBe("Acciones sobre relaciones");

    // The old heading claimed documents, which this panel no longer lists.
    expect(heading.textContent).not.toBe("Acciones sobre relaciones y documentos");
    expect(region.getAttribute("aria-label")).not.toBe("Acciones sobre relaciones y documentos");
    expect(document.body.innerHTML).not.toContain("Acciones sobre relaciones y documentos");
  });
});

// ---------------------------------------------------------------------------
// 6. No supersede UI anywhere
// ---------------------------------------------------------------------------

describe("EntityOverrides: no supersede UI anywhere", () => {
  /**
   * Every data-testid the removed supersede forms and their row buttons used to carry.
   *
   * The routes behind them still exist in the BFF, the backend and the MCP tool: this list pins
   * that the PANEL no longer offers them.
   */
  const SUPERSEDE_TESTIDS = [
    "entity-overrides-supersede-relationship-form",
    "entity-overrides-supersede-document-form",
    "entity-overrides-relationship-superseded-by",
    "entity-overrides-document-superseded-by",
    "entity-overrides-supersede-relationship-submit",
    "entity-overrides-supersede-document-submit",
    "entity-overrides-supersede-relationship-reason",
    "entity-overrides-supersede-relationship-actor",
    "entity-overrides-supersede-document-reason",
    "entity-overrides-supersede-document-actor",
    "entity-overrides-supersede-relationship-open",
    "entity-overrides-supersede-document-open",
    "entity-overrides-supersede-relationship-validation",
    "entity-overrides-supersede-document-validation",
  ];

  it("has no supersede button, form, select or label with the whole UI open", async () => {
    const { client } = surface({ relationships: [rel()] });
    const { container } = render(<EntityOverrides client={client} stackId={STACK_ID} />);

    toggleAdvanced();
    const relationshipRow = await screen.findByTestId("entity-overrides-relationship-row");
    const retireForm = openRetireForm(relationshipRow);

    for (const testId of SUPERSEDE_TESTIDS) {
      expect(screen.queryByTestId(testId)).toBeNull();
    }
    expect(container.querySelectorAll('[data-testid*="supersede"]')).toHaveLength(0);
    // No visible word of the removed act survives anywhere on the panel.
    expect(container.textContent).not.toContain("Superseder");
    expect(container.textContent).not.toContain("supersededBy");

    // The retire form offers exactly reason and actor: no supersededBy field, no select at all.
    expect(retireForm.querySelectorAll("input, select, textarea")).toHaveLength(2);
    expect(retireForm.querySelectorAll("select")).toHaveLength(0);

    // The copy keys of the removed act are gone from the text map too.
    for (const key of [
      "entityOverridesSupersedeRelationship",
      "entityOverridesSupersedeDocument",
      "entityOverridesSupersededByLabel",
      "entityOverridesChooseSupersededBy",
      "entityOverridesSupersedeValidation",
      "entityOverridesSuperseding",
      "entityOverridesHonestNotice",
    ]) {
      expect(key in INGEST_TEXTS.es).toBe(false);
    }
  });

  it("keeps the superseded state word and badge for a row the wire reports as superseded", async () => {
    const { client } = surface({
      relationships: [rel({ relationshipId: "rel-superseded", supersededBy: "rel-other" })],
    });
    render(<EntityOverrides client={client} stackId={STACK_ID} />);
    toggleAdvanced();

    const row = await screen.findByTestId("entity-overrides-relationship-row");
    expect(relationshipFieldEntries(row)).toContainEqual(["estado", "estado: superseded"]);
    // A superseded row is the outcome of an act that already happened: no action is offered.
    expect(row.querySelectorAll("form, button, input, select, textarea")).toHaveLength(0);
    expect(screen.queryByTestId("entity-overrides-retire-open")).toBeNull();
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

describe("EntityOverrides: mounted beside the panels of the ingest surface", () => {
  /** One row of the panel's own document listing, the surface «Actualizar fuente» now lives on. */
  const listedRow: ListedDocument = {
    id: DOC_ID,
    filename: "informe.md",
    bytes: 2048,
    contentType: "text/markdown",
    createdAt: "2026-01-01T00:00:00.000Z",
    contentHash: null,
    ingest: null,
  };

  it("lists with the hook's own client and the link's Stack, and asks for no document listing (S10)", async () => {
    const LINKED_STACK = "stack-from-link";
    const { client, seen } = transport((request) => {
      if (request.url.includes("/relationships")) return json({ relationships: [rel()] });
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
          documents: [listedRow],
        })}
        onClose={() => {}}
      />,
    );

    // The document row and its «Actualizar fuente» button are there with nothing opened, and they
    // come from the panel's OWN listing, not from the S6 panel.
    const documentRow = await screen.findByTestId("document-list-row");
    expect(within(documentRow).getByTestId("entity-overrides-update-source-open")).toBeDefined();
    expect(screen.getByTestId("entity-overrides")).toBeDefined();
    expect(screen.getByTestId("entity-overrides-update-source-hint")).toBeDefined();
    // The relationships list waits behind the closed disclosure.
    expect(screen.queryByTestId("entity-overrides-relationship-row")).toBeNull();
    toggleAdvanced();
    await waitFor(() =>
      expect(screen.getAllByTestId("entity-overrides-relationship-row")).toHaveLength(1),
    );
    // The relationship listing reached the HOOK's client, scoped by the LINK's Stack.
    expect(
      seen.filter((entry) => entry.method === "GET" && entry.url.includes("/relationships")).map(
        (entry) => entry.url,
      ),
    ).toEqual([`/api/stacks/${LINKED_STACK}/relationships?include_retired=false`]);
    // S10: the S6 panel no longer asks for the Stack's document listing at all.
    expect(seen.filter((entry) => entry.url.includes("/documents"))).toEqual([]);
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
