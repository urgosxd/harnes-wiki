import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { App } from "../App.tsx";
import { ApiClient } from "../lib/api.ts";
import { useChat } from "../lib/use-chat.ts";
import { ToolResultNotice } from "./ToolResultNotice.tsx";

/**
 * The preview of `ingest_markdown` is the whole point of the feature: a person reads the
 * markdown before approving it. The server has always reached the browser with the text
 * (`hooks.onToolResult` -> `turn-service.ts:132`), and nobody rendered it.
 *
 * Every assertion below reads the rendered DOM or the hook's public state, never an
 * internal of the component.
 */

const SHA = "e2a77252c23dd734fd78246f5fa14e94a082bc79274e8af6e11c066c0cb6e9aa";

/** The preview text the tool serialises with 2-space indent (S14). */
function previewText(overrides: { content?: string; bytes?: number } = {}): string {
  return JSON.stringify(
    {
      requires_confirmation: true,
      preview: {
        filename: "informe.md",
        bytes: overrides.bytes ?? 33,
        sha256: SHA,
        content: overrides.content ?? "# Informe\n\n- uno\n- dos",
      },
    },
    null,
    2,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a preview result shows its metadata and legible markdown", () => {
  it("renders the filename, the byte count and the sha256, and the content as markdown", () => {
    const { container } = render(
      <ToolResultNotice tool="ingest_markdown" text={previewText()} isError={false} />,
    );

    expect(screen.getByText("informe.md")).toBeDefined();
    expect(screen.getByText("33")).toBeDefined();
    expect(screen.getByText(SHA)).toBeDefined();

    // The markdown is rendered THROUGH the markdown pipeline, not dumped as source.
    expect(container.querySelector("h1")?.textContent).toBe("Informe");
    expect([...(container.querySelector("ul")?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual([
      "uno",
      "dos",
    ]);
    expect(container.textContent).not.toContain("# Informe");
    expect(container.textContent).not.toContain("- uno");
  });
});

describe("a result that is not a preview is shown as it came", () => {
  it("renders the plain text verbatim and turns none of it into markdown", () => {
    const raw = "job_1 queued for stack-a";
    const { container } = render(
      <ToolResultNotice tool="ingest_markdown" text={raw} isError={false} />,
    );

    expect(screen.getByText(raw)).toBeDefined();
    expect(container.querySelector("h1")).toBeNull();
  });

  it("renders JSON that is not the preview shape verbatim too", () => {
    const raw = '{"ok":true,"note":"# not markdown here"}';
    const { container } = render(
      <ToolResultNotice tool="ingest_markdown" text={raw} isError={false} />,
    );

    expect(screen.getByText(raw)).toBeDefined();
    expect(container.querySelector("h1")).toBeNull();
  });
});

describe("a failed tool result is marked as an error", () => {
  it("carries the error styling and says the call failed", () => {
    const { container } = render(
      <ToolResultNotice tool="ingest_markdown" text="markdown is empty" isError={true} />,
    );

    expect(container.querySelector(".tool-result--error")).not.toBeNull();
    expect(screen.getByRole("alert")).toBeDefined();
    expect(container.textContent).toMatch(/failed/i);
    // The reason the server sent still reaches the person.
    expect(screen.getByText("markdown is empty")).toBeDefined();
  });

  it("is not styled as an error when the call succeeded", () => {
    const { container } = render(
      <ToolResultNotice tool="ingest_markdown" text="done" isError={false} />,
    );

    expect(container.querySelector(".tool-result--error")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the block is labelled with a human tool name", () => {
  it("never shows the raw snake_case identifier", () => {
    const { container } = render(
      <ToolResultNotice tool="ingest_markdown" text="plain text" isError={false} />,
    );

    expect(screen.getByText(/ingesting markdown/i)).toBeDefined();
    expect(container.textContent).not.toContain("ingest_markdown");
  });

  it("humanises a tool name it has no label for", () => {
    const { container } = render(
      <ToolResultNotice tool="widget_frobnicate" text="plain text" isError={false} />,
    );

    expect(screen.getByText(/widget frobnicate/i)).toBeDefined();
    expect(container.textContent).not.toContain("widget_frobnicate");
  });
});

/** The existing source-update copy the block dispatches through `ingest-texts.ts` (S18). */
const WIKI_STATE_MESSAGES = {
  updated: "actualizado; recompilá la página para regenerar la prosa con el botón «Recompilar todo»",
  not_linked: "este documento no alimenta una página wiki; la prosa no se regenera desde acá",
  unchanged: "sin cambios: el contenido es idéntico al actual",
} as const;
const WIKI_STATE_UNKNOWN =
  "sin estado informado: la respuesta no dice si el documento alimenta una página wiki";
const NO_RETIRED_EDGES = "sin aristas retiradas";
const SOURCE_HASH = "b".repeat(64);

/** The confirm result the tool serialises with 2-space indent (S15/S18). */
function replacementText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      documentId: "up-42",
      sourceHash: SOURCE_HASH,
      chunks: 3,
      retiredEdges: [
        { from: "ent-a", to: "ent-b", type: "supports", polarity: "positive", modality: "asserted" },
        { from: "ent-c", to: "ent-d", type: "contradicts", polarity: null, modality: null },
      ],
      wikiSourceUpdated: true,
      wikiSource: "updated",
      assessment: { status: "succeeded", findingsCreated: 2 },
      ...overrides,
    },
    null,
    2,
  );
}

/** The `replace_document` preview mirrors the ingest preview envelope, with both ids (S14). */
function replacementPreviewText(): string {
  return JSON.stringify(
    {
      requires_confirmation: true,
      preview: {
        documentId: "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b",
        upstreamDocumentId: "up-42",
        filename: "informe.md",
        bytes: 33,
        sha256: SHA,
        content: "# Informe\n\n- uno\n- dos",
      },
    },
    null,
    2,
  );
}

describe("a replace_document result renders the replacement outcome (S18)", () => {
  it("shows the preview through the existing ingest preview branch, labelled as replacing a document", () => {
    const { container } = render(
      <ToolResultNotice tool="replace_document" text={replacementPreviewText()} isError={false} />,
    );

    expect(screen.getByText("Replacing a document")).toBeDefined();
    expect(container.textContent).not.toContain("replace_document");
    expect(screen.getByText("informe.md")).toBeDefined();
    expect(screen.getByText("33")).toBeDefined();
    expect(screen.getByText(SHA)).toBeDefined();
    expect(container.querySelector("h1")?.textContent).toBe("Informe");
    expect([...(container.querySelector("ul")?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual([
      "uno",
      "dos",
    ]);
    expect(screen.queryByTestId("replace-document-result")).toBeNull();
  });

  it("renders sourceHash, chunks, the wikiSource message and every retired edge", () => {
    const { container } = render(
      <ToolResultNotice tool="replace_document" text={replacementText()} isError={false} />,
    );

    expect(screen.getByText("Replacing a document")).toBeDefined();
    expect(container.textContent).not.toContain("replace_document");
    expect(screen.getByText("sourceHash")).toBeDefined();
    expect(screen.getByText(SOURCE_HASH)).toBeDefined();
    expect(screen.getByText("chunks")).toBeDefined();
    expect(screen.getByTestId("replace-document-chunks").textContent).toBe("3");
    expect(screen.getByTestId("replace-document-wiki-state").textContent).toBe(
      WIKI_STATE_MESSAGES.updated,
    );

    const edges = screen.getAllByTestId("replace-document-retired-edge");
    expect(edges).toHaveLength(2);
    expect(within(edges[0]!).getByText("ent-a")).toBeDefined();
    expect(within(edges[0]!).getByText("ent-b")).toBeDefined();
    expect(within(edges[0]!).getByText("supports")).toBeDefined();
    expect(within(edges[0]!).getByText("from")).toBeDefined();
    expect(within(edges[0]!).getByText("to")).toBeDefined();
    expect(within(edges[0]!).getByText("type")).toBeDefined();
    expect(within(edges[1]!).getByText("ent-c")).toBeDefined();
    expect(within(edges[1]!).getByText("ent-d")).toBeDefined();
    expect(within(edges[1]!).getByText("contradicts")).toBeDefined();
    expect(screen.queryByTestId("replace-document-no-retired-edges")).toBeNull();
    expect(container.querySelector("pre")).toBeNull();
  });

  it("says explicitly that there are no retired edges when the array is empty", () => {
    render(
      <ToolResultNotice
        tool="replace_document"
        text={replacementText({ retiredEdges: [] })}
        isError={false}
      />,
    );

    expect(screen.getByTestId("replace-document-no-retired-edges").textContent).toBe(NO_RETIRED_EDGES);
    expect(screen.queryAllByTestId("replace-document-retired-edge")).toHaveLength(0);
    expect(screen.queryByTestId("replace-document-retired-edges")).toBeNull();
    expect(screen.getByText(SOURCE_HASH)).toBeDefined();
    expect(screen.getByTestId("replace-document-chunks").textContent).toBe("3");
    expect(screen.getByTestId("replace-document-wiki-state").textContent).toBe(
      WIKI_STATE_MESSAGES.updated,
    );
  });

  it("dispatches each wikiSource state through the existing text helper and invents none", () => {
    for (const state of ["updated", "not_linked", "unchanged"] as const) {
      const view = render(
        <ToolResultNotice
          tool="replace_document"
          text={replacementText({ wikiSource: state, wikiSourceUpdated: state === "updated" })}
          isError={false}
        />,
      );
      expect(screen.getByTestId("replace-document-wiki-state").textContent).toBe(
        WIKI_STATE_MESSAGES[state],
      );
      view.unmount();
    }

    const unknown = render(
      <ToolResultNotice
        tool="replace_document"
        text={replacementText({ wikiSource: "pending", wikiSourceUpdated: undefined })}
        isError={false}
      />,
    );
    expect(screen.getByTestId("replace-document-wiki-state").textContent).toBe(WIKI_STATE_UNKNOWN);
    unknown.unmount();

    render(
      <ToolResultNotice
        tool="replace_document"
        text={replacementText({ wikiSource: undefined, wikiSourceUpdated: undefined })}
        isError={false}
      />,
    );
    expect(screen.getByTestId("replace-document-wiki-state").textContent).toBe(WIKI_STATE_UNKNOWN);
  });

  it("drops a retired edge it cannot read instead of inventing one", () => {
    render(
      <ToolResultNotice
        tool="replace_document"
        text={replacementText({
          retiredEdges: [
            { from: "ent-a", to: "ent-b" },
            { from: "ent-x", to: "ent-y", type: "related" },
          ],
        })}
        isError={false}
      />,
    );

    const edges = screen.getAllByTestId("replace-document-retired-edge");
    expect(edges).toHaveLength(1);
    expect(within(edges[0]!).getByText("ent-x")).toBeDefined();
    expect(within(edges[0]!).getByText("related")).toBeDefined();
    expect(screen.queryByText("ent-a")).toBeNull();
  });

  it("keeps a failed error payload verbatim, with the error styling and the alert role", () => {
    const errorText = JSON.stringify(
      {
        status: 409,
        code: "hash_conflict",
        detail: "another document already has this content",
        existingDocumentId: "doc-9",
      },
      null,
      2,
    );
    const { container } = render(
      <ToolResultNotice tool="replace_document" text={errorText} isError={true} />,
    );

    expect(container.querySelector(".tool-result--error")).not.toBeNull();
    expect(screen.getByRole("alert")).toBeDefined();
    expect(screen.getByText("Replacing a document failed")).toBeDefined();
    expect(container.querySelector("pre")?.textContent).toBe(errorText);
    expect(screen.queryByTestId("replace-document-result")).toBeNull();
  });

  it("keeps ingest_markdown's rendering of a replacement-shaped JSON payload verbatim", () => {
    const raw = replacementText();
    const { container } = render(
      <ToolResultNotice tool="ingest_markdown" text={raw} isError={false} />,
    );

    expect(screen.getByText("Ingesting markdown")).toBeDefined();
    expect(container.querySelector("pre")?.textContent).toBe(raw);
    expect(screen.queryByTestId("replace-document-result")).toBeNull();
    expect(screen.queryByTestId("replace-document-wiki-state")).toBeNull();
  });
});

/** A real client over a recording transport that answers one turn with `frames`. */
function chatClient(frames: string[]): ApiClient {
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const href = String(url);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && href.endsWith("/conversations")) {
      return new Response(
        JSON.stringify({ id: "c1", title: "ingest", createdAt: "", updatedAt: "" }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "POST" && href.endsWith("/conversations/c1/turns")) {
      return new Response(frames.map((data) => `data: ${data}\n\n`).join(""), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }
    if (href.endsWith("/conversations/c1")) {
      return new Response(
        JSON.stringify({ id: "c1", title: "ingest", createdAt: "", updatedAt: "", messages: [] }),
        { headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ conversations: [] }), {
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;

  return new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl });
}

const TOOL_RESULT_FRAME = JSON.stringify({
  type: "tool_result",
  tool: "ingest_markdown",
  text: previewText(),
  isError: false,
});
const RUN_FINISHED = JSON.stringify({ type: "run_finished", outcome: "ok" });

describe("the chat stream's tool_result reaches the person", () => {
  it("keeps the payload in the hook's exposed state, in arrival order", async () => {
    const client = chatClient([TOOL_RESULT_FRAME, RUN_FINISHED]);
    const view = renderHook(() => useChat({ client }));
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));

    await act(async () => {
      await view.result.current.send("ingest this");
    });

    expect(view.result.current.toolResults).toEqual([
      { tool: "ingest_markdown", text: previewText(), isError: false },
    ]);
  });

  it("still hands the payload to the existing onToolResult callback", async () => {
    const client = chatClient([TOOL_RESULT_FRAME, RUN_FINISHED]);
    const seen: Array<[string, string, boolean]> = [];
    const view = renderHook(() =>
      useChat({ client, onToolResult: (tool, text, isError) => seen.push([tool, text, isError]) }),
    );
    await waitFor(() => expect(view.result.current.loadingList).toBe(false));

    await act(async () => {
      await view.result.current.send("ingest this");
    });

    expect(seen).toEqual([["ingest_markdown", previewText(), false]]);
  });

  it("renders the arriving preview in the app's chat area", async () => {
    window.history.replaceState(null, "", "/?stackId=stack-a");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit = {}) => {
        const url = String(input);
        const method = (init.method ?? "GET").toUpperCase();
        if (url.endsWith("/me")) {
          return new Response(JSON.stringify({ id: "alice", displayName: "alice" }));
        }
        if (method === "POST" && url.endsWith("/conversations")) {
          return new Response(
            JSON.stringify({ id: "c1", title: "ingest", createdAt: "", updatedAt: "" }),
            { status: 201 },
          );
        }
        if (url.endsWith("/conversations/c1/turns")) {
          return new Response(
            [TOOL_RESULT_FRAME, RUN_FINISHED].map((data) => `data: ${data}\n\n`).join(""),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        if (url.endsWith("/conversations/c1")) {
          return new Response(
            JSON.stringify({ id: "c1", title: "ingest", createdAt: "", updatedAt: "", messages: [] }),
          );
        }
        return new Response(JSON.stringify({ conversations: [] }));
      }),
    );

    const { container } = render(<App />);
    await screen.findByText("New chat");
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "ingest this" } });
    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(screen.getByText("informe.md")).toBeDefined());
    expect(screen.getByText(SHA)).toBeDefined();
    // Legible markdown, not the serialized JSON: no raw preview payload on screen.
    expect(container.querySelector("h1")?.textContent).toBe("Informe");
  });
});
