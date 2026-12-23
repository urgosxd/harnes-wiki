/**
 * @file src/api/upstream-502-log.ts
 * @description Server-side observability for a non-503 upstream 5xx that becomes
 * `502 ingest_service_error`.
 *
 * ## Why this exists
 *
 * A `5xx` upstream other than `503` is a deployment fault, so the client keeps getting
 * `502 ingest_service_error` with the same message as before; the upstream body used to
 * be discarded without a trace. This helper writes ONE stable, parseable, single-line
 * record to stderr (`console.error`) carrying the status and a bounded, sanitized,
 * redacted view of the upstream body.
 *
 * ## Boundaries that are not negotiable
 *
 *  - **It never changes the HTTP answer.** Both serialization and the sink call are
 *    wrapped so a throwing sink (or an unserializable body) cannot turn the 502 into a
 *    500.
 *  - **One physical line.** Every C0/C1 control character is replaced by a space before
 *    the line is emitted, so a newline in the body cannot forge a second log line.
 *  - **Redaction before truncation, at a fixed cap.** The FULL sanitized body is
 *    redacted first, then capped at 2048 characters with a `...[truncated N bytes]`
 *    suffix when it was cut; N is the sanitized serialized length minus the cap. This
 *    order means no credential can survive as a partial secret at the boundary.
 *  - **Secrets are replaced, not dropped.** Only the value is swapped for `[redacted]`,
 *    keeping the shape legible.
 *  - **Binary/non-UTF8 bodies emit only a byte count and `[binary]`.** The route layer
 *    only ever holds a JSON-parsed body (`parseBody` in `src/ingest/client.ts`), so this
 *    is detected on the serialized string: a U+FFFD replacement character (what
 *    `response.text()` produces for non-UTF8 bytes), or more than 10% C0 control
 *    characters (other than tab/newline/CR) in the first 512 characters.
 *  - **`method` / `path` are `-` when the call site does not know them.** They are never
 *    fabricated: the client adapter does not surface them on `UpstreamResponse`.
 */

export interface Upstream502Entry {
  status: number;
  body: unknown;
  method?: string;
  path?: string;
}

const PREFIX = "[ingest-upstream-502]";
const MAX_BODY_CHARS = 2048;
const BINARY_MARKER = "[binary]";
const UNSERIALIZABLE = "[unserializable]";

/**
 * Serialize the body as received, before any sanitization or truncation.
 *
 * `undefined` (an empty upstream answer) serializes as the empty string, and a body
 * that cannot be stringified at all becomes `[unserializable]`.
 */
function serializeBody(body: unknown): string {
  if (typeof body === "string") return body;
  try {
    const serialized = JSON.stringify(body);
    return typeof serialized === "string" ? serialized : "";
  } catch {
    return UNSERIALIZABLE;
  }
}

/** C0 controls other than tab/newline/CR, which count toward the binary heuristic. */
const BINARY_C0 = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

function isBinary(serialized: string): boolean {
  if (serialized.includes("\uFFFD")) return true;
  const sample = serialized.slice(0, 512);
  if (sample.length === 0) return false;
  const control = (sample.match(BINARY_C0) ?? []).length;
  return control / sample.length > 0.1;
}

/**
 * Redact the CLOSED credential surface (R1-R5) from sanitized text.
 *
 * Replace ONLY secret values with `[redacted]`, preserving surrounding shape.
 * R1/R2: credential key names are matched by substring (token, secret, password,
 * passwd, api-key, api_key, apikey, authorization, credential, auth, cookie, session)
 * with NO left word-boundary requirement, so keys preceded by escape sequences like
 * `\nAuthorization` or `\"password` are still found. Values may be quoted, bracketed
 * (array/object) or unquoted running to the declared terminators.
 * R3: bare `Bearer <x>` when `<x>` is at least 6 characters of token alphabet.
 * R4: bare JWT. R5: URL userinfo.
 */
function redact(serialized: string): string {
  // R1/R2: quoted credential keys (plain or backslash-escaped), then bare keys.
  let out = applyKeyPattern(
    serialized,
    /(\\*)"([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[-_]?key|authorization|credential|auth|cookie|session)[A-Za-z0-9_.-]*)(\\*)"(\s*[:=]\s*)/gi,
    2,
  );
  out = applyKeyPattern(
    out,
    /([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[-_]?key|authorization|credential|auth|cookie|session)[A-Za-z0-9_.-]*)(\s*[:=]\s*)/gi,
    1,
  );

  // R3: bare Bearer token (length-based only; "the Bearer of bad news" stays intact).
  out = out.replace(/(Bearer)\s+([A-Za-z0-9._~+/=-]{6,})/gi, "$1 [redacted]");

  // R4: bare JWT.
  out = out.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, "[redacted]");

  // R5: URL userinfo.
  out = out.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^@\s/]+@/g, "$1[redacted]@");

  return out;
}

interface ParsedValue {
  end: number;
  replacement: string;
}

/** Find credential keys and replace only their values, skipping over consumed values. */
function applyKeyPattern(text: string, pattern: RegExp, keyGroup: number): string {
  let out = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const key = match[keyGroup] ?? "";
    const valueStart = match.index + match[0].length;
    const parsed = parseValue(text, valueStart, key);
    if (parsed === null) {
      pattern.lastIndex = valueStart;
      continue;
    }
    out += text.slice(cursor, match.index) + match[0] + parsed.replacement;
    cursor = parsed.end;
    pattern.lastIndex = parsed.end;
  }
  return out + text.slice(cursor);
}

function parseValue(text: string, start: number, key: string): ParsedValue | null {
  if (start >= text.length) return null;
  const first = text[start];

  if (first === '"') {
    const end = findPlainQuotedEnd(text, start);
    if (end !== -1) {
      const content = text.slice(start + 1, end);
      return { end: end + 1, replacement: `"${redactValueForKey(key, content)}"` };
    }
  }

  if (first === "\\") {
    const escaped = parseEscapedQuoted(text, start, key);
    if (escaped !== null) return escaped;
  }

  if (first === "[" || first === "{") {
    const end = findBracketEnd(text, start);
    return { end: end === -1 ? text.length : end + 1, replacement: "[redacted]" };
  }

  // Unquoted value: runs to the next declared terminator or end of text.
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (
      ch === '"' ||
      ch === "," ||
      ch === ";" ||
      ch === "}" ||
      ch === "&" ||
      ch === "\\"
    ) {
      break;
    }
    i++;
  }
  if (i === start) return null;
  return { end: i, replacement: redactValueForKey(key, text.slice(start, i)) };
}

/** Closing index of a plain-quoted string, honoring backslash escapes. */
function findPlainQuotedEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') return i;
    i++;
  }
  return -1;
}

/** Parse a backslash-escaped quoted value (`\"...\"`) and preserve its delimiters. */
function parseEscapedQuoted(text: string, start: number, key: string): ParsedValue | null {
  let i = start;
  while (text[i] === "\\") i++;
  if (text[i] !== '"') return null;
  const openBackslashes = text.slice(start, i);
  const contentStart = i + 1;
  let j = contentStart;
  while (j < text.length) {
    if (text[j] === '"' && j > contentStart && text[j - 1] === "\\") {
      let runStart = j - 1;
      while (runStart > contentStart && text[runStart - 1] === "\\") runStart--;
      const closeBackslashes = text.slice(runStart, j);
      const content = text.slice(contentStart, runStart);
      return {
        end: j + 1,
        replacement: `${openBackslashes}"${redactValueForKey(key, content)}${closeBackslashes}"`,
      };
    }
    j++;
  }
  return null;
}

/** Closing index of a bracketed array/object value, honoring nested brackets and strings. */
function findBracketEnd(text: string, start: number): number {
  const stack: string[] = [];
  let i = start;
  let inString = false;
  while (i < text.length) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      i++;
      continue;
    }
    if (ch === "[") stack.push("]");
    else if (ch === "{") stack.push("}");
    else if (ch === "]" || ch === "}") {
      if (stack.pop() === ch && stack.length === 0) return i;
    }
    i++;
  }
  return -1;
}

/** Redact one key's value; an Authorization scheme word is kept over the redaction. */
function redactValueForKey(key: string, value: string): string {
  if (/authorization/i.test(key)) {
    const match = /^([A-Za-z][A-Za-z-]*)\s+([\s\S]+)$/.exec(value);
    if (match) return `${match[1]} [redacted]`;
  }
  return "[redacted]";
}

/** One-line-safe label for `method` / `path`; `-` when absent or blank. */
function label(value: string | undefined): string {
  if (value === undefined) return "-";
  const cleaned = value.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ");
  return cleaned.trim() === "" ? "-" : cleaned;
}

/** Pure formatter: build the exact single log line without doing any I/O. */
export function formatUpstream502Line(entry: Upstream502Entry): string {
  const serialized = serializeBody(entry.body);
  const bytes = serialized.length;
  const method = label(entry.method);
  const path = label(entry.path);

  if (isBinary(serialized)) {
    return `${PREFIX} status=${entry.status} method=${method} path=${path} bytes=${bytes} truncated=false body=${BINARY_MARKER}`;
  }

  const sanitized = serialized.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ");
  const truncated = sanitized.length > MAX_BODY_CHARS;
  // Redact the FULL sanitized body BEFORE truncation so a credential cut at the 2048
  // boundary can never survive as a partial secret.
  const redacted = redact(sanitized);
  const body = truncated
    ? `${redacted.slice(0, MAX_BODY_CHARS)}...[truncated ${sanitized.length - MAX_BODY_CHARS} bytes]`
    : redacted;

  return `${PREFIX} status=${entry.status} method=${method} path=${path} bytes=${bytes} truncated=${truncated} body=${body}`;
}

/**
 * Emit ONE line to `sink` (default `console.error`, i.e. stderr).
 *
 * Nothing propagates: a throwing sink or formatter must never change the HTTP response
 * that is about to be sent.
 */
export function logUpstream502(
  entry: Upstream502Entry,
  sink: (line: string) => void = (line) => console.error(line),
): void {
  try {
    sink(formatUpstream502Line(entry));
  } catch {
    // Observability must never turn a 502 into a 500.
  }
}
