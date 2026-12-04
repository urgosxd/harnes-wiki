import { useEffect, useRef, useState } from "react";
import { MARKDOWN_TEXTS } from "../lib/markdown-texts.ts";

/**
 * The slice of the diagram renderer this build uses, and nothing more.
 *
 * Narrow on purpose: the component is written against these two members, so the tests can
 * stand a fake in for the module without pretending to be a parser, and an upgrade that
 * changes the rest of the renderer's surface cannot quietly reach into it.
 */
export interface MermaidRenderer {
  initialize(config: { startOnLoad: boolean; securityLevel: "strict" }): void;
  render(id: string, text: string): Promise<{ svg: string }>;
}

/**
 * Set up ONCE for the process, not once per diagram.
 *
 * The flag is at module scope because the renderer is a singleton too: `initialize` writes
 * global configuration into the module it was called on, so calling it again per diagram would
 * rewrite the same configuration and, worse, would have to be awaited by every diagram on
 * screen. A diagram that mounts later finds it already done.
 */
let initialised = false;

/** A per-render id: the renderer writes it into the SVG it returns and uses it as a DOM key. */
let rendered = 0;

/**
 * The lazy load, and the reason this file exists at all.
 *
 * `import()` here — not a top-level `import` — is what keeps the renderer out of the initial
 * bundle: the module is fetched the first time an answer actually contains a `mermaid` fence,
 * and a conversation that never shows a diagram never pays for it. This is pinned by a test
 * that counts how many times the module factory ran.
 */
async function loadRenderer(): Promise<MermaidRenderer> {
  const loaded = (await import("mermaid")) as unknown as { default: MermaidRenderer };
  const renderer = loaded.default;
  if (!initialised) {
    // `strict` is the renderer's own sanitiser: labels are cleaned before they are drawn, and
    // nothing in a diagram may execute. `startOnLoad: false` because this build renders on
    // demand, never by scanning the document.
    renderer.initialize({ startOnLoad: false, securityLevel: "strict" });
    initialised = true;
  }
  return renderer;
}

/**
 * Turn the renderer's SVG markup into an INERT `svg` element.
 *
 * The renderer answers with a string, and a rendered answer must not become an injection path:
 * React's own element tree cannot be built from a string, and `dangerouslySetInnerHTML` would
 * hand the model's diagram the document's trust. So the string is parsed by `DOMParser`, which
 * is inert — a parsed document runs no script and loads no resource — and the tree is then
 * CLEANED before it is adopted: `<script>` elements are dropped and every `on*` handler
 * attribute is removed. What reaches the transcript is an `svg` element in this document's
 * tree, inserted as a node, with no HTML string and no raw markdown HTML anywhere in it.
 *
 * `null` means the renderer answered with something that is not an SVG, which the caller draws
 * as the fallback rather than as an empty box.
 */
function svgFrom(source: string): Element | null {
  const parsed = new DOMParser().parseFromString(source, "text/html");
  const svg = parsed.body.querySelector("svg");
  if (svg === null) return null;
  for (const script of [...svg.querySelectorAll("script")]) script.remove();
  for (const element of [svg, ...svg.querySelectorAll("*")]) {
    for (const attribute of [...element.attributes]) {
      if (attribute.name.startsWith("on")) element.removeAttribute(attribute.name);
    }
  }
  return svg;
}

/** The three things a diagram can be: still loading, drawn, or honestly not drawn. */
type DiagramState =
  | { status: "pending" }
  | { status: "ready"; svg: string }
  | { status: "failed" };

export interface MermaidDiagramProps {
  /** The fenced block's own text, verbatim: the renderer's input and the fallback's content. */
  source: string;
}

/**
 * A Mermaid fence, drawn.
 *
 * The composition matters as much as the drawing: the renderer is a large module that arrives
 * on its own import, and a diagram is model output that will sometimes not be a diagram at all.
 * So this component renders three states and never throws — a failed diagram is a fallback, not
 * an exception, because an exception here would take the whole answer off the screen and the
 * paragraphs around the fence are usually the point.
 */
export function MermaidDiagram({ source }: MermaidDiagramProps) {
  const [state, setState] = useState<DiagramState>({ status: "pending" });
  const holder = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let live = true;
    setState({ status: "pending" });
    void (async () => {
      try {
        const renderer = await loadRenderer();
        rendered += 1;
        const answer = await renderer.render(`chat-diagram-${rendered}`, source);
        if (live) setState({ status: "ready", svg: answer.svg });
      } catch {
        // ANY failure is the same fact to a reader: this one could not be drawn. The renderer's
        // own message names a line of the model's source, so it is not shown as our diagnosis.
        if (live) setState({ status: "failed" });
      }
    })();
    return () => {
      // A token can rewrite the fence while the renderer is working; the answer to the previous
      // source must not land in the tree the reader is looking at.
      live = false;
    };
  }, [source]);

  useEffect(() => {
    if (state.status !== "ready") return;
    const node = holder.current;
    if (node === null) return;
    const svg = svgFrom(state.svg);
    if (svg === null) {
      setState({ status: "failed" });
      return;
    }
    node.replaceChildren(document.importNode(svg, true));
  }, [state]);

  if (state.status === "failed") {
    return (
      <div className="diagram diagram--failed">
        {/* The source, in the same block a plain fence renders, so a failed diagram reads as
            "here is what it tried to draw" instead of as a broken element. */}
        <pre className="code-block" data-language="mermaid">
          <span className="code-block__lang">mermaid</span>
          <code className="language-mermaid">{source}</code>
        </pre>
        <p className="diagram__note">{MARKDOWN_TEXTS.mermaidFailed}</p>
      </div>
    );
  }

  return (
    <div className="diagram" role="img" aria-label={MARKDOWN_TEXTS.mermaidLabel} ref={holder}>
      {state.status === "pending" ? (
        <span className="diagram__pending" role="status">
          {MARKDOWN_TEXTS.mermaidPending}
        </span>
      ) : null}
    </div>
  );
}
