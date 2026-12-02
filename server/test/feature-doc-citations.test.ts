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
  /** First cited line, 1-based. */
  start: number;
  /** Last cited line; equal to `start` for a single-line citation. */
  end: number;
  /** 1-based line of the document the citation appears on, for the failure message. */
  documentLine: number;
}

/**
 * The citations in a document.
 *
 * A citation is a path with a known source extension, a colon, and a line or an `A-B` range:
 * `ingest.ts:350`, `IngestJobView.tsx:1600-1625`. Bare `:line` references are NOT citations
 * — they carry no path, so they are unverifiable here by construction and are left to the
 * prose that owns them.
 */
function citationsIn(text: string): Citation[] {
  const pattern =
    /([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:ts|tsx|js|jsx|mjs|cjs|sh|json|css|md|ya?ml)):(\d+)(?:-(\d+))?/g;
  const citations: Citation[] = [];
  text.split("\n").forEach((line, index) => {
    for (const match of line.matchAll(pattern)) {
      const [, path, start, end] = match;
      citations.push({
        path: path ?? "",
        start: Number(start),
        end: Number(end ?? start),
        documentLine: index + 1,
      });
    }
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
 * The three answers this file promises, and nothing beyond them: the path is not here, the
 * line is not in the file, the line says nothing, or the line is a closing brace. The LAST
 * cited line is checked for RANGE only — a range that ends on a function's closing brace is
 * an honest way to name a function, so the content rules apply to where the reader lands.
 */
function unresolvedReason(
  citation: Citation,
  files: readonly string[],
  readFile: (file: string) => string,
): string | undefined {
  const matches = resolvePath(citation.path, files);
  if (matches.length === 0) {
    if (NOT_VERIFIABLE_HERE.includes(citation.path)) return undefined;
    return `names a file that is not in this repository`;
  }
  if (matches.length > 1) {
    return `is ambiguous: it matches ${matches.join(", ")} — cite a path that does`;
  }
  const file = matches[0] as string;
  const text = readFile(file);
  const content = citedLine(text, citation.start);
  if (content === undefined) {
    return `points past the end of ${file} (${text.split("\n").length} lines)`;
  }
  if (citedLine(text, citation.end) === undefined) {
    return `ends its range past the end of ${file} (${text.split("\n").length} lines)`;
  }
  if (content.trim() === "") return `lands on a blank line of ${file}`;
  if (/^\}+[),;]*$/.test(content.trim())) return `lands on a bare closing brace of ${file}`;
  return undefined;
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
    const range = citation.end === citation.start ? `${citation.start}` : `${citation.start}-${citation.end}`;
    return [`${DOC_RELATIVE}:${citation.documentLine}: \`${citation.path}:${range}\` ${reason}`];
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
});

// The guard above is one line of glue over these three functions, and a guard nobody has
// ever seen fail is not a guard. So the classes it claims to catch are exercised here on
// synthetic documents, where the failure is OURS to write rather than the corpus's.

const syntheticFiles = ["web/src/lib/ingest.ts", "web/src/components/IngestJobView.tsx"];
const syntheticSources: Record<string, string> = {
  "web/src/lib/ingest.ts": "export type Threat = \"HIGH\";\n\n}\n",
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
  assert.deepEqual(failuresIn("ver `web/src/lib/ingest.ts:1-2`", syntheticFiles, readSynthetic), []);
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

test("an ambiguous suffix is reported instead of guessed", () => {
  const ambiguous = ["web/src/lib/ingest.ts", "server/src/ingest.ts"];
  const failures = failuresIn("ver `ingest.ts:1`", ambiguous, readSynthetic);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /ambiguous/);
});

test("a range may end on a closing brace, but not start there", () => {
  // A range that ends on a function's `}` is an honest way to name a function.
  assert.deepEqual(failuresIn("ver `ingest.ts:1-3`", syntheticFiles, readSynthetic), []);
  const failures = failuresIn("ver `ingest.ts:3-3`", syntheticFiles, readSynthetic);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /bare closing brace/);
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
