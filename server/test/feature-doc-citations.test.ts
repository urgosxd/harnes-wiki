import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A feature document's `path:line` citations must point at a line that EXISTS.
 *
 * `odd/tasks/ingest-lint-ui.md` carried 31 of them, and a measurement found the ground had
 * moved under most: some named files that are not in this repository, some pointed past the
 * end of the file, and several landed on a blank line, a bare `}`, or a comment. A reader
 * treats a line number as a shortcut to evidence; a number that lands nowhere costs more
 * than no number, because it is trusted and then quietly wrong.
 *
 * ## What this checks, and — plainly — what it cannot
 *
 * It resolves the path against this checkout, then asks three questions of the cited line:
 * is it inside the file, is it blank, is it a bare closing brace. On top of that it refuses to
 * pass when the document itself is not there. That is the whole contract, and it covers three
 * classes:
 *
 *   - BORN-FALSE: a path that is not here, a line past the end, a line that was never anything.
 *   - STALE WHEN BLANK OR BRACE: drift that happens to leave a blank line or a lone `}` behind.
 *   - MISSING DOCUMENT: `odd/` is visible and the feature document is not in it — deleted or
 *     moved. This one is not cosmetic: an exit code that is green when its subject disappears
 *     reads exactly like a pass, so the guard that skipped for lack of the document was green
 *     on the day the document was gone. Only a root with NO `odd/` at all skips, because that
 *     is a root that cannot see this repository (a mount that did not arrive), not a
 *     repository missing its document; and the skip names what it wanted.
 *
 * ## The three citations this guard could not see, and why that mattered
 *
 * A measurement over the document that DOCUMENTS citation decay found the guard's own blind
 * spots, and the shape of them is the point: it was green because it had parsed nothing, which
 * is the vacuous gate in its citation form.
 *
 *   - CONSECUTIVE-LINE ANCHORS: the document names a path once in prose and then lists bare
 *     `3133`, `3371-3373`: 18 anchors and zero of them parsed, because a citation was only ever
 *     a `path:NNN` in one token. A bare anchor now inherits the path its paragraph or list item
 *     declared — and ONLY that block, declared BEFORE it, because scanning the whole document
 *     would turn every year and every count in the prose into a citation.
 *   - RANGE ENDS: the last line of a range was checked for existence past EOF and nothing else,
 *     so `path:3132-3145` passed with a blank line at 3145. The end gets the same three
 *     questions as the start now: a reader lands where the range stops.
 *   - NAME-ONLY ANCHORS: a path with no line (`ingest-lint-view.test.tsx`) was never parsed at
 *     all, so the document could cite a file that no longer exists and stay green. A name-only
 *     anchor is now checked for EXISTENCE and nothing more, and its failure says so: with no
 *     line there is nothing else to check.
 *
 * It does NOT judge whether the line holds the construct the sentence describes. That is a
 * semantic question, and a test that guessed at it would fail on honest paraphrases and
 * pass on confident nonsense — the exact failure this file exists to prevent. So the
 * lower bound is stated rather than implied: what still cannot be seen from here is a
 * citation ON A REAL, NON-BLANK LINE THAT HAS NOTHING TO DO WITH ITS SENTENCE — a number
 * that resolves, passes every check above, and points at the wrong construct. The guard
 * cannot see it, and the only thing that found the last one was a human reading the line.
 *
 * ## Why the cross-repo citations are declared, not inferred
 *
 * Nine citations name files from the producer's tree (`llm-wiki-compiler`). Those files are
 * not in this repository by design — this side consumes the wire, not the source — so no
 * tool here can verify them, and a guard that failed on them would teach the next person to
 * delete the citations instead of the false ones. They are named one by one below. The
 * exemption is deliberately narrow: a path in the list is skipped ONLY when it resolves to
 * nothing here, so the day one of these files lands in the tree, its citations are checked
 * like any other.
 */
// `CI_REPO_ROOT` lets the CI container point at a read-only mount of the checkout, so a
// guard about repository files RUNS in CI instead of skipping for lack of them.
const REPO_ROOT =
  process.env.CI_REPO_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** Written the way the document writes its own citations, so a failure names the same path. */
const DOC_RELATIVE = "odd/tasks/ingest-lint-ui.md";
const MISSING_CHECKOUT = `needs the repository checkout (no \`odd/\` directory under ${REPO_ROOT})`;
// The skip is about the CHECKOUT, not the document: a visible `odd/` with no document is a
// failure below, because that is a deletion or a rename and both stop the guard silently.
const skip = existsSync(join(REPO_ROOT, "odd")) ? false : MISSING_CHECKOUT;

/**
 * Files a citation may name that are NOT in this repository: they live in the producer's
 * tree, and this repository consumes its wire, not its source. Not verifiable from here —
 * by this test or by any other — so they are skipped, never silently "corrected".
 */
const NOT_VERIFIABLE_HERE = [
  "blocking-eligibility.ts",
  "packages/wiki/src/dimensions/blocking-eligibility.ts",
  "classify-document.ts",
];

/**
 * One declared excuse: a path that resolves to nothing here, WHY it does, and WHAT WOULD END IT.
 *
 * `lifts` is the field this project's other exemptions learned to require the hard way. An excuse
 * that names only its reason is a freeze with no expiry: the reason stops being true, nobody is
 * told, and the exemption outlives it — a citation that resolves again is then excused for citing
 * a file that is right there. So the lifting condition is part of the SHAPE, and the gate below
 * fails when it is missing or blank: a future entry cannot be added without saying what would make
 * the path reappear.
 */
interface AbsentByDesignEntry {
  /** The path exactly as the document writes it. */
  path: string;
  /** Why it resolves to nothing here, with the history or branch a reader can check. */
  why: string;
  /** What would make it reappear — the condition that ends this excuse. */
  lifts: string;
}

/**
 * Paths a citation may name that are NOT in this checkout for a reason the DOCUMENT states, and
 * that a git history can be asked about. Declared one by one, for the same reason the list above
 * is: a guard that inferred the exemption from the prose would excuse any path the prose called
 * historical, and a guard that refused them outright would delete true sentences to go green.
 *
 * Where each one came from is written down, so the next person can check the claim:
 *
 *   - `dimension-run-header.tsx` and its test existed and were RENAMED (`369af9a`, `8d91fc9`:
 *     `var(--…)-run-header` became `lint-runs`). The sentences that name them say `renombrado
 *     desde`, in the past tense, and that past is the fact being cited — so the path's ABSENCE is
 *     the correct state and `git log --diff-filter=D` is its evidence, not this checkout.
 *   - `odd/tasks/per-dimension-compile-lint.md` is the spec of a DIFFERENT feature, in a branch
 *     (`feat/per-dimension-compile-lint`) that has not landed here: it never existed in this
 *     repository's history, so `git log --all` on it is empty. The document records an assignment
 *     that is pending, not evidence it can point at.
 *
 * Like the list above, an entry excuses a citation ONLY while the path resolves to nothing here.
 * The day one lands, its citations are checked like any other — which is also what `lifts` says in
 * words, so the structural check and the behavioural one agree about when the excuse is over.
 */
const ABSENT_BY_DESIGN: readonly AbsentByDesignEntry[] = [
  {
    path: "dimension-run-header.tsx",
    why: "renamed in 369af9a and 8d91fc9 (`var(--…)-run-header` became `lint-runs`); the sentence cites it in the past tense",
    lifts: "the rename is reverted: a file named dimension-run-header.tsx exists in this checkout again",
  },
  {
    path: "web/src/components/dimension-run-header.tsx",
    why: "the same rename, cited by its full path instead of its suffix",
    lifts: "the rename is reverted: the file exists under web/src/components again",
  },
  {
    path: "dimension-run-header.test.tsx",
    why: "the test of the renamed component, moved with it in 369af9a and 8d91fc9",
    lifts: "the rename is reverted: a file named dimension-run-header.test.tsx exists in this checkout again",
  },
  {
    path: "odd/tasks/per-dimension-compile-lint.md",
    why: "the spec of a different feature on branch feat/per-dimension-compile-lint, which never landed here (`git log --all` on it is empty)",
    lifts: "feat/per-dimension-compile-lint merges: the file exists in this checkout again",
  },
];

/** A blank string is a missing field wearing a value: `"  "` is not a lifting condition. */
function blank(value: string | undefined): boolean {
  return value === undefined || value.trim() === "";
}

/**
 * Why these declared excuses cannot stand, or `[]` when each one carries its own expiry.
 *
 * Typed on a PARTIAL entry on purpose: the shape says `lifts` is required, but `node
 * --experimental-strip-types` strips types without checking them, so a shape is a promise and this
 * is the thing that keeps it. It runs in the gate itself, not in a lint nobody executes.
 */
function absentByDesignProblems(entries: readonly Partial<AbsentByDesignEntry>[]): string[] {
  const problems: string[] = [];
  entries.forEach((entry, index) => {
    const label = `ABSENT_BY_DESIGN[${index}] (\`${entry.path ?? "no path"}\`)`;
    if (blank(entry.path)) problems.push(`${label}: no \`path\``);
    if (blank(entry.why)) {
      problems.push(`${label}: no \`why\` — a declared excuse states the reason it was granted`);
    }
    if (blank(entry.lifts)) {
      problems.push(
        `${label}: no \`lifts\` — an excuse with no lifting condition is a freeze with no expiry, and it will outlive the reason it was granted`,
      );
    }
  });
  return problems;
}

/** The declared excuse for `path`, or `undefined` when it is not excused. */
function excuseFor(path: string): AbsentByDesignEntry | undefined {
  return ABSENT_BY_DESIGN.find((entry) => entry.path === path);
}

/** Directories that hold no source this document could cite. */
const SKIP_DIRECTORIES = new Set(["node_modules", ".git", "dist", "coverage"]);

/** Every file in the checkout, repository-relative, POSIX separators. */
function repositoryFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        walk(join(directory, entry.name));
      } else {
        found.push(relative(root, join(directory, entry.name)).split("\\").join("/"));
      }
    }
  };
  walk(root);
  return found;
}

interface Citation {
  /** The path exactly as the document writes it. */
  path: string;
  /** First cited line, 1-based; `undefined` for a name-only anchor (no line to check). */
  start?: number;
  /** Last cited line; equal to `start` for a single-line citation. */
  end?: number;
  /** 1-based line of the document the citation appears on, for the failure message. */
  documentLine: number;
}

// Longest first: `ts` before `tsx` truncates every `.tsx` citation to a path that does not
// exist, so those citations matched nothing and were silently invisible — 0 parsed, 0 checked.
const SOURCE_PATH =
  "[A-Za-z0-9_][A-Za-z0-9_./-]*\\.(?:tsx|ts|jsx|js|mjs|cjs|sh|json|css|md|ya?ml)";
const EXPLICIT_CITATION = new RegExp(`(${SOURCE_PATH}):(\\d+)(?:-(\\d+))?`, "g");
const NAME_ONLY = new RegExp(SOURCE_PATH, "g");

/** A line that opens a list item, at any indentation. */
const LIST_ITEM_OPENER = /^\s*(?:\d+[.)]|[-*+])\s+/;

/**
 * The paragraph or list item each line belongs to, as a block number (`-1` for a blank line).
 *
 * Blocks are how a bare anchor is bound to a path WITHOUT scanning the whole document — the
 * conservative half of the fix above. Consecutive non-blank lines are one block (wrapped
 * prose), a blank line ends one UNLESS the next non-blank line is indented deeper than the line
 * that opened the block (a list item continuing past its own blank line, which is how the
 * document writes its inventory under the path it declared), and a new list item at the
 * opener's indentation or shallower always starts one.
 */
function blockIndexOf(lines: readonly string[]): number[] {
  const blocks: number[] = [];
  let block = -1;
  let openerIndent = 0;
  let afterBlank = true;
  lines.forEach((line, index) => {
    if (line.trim() === "") {
      blocks[index] = -1;
      afterBlank = true;
      return;
    }
    const indent = line.length - line.trimStart().length;
    const opensItem = LIST_ITEM_OPENER.test(line) && indent <= openerIndent;
    if (block === -1 || (afterBlank && indent <= openerIndent) || opensItem) {
      block += 1;
      openerIndent = indent;
    }
    blocks[index] = block;
    afterBlank = false;
  });
  return blocks;
}

/**
 * The bare line anchor a line STARTS with, if it starts with a plausible one: `3133`, `3371-3373`.
 *
 * Line-leading is the discriminator, and it is deliberately the strict one. `las 18 lo consulta`
 * and `el 87 % de las filas` are the same digits in prose; the document writes an anchor at the
 * start of its own line, after an optional list marker, followed by what the assertion reads.
 * Two shapes are refused on top of that: a YEAR RANGE (`2026-12` is a month, not lines 2026–12)
 * and a percentage (`12 %` counts, it does not cite).
 */
const BARE_ANCHOR = /^(\s*)(?:[-*+]\s+)?(\d{1,6})(?:-(\d{1,6}))?(?=\s+\S)/;

/**
 * How a line that ENDS a statement ends, or how a line that declares a path ends (`Archivo `x.ts:`).
 *
 * A line that opens with a number is an anchor only when it starts a statement of its own. Wrapped
 * prose does not: `la suite de web pasa de` / `498 a 502 tests` is a count that happens to begin a
 * line, and it reads exactly like an anchor to a regex that only looks at the number.
 */
const STATEMENT_END = /[.:;)\]→]$/;

function bareAnchorIn(line: string): { start: number; end: number } | undefined {
  const match = BARE_ANCHOR.exec(line);
  if (match === null) return undefined;
  const start = Number(match[2]);
  const end = Number(match[3] ?? match[2]);
  const rest = line.slice(match[0].length).trimStart();
  if (rest.startsWith("%")) return undefined; // a percentage, not a line
  if (match[3] !== undefined && /^(?:19|20)\d\d$/.test(match[2] ?? "") && end <= 12) {
    return undefined; // a year range in prose: 2026-12 is December, not line 12
  }
  return { start, end };
}

/**
 * The citations in a document.
 *
 * Three shapes count now, and the two new ones are here because the old contract — `path:NNN` in
 * one token — parsed NONE of the 18 anchors the document actually writes:
 *
 *   1. EXPLICIT: `ingest.ts:350`, `IngestJobView.tsx:1600-1625`.
 *   2. BARE, INHERITED: a line-leading `3133` / `3371-3373` that follows a path declared earlier
 *      in the SAME paragraph or list item, either as `path:NNN` or as a bare `path`.
 *   3. NAME-ONLY: a `path` with no line — checked for existence, nothing more.
 *
 * A bare `:line` with no declared path is still not a citation: it carries no path, so it is
 * unverifiable here by construction and is left to the prose that owns it.
 */
function citationsIn(text: string): Citation[] {
  const lines = text.split("\n");
  const blocks = blockIndexOf(lines);
  /** The path each block last declared, in document order. */
  const declared = new Map<number, string>();
  /** The last non-blank line each block has produced, for the wrap test above. */
  const previousInBlock = new Map<number, string>();
  const citations: Citation[] = [];
  lines.forEach((line, index) => {
    const block = blocks[index] ?? -1;
    const documentLine = index + 1;

    for (const match of line.matchAll(EXPLICIT_CITATION)) {
      const [, path, start, end] = match;
      if (block !== -1) declared.set(block, path ?? "");
      citations.push({
        path: path ?? "",
        start: Number(start),
        end: Number(end ?? start),
        documentLine,
      });
    }

    for (const match of line.matchAll(NAME_ONLY)) {
      const path = match[0];
      const rest = line.slice((match.index ?? 0) + path.length);
      if (/^:\d/.test(rest)) continue; // already an explicit citation above
      if (block !== -1) declared.set(block, path);
      citations.push({ path, documentLine });
    }

    const anchor = bareAnchorIn(line);
    const inherited = block === -1 ? undefined : declared.get(block);
    const previous = block === -1 ? undefined : previousInBlock.get(block);
    // A block's FIRST line cannot be a wrapped continuation, so it needs no wrap test.
    const wrapped = previous !== undefined && !STATEMENT_END.test(previous) && bareAnchorIn(previous) === undefined;
    if (anchor !== undefined && inherited !== undefined && !wrapped) {
      citations.push({ path: inherited, start: anchor.start, end: anchor.end, documentLine });
    }
    if (block !== -1 && line.trim() !== "") previousInBlock.set(block, line);
  });
  return citations;
}

/**
 * The repository file a citation names, or `undefined`.
 *
 * Documents cite by SUFFIX as often as by full path — `IngestJobView.tsx:475` rather than
 * `web/src/components/IngestJobView.tsx` — because the prose around it already said where
 * the tree is. An exact-or-suffix match keeps those honest without demanding a rewrite of
 * every sentence. Two matches is an AMBIGUOUS citation and reported as a problem: guessing
 * which `App.tsx` was meant is how a wrong line gets blessed.
 */
function resolvePath(cited: string, files: readonly string[]): string[] {
  return files.filter((file) => file === cited || file.endsWith("/" + cited));
}

/** The line a citation landed on, 1-based, or `undefined` when it is past the end. */
function citedLine(fileText: string, start: number): string | undefined {
  const lines = fileText.split("\n");
  return start >= 1 && start <= lines.length ? (lines[start - 1] ?? "") : undefined;
}

/**
 * Why this citation does not resolve, or `undefined` when it does.
 *
 * The answers this file promises, and nothing beyond them: the path is not here, the line is not
 * in the file, the line says nothing, or the line is a closing brace. A NAME-ONLY anchor gets the
 * first answer only and says so in the message — with no line there is nothing else to ask.
 *
 * The END of a range gets the same three content questions as its start. It used to be checked
 * only for existence past EOF, and a range whose last line was blank passed: a bare
 * `path:3132-3145` with 3145 empty was green, and a number that lands nowhere is exactly the
 * thing this guard exists to catch.
 */
function unresolvedReason(
  citation: Citation,
  files: readonly string[],
  readFile: (file: string) => string,
): string | undefined {
  const matches = resolvePath(citation.path, files);
  if (matches.length === 0) {
    if (NOT_VERIFIABLE_HERE.includes(citation.path)) return undefined;
    if (excuseFor(citation.path) !== undefined) return undefined;
    if (citation.start === undefined) {
      return `names a file that is not in this repository (a name-only anchor carries no line, so its PATH is all that could be checked)`;
    }
    return `names a file that is not in this repository`;
  }
  if (matches.length > 1) {
    return `is ambiguous: it matches ${matches.join(", ")} — cite a path that does`;
  }
  const file = matches[0] as string;
  if (citation.start === undefined) return undefined; // name-only, and the path is here
  const text = readFile(file);
  const total = text.split("\n").length;
  const content = citedLine(text, citation.start);
  if (content === undefined) return `points past the end of ${file} (${total} lines)`;
  if (content.trim() === "") return `lands on a blank line of ${file}`;
  if (/^\}+[),;]*$/.test(content.trim())) return `lands on a bare closing brace of ${file}`;
  const end = citation.end ?? citation.start;
  if (end === citation.start) return undefined;
  const endContent = citedLine(text, end);
  if (endContent === undefined) return `ends its range past the end of ${file} (${total} lines)`;
  if (endContent.trim() === "") return `ends its range on a blank line of ${file}`;
  if (/^\}+[),;]*$/.test(endContent.trim())) return `ends its range on a bare closing brace of ${file}`;
  return undefined;
}

/** A citation written the way the document writes it: `path:12`, `path:12-20`, or `path`. */
function citationLabel(citation: Citation): string {
  if (citation.start === undefined) return citation.path;
  const end = citation.end ?? citation.start;
  return citation.end === citation.start
    ? `${citation.path}:${citation.start}`
    : `${citation.path}:${citation.start}-${end}`;
}

/** Every citation in `text` that does not resolve, as readable failures. */
function failuresIn(
  text: string,
  files: readonly string[],
  readFile: (file: string) => string,
): string[] {
  return citationsIn(text).flatMap((citation) => {
    const reason = unresolvedReason(citation, files, readFile);
    if (reason === undefined) return [];
    return [`${DOC_RELATIVE}:${citation.documentLine}: \`${citationLabel(citation)}\` ${reason}`];
  });
}

/**
 * What the guard does with one root: skip, or check it and report what failed.
 *
 * The two absences are NOT the same absence, and conflating them was the defect. No `odd/` under
 * the root means this root cannot see the repository — a tarball, a mount that did not arrive —
 * and nothing about the document follows from it, so the run SKIPS and says what it wanted. `odd/`
 * present and the document missing means the document was deleted or moved, and in both cases the
 * citations it carried stopped being guarded; a skip there is a green gate with no subject, so it
 * FAILS and names the path it looked for.
 */
type GuardOutcome =
  | { kind: "skip"; reason: string }
  | { kind: "checked"; failures: string[] };

function guardFeatureDocument(root: string): GuardOutcome {
  if (!existsSync(join(root, "odd"))) return { kind: "skip", reason: MISSING_CHECKOUT };
  const documentPath = join(root, DOC_RELATIVE);
  if (!existsSync(documentPath)) {
    return {
      kind: "checked",
      failures: [
        `${DOC_RELATIVE} is MISSING from a checkout that has \`odd/\`: looked for ${documentPath}.`,
        "A deleted or renamed document is a failure, not an absence: either restore it or tell this guard where it went.",
      ],
    };
  }
  const files = repositoryFiles(root);
  const readFile = (file: string): string => readFileSync(join(root, file), "utf8");
  return { kind: "checked", failures: failuresIn(readFileSync(documentPath, "utf8"), files, readFile) };
}

test("every citation in the feature document resolves to a real, non-empty line", { skip }, () => {
  const outcome = guardFeatureDocument(REPO_ROOT);
  if (outcome.kind === "skip") return; // already skipped above; narrows the type for the assertion
  const failures = outcome.failures;

  // One assertion, so a red run prints EVERY offender instead of the first: a document with
  // nine stale citations is a measurement, not nine separate fixes.
  assert.deepEqual(failures, [], ["a citation that resolves to nothing is not evidence:", ...failures].join("\n"));

  // And the excuses themselves are part of the gate. An entry that names a path but not what would
  // end the excuse is a freeze with no expiry, so it fails HERE, beside the citations it excuses,
  // instead of waiting for the day nobody remembers to revisit the list.
  const excuseProblems = absentByDesignProblems(ABSENT_BY_DESIGN);
  assert.deepEqual(
    excuseProblems,
    [],
    ["every declared excuse needs its lifting condition:", ...excuseProblems].join("\n"),
  );
});

// ── The canary ───────────────────────────────────────────────────────────────────────────────
// The gate is a parser plus three questions, and for its whole life the parser could see ZERO
// `.tsx` citations while printing exactly what a passing gate prints: `ts` shadowed `tsx` in the
// alternation, every `.tsx` name truncated to a path that is not here, and the run ended green
// because it had parsed nothing. Longest-first ordering fixes that INSTANCE; only a self-test
// fixes the CLASS. So this feeds the PARSER one citation of every form the gate claims to see and
// asserts the parsed TUPLES: path, start, end, document line.
//
// Why tuples and not "no failure": a canary that only asserted the absence of a failure would pass
// on an EMPTY parse — the exact vacuum it exists to prevent, in the exact way the gate went blind.
// `deepEqual` on the tuple list fails when a form is dropped AND when one is invented, which is
// how the shadowing showed up: not as a missing citation but as a truncated extra one.

// The guard above is one line of glue over these three functions, and a guard nobody has
// ever seen fail is not a guard. So the classes it claims to catch are exercised here on
// synthetic documents, where the failure is OURS to write rather than the corpus's.

type ParsedCitation = [
  path: string,
  start: number | undefined,
  end: number | undefined,
  documentLine: number,
];

/** What the parser saw in `text`, as comparable tuples. */
function parsedCitations(text: string): ParsedCitation[] {
  return citationsIn(text).map((citation) => [
    citation.path,
    citation.start,
    citation.end,
    citation.documentLine,
  ]);
}

test("the parser still sees every citation form this gate claims to check", () => {
  // 1. `.ts` with a line.
  assert.deepEqual(parsedCitations("ver `ingest.ts:12`"), [["ingest.ts", 12, 12, 1]]);

  // 2. `.tsx` with a line — the exact form the shadowing killed — plus the name-only `.tsx` form,
  //    where the truncation to `IngestJobView.ts` appeared as an EXTRA tuple. Both are asserted:
  //    the explicit one recovered by backtracking, the name-only one did not.
  assert.deepEqual(parsedCitations("ver `IngestJobView.tsx:475`"), [["IngestJobView.tsx", 475, 475, 1]]);
  assert.deepEqual(parsedCitations("ver `IngestJobView.tsx`"), [["IngestJobView.tsx", undefined, undefined, 1]]);

  // 3. `path:A-B` — a range keeps BOTH ends, because the validator asks its three questions of each.
  assert.deepEqual(parsedCitations("ver `ingest.ts:1-2`"), [["ingest.ts", 1, 2, 1]]);

  // 4. A bare `NNN` inheriting the path declared earlier in the same block.
  assert.deepEqual(parsedCitations(["Archivo `ingest.ts`:", "", "   1 una fila.", ""].join("\n")), [
    ["ingest.ts", undefined, undefined, 1],
    ["ingest.ts", 1, 1, 3],
  ]);

  // 5. A bare `A-B` inheriting the same way.
  assert.deepEqual(
    parsedCitations(["Archivo `ingest.ts`:", "", "   3371-3373 tres filas.", ""].join("\n")),
    [
      ["ingest.ts", undefined, undefined, 1],
      ["ingest.ts", 3371, 3373, 3],
    ],
  );

  // 6. A name-only anchor: a path and NO line, which is all the validator can ask of it.
  assert.deepEqual(parsedCitations("El archivo `panel.ts` ya no está."), [["panel.ts", undefined, undefined, 1]]);

  // 7. The negative: a year range and a percentage are prose, not citations. Both are line-leading
  //    on purpose, so this exercises the year and percent guards, not the line-leading one.
  assert.deepEqual(
    parsedCitations(
      [
        "Archivo `ingest.ts`: la campaña 2026-12 cerró con 80 % del total.",
        "",
        "   2026-12 diciembre, y 80% de acierto.",
        "",
      ].join("\n"),
    ),
    // Only the declaration on line 1: a `2026-12` or `80%` tuple appearing here is the failure.
    [["ingest.ts", undefined, undefined, 1]],
  );
});

const syntheticFiles = [
  "web/src/lib/ingest.ts",
  "web/src/lib/panel.ts",
  "web/src/components/IngestJobView.tsx",
];
const syntheticSources: Record<string, string> = {
  "web/src/lib/ingest.ts": "export type Threat = \"HIGH\";\n\n}\n",
  "web/src/lib/panel.ts": "const rows = 1;\nconst cols = 2;\n",
  "web/src/components/IngestJobView.tsx": "const rens = 1;\n};\n",
};
const readSynthetic = (file: string): string => syntheticSources[file] ?? "";

test("a citation to a file that is not here is reported", () => {
  const failures = failuresIn("ver `nowhere.ts:3`", syntheticFiles, readSynthetic);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /not in this repository/);
});

test("a citation past the end of an existing file is reported", () => {
  const failures = failuresIn("ver `ingest.ts:99999`", syntheticFiles, readSynthetic);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /past the end/);
});

test("a citation on a blank line is reported", () => {
  const failures = failuresIn("ver `ingest.ts:2`", syntheticFiles, readSynthetic);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /blank line/);
});

test("a citation on a bare closing brace is reported", () => {
  const failures = failuresIn("ver `ingest.ts:3`", syntheticFiles, readSynthetic);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /bare closing brace/);
});

test("a citation that resolves by suffix, to a real line, passes", () => {
  assert.deepEqual(failuresIn("ver `IngestJobView.tsx:1`", syntheticFiles, readSynthetic), []);
  assert.deepEqual(failuresIn("ver `web/src/lib/panel.ts:1-2`", syntheticFiles, readSynthetic), []);
});

test("a cross-repo citation is excused only while the file is absent", () => {
  const absent = ["blocking-eligibility.ts"];
  assert.deepEqual(failuresIn("ver `blocking-eligibility.ts:40`", syntheticFiles, readSynthetic), []);
  // The day the file lands in this tree the exemption stops applying: the citation is then
  // an ordinary one, and an ordinary citation to line 40 of a two-line file is a failure.
  const present = [...syntheticFiles, "packages/wiki/src/dimensions/" + absent[0]];
  const failures = failuresIn("ver `blocking-eligibility.ts:40`", present, readSynthetic);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /past the end/);
});

test("an ABSENT_BY_DESIGN entry with no lifting condition fails, and a blank one is no condition", () => {
  // The declared excuses carry their expiry, so the real list is clean...
  assert.deepEqual(absentByDesignProblems(ABSENT_BY_DESIGN), []);
  // ...and an entry that named only its reason is refused: `lifts` is what makes the excuse a loan
  // rather than a freeze, so its absence is a gate failure and not a style comment.
  const noLift = absentByDesignProblems([{ path: "gone-panel.ts", why: "renamed in 369af9a" }]);
  assert.equal(noLift.length, 1);
  assert.match(noLift[0] ?? "", /`gone-panel\.ts`/);
  assert.match(noLift[0] ?? "", /no `lifts`/);
  assert.match(noLift[0] ?? "", /freeze with no expiry/);
  // Whitespace is not a lifting condition; it is a required field someone silenced.
  const blankLift = absentByDesignProblems([{ path: "gone-panel.ts", why: "renamed", lifts: "   " }]);
  assert.equal(blankLift.length, 1);
  assert.match(blankLift[0] ?? "", /no `lifts`/);
});

test("an ambiguous suffix is reported instead of guessed", () => {
  const ambiguous = ["web/src/lib/ingest.ts", "server/src/ingest.ts"];
  const failures = failuresIn("ver `ingest.ts:1`", ambiguous, readSynthetic);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /ambiguous/);
});

test("a range's END is held to the same content rules as its start", () => {
  // The end used to be checked for existence past EOF and nothing else, so a range whose last
  // line was blank passed. A reader lands where the range stops, so it gets the same three
  // questions: in the file, not blank, not a lone `}`.
  const blankEnd = failuresIn("ver `ingest.ts:1-2`", syntheticFiles, readSynthetic);
  assert.equal(blankEnd.length, 1);
  assert.match(blankEnd[0] ?? "", /ends its range on a blank line/);
  const braceEnd = failuresIn("ver `IngestJobView.tsx:1-2`", syntheticFiles, readSynthetic);
  assert.equal(braceEnd.length, 1);
  assert.match(braceEnd[0] ?? "", /ends its range on a bare closing brace/);
  // The start rules did not move: both ends of `3-3` are the same lone brace.
  const failures = failuresIn("ver `ingest.ts:3-3`", syntheticFiles, readSynthetic);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /bare closing brace/);
});

// The three classes the guard could not see. Each one was green in the corpus, and each one is
// written here as the document writes it, so the fix is pinned to the shape that fooled it.

test("a bare anchor inherits the path its list item declared, and is validated", () => {
  const document = [
    "1. EL CONJUNTO. Archivo `panel.ts`: cuenta cada aserción.",
    "",
    "   1 una fila.",
    "   2 dos filas.",
    "   1-2 el rango entero.",
    "",
  ].join("\n");
  // Three anchors, all resolved against `panel.ts`: without an inherited path they parsed as
  // nothing and this document would have been green whatever the numbers said.
  assert.deepEqual(failuresIn(document, syntheticFiles, readSynthetic), []);

  const pastEnd = ["Archivo `panel.ts`:", "", "   999 una fila.", ""].join("\n");
  const pastFailures = failuresIn(pastEnd, syntheticFiles, readSynthetic);
  assert.equal(pastFailures.length, 1);
  assert.match(pastFailures[0] ?? "", /`panel\.ts:999`/); // the INHERITED path is named
  assert.match(pastFailures[0] ?? "", /past the end/);

  const blank = ["Archivo `ingest.ts`:", "", "   2 una fila.", ""].join("\n");
  const blankFailures = failuresIn(blank, syntheticFiles, readSynthetic);
  assert.equal(blankFailures.length, 1);
  assert.match(blankFailures[0] ?? "", /`ingest\.ts:2`/);
  assert.match(blankFailures[0] ?? "", /blank line/);
});

test("a bare range whose END is a blank line is reported", () => {
  // This is the shape that let `:3132-3145` pass: the last line of the range was blank, and the
  // end was never asked whether anything was there.
  const document = ["Archivo `ingest.ts`:", "", "   1-2 una fila.", ""].join("\n");
  const failures = failuresIn(document, syntheticFiles, readSynthetic);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /`ingest\.ts:1-2`/);
  assert.match(failures[0] ?? "", /ends its range on a blank line/);
});

test("a bare anchor is only inherited inside its own paragraph or list item", () => {
  // The conservative half: the number in the NEXT block belongs to no declared path, so it is
  // not a citation. Widening this to the whole document is how every count in the prose turns
  // into a line number.
  const document = [
    "Archivo `panel.ts`: cuenta cada fila.",
    "",
    "9999 otra sección, sin archivo declarado.",
    "",
  ].join("\n");
  assert.deepEqual(failuresIn(document, syntheticFiles, readSynthetic), []);
});

test("a name-only anchor is checked for existence, and says that is all it checked", () => {
  const missing = failuresIn("El archivo `gone-panel.ts` ya no está.", syntheticFiles, readSynthetic);
  assert.equal(missing.length, 1);
  assert.match(missing[0] ?? "", /`gone-panel\.ts`/);
  assert.match(missing[0] ?? "", /not in this repository/);
  assert.match(missing[0] ?? "", /name-only anchor carries no line/); // no line could be checked

  assert.deepEqual(
    failuresIn("El archivo `panel.ts` sí está, y `web/src/lib/panel.ts` también.", syntheticFiles, readSynthetic),
    [],
  );
});

test("a year range in prose is not an anchor", () => {
  // `2026-12` inside a block that declared a path: month 12 of 2026, not lines 2026 to 12. The
  // token is line-leading on purpose, so this pin exercises the year guard and not the
  // line-leading discriminator that would otherwise excuse it for the wrong reason.
  const document = [
    "Archivo `panel.ts`: la campaña 2026-12 se midió así.",
    "",
    "   2026-12 la campaña de diciembre cierra el año.",
    "",
    "   el 87 % de las filas, y 12 % del total.",
    "",
  ].join("\n");
  assert.deepEqual(failuresIn(document, syntheticFiles, readSynthetic), []);
});

// The two absences, exercised on scratch trees: the real checkout is exactly one of them, so the
// other can only be built. A guard that skips in both is the vacuous gate this pair forbids.

/** A throwaway root, removed whatever the test decides. */
function withScratchRoot(build: (root: string) => void, run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "citation-guard-"));
  try {
    build(root);
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a checkout with no feature document FAILS, naming the path it looked for", () => {
  withScratchRoot(
    (root) => mkdirSync(join(root, "odd", "tasks"), { recursive: true }),
    (root) => {
      const outcome = guardFeatureDocument(root);
      assert.equal(outcome.kind, "checked", "a visible odd/ with no document must not skip");
      const failures = outcome.kind === "checked" ? outcome.failures : [];
      assert.equal(failures.length, 2);
      const message = failures.join("\n");
      assert.match(message, /MISSING/);
      // The path it looked for, BOTH as the document writes it and as it was opened.
      assert.ok(message.includes(DOC_RELATIVE), message);
      assert.ok(message.includes(join(root, DOC_RELATIVE)), message);
    },
  );
});

test("a root with no odd/ at all SKIPS, and says why", () => {
  withScratchRoot(
    () => {},
    (root) => {
      const outcome = guardFeatureDocument(root);
      assert.equal(outcome.kind, "skip", "a root that cannot see the checkout is an environment condition");
      if (outcome.kind !== "skip") return;
      assert.match(outcome.reason, /no `odd\/` directory under/);
    },
  );
});

test("the real checkout is checked, not skipped", () => {
  // Belt and braces for the pair above: if this ever reports `skip` while `odd/` is right there,
  // the guard has gone back to being green about nothing.
  if (!existsSync(join(REPO_ROOT, "odd"))) return; // no checkout here; the label on the main test says it
  assert.equal(guardFeatureDocument(REPO_ROOT).kind, "checked");
});
