import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { createDatabase, type Database } from "../src/db/pool.ts";
import { migrate } from "../src/db/migrate.ts";
import { DocumentStore } from "../src/db/document-store.ts";
import { capabilityPath, registerDocumentRoutes } from "../src/api/document-routes.ts";
import { DocumentRetraction } from "../src/api/document-retraction.ts";
import { IngestClient } from "../src/ingest/client.ts";
import { createRouter } from "../src/http/router.ts";
import { HttpError } from "../src/http/router.ts";
import { createAuthenticator } from "../src/http/auth.ts";
import {
  resolveUpstreamDocumentSelection,
  selectLinkedUpstreamDocumentId,
  type WikiDocumentRow,
} from "../src/api/document-id-resolution.ts";
import { databaseReady, testUser } from "./support/harness.ts";

/**
 * WHY THIS TEST EXISTS
 *
 * `POST /documents/:id/retract` is the endpoint that makes the wiki DELETE the compiled
 * source and recompile without it. Four ways of getting it wrong are invisible on
 * screen, and each has a case below:
 *
 *  1. ANSWERING A LOCAL GATE WE DO NOT OWN. Whether the wiki still holds "something"
 *     is not our question: the presence of a `document_ingests` row is the ONLY local
 *     gate, so the handler must never branch on `ingest.current`. A handler that
 *     inspected `current` would refuse exactly the retraction an owner most wants — the
 *     one whose file changed — and no test of the happy path would notice.
 *  2. PRETENDING A RETRACTION HAPPENED IN A DEPLOYMENT THAT CANNOT PERFORM ONE. With
 *     `SOURCE_RETRACTION_ENABLED` off, the answer is a `503` that names the variable,
 *     with no upstream call and the row left exactly as it was. Writing `retracted`
 *     there would be a state nothing performed.
 *  3. ADDRESSING THE WRONG THING UPSTREAM. The wiki deletes the file IT stored, whose
 *     identity is its own `storage_path` — not our document id, not the filename. Sent
 *     raw, a `storage_path` with slashes addresses three segments the wiki does not
 *     have, so the encoding is asserted from the bytes that arrived on the wire.
 *  4. THE WRONG ANSWER FOR "THERE WAS NOTHING TO RETRACT". The upstream's
 *     `404 source_not_found` becomes our `409 document_not_ingested`, carrying the
 *     upstream's own sentence: one client-visible code, and no `retracted` row for a
 *     deletion that never happened.
 *  6. SELECTING THE SOURCE BY THE WRONG AXIS. `storage_path` is the argument a deletion
 *     sends, so the row chosen must be OUR row — the one whose `storagePath` carries the
 *     capability URL we built (`/documents/<id>/<secret>/<filename>`). A content hash
 *     chooses a ROW, not a file, and two producers wrote two preimages into it. The cases
 *     below pin the selection, the ambiguity when two rows share one path, the near-miss
 *     (`<ourId>x` must NOT match), and that a listing without our anchor is answered as a
 *     fact about OUR SEARCH rather than a claim about what the wiki holds.
 *  5. READING ANY `404` AS THAT ANSWER. A `404` is also what a route the deployment
 *     does not serve answers, and reporting THAT as "there was nothing to retract" is
 *     a false statement about the caller's data made about a deletion nobody attempted.
 *     Only a body that carries the missing-source marker earns the `409`; anything else
 *     is `503 source_retraction_unavailable`, and the cases below pin both sides.
 *
 * The wiki is stubbed at the TRANSPORT (a real HTTP server answering the real routes),
 * never at the client class: the paths this adapter builds, the query-vs-path choice and
 * the encoding are part of what this file proves.
 */

const USER = testUser("retract");
const TOKEN = "test-token-value-1234";
const OTHER = testUser("retract-foreign");
const OTHER_TOKEN = "other-token-value-1234";
const STACK = "stack-retract-0001";

const RETRACT_JOB = "ing_retract_1";

/** The bytes one upload holds. */
const INGESTED_BYTES = Buffer.from("%PDF-1.4 retractable content");

/**
 * The NEGATIVE pin for every refusal that is a fact about our search.
 *
 * None of these shapes establishes that the wiki holds no source for the document, so a
 * sentence claiming it — or telling the caller there was nothing to retract — is a fact
 * nobody verified, about another service.
 */
const claimsAbsence = /lists no source|no source in Stack|nothing to retract/i;

/** The listing body `GET /stacks/:stackId/sources` answers with. */
const sourcesBody = (rows: SourceRow[]) => ({ sources: rows });

/**
 * One row as the sources endpoint publishes it, reduced to the fields this file reads.
 *
 * A content hash is NOT here on purpose: it is not what selects a source, and a fixture that
 * kept one would let a hash-based selector pass this file.
 */
interface SourceRow {
  documentId: string | null;
  storagePath: string | null;
  state: string | null;
}

type WikiAnswer = { status: number; body: unknown } | "explode";

const canRun = await databaseReady();
const skip = canRun ? false : "needs Postgres";

describe("POST /documents/:id/retract removes the compiled source from the wiki", { skip }, () => {
  let db: Database;
  let store: DocumentStore;
  /**
   * The same routes in the four deployment shapes a `503` can come from.
   *
   * One gateway per CAUSE, because the whole point of the split is that an operator and a
   * client can tell them apart: wired-and-enabled, wired-but-flagged-off, wired-but-with
   * no service to call, and not wired at all. A single `503` for all four is what this file
   * now proves is gone.
   */
  type Gateway = "enabled" | "disabled" | "noClient" | "unconfigured";
  const gatewayUrls = new Map<Gateway, string>();
  const gatewayServers: Server[] = [];
  let enabledUrl: string;
  let upstream: Server;

  /** What the wiki lists per Stack, and what it answers a DELETE with. */
  let wikiListings = new Map<string, WikiAnswer>();
  let deleteAnswer: WikiAnswer = { status: 202, body: { deleted: true, jobId: RETRACT_JOB } };
  /** Every upstream call this file made, so "zero calls" is an assertion. */
  let listingCalls: string[] = [];
  let deleteCalls: { rawPath: string; identity: string; stackId: string }[] = [];

  const headers = (options: { token?: string; userId?: string; stackId?: string | null } = {}) => {
    const result: Record<string, string> = {
      "x-dev-token": options.token ?? TOKEN,
      "x-user-id": options.userId ?? USER,
    };
    if (options.stackId !== null) result["x-stack-id"] = options.stackId ?? STACK;
    return result;
  };

  before(async () => {
    db = createDatabase(
      process.env.DATABASE_URL ?? "postgres://agentdocumentor:agentdocumentor@127.0.0.1:5432/agentdocumentor",
    );
    await migrate(db);
    store = new DocumentStore(db);

    upstream = createServer(async (req, res) => {
      for await (const _chunk of req) void _chunk;
      const url = req.url ?? "";

      const listing = /^\/stacks\/([^/]+)\/sources$/.exec(url);
      if (listing) {
        const stackId = decodeURIComponent(listing[1]!);
        listingCalls.push(stackId);
        const answer = wikiListings.get(stackId);
        if (answer === undefined) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(sourcesBody([])));
          return;
        }
        if (answer === "explode") {
          res.destroy();
          return;
        }
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer.body));
        return;
      }

      const deletion = /^\/stacks\/([^/]+)\/sources\/(.+)$/.exec(url);
      if (deletion) {
        // The RAW path is recorded on purpose: `%2F` and `%20` surviving to the wire is
        // what makes the identity ONE segment, and decoding first would hide that.
        deleteCalls.push({
          rawPath: url,
          identity: decodeURIComponent(deletion[2]!),
          stackId: decodeURIComponent(deletion[1]!),
        });
        const answer = deleteAnswer;
        if (answer === "explode") {
          res.destroy();
          return;
        }
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer.body));
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "not_found" } }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamBase = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

    const client = new IngestClient({ baseUrl: upstreamBase, timeoutMs: 2000 });
    const gateways: { kind: Gateway; retraction: DocumentRetraction | undefined }[] = [
      { kind: "enabled", retraction: new DocumentRetraction({ client, ingests: store, enabled: true }) },
      { kind: "disabled", retraction: new DocumentRetraction({ client, ingests: store, enabled: false }) },
      // The adapter is absent while the flag is on: the deployment has no
      // `INGEST_API_BASE_URL`, which is a different absence from a disabled flag.
      { kind: "noClient", retraction: new DocumentRetraction({ client: undefined, ingests: store, enabled: true }) },
      // Nothing wired into the router at all: the route answers before any of the above.
      { kind: "unconfigured", retraction: undefined },
    ];
    for (const gateway of gateways) {
      const router = createRouter({
        authenticate: createAuthenticator({ users: `${USER}:${TOKEN},${OTHER}:${OTHER_TOKEN}` }),
      });
      registerDocumentRoutes(router, {
        documents: store,
        publicBaseUrl: "http://agentdoc-server:8080",
        retraction: gateway.retraction,
      });
      const server = await router.listen(0, "127.0.0.1");
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      gatewayUrls.set(gateway.kind, url);
      gatewayServers.push(server);
      if (gateway.kind === "enabled") enabledUrl = url;
    }
  });

  after(async () => {
    // Every row here hangs off a document this file created and both foreign keys
    // cascade, so removing the documents leaves the shared database as it was found.
    await db?.query("DELETE FROM documents WHERE user_id = ANY($1)", [[USER, OTHER]]);
    for (const server of gatewayServers) server.close();
    if (upstream) await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await db?.close();
  });

  /** A Stack nobody else used, so no listing can answer for another case. */
  const freshStack = (label: string) => `${STACK}-${label}-${randomUUID().slice(0, 8)}`;

  /** Upload real bytes through the real endpoint, so the content hash is the real one. */
  const upload = async (content: Buffer, filename = "informe.pdf", token = TOKEN, userId = USER) => {
    const res = await fetch(`${enabledUrl}/documents?filename=${encodeURIComponent(filename)}`, {
      method: "POST",
      headers: { ...headers({ token, userId }), "content-type": "application/pdf" },
      body: content,
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { id: string };
    return body.id;
  };

  const record = async (
    documentId: string,
    stackId: string,
    status = "requested",
    userId = USER,
  ) => store.recordIngest({ documentId, stackId, userId, jobId: `job_${stackId}`, status });

  /** The capability URL we handed the ingest service for one document. */
  const capabilityOf = async (documentId: string, filename = "informe.pdf") => {
    const owned = await store.findOwned(documentId, USER);
    assert.ok(owned, `document ${documentId} must exist to know its capability path`);
    return capabilityPath({ id: owned.id, secret: owned.secret, filename });
  };

  /** Where the wiki stores it: our path survives verbatim, under the wiki's own prefix. */
  const storedAt = async (documentId: string, filename = "informe.pdf") =>
    `wiki${await capabilityOf(documentId, filename)}`;

  /**
   * The wiki row that IS our source: its `storagePath` carries the anchor we built.
   *
   * `storagePath === undefined` means "the row we built"; `null` means a row that published
   * no handle at all, and a string is used verbatim by the near-miss cases.
   */
  const sourceRow = async (
    documentId: string | null,
    storagePath?: string | null,
    state: string | null = "compiled",
  ): Promise<SourceRow> => ({
    documentId,
    storagePath: storagePath === undefined ? await storedAt(documentId!) : storagePath,
    state,
  });

  const rows = async (documentId: string) =>
    db.query<{ stack_id: string; last_status: string }>(
      "SELECT stack_id, last_status FROM document_ingests WHERE document_id = $1 ORDER BY stack_id",
      [documentId],
    );

  /**
   * Call the endpoint, asserting zero upstream calls when `upstream: false`.
   *
   * "Zero upstream calls" is the assertion for every refusal decided without the wiki:
   * a retraction that first asked the wiki what it holds would make a local refusal
   * depend on the other service being up.
   */
  const retract = async (
    documentId: string,
    options: {
      server?: Gateway;
      stackId?: string | null;
      token?: string;
      userId?: string;
      upstream?: boolean;
    } = {},
  ): Promise<{ status: number; body: unknown }> => {
    const before = { listings: [...listingCalls], deletes: [...deleteCalls] };
    const base = gatewayUrls.get(options.server ?? "enabled")!;
    const res = await fetch(`${base}/documents/${documentId}/retract`, {
      method: "POST",
      headers: headers({
        stackId: options.stackId ?? null,
        ...(options.token === undefined ? {} : { token: options.token }),
        ...(options.userId === undefined ? {} : { userId: options.userId }),
      }),
    });
    const body = await res.json();
    if (options.upstream === false) {
      assert.deepEqual(listingCalls, before.listings, "this refusal must not read the wiki");
      assert.deepEqual(deleteCalls, before.deletes, "this refusal must not call the wiki");
    }
    return { status: res.status, body };
  };

  test("no recorded ingest is the ONLY local gate: 409 document_not_ingested, no upstream call", async () => {
    const stackId = freshStack("norow");
    const documentId = await upload(INGESTED_BYTES);
    // The wiki DOES hold these bytes. That is irrelevant: nothing is recorded here, and
    // whether there was "something to retract" is not our question to answer.
    wikiListings.set(stackId, { status: 200, body: sourcesBody([await sourceRow(documentId)]) });

    const res = await retract(documentId, { stackId, upstream: false });

    assert.equal(res.status, 409);
    assert.deepEqual(res.body, {
      error: "document_not_ingested",
      message: `Document "${documentId}" has no ingest recorded in Stack "${stackId}"; there is nothing to retract`,
    });
    assert.deepEqual(await rows(documentId), [], "a refusal must not create a row either");
  });

  test("a foreign document is the ordinary 404, and ownership is answered before the gate", async () => {
    const stackId = freshStack("foreign");
    const documentId = await upload(INGESTED_BYTES, "ajeno.pdf", OTHER_TOKEN, OTHER);
    // A row EXISTS for it, so the gate would answer 409 if it were evaluated first —
    // which would confirm both that the document exists and that it was ingested.
    await record(documentId, stackId, "requested", OTHER);

    const res = await retract(documentId, { stackId, upstream: false });

    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { error: "not_found", message: "no such document" });
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("no x-stack-id is a 400: a retraction addresses one Stack, never a guess", async () => {
    const stackId = freshStack("nostack");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);

    const res = await retract(documentId, { stackId: null, upstream: false });

    assert.equal(res.status, 400);
    assert.deepEqual(res.body, {
      error: "invalid_stack_id",
      message: "send one x-stack-id header naming the Stack to retract from",
    });
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("with SOURCE_RETRACTION_ENABLED off it answers 503 retraction_disabled and performs nothing", async () => {
    const stackId = freshStack("disabled");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    wikiListings.set(stackId, { status: 200, body: sourcesBody([await sourceRow(documentId)]) });

    const res = await retract(documentId, { stackId, server: "disabled", upstream: false });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    // Its OWN code, additively: a flag an operator can turn on is not the wiki holding
    // nothing, and one code for both would make a client branch on a fact nobody checked.
    assert.equal(body.error, "retraction_disabled");
    assert.match(body.message, /SOURCE_RETRACTION_ENABLED/, "the message must name the variable");
    assert.doesNotMatch(body.message, /lists no source/i, "a flag is not a statement about the wiki");
    // A disabled deployment must not pretend a retraction happened.
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("with no INGEST_API_BASE_URL it answers 503 retraction_not_configured, naming the variable", async () => {
    const stackId = freshStack("noclient");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);

    const res = await retract(documentId, { stackId, server: "noClient", upstream: false });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "retraction_not_configured");
    assert.match(body.message, /INGEST_API_BASE_URL/, "the message must name the variable");
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("with no retraction wired at all: 503 retraction_not_configured, and nothing performed", async () => {
    const stackId = freshStack("unwired");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);

    const res = await retract(documentId, { stackId, server: "unconfigured", upstream: false });

    assert.equal(res.status, 503);
    assert.deepEqual(res.body, {
      error: "retraction_not_configured",
      message: "this deployment cannot retract sources: it has no ingest service configured",
    });
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("enabled, with the row that carries OUR capability path: 202, and the DELETE addresses its path", async () => {
    const stackId = freshStack("ok");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // THE SELECTION, end to end: the id is present and the `storagePath` carries the anchor
    // we built, so the row IS ours and its path is the identity the deletion addresses.
    const storagePath = await storedAt(documentId);
    wikiListings.set(stackId, {
      status: 200,
      body: sourcesBody([
        { documentId, storagePath, state: "compiled" },
        // A second, FOREIGN row on purpose: a selector that took the first row it saw, or
        // any row at all, would send this one.
        { documentId: "doc_otro", storagePath: "wiki/documentos/otro/otro.md", state: "compiled" },
      ]),
    });
    deleteAnswer = { status: 202, body: { deleted: true, jobId: RETRACT_JOB } };
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 202);
    assert.deepEqual(res.body, { jobId: RETRACT_JOB });
    assert.equal(deleteCalls.length, before + 1, "exactly one deletion");
    const sent = deleteCalls[before]!;
    assert.equal(sent.stackId, stackId);
    assert.equal(sent.identity, storagePath, "the row's own path, byte for byte");
    assert.equal(
      sent.rawPath,
      `/stacks/${stackId}/sources/${encodeURIComponent(storagePath)}`,
      "and it travelled as ONE encoded segment",
    );
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "retracted" }]);
  });

  test("an upstream 'nothing to retract' becomes 409 document_not_ingested, in the wiki's own words", async () => {
    const stackId = freshStack("upstream404");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    wikiListings.set(stackId, { status: 200, body: sourcesBody([await sourceRow(documentId)]) });
    const said = `no source "wiki/sources/informe.md" in Stack "${stackId}"`;
    deleteAnswer = { status: 404, body: { error: { code: "source_not_found", message: said } } };
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 409);
    // ONE client-visible code for "there was nothing to retract", and the upstream's
    // sentence preserved: it names the source, which ours cannot.
    assert.deepEqual(res.body, { error: "document_not_ingested", message: said });
    assert.equal(deleteCalls.length, before + 1);
    assert.deepEqual(
      await rows(documentId),
      [{ stack_id: stackId, last_status: "requested" }],
      "a deletion that did not happen must not be recorded as one",
    );
  });

  test("an upstream 404 that NAMES the missing source in its message is still our 409", async () => {
    const stackId = freshStack("upstream404msg");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    wikiListings.set(stackId, { status: 200, body: sourcesBody([await sourceRow(documentId)]) });
    // The marker spelled into a SENTENCE, with no recognisable code at all: the wiki's
    // word for the fact is what decides, not the envelope's shape.
    // The wiki's OWN sentence about ITS handle: the recogniser reads the wording, and it
    // names one source, singular, saying it is not there.
    const said = `Source "wiki/sources/informe.md" was not found in Stack "${stackId}"`;
    deleteAnswer = { status: 404, body: { error: { message: said } } };
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { error: "document_not_ingested", message: said });
    assert.equal(deleteCalls.length, before + 1, "exactly one deletion");
    assert.deepEqual(
      await rows(documentId),
      [{ stack_id: stackId, last_status: "requested" }],
      "a deletion that did not happen must not be recorded as one",
    );
  });

  test("an upstream 404 for an unknown ROUTE is not 'nothing to retract': 503, row untouched", async () => {
    const stackId = freshStack("upstream404route");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    wikiListings.set(stackId, { status: 200, body: sourcesBody([await sourceRow(documentId)]) });
    // A body of the kind an undeployed route answers with: it names the PATH it could not
    // match (plural `sources`), and says nothing about any source existing or not. Reading
    // this as the wiki's "nothing to retract" would tell the caller their data is not in
    // the wiki when nobody ever asked the wiki about it.
    deleteAnswer = {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: `Route DELETE:/stacks/${stackId}/sources/:identity not found`,
      },
    };
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "retraction_route_not_served");
    // The operator has to be able to act on it: the variable is the switch, and the
    // sentence states what this deployment does NOT do rather than mutating our data story.
    assert.match(body.message, /SOURCE_RETRACTION_ENABLED/, "the message must name the variable");
    assert.match(body.message, /does not offer/i, "it must state the deployment's gap");
    assert.doesNotMatch(
      body.message,
      /nothing to retract|not ingested|no ingest/i,
      "an unknown route is not evidence that there was nothing to retract",
    );
    // The route's own words are not forwarded: they describe a path, not the caller's source.
    assert.doesNotMatch(body.message, /Route DELETE/);
    assert.equal(deleteCalls.length, before + 1, "the deletion WAS attempted, once");
    assert.deepEqual(
      await rows(documentId),
      [{ stack_id: stackId, last_status: "requested" }],
      "a refusal that performed nothing must change nothing",
    );
  });

  test("an upstream 409 busy is our 409 busy: the wiki already has a mutation in flight", async () => {
    const stackId = freshStack("busy");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    wikiListings.set(stackId, { status: 200, body: sourcesBody([await sourceRow(documentId)]) });
    const said = "a compile for this Stack is running; the retraction was not applied";
    deleteAnswer = { status: 409, body: { error: { code: "busy", message: said } } };

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { error: "busy", message: said });
    assert.deepEqual(
      await rows(documentId),
      [{ stack_id: stackId, last_status: "requested" }],
      "a refused retraction leaves the state alone",
    );
  });

  test("no row carries our capability path: 503 source_identity_unresolved, and no identity is guessed", async () => {
    const stackId = freshStack("absent");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // The wiki answered, and every row is somebody ELSE's source: an id we do not hold and
    // a path carrying no anchor of ours. There is no identity to address, so nothing may be
    // sent — and what we say is about OUR SEARCH, never about the wiki's inventory, because
    // a capability path has no axis that could establish absence.
    wikiListings.set(stackId, {
      status: 200,
      body: sourcesBody([
        {
          documentId: "doc_otro",
          storagePath: "wiki/documents/doc_otro/s3cr3t-de-otro/otro.md",
          state: "compiled",
        },
      ]),
    });
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "source_identity_unresolved");
    assert.match(body.message, /our search of the source listing/);
    assert.match(body.message, /found no source we can tie to document/);
    assert.match(body.message, /does not establish/i);
    assert.match(body.message, /no deletion was sent/i);
    assert.doesNotMatch(body.message, claimsAbsence, "our search is not the wiki's inventory");
    assert.equal(deleteCalls.length, before, "no identity, no request");
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("a path whose id segment STARTS with ours does NOT match: whole segments, never substrings", async () => {
    const stackId = freshStack("nearmiss");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // ONE extra character in the id segment and nothing else different. A substring test
    // (`includes(documentId)`) would select this row and hand the wiki a handle for a file
    // that is not ours; the anchor is compared segment by segment, so it cannot.
    const nearMiss = {
      documentId: `${documentId}x`,
      storagePath: `wiki/documents/${documentId}x/s3cr3t-de-otro/informe.pdf`,
      state: "compiled",
    };
    wikiListings.set(stackId, { status: 200, body: sourcesBody([nearMiss]) });
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503, "a near miss is not an identity");
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "source_identity_unresolved");
    assert.doesNotMatch(body.message, claimsAbsence, "our search is not the wiki's inventory");
    assert.equal(deleteCalls.length, before, "nothing was deleted on a near miss");
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("an EMPTY listing does not establish absence either: 503 source_identity_unresolved", async () => {
    const stackId = freshStack("empty");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // The wiki answered 200 with no rows at all. On an ID axis that WOULD establish absence;
    // a capability path cannot, so the answer stays a fact about our search.
    wikiListings.set(stackId, { status: 200, body: sourcesBody([]) });
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "source_identity_unresolved");
    assert.match(body.message, /our search of the source listing/);
    assert.match(body.message, /does not establish/i);
    assert.doesNotMatch(body.message, claimsAbsence, "an empty search is not an empty wiki");
    assert.equal(deleteCalls.length, before, "no identity, no request");
  });

  test("two rows carrying ONE capability path are SWEPT, not refused (S8)", async () => {
    const stackId = freshStack("duplicates");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // Two ingests of the same document publish the same `storagePath` (the legacy duplicate
    // an old re-ingest left behind). The retract no longer refuses: rule D orders the set and
    // the sweep addresses every row so no ghost keeps serving the same capability path.
    const storagePath = await storedAt(documentId);
    wikiListings.set(stackId, {
      status: 200,
      body: sourcesBody([
        { documentId, storagePath, state: "compiled" },
        { documentId, storagePath, state: "compiling" },
      ]),
    });
    deleteAnswer = { status: 202, body: { deleted: true, jobId: RETRACT_JOB } };
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 202);
    assert.deepEqual(res.body, { jobId: RETRACT_JOB });
    assert.equal(deleteCalls.length, before + 2, "both duplicate rows are addressed");
    assert.deepEqual(
      deleteCalls.slice(before).map((call) => call.identity),
      [storagePath, storagePath],
      "in rule D order; identical paths are indistinguishable and both are swept",
    );
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "retracted" }]);
  });

  test("the wiki call FAILS (cause 1): 503 source_listing_unreachable, and absence is NOT claimed", async () => {
    const stackId = freshStack("unreachable");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // The transport dies: nothing was read, so nothing about the wiki's contents is known.
    wikiListings.set(stackId, "explode");
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    // Its own code, because this is a different fact from "the listing holds nothing".
    assert.equal(body.error, "source_listing_unreachable");
    // The sentence may only describe what WE did not get, and must say the absence is not
    // established — the whole defect was a sentence claiming the wiki lists nothing.
    assert.match(body.message, /could not reach/i);
    assert.match(body.message, /NOT established/);
    assert.doesNotMatch(body.message, /lists no source|no source in Stack|nothing to retract/i);
    assert.equal(deleteCalls.length, before, "no identity, no request");
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("the listing ANSWER cannot be read (cause 2): 503 source_listing_unreadable, and absence is NOT claimed", async () => {
    const stackId = freshStack("unreadable");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // A 200 whose body carries no collection this reader recognises: the answer arrived and
    // said nothing we can use, which is not an empty Stack.
    wikiListings.set(stackId, { status: 200, body: { unexpected: "shape" } });
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "source_listing_unreadable");
    assert.notEqual(
      body.error,
      "source_identity_unresolved",
      "an unread answer is not a search that found nothing",
    );
    assert.match(body.message, /could not be read as sources/i);
    assert.match(body.message, /NOT established/);
    // And the status it answered is carried, because it is all we actually know.
    assert.match(body.message, /answered 200/);
    assert.doesNotMatch(body.message, /lists no source|no source in Stack|nothing to retract/i);
    assert.equal(deleteCalls.length, before, "no identity, no request");
  });

  test("a row carrying OUR id but NO storage path: no identity, and no claim about the wiki", async () => {
    const stackId = freshStack("nopath");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // Our id, and no handle: an anchor we could not even test, which is the weaker claim
    // again — an empty path segment would name a collection, not a source.
    wikiListings.set(stackId, {
      status: 200,
      body: sourcesBody([{ documentId, storagePath: null, state: "compiled" }]),
    });
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "source_identity_unresolved");
    assert.match(body.message, /our search of the source listing/);
    assert.doesNotMatch(body.message, claimsAbsence, "a row we could not test is not an absence");
    assert.equal(deleteCalls.length, before, "no identity, no request");
  });

  test("re-ingesting a retracted document resets its state: no tombstone survives", async () => {
    const stackId = freshStack("reversible");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    wikiListings.set(stackId, { status: 200, body: sourcesBody([await sourceRow(documentId)]) });
    deleteAnswer = { status: 202, body: { deleted: true, jobId: RETRACT_JOB } };
    await retract(documentId, { stackId });
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "retracted" }]);

    // The reversal is the WRITE path's, asserted through it rather than by hand: the
    // next ingest of the same document in the same Stack is live again.
    const again = await store.recordIngest({
      documentId,
      stackId,
      userId: USER,
      jobId: "job_second",
      status: "requested",
    });
    assert.equal(again.lastStatus, "requested");
    assert.equal(again.jobId, "job_second");
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("the identity travels as ONE encoded path segment, slashes and spaces included", async () => {
    const stackId = freshStack("encoding");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // A real storage path: slashes AND a filename with a space. Sent raw, this addresses
    // four segments and one with a space, neither of which the wiki has. `capabilityPath`
    // percent-encodes the filename segment, so the handle itself already carries a `%`.
    const identity = await storedAt(documentId, "informe final.md");
    wikiListings.set(stackId, { status: 200, body: sourcesBody([await sourceRow(documentId, identity)]) });
    deleteAnswer = { status: 202, body: { deleted: true, jobId: RETRACT_JOB } };
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 202);
    const sent = deleteCalls[before]!;
    assert.equal(
      sent.rawPath,
      `/stacks/${stackId}/sources/${encodeURIComponent(identity)}`,
      "the path the DELETE carried, byte for byte",
    );
    assert.equal(sent.identity, identity, "and it decodes back to the wiki's own handle");
    assert.ok(!sent.rawPath.includes("/sources/wiki/"), "a raw slash would address a different source");
  });

  test("a row for ANOTHER Stack does not gate this one: the gate is (document, Stack)", async () => {
    const otherStack = freshStack("otherstack");
    const stackId = freshStack("thissstack");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, otherStack);

    const res = await retract(documentId, { stackId, upstream: false });

    assert.equal(res.status, 409);
    assert.equal((res.body as { error: string }).error, "document_not_ingested");
    assert.deepEqual(await rows(documentId), [{ stack_id: otherStack, last_status: "requested" }]);
  });
});

// ---------------------------------------------------------------------------
// S8 — the rule D sweep, runnable without Postgres (fake store + fake wiki)
// ---------------------------------------------------------------------------

describe("DocumentRetraction: rule D sweeps EVERY matching row (S8)", () => {
  const DOC_ID = "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
  const SECRET = "s3cr3t-sweep-value";
  const STACK_ID = "stack-sweep";
  const apiPath = (name: string) => `wiki/documents/${DOC_ID}/${SECRET}/${name}`;

  interface WikiAnswer {
    status: number;
    body: unknown;
  }

  const build = (options: { rows: unknown[]; deletes: WikiAnswer[]; filename?: string }) => {
    const deleteCalls: string[] = [];
    const logLines: string[] = [];
    let marked = 0;
    const retraction = new DocumentRetraction({
      client: {
        async listStackSources() {
          return { status: 200, body: { sources: options.rows } };
        },
        async deleteSource(_stackId: string, identity: string) {
          deleteCalls.push(identity);
          return options.deletes[deleteCalls.length - 1] ?? { status: 202, body: { jobId: "job_next" } };
        },
      },
      ingests: {
        async ingestFor() {
          return {
            documentId: DOC_ID,
            stackId: STACK_ID,
            userId: USER,
            jobId: "job_1",
            lastStatus: "requested",
            requestedAt: new Date(0),
            updatedAt: new Date(0),
          };
        },
        async markRetracted() {
          marked += 1;
        },
        async findOwned() {
          return { filename: options.filename ?? "informe.pdf" };
        },
      },
      enabled: true,
      log: (line: string) => logLines.push(line),
    });
    const run = () =>
      retraction.retract({
        documentId: DOC_ID,
        userId: USER,
        stackId: STACK_ID,
        secret: SECRET,
      });
    return { run, deleteCalls, logLines, markedCount: () => marked };
  };

  const expectHttpError = async (
    run: () => Promise<{ jobId: string }>,
    status: number,
    code: string,
  ): Promise<HttpError> => {
    let caught: unknown;
    try {
      await run();
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof HttpError, `expected an HttpError, caught ${String(caught)}`);
    const httpError = caught as HttpError;
    assert.equal(httpError.status, status);
    assert.equal(httpError.code, code);
    return httpError;
  };

  test("deletes EVERY matching row in rule D order and returns the first jobId", async () => {
    const { run, deleteCalls, logLines, markedCount } = build({
      rows: [
        // K1: the alive row goes first, even though its path sorts after the retired one.
        { documentId: DOC_ID, storagePath: apiPath("z.pdf"), sourceIdentity: "h-z", state: "compiled" },
        { documentId: DOC_ID, storagePath: apiPath("a.pdf"), sourceIdentity: "h-a", state: "retired" },
        { documentId: "doc_otro", storagePath: "wiki/documentos/otro/otro.pdf", state: "compiled" },
      ],
      deletes: [
        { status: 202, body: { deleted: true, jobId: "job_first" } },
        { status: 200, body: { deleted: true, jobId: "job_second" } },
      ],
    });

    const result = await run();

    assert.deepEqual(result, { jobId: "job_first" });
    assert.deepEqual(deleteCalls, [apiPath("z.pdf"), apiPath("a.pdf")], "rule D order, both rows");
    assert.equal(markedCount(), 1, "retracted is marked once after the sweep");
    assert.equal(logLines.length, 1, "one sweep log line");
    assert.match(logLines[0]!, /"deleted":2/);
    assert.equal(logLines[0]!.includes(SECRET), false, "the secret never reaches a log");
  });

  test("tolerates a 404 only AFTER at least one 2xx of the same sweep", async () => {
    const sharedPath = apiPath("same.pdf");
    const { run, deleteCalls, markedCount } = build({
      rows: [
        { documentId: DOC_ID, storagePath: sharedPath, state: "compiled" },
        { documentId: DOC_ID, storagePath: sharedPath, state: "compiled" },
      ],
      deletes: [
        { status: 202, body: { deleted: true, jobId: "job_first" } },
        { status: 404, body: { error: { code: "source_not_found", message: "no such source" } } },
      ],
    });

    const result = await run();

    assert.deepEqual(result, { jobId: "job_first" });
    assert.equal(deleteCalls.length, 2, "the duplicate identity was addressed twice");
    assert.equal(markedCount(), 1);
  });

  test("a FIRST DELETE 404 with the missing-source marker is reported as today (409) and marks nothing", async () => {
    const { run, deleteCalls, markedCount } = build({
      rows: [{ documentId: DOC_ID, storagePath: apiPath("a.pdf"), state: "compiled" }],
      deletes: [
        {
          status: 404,
          body: { error: { code: "source_not_found", message: 'no source "wiki/a.pdf" in Stack' } },
        },
      ],
    });

    const error = await expectHttpError(run, 409, "document_not_ingested");
    assert.match(error.message, /no source "wiki\/a\.pdf" in Stack/);
    assert.equal(deleteCalls.length, 1);
    assert.equal(markedCount(), 0, "a deletion that did not happen is never recorded");
  });

  test("a FIRST DELETE 500 is reported as 502 and marks nothing", async () => {
    const { run, markedCount } = build({
      rows: [{ documentId: DOC_ID, storagePath: apiPath("a.pdf"), state: "compiled" }],
      deletes: [{ status: 500, body: { detail: "boom" } }],
    });

    await expectHttpError(run, 502, "ingest_service_error");
    assert.equal(markedCount(), 0);
  });

  test("a LATER failure is reported and the partial sweep is logged, never hidden", async () => {
    const { run, deleteCalls, logLines, markedCount } = build({
      rows: [
        { documentId: DOC_ID, storagePath: apiPath("a.pdf"), state: "compiled" },
        { documentId: DOC_ID, storagePath: apiPath("z.pdf"), state: "compiled" },
      ],
      deletes: [
        { status: 202, body: { deleted: true, jobId: "job_first" } },
        { status: 500, body: { detail: "boom" } },
      ],
    });

    await expectHttpError(run, 502, "ingest_service_error");
    assert.deepEqual(deleteCalls, [apiPath("a.pdf"), apiPath("z.pdf")]);
    assert.equal(markedCount(), 0, "a half sweep is not recorded as a full retraction");
    assert.equal(logLines.length, 1, "the partial state is logged before the error is thrown");
    const line = logLines[0]!;
    assert.match(line, /"deleted":1/);
    assert.match(line, /"remaining":1/);
    assert.equal(line.includes(SECRET), false, "the secret never reaches a log");
  });

  test("retract sweeps K3 exact capability path before lexicographically earlier matching row (S3/S8)", async () => {
    const CAP = capabilityPath({ id: DOC_ID, secret: SECRET, filename: "informe.md" });
    const { run, deleteCalls, logLines, markedCount } = build({
      filename: "informe.md",
      rows: [
        { documentId: DOC_ID, storagePath: `/wiki${CAP}`, state: "compiled" },
        { documentId: DOC_ID, storagePath: CAP, state: "compiled" },
      ],
      deletes: [
        { status: 202, body: { deleted: true, jobId: "job_first" } },
        { status: 200, body: { deleted: true, jobId: "job_second" } },
      ],
    });

    const result = await run();

    assert.deepEqual(result, { jobId: "job_first" });
    assert.deepEqual(
      deleteCalls,
      [CAP, `/wiki${CAP}`],
      "the row whose path IS the built capability path goes first (K3)",
    );
    assert.equal(markedCount(), 1, "the sweep marks retracted once");
    assert.equal(logLines.length, 1);
    assert.match(logLines[0]!, /\[redacted\]/, "the logged path masks the capability secret");
    assert.equal(logLines[0]!.includes(SECRET), false, "the secret never reaches a log");
  });

  test("retract tolerates a second 404 only after a 2xx and never a first-404 (S8)", async () => {
    const sharedPath = apiPath("same.pdf");
    const twoRows = build({
      rows: [
        { documentId: DOC_ID, storagePath: sharedPath, state: "compiled" },
        { documentId: DOC_ID, storagePath: sharedPath, state: "compiled" },
      ],
      deletes: [
        { status: 202, body: { deleted: true, jobId: "job_first" } },
        { status: 404, body: { error: { code: "source_not_found", message: "no such source" } } },
      ],
    });

    const result = await twoRows.run();

    assert.deepEqual(result, { jobId: "job_first" });
    assert.equal(twoRows.deleteCalls.length, 2, "both identical rows were addressed");
    assert.equal(twoRows.markedCount(), 1, "the sweep that ended in a tolerated 404 marks retracted");

    const first404 = build({
      rows: [{ documentId: DOC_ID, storagePath: sharedPath, state: "compiled" }],
      deletes: [
        { status: 404, body: { error: { code: "source_not_found", message: "no such source" } } },
      ],
    });

    await expectHttpError(first404.run, 409, "document_not_ingested");
    assert.equal(first404.deleteCalls.length, 1, "the first-DELETE 404 is attempted once and reported");
    assert.equal(first404.markedCount(), 0, "a first-DELETE 404 marks nothing");
    assert.equal(first404.logLines.length, 1, "the failed sweep is logged");
    assert.match(first404.logLines[0]!, /\[redacted\]/, "the logged path masks the capability secret");
    assert.equal(first404.logLines[0]!.includes(SECRET), false, "the secret never reaches a log");
  });

  test("zero matches stays 503 source_identity_unresolved with the search sentence", async () => {
    const { run, deleteCalls } = build({
      rows: [{ documentId: "doc_otro", storagePath: "wiki/documentos/otro/otro.pdf", state: "compiled" }],
      deletes: [],
    });

    const error = await expectHttpError(run, 503, "source_identity_unresolved");
    assert.match(error.message, /our search of the source listing/);
    assert.match(error.message, /no deletion was sent/i);
    assert.equal(deleteCalls.length, 0, "no identity, no request");
  });
});

// ---------------------------------------------------------------------------
// S4 — the /documents linker, pure (run beside the sweep units so the whole
// resolution chain stays verifiable without Postgres)
// ---------------------------------------------------------------------------

describe("the /documents linker counts a row once and falls back on 2+ (S4)", () => {
  const HASH_A = "a".repeat(64);
  const HASH_B = "b".repeat(64);
  const row = (id: string, filename: string, sourceHash: string | null): WikiDocumentRow => ({
    id,
    filename,
    sourceHash,
  });

  test("a row satisfying BOTH links counts once, and 2+ linkable rows fall back to the filename rule", () => {
    const bothRows = [row("up-1", "a.md", HASH_A), row("up-9", "z.md", HASH_B)];
    assert.equal(
      selectLinkedUpstreamDocumentId(bothRows, { identityLink: HASH_A, docLink: "up-1" }),
      "up-1",
      "up-1 satisfies source_hash == identityLink AND id == docLink: ONE linkable row",
    );

    const twoLinkable = [row("up-1", "a.md", HASH_A), row("up-2", "b.md", HASH_B)];
    assert.equal(
      selectLinkedUpstreamDocumentId(twoLinkable, { identityLink: HASH_A, docLink: "up-2" }),
      undefined,
      "up-1 matches by hash and up-2 by id: 2+ linkable rows never pick",
    );
    const decided = resolveUpstreamDocumentSelection(
      { id: "bff-id", filename: "b.md", contentHash: null },
      { identityLink: HASH_A, docLink: "up-2" },
      twoLinkable,
    );
    assert.equal(decided.via, "filename", "the filename fallback decides over the same rows");
    assert.deepEqual(decided.selection, { outcome: "resolved", documentId: "up-2" });
  });
});
