import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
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
 * is it inside the file, is it blank, is it a bare closing brace. That is the whole
 * contract.
 *
 * It does NOT judge whether the line holds the construct the sentence describes. That is a
 * semantic question, and a test that guessed at it would fail on honest paraphrases and
 * pass on confident nonsense — the exact failure this file exists to prevent. So the
 * lower bound is stated rather than implied: this guard catches the BORN-FALSE class (a
 * path that is not here, a line past the end, a line that was never anything) and the
 * STALE class when drift happens to leave a blank line or a lone brace behind. A citation
 * that points at a real, non-blank, non-brace line that has nothing to do with its sentence
 * passes here and is still wrong.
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
const DOC_PATH = join(REPO_ROOT, "odd", "tasks", "ingest-lint-ui.md");
const inCheckout = existsSync(DOC_PATH);
const skip = inCheckout ? false : "needs the repository checkout (the feature document lives in odd/tasks)";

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
    return [`odd/tasks/ingest-lint-ui.md:${citation.documentLine}: \`${citation.path}:${range}\` ${reason}`];
  });
}

test("every citation in the feature document resolves to a real, non-empty line", { skip }, () => {
  const files = repositoryFiles(REPO_ROOT);
  const readFile = (file: string): string => readFileSync(join(REPO_ROOT, file), "utf8");
  const failures = failuresIn(readFileSync(DOC_PATH, "utf8"), files, readFile);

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
