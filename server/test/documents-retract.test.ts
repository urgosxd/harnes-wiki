import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { createDatabase, type Database } from "../src/db/pool.ts";
import { migrate } from "../src/db/migrate.ts";
import { DocumentStore } from "../src/db/document-store.ts";
import { registerDocumentRoutes } from "../src/api/document-routes.ts";
import { DocumentRetraction } from "../src/api/document-retraction.ts";
import { IngestClient } from "../src/ingest/client.ts";
import { createRouter } from "../src/http/router.ts";
import { createAuthenticator } from "../src/http/auth.ts";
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

/** The wiki's own handle for a source, which is what a retraction addresses. */
const STORAGE_PATH = "wiki/sources/informe.md";
const RETRACT_JOB = "ing_retract_1";

/** The bytes one upload holds, and the digest the wiki publishes for them. */
const INGESTED_BYTES = Buffer.from("%PDF-1.4 retractable content");
const INGESTED_HASH = createHash("sha256").update(INGESTED_BYTES).digest("hex");

const listingBody = (rows: WikiRow[]) => ({ documents: rows });

interface WikiRow {
  source_hash: string;
  ingested_at: string | null;
  storage_path: string | null;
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

      const listing = /^\/stacks\/([^/]+)\/documents$/.exec(url);
      if (listing) {
        const stackId = decodeURIComponent(listing[1]!);
        listingCalls.push(stackId);
        const answer = wikiListings.get(stackId);
        if (answer === undefined) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(listingBody([])));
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

  /** The wiki row that describes these bytes, with the identity a retraction needs. */
  const wikiRow = (storagePath = STORAGE_PATH): WikiRow => ({
    source_hash: INGESTED_HASH,
    ingested_at: "2026-09-21T10:00:00.000Z",
    storage_path: storagePath,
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
    wikiListings.set(stackId, { status: 200, body: listingBody([wikiRow()]) });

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
    wikiListings.set(stackId, { status: 200, body: listingBody([wikiRow()]) });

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

  test("enabled, with a matching wiki row: 202 with the job id, and the row becomes retracted", async () => {
    const stackId = freshStack("ok");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    wikiListings.set(stackId, { status: 200, body: listingBody([wikiRow()]) });
    deleteAnswer = { status: 202, body: { deleted: true, jobId: RETRACT_JOB } };
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 202);
    assert.deepEqual(res.body, { jobId: RETRACT_JOB });
    assert.equal(deleteCalls.length, before + 1, "exactly one deletion");
    const sent = deleteCalls[before]!;
    assert.equal(sent.stackId, stackId);
    assert.equal(sent.identity, STORAGE_PATH);
    assert.equal(sent.rawPath, `/stacks/${stackId}/sources/${encodeURIComponent(STORAGE_PATH)}`);
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "retracted" }]);
  });

  test("an upstream 'nothing to retract' becomes 409 document_not_ingested, in the wiki's own words", async () => {
    const stackId = freshStack("upstream404");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    wikiListings.set(stackId, { status: 200, body: listingBody([wikiRow()]) });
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
    wikiListings.set(stackId, { status: 200, body: listingBody([wikiRow()]) });
    // The marker spelled into a SENTENCE, with no recognisable code at all: the wiki's
    // word for the fact is what decides, not the envelope's shape.
    const said = `Source "${STORAGE_PATH}" was not found in Stack "${stackId}"`;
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
    wikiListings.set(stackId, { status: 200, body: listingBody([wikiRow()]) });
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
    wikiListings.set(stackId, { status: 200, body: listingBody([wikiRow()]) });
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

  test("no wiki row holds our content hash: 503 source_retraction_unavailable, and no identity is guessed", async () => {
    const stackId = freshStack("nohash");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // The wiki answered, and its only row describes DIFFERENT bytes. There is no
    // identity to address, so nothing may be sent: an empty path segment would name a
    // collection, not a source.
    wikiListings.set(stackId, {
      status: 200,
      body: listingBody([
        {
          source_hash: createHash("sha256").update("otras cosas").digest("hex"),
          ingested_at: "2026-09-21T10:00:00.000Z",
          storage_path: "wiki/sources/otro.md",
        },
      ]),
    });
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    // CAUSE 4 of the split: the listing WAS read, and it holds no source for our bytes.
    // This is the ONE cause where that sentence is a fact rather than a guess.
    assert.equal(body.error, "source_retraction_unavailable");
    assert.match(
      body.message,
      /lists no source in Stack .* that holds the content of document/,
      "the sentence is earned here, and only here",
    );
    assert.equal(deleteCalls.length, before, "no identity, no request");
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("a wiki row with a `sha256:` prefixed hash does NOT match: the refusal is pinned, not guessed", async () => {
    const stackId = freshStack("prefixed");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // THE SAME BYTES, the same hex, and the wiki's own spelling with its algorithm prefix.
    // Stripping the prefix would make this match and the retraction would "succeed" — by a
    // rule this side invented. That is why the comparison is left exactly as it is: the
    // durable fix is a PUBLISHED identity both sides agree on, not a smarter guess here, and
    // a guess that succeeds looks exactly like an identity on every screen that reads it.
    wikiListings.set(stackId, {
      status: 200,
      body: listingBody([
        { source_hash: `sha256:${INGESTED_HASH}`, ingested_at: null, storage_path: STORAGE_PATH },
      ]),
    });
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503, "no normalisation: the prefixed hash is not an identity we hold");
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "source_retraction_unavailable");
    assert.match(body.message, /lists no source in Stack/, "absence is what we report");
    assert.equal(deleteCalls.length, before, "nothing was deleted on a guessed identity");
    assert.deepEqual(await rows(documentId), [{ stack_id: stackId, last_status: "requested" }]);
  });

  test("an EMPTY listing (cause 3) answers 503 source_retraction_unavailable, and says it is empty", async () => {
    const stackId = freshStack("empty");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    // The wiki answered 200 with no rows at all: the Stack really holds nothing.
    wikiListings.set(stackId, { status: 200, body: listingBody([]) });
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "source_retraction_unavailable");
    assert.match(body.message, /lists no source in Stack .* that holds the content of document/);
    assert.doesNotMatch(body.message, /NOT established/);
    assert.equal(deleteCalls.length, before, "no identity, no request");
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
    assert.match(body.message, /could not be read as sources/i);
    assert.match(body.message, /NOT established/);
    // And the status it answered is carried, because it is all we actually know.
    assert.match(body.message, /answered 200/);
    assert.doesNotMatch(body.message, /lists no source|no source in Stack|nothing to retract/i);
    assert.equal(deleteCalls.length, before, "no identity, no request");
  });

  test("a row that HOLDS our bytes but names no storage path: no identity, and no false claim", async () => {
    const stackId = freshStack("nopath");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    wikiListings.set(stackId, {
      status: 200,
      body: listingBody([{ source_hash: INGESTED_HASH, ingested_at: null, storage_path: null }]),
    });
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 503);
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "source_retraction_unavailable");
    // The source IS listed: an empty path segment would name a collection, not a source.
    assert.match(body.message, /lists a source in Stack .* holding the content of document/);
    assert.match(body.message, /names no storage path/);
    assert.equal(deleteCalls.length, before, "no identity, no request");
  });

  test("re-ingesting a retracted document resets its state: no tombstone survives", async () => {
    const stackId = freshStack("reversible");
    const documentId = await upload(INGESTED_BYTES);
    await record(documentId, stackId);
    wikiListings.set(stackId, { status: 200, body: listingBody([wikiRow()]) });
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
    // A real storage path with a slash AND a space. Sent raw, this addresses three
    // segments and one with a space, neither of which the wiki has.
    const identity = "wiki/sources/informe final.md";
    wikiListings.set(stackId, { status: 200, body: listingBody([wikiRow(identity)]) });
    deleteAnswer = { status: 202, body: { deleted: true, jobId: RETRACT_JOB } };
    const before = deleteCalls.length;

    const res = await retract(documentId, { stackId, upstream: true });

    assert.equal(res.status, 202);
    const sent = deleteCalls[before]!;
    assert.equal(sent.rawPath, `/stacks/${stackId}/sources/wiki%2Fsources%2Finforme%20final.md`);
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
