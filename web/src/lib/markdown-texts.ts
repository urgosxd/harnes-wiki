/**
 * @file src/lib/markdown-texts.ts
 * @description Every sentence the rendered markdown surface shows, in ONE module.
 *
 * ## Why a module of its own
 *
 * A rendered answer is mostly the model's words, so almost nothing on this surface is ours: the
 * one place we speak is a diagram the renderer could not draw, and the labels around a block.
 * Those are copy, and copy that lives in a component is copy that gets duplicated the second a
 * second component needs it — which is exactly what happened to the ingest surface before
 * `ingest-texts.ts` existed.
 *
 * ## What this module is NOT
 *
 *  - It imports NOTHING. Copy is data; a copy module that depends on the reader it formats for
 *    is a cycle waiting to happen.
 *  - It carries no markup, no class names and no test ids. A sentence is text.
 *  - It decides no state. Whether a diagram failed is `MermaidDiagram`'s fact; this module only
 *    says what that fact reads as.
 *
 * ## The language of the copy
 *
 * English, because the chat surface it is drawn on is English end to end (`ChatWindow`'s
 * composer says "Send a message…"). The product's other surfaces ship Spanish; a mixed screen
 * is the one outcome neither convention wants.
 */
export const MARKDOWN_TEXTS = {
  /**
   * The label a fence carries when the model named none.
   *
   * Not a language and not a guess: `text` is the honest name of "this block is source we were
   * not told how to read". A fence that DOES name a language carries that name verbatim,
   * including one this build has never heard of, so an unknown language and a known one render
   * identically and nothing here has to keep a list of the known ones.
   */
  plainFenceLabel: "text",
  /**
   * THE ONE SENTENCE A FAILED DIAGRAM GETS, and what it is allowed to claim.
   *
   * It says what happened (the diagram could not be drawn) and what the reader is looking at
   * instead (the source). It does NOT say why: the renderer's own error is a parser message
   * naming a line of Mermaid the model wrote, and repeating it would present the model's
   * mistake as our diagnosis. One sentence, because a failed diagram is not a topic.
   */
  mermaidFailed: "This diagram could not be drawn, so its source is shown instead.",
  /** The accessible name of a drawn diagram: the region is an image, and it needs a name. */
  mermaidLabel: "Mermaid diagram",
  /**
   * The instant between asking for the diagram and having one.
   *
   * Announced (`role="status"`) rather than silent, because the wait is a network-shaped one:
   * the renderer arrives on its own import, and a box that stays blank for a second reads as a
   * broken answer.
   */
  mermaidPending: "Drawing the diagram…",
} as const;

/** The keys this module carries, for a caller that has to enumerate the copy (tests included). */
export type MarkdownTextKey = keyof typeof MARKDOWN_TEXTS;
