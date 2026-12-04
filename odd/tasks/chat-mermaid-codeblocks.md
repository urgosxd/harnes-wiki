# Feature: chat-mermaid-codeblocks

Fenced code blocks and Mermaid diagrams in an assistant answer's rendered markdown.
A fence keeps its language label; a `mermaid` fence draws a diagram, and pays for the
renderer only when a diagram is actually asked for.

Status: in progress
Branch: `main`
Created: 2026-08-22
Requester: the repo owner

## Specs

S1. A fenced code block renders as a styled block with its language label; a fence whose
language this build cannot name renders identically, with no highlighting requirement.

S2. A fenced block whose info string is `mermaid` renders a DIAGRAM (inline SVG), not source
code.

S3. A mermaid block that fails to parse renders its SOURCE in a code block plus one honest
sentence; it must not throw, must not render an empty box, and must not break the rest of the
message.

S4. mermaid is loaded through a dynamic `import()` — a message with no diagram must never load
it (initial bundle unchanged).

S5. No HTML-injection path is added (no `rehype-raw`, no `dangerouslySetInnerHTML`).

S6. The existing gfm behaviour of `Markdown.tsx` keeps working (tables, links, emphasis); one
existing behaviour is pinned so it cannot regress.

## Tasks

| ID | Task | Spec | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | A `code` renderer: labelled `<pre><code>` for every non-mermaid fence | S1, S5, S6 | inline | this commit |
| T2 | A mermaid block that dynamically imports the renderer once and draws inline SVG | S2, S4 | inline | this commit |
| T3 | The parse fallback: source as a code block plus one honest sentence, nothing thrown | S3 | inline | this commit |
| T4 | Copy in one module and the minimal stylesheet rules for both blocks | S1, S3 | inline | this commit |

## Log

L1 (requester's original request, verbatim):

> ahora eres orchestrator, crea soporte para mermaid y bloque de codigo al renderizado del chat

L2 (why the fallback and the lazy load are specs, not notes): a diagram whose source an LLM
wrote will fail to parse eventually, and a renderer that throws inside `Markdown` would take
the whole answer down with it — the reader would lose the paragraph that explained the
diagram. S3 is therefore a behaviour, not error handling detail. S4 exists because the
renderer is large and a chat surface that ships it in the initial bundle charges every reader
for a feature most answers never use; a test that spies on the module factory is the only
thing that keeps that honest.

L3 (the injection constraint, and what it costs): the diagram is drawn as SVG produced by the
renderer. This build keeps the no-HTML rule of LE3 in `markdown.test.tsx` intact without
`dangerouslySetInnerHTML`: the renderer's string is parsed by `DOMParser` — inert, it runs
nothing — then cleaned (`<script>` removed, every `on*` attribute stripped) and adopted as a DOM
node through `document.importNode`. Nothing about raw markdown HTML changes: `Markdown.tsx`
still has no `rehype-raw`.

L4 (evidence, 2026-08-22, on this commit's own index):

- RED before the implementation: 5 failed / 17 passed of the 22 cases. The lazy pin is green
  before the fix by construction (nothing imports the renderer yet), which is also why it is the
  pin a module-scope import turns red.
- MUTATION (a) `if (false && language === "mermaid")` in `Markdown.tsx`: the diagram case went
  red (`waitFor` never found `.diagram svg`). The line was restored to
  `  if (language === "mermaid") {`.
- MUTATION (b) `import mermaid from "mermaid"` at module scope of `MermaidDiagram.tsx`: the lazy
  pin went red (`expect(mermaidMock.factory).not.toHaveBeenCalled()`). The line was removed.
- GREEN: `tsc --noEmit` 0 errors; the whole suite 849 passed / 27 files; the markdown file 22/22.
- Gates run on the commit's own index (`mktemp -d` + `git checkout-index -a --prefix`, with
  `web/node_modules` symlinked): `tsc` → `vite build` → `vitest`, all green.
- T5 (S6) is the table case that already existed in `markdown.test.tsx` and still passes
  unchanged, beside the link and emphasis cases: no new duplicate was written for it.
