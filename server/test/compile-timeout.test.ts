import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { IngestClient, IngestServiceUnreachable } from "../src/ingest/client.ts";

/**
 * WHAT THESE TESTS PIN, AND WHY EACH ONE EXISTS
 *
 * The stack compile is SYNCHRONOUS and can legitimately run longer than the general
 * `INGEST_API_TIMEOUT_MS` (10 s default). Giving it its own deadline (`compileTimeoutMs`,
 * defaulted to 180 s in `config.ts`) only means something if:
 *
 *   1. `compileStack` times out AT its own deadline when the general timeout is longer;
 *   2. the SAME compile succeeds when the general timeout is shorter than its own — the
 *      pair proves the deadline in play is the compile one, not the general one;
 *   3. every other method still dies at the general `timeoutMs`, even when the compile
 *      deadline is longer — the compile deadline never leaks into the rest of the client;
 *   4. a caller that passes no `compileTimeoutMs` keeps the old behaviour (fallback to
 *      the general `timeoutMs`), so existing callers and tests are unaffected.
 */

class SlowHost {
  server!: Server;
  port = 0;
  /** Delay every answer by this many milliseconds, so a deadline can be observed. */
  delayMs = 0;
  /** Every request line this host received, in order. */
  readonly seen: string[] = [];

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      this.seen.push(`${req.method ?? "GET"} ${req.url ?? "/"}`);
      // Drain the request body so a keep-alive socket does not stall.
      for await (const _chunk of req) {
        // ignored
      }
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.writeHead(200, { "content-type": "application/json" });
          res.end('{"ok":true}');
        } catch {
          // The client already aborted the socket; nothing to answer.
        }
      }
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections?.();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

describe("compileStack has its own deadline (S9/S10)", () => {
  const host = new SlowHost();

  before(async () => {
    await host.start();
  });

  after(async () => {
    await host.close();
  });

  test("compile times out at compileTimeoutMs when the general timeout is longer", async () => {
    host.delayMs = 1_000;
    const client = new IngestClient({
      baseUrl: host.baseUrl,
      timeoutMs: 5_000,
      compileTimeoutMs: 200,
    });

    await assert.rejects(
      () => client.compileStack("s1"),
      (error: unknown) => {
        assert.ok(error instanceof IngestServiceUnreachable, "keeps the existing error class");
        assert.equal(error.reason, "timeout", "maps to ingest_service_timeout");
        assert.match(error.message, /within 200ms/, "the deadline in play is the compile one");
        return true;
      },
    );
  });

  test("compile succeeds when the general timeout is shorter than the compile timeout", async () => {
    host.delayMs = 500;
    const client = new IngestClient({
      baseUrl: host.baseUrl,
      timeoutMs: 200,
      compileTimeoutMs: 5_000,
    });

    const res = await client.compileStack("s1");

    assert.equal(res.status, 200, "the compile must outlive the general timeout");
    assert.equal(host.seen.at(-1), "POST /api/compile?stackId=s1");
  });

  test("a non-compile request still uses the general timeout even when compileTimeoutMs is longer", async () => {
    host.delayMs = 1_000;
    const client = new IngestClient({
      baseUrl: host.baseUrl,
      timeoutMs: 200,
      compileTimeoutMs: 5_000,
    });

    await assert.rejects(
      () => client.getJob("ing_1", "s1"),
      (error: unknown) => {
        assert.ok(error instanceof IngestServiceUnreachable);
        assert.equal(error.reason, "timeout");
        assert.match(error.message, /within 200ms/, "the general deadline still applies here");
        return true;
      },
    );
  });

  test("a non-compile request still succeeds at the general timeout when compileTimeoutMs is small", async () => {
    host.delayMs = 300;
    const client = new IngestClient({
      baseUrl: host.baseUrl,
      timeoutMs: 5_000,
      compileTimeoutMs: 200,
    });

    const res = await client.getJob("ing_1", "s1");

    assert.equal(res.status, 200, "the small compile deadline must not reach getJob");
  });

  test("without compileTimeoutMs, compileStack falls back to the general timeoutMs", async () => {
    host.delayMs = 1_000;
    const client = new IngestClient({ baseUrl: host.baseUrl, timeoutMs: 200 });

    await assert.rejects(
      () => client.compileStack("s1"),
      (error: unknown) => {
        assert.ok(error instanceof IngestServiceUnreachable);
        assert.equal(error.reason, "timeout");
        assert.match(error.message, /within 200ms/);
        return true;
      },
    );
  });
});
