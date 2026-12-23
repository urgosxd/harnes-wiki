import { Markdown } from "./Markdown.tsx";

/**
 * One tool result the server chose to publish to the browser (`tool_result`).
 *
 * ## Why this exists (S3, S17)
 *
 * `ingest_markdown` refuses to write anything until a person has read the markdown it
 * would upload: the preview is the tool's answer, and it travels to the browser as an
 * observable tool result. It used to arrive and land nowhere, which made a mandatory
 * preview invisible. This block is where it is shown.
 *
 * ## What it is allowed to do
 *
 * Show what the server sent, and nothing else. There is no confirm button here, no
 * request leaves this component, and nothing is sent back to the model: approval happens
 * in the conversation, with the model calling the tool again. A block that could approve
 * would be a second approval path the tool's `previewSha256` check knows nothing about.
 */

export interface ToolResultNoticeProps {
  /** The tool identifier exactly as the server reported it. Never rendered raw. */
  tool: string;
  /** The tool's text output, verbatim. */
  text: string;
  /** True when the tool itself reported a failure. */
  isError: boolean;
}

/**
 * Human labels for the tools whose output is shown here, mirroring the server's own
 * `TOOL_LABELS` so a person reads the same words during and after the call.
 */
const TOOL_LABELS: Record<string, string> = {
  ingest_markdown: "Ingesting markdown",
  list_stacks: "Listing Stacks",
};

/** "widget_frobnicate" -> "Widget frobnicate". Identifier furniture is not product copy. */
function humanize(identifier: string): string {
  const words = identifier.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  if (!words) return "Tool";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function toolLabel(tool: string): string {
  return TOOL_LABELS[tool] ?? humanize(tool);
}

/** The preview the tool answered with, as much of it as this block reads. */
interface Preview {
  filename: string | null;
  bytes: number | null;
  sha256: string | null;
  content: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The preview JSON, or `undefined` for any other text.
 *
 * A result that does not carry `requires_confirmation: true` and a preview object is not
 * this shape, and guessing at it would render some other tool's payload as if it were
 * unapproved content about to be written.
 */
function parsePreview(text: string): Preview | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value.requires_confirmation !== true) return undefined;
  const preview = value.preview;
  if (!isRecord(preview) || typeof preview.content !== "string") return undefined;
  return {
    filename: typeof preview.filename === "string" ? preview.filename : null,
    bytes: typeof preview.bytes === "number" ? preview.bytes : null,
    sha256: typeof preview.sha256 === "string" ? preview.sha256 : null,
    content: preview.content,
  };
}

export function ToolResultNotice({ tool, text, isError }: ToolResultNoticeProps) {
  const preview = parsePreview(text);
  const label = toolLabel(tool);
  const className = isError ? "tool-result tool-result--error" : "tool-result";

  return (
    <section
      className={className}
      // The error styling and the alert role are one decision: a failure a screen reader
      // is never told about is a failure nobody was told about.
      {...(isError ? { role: "alert" as const, style: { borderColor: "var(--error)" } } : {})}
    >
      <h2 className="tool-result__label">{isError ? `${label} failed` : label}</h2>

      {preview ? (
        <>
          <dl className="tool-result__meta">
            {preview.filename !== null && (
              <>
                <dt>Filename</dt>
                <dd>{preview.filename}</dd>
              </>
            )}
            {preview.bytes !== null && (
              <>
                <dt>Bytes</dt>
                <dd>{preview.bytes}</dd>
              </>
            )}
            {preview.sha256 !== null && (
              <>
                <dt>SHA-256</dt>
                <dd>{preview.sha256}</dd>
              </>
            )}
          </dl>
          {/*
            The markdown goes through the same renderer the assistant's own answers use,
            so a heading is a heading and a list is a list: a person approving a document
            has to read it, and one long preformatted string is not something anyone reads.
          */}
          <div className="tool-result__markdown">
            <Markdown text={preview.content} />
          </div>
        </>
      ) : (
        <pre className="tool-result__text">{text}</pre>
      )}
    </section>
  );
}
