import { Markdown } from "./Markdown.tsx";
import { entityOverridesUpdateWikiStateMessage, ingestText } from "../lib/ingest-texts.ts";
import {
  readDocumentSourceUpdateResult,
  type DocumentSourceUpdateResult,
} from "../lib/relationships.ts";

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
 *
 * `replace_document` keeps the same preview branch (its preview mirrors the ingest
 * envelope on purpose), keeps the verbatim fallback for failures, and renders a
 * successful replacement through the same tolerant reader the source-update panel uses:
 * `sourceHash`, `chunks`, the `wikiSource` sentence and the retired edges.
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
  replace_document: "Replacing a document",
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

/** Contract keys that mark a JSON object as the replacement answer this block reads. */
const REPLACEMENT_KEYS = [
  "documentId",
  "sourceHash",
  "chunks",
  "retiredEdges",
  "wikiSource",
  "wikiSourceUpdated",
] as const;

/**
 * The successful replacement result, or `undefined` for any other text.
 *
 * Reading is delegated to `readDocumentSourceUpdateResult`, the same tolerant reader the
 * source-update panel uses: an unknown or unreadable token is dropped there, never
 * invented here. A JSON object carrying none of the contract's keys is not this shape and
 * keeps the verbatim fallback, and so does every failure.
 */
function parseReplacement(text: string): DocumentSourceUpdateResult | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  if (!REPLACEMENT_KEYS.some((key) => key in value)) return undefined;
  return readDocumentSourceUpdateResult(value);
}

/** The confirmed replacement's own fields, shown as the server sent them. */
function ReplacementResult({ result }: { result: DocumentSourceUpdateResult }) {
  return (
    <div className="tool-result__replacement" data-testid="replace-document-result">
      <dl className="tool-result__meta">
        <dt>{ingestText("entityOverridesUpdateSourceHashLabel")}</dt>
        <dd data-testid="replace-document-source-hash">{result.sourceHash}</dd>
        <dt>{ingestText("entityOverridesUpdateChunksLabel")}</dt>
        <dd data-testid="replace-document-chunks">{result.chunks}</dd>
      </dl>
      {/*
        The per-state sentence is dispatched by the texts module from the result's own
        state: this block branches on no state token and invents none when the answer
        reported none.
      */}
      <p className="tool-result__wiki-state" role="status" data-testid="replace-document-wiki-state">
        {entityOverridesUpdateWikiStateMessage(result.wikiSource)}
      </p>
      {result.retiredEdges.length === 0 ? (
        <p data-testid="replace-document-no-retired-edges">
          {ingestText("entityOverridesUpdateNoRetiredEdges")}
        </p>
      ) : (
        <div data-testid="replace-document-retired-edges">
          <p>{ingestText("entityOverridesUpdateRetiredEdgesLabel")}</p>
          <ul className="tool-result__retired-edges">
            {result.retiredEdges.map((edge, position) => (
              <li
                key={`${edge.from}-${edge.to}-${edge.type}-${position}`}
                data-testid="replace-document-retired-edge"
              >
                <dl className="tool-result__meta">
                  <dt>{ingestText("entityOverridesFromLabel")}</dt>
                  <dd>{edge.from}</dd>
                  <dt>{ingestText("entityOverridesToLabel")}</dt>
                  <dd>{edge.to}</dd>
                  <dt>{ingestText("entityOverridesTypeLabel")}</dt>
                  <dd>{edge.type}</dd>
                </dl>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function ToolResultNotice({ tool, text, isError }: ToolResultNoticeProps) {
  const preview = parsePreview(text);
  const replacement =
    preview === undefined && tool === "replace_document" && !isError
      ? parseReplacement(text)
      : undefined;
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
      ) : replacement ? (
        <ReplacementResult result={replacement} />
      ) : (
        <pre className="tool-result__text">{text}</pre>
      )}
    </section>
  );
}
