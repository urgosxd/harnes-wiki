# The post-ingest verification that does not exist

Design only. No code, no type changes. Repo `AgentDocumentor`, `main` HEAD `6dada2f`.
Every `path:line` below was read at that commit; anything not readable from the files is
`NOT VERIFICABLE` / `NOT VERIFICADO`, and says so in place.

## 1) The endpoint's REAL contract (observational)

We send exactly this — `server/src/ingest/client.ts:112-116`:

```ts
    return this.request("POST", `/api/ingest${stackQuery(input.stackId)}`, {
      source: input.source,
      async: true,
      compile: input.compile,
    });
```

`stackQuery` — `server/src/ingest/client.ts:329-332` — and our own `stackId` normalisation,
`server/src/api/ingest-routes.ts:136-139`:

```ts
  const stackId =
    typeof parsed.stackId === "string" && parsed.stackId.trim().length > 0
      ? parsed.stackId.trim()
      : undefined;
```

| input we send | if the service HONOURS it, we can observe | if it IGNORES it, we can observe |
| --- | --- | --- |
| `source` (`client.ts:113`; built as a capability URL, `document-routes.ts:101-103`, passed at `ingest-routes.ts:320-322`) | the wiki's own row for the fetch carries OUR path as `storage_path` — that column "IS the capability URL we built at ingest" (`document-ingest-state.ts:29-33`), read by `readWikiSources` (`document-ingest-state.ts:298-300`) | no row for that path (the fetch failed), or a row whose `storagePath` is not our capability path. We never learn WHICH: no echo of `source` comes back (`client.ts:60-66` carries `jobId`/`status`/`stage`/`ingest`/`compile` only) |
| `compile` (`client.ts:115`) | `compile.status` reaches a settled value the UI already distinguishes — `SETTLED_COMPILE = ["succeeded","busy","failed","skipped"]` (`web/src/lib/ingest.ts:100-101`) | `compile.status` stays `skipped`/absent while `ingest.status` completes. **This is the ONLY signal**: nothing echoes our `compile` boolean back. The settle set for `ingest.status` is its neighbour `web/src/lib/ingest.ts:97-98` (the `:98` in the brief is `ingest.status`, not `compile.status`) |
| `async` — forced, never forwarded from the caller (`client.ts:96-100`: "Without it the endpoint runs the whole pipeline inside the response and blocks for minutes") | a prompt `202` with a job identity; `AcceptedJob` (`client.ts:60-66`) then pollable snapshots | the `POST` itself blocks for minutes and the 10 s `timeoutMs` (`client.ts:89`) fires — observable as a hung/timed-out start, NOT as a flag anywhere in a payload |
| `?stackId=` in the QUERY (`client.ts:112`, `:329-332`, trimmed at `ingest-routes.ts:136-139`) | rows land in THAT Stack: our `content_hash` matches a `source_hash` read from `GET /stacks/:id/documents` (`document-ingest-state.ts:166-180`) | rows land in the service's bound Stack: the same hash is readable under a different Stack, or under none. A well-formed unknown id is accepted with `202` and writes no row (`ingest-routes.ts:257-263`) |

Observational conclusion: honouring and ignoring are distinguishable **only** through
`compile.status` (`web/src/lib/ingest.ts:100-101`), through latency, and through the wiki's own
rows — never through any echo of our input. No response we read returns `source`, `async`,
`compile` or `stackId` (`client.ts:60-66`; `web/src/lib/ingest.ts:315-321`).

## 2) The minimal post-ingest verification (does not exist today)

Two independent checks, both cheap, both from data we already hold.

| | **Check A — serving integrity** (we serve what we stored) | **Check B — ingest integrity** (the wiki stored what we published) |
| --- | --- | --- |
| what it does | fetch the capability URL, compare response `content-type` + `content-length` to the stored row | compare our `content_hash` to the wiki's `source_hash` for the matching row |
| URL / column | built at `document-routes.ts:101-103`; handler writes headers at `document-routes.ts:238-246` (`"content-type": found.contentType`, `"content-length": found.content.length`) | ours: `documents.content_hash` (`migrations/007_document_ingest_state.sql:51`, selected at `document-store.ts:227`, mapped at `:145`) |
| the stored side | `documents` row: `content_type` + `bytes` (`migrations/003_documents.sql:33-34`, selected `document-store.ts:227`, mapped `:141-142`, read back by `findByCapability` `document-store.ts:244-254`) | theirs: `source_hash` per row, via `readWikiRows` (`document-ingest-state.ts:166-183`, field at `:174-175`) |
| PROVES | the bytes at that URL are answering as the type and length we stored — catches the exact failure class the human hit: a capability URL answering `text/html` instead of the uploaded type (mechanism already documented at `odd/tasks/ingest-documents-contract-for-wiki.md:100-111`; served type never derives from the URL filename, `document-routes.ts:235-237`) | the wiki's compiled source claims the same content identity we published |
| does NOT prove | that the wiki fetched it, nor that it parsed it — a correct response to a request nobody made is still `verified` for serving | that the REPRESENTATION was right: a hash match says nothing about `content_type`, so it cannot see the incident class at all |
| data source | `findByCapability` (`document-store.ts:244-254`) + one HTTP GET | `documents.content_hash` + `readWikiRows` (`document-ingest-state.ts:174-180`) |
| cost | **ONE request from our server at verification time**, no new dependency, one new failure mode (the request can fail: unreadable → `not-verifiable`, never `mismatch`) | **ZERO extra requests** when the Stack listing is already cached per Stack (`document-ingest-state.ts:60-70`); no new dependency; no new failure mode beyond the listing already being read |

**HARD RULE for Check B.** The two hashes may be computed over DIFFERENT preimages — the same
column already carried two producers' preimages (`document-ingest-state.ts:35-39`), and the
module refuses even the `sha256:` prefix normalisation so a guess never becomes a match
(`:212-224`). Therefore a hash mismatch is **NOT** proof of a bad ingest. Both present and
comparable → compare. Otherwise → `not-verifiable` with the reason. **NEVER a false mismatch.**

**Rejected alternatives, with cost.** Byte-length or prefix comparison against the wiki: rejected
because the wiki publishes neither (`readWikiRows` reads only `source_hash`, `ingested_at`,
`storage_path` — `document-ingest-state.ts:174-180`). Re-fetching the wiki row body: rejected
because no such endpoint was measured (`GET /stacks/:id/documents` `client.ts:147-148` and
`GET /stacks/:id/sources` `client.ts:166-167` are the only listings we call). Rejected for lack of a published field, not elegance.

## 3) What CANNOT be verified, and why — `NOT VERIFICABLE`

| field | exists (in anything we read)? | consequence |
| --- | --- | --- |
| `content_type` | **NO** — absent from both published listings we read (`document-ingest-state.ts:174-180`, `:298-301`). Whether the wiki records it internally is `NOT VERIFICABLE` from this repo | the mismatch that caused this incident is invisible from the stored row: we cannot compare their notion of the type, nor see what they parsed it as |
| `final_url` | **NO** — same listings, same absence; `NOT VERIFICABLE` | a redirect cannot be detected: a fetch that landed somewhere else is indistinguishable from one that did not |
| `fetched_at` | **NO** — only `ingested_at` is published (`document-ingest-state.ts:178`), which dates the ingest, not the fetch | staleness cannot be dated: "fetched long ago" and "never fetched" answer the same |

Consequence, in one line: the ONLY way to detect the incident class today is Check A, because it
observes the representation from OUR OWN HTTP response, not from their data.

## 4) The state the user sees when verification fails

Named with vocabulary the codebase already owns: `known` / `current` / absent key
(`document-ingest-state.ts:49-58`, `:114-127`), and `absent` / `unreadable`
(`web/src/lib/ingest.ts:577-578`, `:715-716`, `:840`).

| arm | carries | renders as | maps to existing vocabulary |
| --- | --- | --- | --- |
| `verified` | nothing extra | verified — no alarm | `current: true`, `known: true` (`document-ingest-state.ts:551-559`) |
| `mismatch` | WHICH check failed (**A** = serving, **B** = ingest) + both observed values (e.g. served `text/html` vs stored `application/pdf`; or our hash vs their `source_hash`) | a mismatch, always attributable to one named check | a sharper `current: false`: today `:553-558` can only say "no row matched", never which question failed |
| `not-verifiable` | WHY: the missing published field (§3) or the unreadable answer | not verified — **NOT** a failure | `known: false` with NO `current` key (`document-ingest-state.ts:549-551`): "an answer unknown, not negative" |

Rules: never silent; never rendered as the same thing as `verified`; `not-verifiable` must not read
as a failure. The omission style is already the precedent — the key is built conditionally rather
than set to `null` so "a UI told `current: false` renders 'not ingested', which is a statement about
the user's data that nothing verified" (`document-ingest-state.ts:55-58`) cannot be written by
accident.

**Where a reason/message field enters — HERE, and only here.** It is a consequence of the
verification (it exists because a check ran and disagreed), explicitly NOT a general channel for
errors that never occurred. It is **NOT** any of the four declared-but-never-read members, all of
which stay exactly as they are:

- `statusReason?: { reason: string; kind: "observed" | "derived" }` — `web/src/lib/ingest.ts:296`: "Declared from the contract and not read here yet".
- `stalledSince?: string` — `web/src/lib/ingest.ts:304`: "Declared and NOT read here, in particular not by the stall check".
- `abandonedAt?: string` — `web/src/lib/ingest.ts:311`: "Declared and not read: … this module has no verdict that uses the field yet".
- `startedAt?: string` — `web/src/lib/ingest.ts:212`: "Declared by the contract and NEVER written".

None of them is repurposed, and the new field does not pre-empt the producer's pending answer on
what those four should mean: it answers a different question (did verification run, and what did it
see), owned by us rather than by their payload.
