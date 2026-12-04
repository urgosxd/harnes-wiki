import { isValidElement, memo, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { MermaidDiagram } from "./MermaidDiagram.tsx";
import { MARKDOWN_TEXTS } from "../lib/markdown-texts.ts";

// Module scope so a re-render never hands react-markdown a new plugin array.
const REMARK_PLUGINS = [remarkGfm];

/** The info string a fence carries, as CommonMark and the renderer pass it down. */
const LANGUAGE_CLASS = /language-(\S+)/;

/** The info string, or `undefined` for a fence that named none. */
function fenceLanguage(className: string): string | undefined {
  const named = LANGUAGE_CLASS.exec(className);
  return named?.[1];
}

/** The text of a node tree, which for a fenced block is the source the model wrote. */
function textOf(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return "";
}

/** What react-markdown gives the `code` element of a fence, as far as this file reads it. */
interface FenceCodeProps {
  // `| undefined` is explicit because `exactOptionalPropertyTypes` distinguishes an absent
  // property from one present holding `undefined`, and react-markdown's own props spell the
  // className that way: a `code` element with no info string still carries the key.
  className?: string | undefined;
  children?: ReactNode | undefined;
}

export interface MarkdownProps {
  text: string;
}

/**
 * A fenced block, as a block.
 *
 * It is rendered from `pre` and not from `code`, and that is a decision rather than a style:
 * react-markdown hands a `code` node its className and children and nothing else, so an inline
 * `` `x` `` and a fence that named no language are indistinguishable there. The `pre` around it
 * is the only honest signal that this is a block — `pre` holds exactly one `code` child in
 * CommonMark, and its props carry the info string the fence wrote.
 *
 * Two behaviours, one place: a `mermaid` info string is a diagram (`MermaidDiagram`, which owns
 * the lazy import), and everything else is a styled block with its language label. An unknown
 * language is labelled with its own token and rendered exactly like a known one — this build
 * highlights nothing, so a language list here would only be a list to keep up to date.
 */
function FenceBlock({ children }: { children?: ReactNode }) {
  const code = isValidElement<FenceCodeProps>(children) ? children.props : undefined;
  const className = code?.className ?? "";
  const language = fenceLanguage(className);
  const source = textOf(code?.children);

  if (language === "mermaid") {
    return <MermaidDiagram source={source} />;
  }

  return (
    <pre className="code-block" data-language={language ?? MARKDOWN_TEXTS.plainFenceLabel}>
      <span className="code-block__lang">{language ?? MARKDOWN_TEXTS.plainFenceLabel}</span>
      <code className={code?.className}>{code?.children}</code>
    </pre>
  );
}

/**
 * Inline code, and the reason it has to be named at all: the `components` map is what tells a
 * reader where a fence is decided. A fence never reaches this renderer (its `pre` draws the
 * block from the fence's own children), so this is inline code, unchanged: a `code` element
 * with the same text, styled by the stylesheet that already styles it.
 */
function InlineCode({ className, children }: FenceCodeProps) {
  return <code className={className}>{children}</code>;
}

const COMPONENTS: Components = {
  pre: FenceBlock,
  code: InlineCode,
};

/**
 * Model prose as formatted content: headings, lists, emphasis, inline code, fenced blocks,
 * tables and links, the way a chat UI is expected to read.
 *
 * Untrusted input: this composes React elements from the markdown tree and nothing else. There
 * is no `rehype-raw`, no `allowDangerousHtml` and no `dangerouslySetInnerHTML`, so raw HTML in a
 * model answer is shown as inert text instead of being interpreted as markup. The one element
 * that is not composed here — a Mermaid diagram's SVG — never passes through this tree as
 * markup: `MermaidDiagram` parses the renderer's answer with `DOMParser`, cleans it, and adopts
 * the resulting nodes.
 *
 * Memoised because the answer is re-rendered on every streamed token: with the same text this
 * returns the previous tree and never re-parses the markdown.
 */
export const Markdown = memo(function Markdown({ text }: MarkdownProps) {
  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={COMPONENTS}>
      {text}
    </ReactMarkdown>
  );
});
