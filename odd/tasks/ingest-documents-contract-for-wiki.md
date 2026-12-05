# How the wiki consumes our documents, and what blocks it

Artifact for the `llm-wiki-compiler` Manager. Repo `AgentDocumentor`, `main` HEAD `1149995`.
Every claim carries `path:line` read at that commit, or says `NOT MEASURED`. Line numbers are
the ones at HEAD.

## (a) Endpoints, both directions

**Hop 1 — the UI's**: browser → our server (served through the web origin).
- `API base` — `web/src/lib/api.ts:129`: `this.baseUrl = options.baseUrl ?? "/api";`
- `POST /ingest/jobs`, body carries `source` | `documentId`, `compile`, `stackId` —
  `web/src/lib/api.ts:293` : `"/ingest/jobs",`
- The browser's proxy prefix is `/api/`, so the wire is `POST /api/ingest/jobs` at the origin
  and `POST /ingest/jobs` at the router.

**Hop 2 — ours → wiki** (server-side only; the browser never reaches it) —
`server/src/api/ingest-routes.ts:252`: `router.post("/ingest/jobs", async (ctx) => {`, then
`server/src/ingest/client.ts:112`: ``return this.request("POST", `/api/ingest${stackQuery(input.stackId)}`, {``
with `server/src/ingest/client.ts:113`: `source: input.source,` (plus `async: true`, `compile`).

**Hop 3 — the wiki → our server**: it FETCHES the `source` URL we hand it.
- `server/src/api/ingest-routes.ts:320-322`: ``const url = await resolver.urlFor(target.documentId, ctx.userId);``
  then ``input = { source: url, compile: target.compile, stackId: target.stackId };``
- The URL is built from `PUBLIC_BASE_URL` + `capabilityPath` —
  `server/src/main.ts:361`: ``return `${config.publicBaseUrl}${capabilityPath(found)}`;``
- `server/src/api/document-routes.ts:102`:
  ``return `/documents/${document.id}/${document.secret}/${encodeURIComponent(document.filename)}`;``
- That the wiki then FETCHES it is their behaviour; our file states the premise —
  `server/src/api/document-routes.ts:12-13`: "The ingest service understands REFERENCES, not
  bytes: a URL it can fetch or a path it can read".
- Handler: `server/src/api/document-routes.ts:231`: `router.get("/documents/:id/:secret/:filename", async (ctx) => {`

**Wiki read/delete of its own sources** —
`server/src/ingest/client.ts:167`: ``return this.request("GET", `/stacks/${encodeURIComponent(stackId)}/sources`);``
and `server/src/ingest/client.ts:194`: `` `/stacks/${encodeURIComponent(stackId)}/sources/${encodeURIComponent(source)}`, ``
(method `DELETE`, `client.ts:191-195`).

## (b) Exact request/response shape

| hop | method + path | query | body keys | response fields we READ |
| --- | --- | --- | --- | --- |
| UI → us | `POST /api/ingest/jobs` | none | `source: string` \| `documentId: string` (exactly one), `compile: boolean`, `stackId?: string` | `jobId` then `id` — `web/src/lib/api.ts:702-708` |
| us → wiki | `POST /api/ingest?stackId=` | `stackId` only when non-blank (`client.ts:329-332`) | `source: string`, `async: true` (forced), `compile: boolean` | `jobId`, `status`, `stage`, `ingest`, `compile` — `web/src/lib/ingest.ts:315-321` |
| us → wiki | `GET /stacks/:id/sources` | none (id is a path segment) | none | `documentId`/`document_id`, `storagePath`/`storage_path`, `sourceIdentity`/`source_identity`, `state` — `server/src/api/document-ingest-state.ts:274-280` |
| us → wiki | `DELETE /stacks/:id/sources/:identity` | none | none | status only |
| wiki → us | `GET /documents/:id/:secret/:filename` | none | none | raw bytes |

Capability GET — response headers we send, `server/src/api/document-routes.ts:238-245`:
```ts
    ctx.res.writeHead(200, {
      "content-type": found.contentType,
      "content-length": found.content.length,
      "cache-control": "no-store",
      "content-disposition": `inline; filename="${sanitizeFilename(found.filename)}"`,
```
Failure modes: the two are indistinguishable by design —
`server/src/api/document-routes.ts:227-229`: "A wrong secret and an unknown id answer
identically so the pair cannot be probed one half at a time"; both raise
`document-routes.ts:233`: `if (!found) throw new HttpError(404, "not_found", "no such document");`
and the router renders it as JSON — `server/src/http/router.ts:134`:
`sendJson(res, error.status, { error: error.code, message: error.message });`

## (c) Identity

- **`stackId` in QUERY** for the `/api/*` family: `server/src/ingest/client.ts:331`:
  ``return trimmed ? `?stackId=${encodeURIComponent(trimmed)}` : "";``
- **`stackId` in the PATH** for the `/stacks/*` family, and the split is deliberate:
  `server/src/ingest/client.ts:178-180`: "this is the service's own Stack RESOURCE
  (`/stacks/*`), whose routes take the id in the path, while `stackQuery` belongs to the
  ingest job API (`/api/ingest/*`)".
- **Documents** are `<id>/<secret>/<filename>` — `server/src/api/document-routes.ts:102` above.
  The secret, not the filename, is the discriminator: `document-routes.ts:21-23` — "The id
  alone is not enough (it is guessable-ish and appears in UIs); the 32-byte secret is what
  makes holding the link equivalent to permission".
- The filename is semantic, not decorative — `document-routes.ts:35`: "The service routes by
  FILE EXTENSION, not by content type".

## (d) Non-markdown content

- Upload capture, header-derived, parameters stripped, blank → `application/octet-stream` —
  `server/src/api/document-routes.ts:157-159`:
  ```ts
    const header = ctx.req.headers["content-type"];
    const contentType =
      typeof header === "string" && header.trim() ? header.split(";")[0]!.trim() : "application/octet-stream";
  ```
- Schema default — `server/src/db/migrations/003_documents.sql:33`:
  `  content_type  text NOT NULL DEFAULT 'application/octet-stream',`
- The served type NEVER derives from the URL filename — `server/src/api/document-routes.ts:235-237`:
  `// Serve the STORED name, not the requested one: the URL is only a handle, and`
  `// trusting its last segment would let a caller relabel the content type of`
  `// bytes the ingest service is about to parse.`
- No sniffing and no extension→MIME map exists: the response writes `found.contentType`
  (`document-routes.ts:239`) and nothing else.
- `X-Content-Type-Options: nosniff` is absent: `grep -rn "nosniff" server/src/` → no output,
  and the same grep over the whole repository (minus `node_modules`/`.git`) → no output.

## (e) What exists vs what is missing — THE CRUX

**The capability path has no `/api/` prefix** — `server/src/api/document-routes.ts:102` above.
**nginx proxies only `/api/`** — `web/nginx.conf:14`: `  location /api/ {`
**and everything else is the SPA** — `web/nginx.conf:9-11`:
```
  location / {
    try_files $uri $uri/ /index.html;
  }
```
Consequence, from those two blocks alone: a fetch of `/documents/<id>/<secret>/<name>` **on the
web origin** matches `location /`, is served `/index.html` as `text/html`, and never reaches
`document-routes.ts:231`. No `location /documents` exists anywhere in our deployment files
(`grep -rn documents deploy/ docker-compose.prod.yml web/nginx.conf` → no output).

**But the shipped origin is not the web origin.** `PUBLIC_BASE_URL` is the capability origin:
- `docker-compose.prod.yml:131`: `      PUBLIC_BASE_URL: ${PUBLIC_BASE_URL:-http://server:8080}`
- `docker-compose.yml:75`: same default.
- `deploy/env.prod.example:118-120`: "PUBLIC_BASE_URL is an origin the INGEST SERVICE reaches
  THIS server at. It is handed out as a capability URL, so localhost or the browser's origin
  would name the wrong process."
- `README.md:103`: "Origin the ingest service reaches THIS server at, e.g. `http://server:8080`".

`server` publishes no port — `docker-compose.prod.yml:208`: `    # No published port: only the
web container reaches the API.` — and joins `internal` plus `wiki-link`
(`docker-compose.prod.yml:215-217`). `web` publishes one loopback port
(`docker-compose.prod.yml:226-228`, `"127.0.0.1:8088:80"`). So the capability URL reaches the
handler when `PUBLIC_BASE_URL` names a container-reachable address (the shipped default), and is
shadowed by `index.html` **only** when it names the web origin. **The assignment's premise that
the shadowing is unavoidable by configuration is contradicted by the four lines above.**

Whether the wiki's container resolves `server`/joins `wiki-link` is `NOT MEASURED — their
repository, not read`.

**What exists on the wiki side**: only its published contract. `docs/finding-questions-contract.md`
at its `main` (doc commit `3c165d0a`), lines 13-15:

> **Out of scope, said because a reader will look for it there.** The findings page of a wiki ingest
> job's payload does not carry either field of this contract. A consumer that reads findings from a job
> record has no questions and no token, and this document does not claim otherwise.

Anything else about the wiki's internals: `NOT MEASURED — their repository, not read`.

## (f) The minimal patch, and whose

1. **OURS (nginx), only for a web-origin `PUBLIC_BASE_URL`.** Insert before `location /` at
   `web/nginx.conf:9`, so longest-prefix wins over the SPA:
   ```nginx
   location /documents/ {
     proxy_pass http://server:8080/documents/;
   }
   ```
   Applicable region, `web/nginx.conf:8-11` as it stands:
   ```
     # The client is a single page: unknown paths are handled by the app, not 404s.
     location / {
       try_files $uri $uri/ /index.html;
     }
   ```
   `/documents/` is unauthenticated by design (`document-routes.ts:21-32`): this widens an
   existing capability surface to the public origin — say that out loud before merging.
2. **THEIRS: nothing required, per what we can read.** The wiki only has to accept a `source`
   that is an absolute URL — `server/src/api/ingest-routes.ts:322` sends exactly that — and our
   served type is `text/markdown`, `text/x-markdown` or `application/octet-stream` depending on
   what the uploader declared (`document-routes.ts:157-159`), never inferred. No requirement on
   their side is invented here.
3. **Which unblocks the failing ingest: `NOT MEASURED`.** No file in this repo records that
   failure, and the shipped configuration already bypasses nginx. If the failing deployment sets
   `PUBLIC_BASE_URL` to the web origin, item 1 unblocks it; if it sets it to
   `http://server:8080`, nginx is not involved and the cause is elsewhere.

## Not verified

- The wiki fetching our capability URL at all — read only its published contract sentence above.
- The wiki's container network membership and name resolution for `server` — their repository.
- That any live ingest actually failed, and with which URL — no artifact here records it.
- Whether production `PUBLIC_BASE_URL` is currently the web origin — `deploy/env.prod.example`
  is a template; the operator's `.env` was not read.
- The `nosniff` absence is a grep result at HEAD; a reverse proxy outside this repo could add it.

## Decision taken: option 1 — the ingest service reaches `server` directly

The human confirmed the topology this document could not measure: **the wiki's ingest service runs
on the same host and docker as AgentDocumentor**, so it reaches our server over the container
network. That decides the question in favour of option 1, and the public `/documents/` route is
deliberately **NOT added** — `web/nginx.conf` keeps only `location /api/` and the SPA fallback.

- **The origin is configuration, not code.** `PUBLIC_BASE_URL=http://server:8080`
  (`docker-compose.prod.yml:131`, `docker-compose.yml:75`) is the existing default and stays
  env-overridable (`server/src/config.ts:144` `parsePublicBaseUrl`); nothing hardcodes a document
  host. Documents therefore never leave the internal network.
- **It has exactly one source.** `capabilityPath` (`server/src/api/document-routes.ts:101`) builds
  the path only; the origin is concatenated from `config.publicBaseUrl` in the two places that hand
  a URL out (`main.ts:361`, `document-routes.ts:187`). The web client composes no capability URL
  at all — its document calls go through `baseUrl = "/api"` (`web/src/lib/api.ts:129`).
- **The decision can flip back without a revert.** Choosing the web origin again is a one-line
  `PUBLIC_BASE_URL` change to the web host plus the `location /documents/` block; nothing in the
  server assumes a particular origin.

Remaining risk, deliberately left open: the handler sets no `X-Content-Type-Options` and may serve
`application/octet-stream` (`document-routes.ts:157-159`), so a browser may sniff those bytes.
That is **item 2, in its own unit** — it is not a prerequisite for this decision and is not
smuggled in here.

Superseded: option 2 (a public `/documents/` route on the web origin) was applied in `d67943f` and
reverted once the same-host topology was confirmed.
