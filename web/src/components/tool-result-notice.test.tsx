import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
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
