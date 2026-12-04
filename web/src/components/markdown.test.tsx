import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import { render, waitFor } from "@testing-library/react";
import { MessageList } from "./MessageList.tsx";
import { initialChatState } from "../lib/chat-reducer.ts";
import { MARKDOWN_TEXTS } from "../lib/markdown-texts.ts";

// S2: "renderizar respuetsas en buen formato como en chatgpt no markdown puro".
// Every case below asserts through the rendered DOM, never through internals.

// The transcript needs the scroll container that holds it. jsdom has no layout,
// so these rendering checks pass a ref that is never attached.
const noEnd: RefObject<HTMLDivElement | null> = { current: null };

/** Render one stored assistant answer, the way the transcript shows it. */
function renderAnswer(text: string) {
  return render(
    <MessageList
      endRef={noEnd}
      state={{
        ...initialChatState,
        messages: [{ id: "m1", role: "assistant", text }],
      }}
    />,
  );
}

/** Render an answer that is still arriving, token by token. */
function renderStreaming(text: string) {
  return render(
    <MessageList
      endRef={noEnd}
      state={{ ...initialChatState, status: "streaming", streamingText: text }}
    />,
  );
}

describe("assistant answers render as formatted content", () => {
  it("renders headings instead of hash-marked source", () => {
    const { container } = renderAnswer("# Summary\n\n## Details");

    expect(container.querySelector("h1")?.textContent).toBe("Summary");
    expect(container.querySelector("h2")?.textContent).toBe("Details");
    expect(container.textContent).not.toContain("#");
  });

  it("renders an unordered list and an ordered list as lists", () => {
    const { container } = renderAnswer("- alpha\n- beta\n\n1. first\n2. second");

    const unordered = container.querySelector("ul");
    const ordered = container.querySelector("ol");
    expect(
      [...(unordered?.querySelectorAll("li") ?? [])].map((li) => li.textContent),
    ).toEqual(["alpha", "beta"]);
    expect(
      [...(ordered?.querySelectorAll("li") ?? [])].map((li) => li.textContent),
    ).toEqual(["first", "second"]);
    expect(container.textContent).not.toContain("- alpha");
  });

  it("renders bold and italic emphasis", () => {
    const { container } = renderAnswer("This is **important** and *subtle*.");

    expect(container.querySelector("strong")?.textContent).toBe("important");
    expect(container.querySelector("em")?.textContent).toBe("subtle");
    expect(container.textContent).not.toContain("**");
    expect(container.textContent).not.toContain("*subtle*");
  });

  it("renders inline code without its backticks", () => {
    const { container } = renderAnswer("Run `npm test` before the commit.");

    expect(container.querySelector("p code")?.textContent).toBe("npm test");
    expect(container.textContent).not.toContain("`");
  });

  it("renders a fenced code block with its content and newlines intact", () => {
    const { container } = renderAnswer("```ts\nconst a = 1;\nconst b = a + 1;\n```");

    const code = container.querySelector("pre code");
    expect(code?.textContent).toBe("const a = 1;\nconst b = a + 1;\n");
    expect(code?.className).toContain("language-ts");
    // The fence produced a code block and no leftover source paragraph.
    expect(container.textContent).not.toContain("```");
  });

  it("renders a GFM table with its header and rows", () => {
    const { container } = renderAnswer(
      "| Tool | State |\n| --- | --- |\n| read | done |\n| bash | done |",
    );

    expect(container.querySelector("table")).not.toBeNull();
    expect(
      [...container.querySelectorAll("thead th")].map((cell) => cell.textContent),
    ).toEqual(["Tool", "State"]);
    expect(
      [...container.querySelectorAll("tbody tr")].map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent),
      ),
    ).toEqual([
      ["read", "done"],
      ["bash", "done"],
    ]);
    expect(container.textContent).not.toContain("|");
  });

  it("renders a link with its text and href", () => {
    const { container } = renderAnswer("See [the docs](https://example.com/docs) for details.");

    const link = container.querySelector("a");
    expect(link?.textContent).toBe("the docs");
    expect(link?.getAttribute("href")).toBe("https://example.com/docs");
    // No untrusted-value target, no injected handler attribute.
    expect(link?.getAttribute("target")).toBeNull();
    expect(link?.getAttributeNames().some((name) => name.startsWith("on"))).toBe(false);
  });
});

describe("regression: the transcript still reads like it does today", () => {
  it("leaves an answer with no markdown constructs unchanged", () => {
    const plain = "The order ships on Monday. Tracking: 42-AX.";
    const { container } = renderAnswer(plain);

    expect(container.textContent).toBe(plain);
    // Ordinary punctuation became no markup at all.
    expect(container.querySelector("strong, em, code, pre, table, ul, ol, h1, h2, h3")).toBeNull();
  });

  it("keeps a user bubble as plain text, with no paragraph wrappers", () => {
    const written = "**not bold** <b>x</b>";
    const { container } = render(
      <MessageList
        endRef={noEnd}
        state={{
          ...initialChatState,
          messages: [{ id: "u1", role: "user", text: written }],
        }}
      />,
    );

    const body = container.querySelector(".message--user .message__text");
    expect(body?.textContent).toBe(written);
    // A bubble the reader typed is text: markdown must add no element inside it.
    expect(body?.children).toHaveLength(0);
    expect(container.querySelector("strong")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
  });
});

describe("security: model output is untrusted", () => {
  it("keeps raw HTML from an answer as inert text, never as elements or handlers", () => {
    const injected = '<img src=x onerror="alert(1)">';
    const scripted = "<script>alert(1)</script>";
    const { container } = renderAnswer(`${injected}\n\n${scripted}`);

    // Neither tag became an element.
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.innerHTML).not.toContain("<img");
    expect(container.innerHTML).not.toContain("<script");
    // No element anywhere carries an inline handler attribute.
    const attributeNames = [...container.querySelectorAll("*")].flatMap((element) =>
      [...element.attributes].map((attribute) => attribute.name),
    );
    expect(attributeNames.filter((name) => name.startsWith("on"))).toEqual([]);
    // The characters the model wrote survive as text, exactly as they did when
    // the transcript was plain text.
    expect(container.textContent).toContain(injected);
    expect(container.textContent).toContain(scripted);
  });

  it("refuses a javascript: link target", () => {
    const { container } = renderAnswer("[click me](javascript:alert(1))");

    const link = container.querySelector("a");
    expect(link?.textContent).toBe("click me");
    expect(link?.getAttribute("href") ?? "").not.toMatch(/^javascript:/i);
  });

  it("neutralises a data: link target", () => {
    const { container } = renderAnswer("[d](data:text/html,<script>alert(1)</script>)");
    expect(container.querySelector("a")?.getAttribute("href") ?? "").not.toMatch(/^data:/i);
  });

  it("keeps an iframe in an answer as inert text", () => {
    const { container } = renderAnswer('<iframe src="https://evil.test"></iframe>');
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.textContent).toContain("<iframe");
  });
});

// ---------------------------------------------------------------------------
// Fenced code blocks and Mermaid diagrams
// ---------------------------------------------------------------------------

/*
  The diagram renderer is mocked, and the MOCK ITSELF is the instrument.

  `factory` is the module factory: vitest calls it the first time something imports mermaid and
  never again in this process. Counting those calls is therefore the only way to observe whether
  the renderer was loaded at all, which is what S4 asks — a message without a diagram must not
  pay for it. `initialize` and `render` are the two members the component uses, so the tests can
  say what the renderer answers without a real parser and without a real browser layout.
*/
const mermaidMock = vi.hoisted(() => {
  const factory = vi.fn();
  const initialize = vi.fn();
  const render = vi.fn();
  return { factory, initialize, render };
});

vi.mock("mermaid", () => {
  mermaidMock.factory();
  return {
    default: { initialize: mermaidMock.initialize, render: mermaidMock.render },
  };
});

/** What a successful render answers: one inline SVG, the shape the component has to adopt. */
const DIAGRAM_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">' +
  '<text x="0" y="5">drawn diagram</text></svg>';

beforeEach(() => {
  mermaidMock.initialize.mockClear();
  mermaidMock.render.mockReset();
  mermaidMock.render.mockResolvedValue({ svg: DIAGRAM_SVG });
});

describe("mermaid: the renderer is loaded only when a diagram is asked for", () => {
  it("never loads the renderer for a message with no diagram", () => {
    // ORDER MATTERS: this case must run before any case that renders a diagram, because it
    // asserts the renderer module was never loaded in this process. That is the whole pin —
    // an eager module-scope `import` of mermaid loads it while this file is being imported,
    // so the assertion goes red without this case ever rendering a diagram of its own.
    const { container } = renderAnswer("## Plan\n\n```ts\nconst a = 1;\n```");

    expect(container.querySelector("pre code")?.textContent).toBe("const a = 1;\n");
    expect(container.querySelector("svg")).toBeNull();
    expect(mermaidMock.factory).not.toHaveBeenCalled();
  });

  it("draws a diagram instead of its source", async () => {
    const { container } = renderAnswer("```mermaid\ngraph TD\n  A --> B\n```");

    await waitFor(() => expect(container.querySelector(".diagram svg")).not.toBeNull());
    // The fence's own text reached the renderer, and the renderer was set up before it ran.
    expect(mermaidMock.render).toHaveBeenCalledWith(expect.any(String), "graph TD\n  A --> B\n");
    // Set up once for the process, not once per diagram: a count is not asserted because the
    // flag lives at module scope and is therefore shared by every diagram case in this file.
    expect(mermaidMock.initialize).toHaveBeenCalled();
    // The SVG is what a reader gets, so the source is not on screen at all.
    expect(container.querySelector("pre")).toBeNull();
    expect(container.textContent).not.toContain("graph TD");
    expect(container.querySelector(".diagram svg text")?.textContent).toBe("drawn diagram");
  });

  it("falls back to the source and one sentence when the diagram does not parse", async () => {
    mermaidMock.render.mockRejectedValue(new Error("Parse error on line 2"));

    const { container } = renderAnswer(
      "Before the diagram.\n\n```mermaid\nthis is not a diagram\n```\n\nAfter the diagram.",
    );

    // Nothing thrown: the rejection is a state the component renders, and an unhandled one
    // would fail this file before the assertions below ever ran.
    await waitFor(() => expect(container.querySelector(".diagram--failed")).not.toBeNull());
    // The source is back, labelled with the language it was written in.
    expect(container.querySelector(".diagram--failed pre code")?.textContent).toBe(
      "this is not a diagram\n",
    );
    expect(container.querySelector(".code-block__lang")?.textContent).toBe("mermaid");
    // Exactly one sentence, and it is ours, not the parser's message.
    expect(container.querySelector(".diagram__note")?.textContent).toBe(
      MARKDOWN_TEXTS.mermaidFailed,
    );
    expect(container.textContent).not.toContain("Parse error on line 2");
    // The rest of the message survives the failure, on both sides of it.
    const paragraphs = [...container.querySelectorAll("p")].map((p) => p.textContent);
    expect(paragraphs).toContain("Before the diagram.");
    expect(paragraphs).toContain("After the diagram.");
    // No empty diagram box left behind beside the fallback.
    expect(container.querySelector("[role='img']")).toBeNull();
  });
});

describe("fenced blocks: a language label, no highlighting", () => {
  it("renders a ts fence as a labelled block with its exact text", () => {
    const { container } = renderAnswer("```ts\nconst a = 1;\nconst b = a + 1;\n```");

    expect(container.querySelector(".code-block__lang")?.textContent).toBe("ts");
    const code = container.querySelector("pre.code-block code");
    expect(code?.className).toContain("language-ts");
    expect(code?.textContent).toBe("const a = 1;\nconst b = a + 1;\n");
    expect(container.textContent).not.toContain("```");
  });

  it("renders a fence whose language this build cannot name the same way", () => {
    const { container } = renderAnswer("```brainfuck\n+[->+<]\n```");

    expect(container.querySelector(".code-block__lang")?.textContent).toBe("brainfuck");
    expect(container.querySelector("pre.code-block code")?.className).toContain(
      "language-brainfuck",
    );
    expect(container.querySelector("pre.code-block code")?.textContent).toBe("+[->+<]\n");
    // No diagram, no renderer: only the `mermaid` info string means "draw this".
    expect(container.querySelector("svg")).toBeNull();
  });

  it("labels a fence that names no language as plain text", () => {
    const { container } = renderAnswer("```\nplain block\n```");

    expect(container.querySelector(".code-block__lang")?.textContent).toBe(
      MARKDOWN_TEXTS.plainFenceLabel,
    );
    expect(container.querySelector("pre.code-block code")?.textContent).toBe("plain block\n");
  });
});

describe("streaming: half-written markdown still renders", () => {
  it("renders an unterminated code fence without throwing or losing text", () => {
    const partial = "## Partial answer\n\n- first point\n- second\n\n```js\nconst x = 1;";
    const { container } = renderStreaming(partial);

    expect(container.querySelector("h2")?.textContent).toBe("Partial answer");
    expect(
      [...container.querySelectorAll("li")].map((li) => li.textContent),
    ).toEqual(["first point", "second"]);
    expect(container.querySelector("pre code")?.textContent).toContain("const x = 1;");
    // The blinking caret that marks a live answer is still there.
    expect(container.querySelector(".caret")).not.toBeNull();

    // The live body is flagged as streaming, and the caret is its last child.
    // jsdom has no layout, so nothing here can assert which rendered line the
    // caret lands on: these assertions pin the class and the sibling structure
    // that the stylesheet rule in styles.css targets, not a visual outcome.
    const body = container.querySelector(".message--assistant .message__text--streaming");
    expect(body).not.toBeNull();
    const children = body === null ? [] : [...body.children];
    const caret = children[children.length - 1];
    expect(caret?.classList.contains("caret")).toBe(true);
    expect(caret?.getAttribute("aria-hidden")).toBe("true");
    // The element before the caret is the last markdown block, the unterminated
    // fence this case streams; a `pre` keeps its old placement on purpose.
    expect(caret?.previousElementSibling?.tagName).toBe("PRE");
  });

  it("keeps the caret trailing the last paragraph of a streaming answer", () => {
    const { container } = renderStreaming("First point.\n\nSecond point.");

    const body = container.querySelector(".message--assistant .message__text--streaming");
    expect(body).not.toBeNull();
    const children = body === null ? [] : [...body.children];
    const caret = children[children.length - 1];
    expect(caret?.classList.contains("caret")).toBe(true);
    // The trailing paragraph is the block the stylesheet makes inline, so it has
    // to be the element immediately before the caret. The caret span is the
    // body's last child, which is why the rule cannot use `p:last-child`.
    const trailing = children[children.length - 2];
    expect(trailing?.tagName).toBe("P");
    expect(trailing?.textContent).toBe("Second point.");
    expect(caret?.previousElementSibling).toBe(trailing);
    // A `p` that is the body's last child does not exist: the caret is.
    expect(container.querySelector(".message__text--streaming > p:last-child")).toBeNull();
  });

  it("renders a half-written table without throwing or losing text", () => {
    const { container } = renderStreaming("| Tool | State |\n| --- | --- |\n| re");

    expect(container.textContent).toContain("Tool");
    expect(container.textContent).toContain("re");
    expect(container.querySelector(".caret")).not.toBeNull();
  });
});
