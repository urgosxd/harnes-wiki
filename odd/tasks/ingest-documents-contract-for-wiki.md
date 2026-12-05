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

## Decision taken: option 2 — serve capability documents through the web origin

Two candidate paths to let the ingest service fetch our capability URL existed. This one was
chosen and applied in `web/nginx.conf`:

- **Option 1 (rejected) — rely on the shared container network.** It required proving the wiki
  actually joins `wiki-link` and resolves `server` by that name. It does not hold: `wiki-link` is
  `docker-compose.prod.yml:246-248` `external: true` — created by `llm-wiki-compiler`'s
  `docker-compose.hub.yml`, not by this stack — and no service other than `server` participates in
  it from this repo (`docker-compose.prod.yml:215-217`). The wiki's membership stays
  `NOT MEASURED — their repository, not read`, and a network this repo does not create cannot be
  assumed. The shipped `PUBLIC_BASE_URL=http://server:8080` depends entirely on that assumption.
- **Option 2 (chosen) — reach our server through the web origin.** `location /documents/` in
  `web/nginx.conf` proxies to `http://server:8080` with NO trailing slash, so the full URI
  `/documents/<id>/<secret>/<filename>` arrives at the handler unchanged. A trailing slash would
  rewrite the matched prefix away and 404 the route.

The new location carries three mandatory guards, because widening this surface to the public origin
without them trades an outage for a leak:

1. `add_header X-Content-Type-Options nosniff always;` — the handler's responses carry no such
   header (`grep -rn "nosniff|X-Content-Type" server/src` is empty at this commit) and it serves
   `application/octet-stream` for declared uploads, which a browser may otherwise sniff into HTML.
2. `access_log off;` — the path carries a per-document secret and nginx cannot redact one segment
   of `$uri`. **The leak was ACTIVE before this change**: with no `access_log` directive the
   default `combined` format wrote every capability URL — secret included — to the log. The error
   log is deliberately left on so real proxy failures stay debuggable; default error lines can
   contain the URI, so their readers must be restricted.
3. `add_header Cache-Control "private, no-store" always; autoindex off;` — never cache or list a
   capability response.

Not covered by this change: the server's own request path, and any external reverse proxy in front
of `web` (caddy), may still log the URI. Both are outside `web/nginx.conf`.
