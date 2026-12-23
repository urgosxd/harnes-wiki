import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ContradictionActions } from "./contradiction-actions.tsx";
import { ApiClient } from "../lib/api.ts";
import { CONTRADICTION_RESOLVE_STATUSES, readContradictionFindings, readContradictionResolveResult } from "../lib/contradictions.ts";
import { ingestText } from "../lib/ingest-texts.ts";

const STACK = "stack z/1";
const FID = "f:1 a/b";
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function makeTransport(answer: (method: string, url: string, body: string | undefined) => Response | Promise<Response>) {
  const seen: Array<{ method: string; url: string; body: string | undefined }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    seen.push({ method, url, body });
    return answer(method, url, body);
  });
  const client = new ApiClient({ baseUrl: "/api", headers: () => ({}), fetchImpl: fetchImpl as unknown as typeof fetch });
  return { client, seen };
}
const base = (o: Record<string, unknown> = {}) => ({
  stackId: STACK, findingId: FID, rule: "r", threat: "MEDIUM", class: "entity", subject: "s",
  message: "m", status: "reported", ...o,
});

describe("verifier S5 readers", () => {
  it("keeps an empty-string documentId and empty arrays; drops mistyped; absent stays absent", () => {
    const [a, b, c] = readContradictionFindings([
      { findingId: "f1", documentId: "", affectedRelationshipIds: [], refutedRelationshipIds: [] },
      { findingId: "f2", documentId: null, affectedRelationshipIds: { 0: "x" }, refutedRelationshipIds: true },
      { findingId: "f3", affectedRelationshipIds: ["ok", 5, "ok2", false], refutedRelationshipIds: "nope" },
    ]);
    expect(a).toEqual({ findingId: "f1", documentId: "", affectedRelationshipIds: [], refutedRelationshipIds: [] });
    expect(b).toEqual({ findingId: "f2" });
    expect("documentId" in (b as object)).toBe(false);
    expect(c).toEqual({ findingId: "f3", affectedRelationshipIds: ["ok", "ok2"] });
    const r = readContradictionResolveResult({ status: "refuted", refutedRelationshipIds: "x" });
    expect("refutedRelationshipIds" in r).toBe(false);
    expect(CONTRADICTION_RESOLVE_STATUSES[CONTRADICTION_RESOLVE_STATUSES.length - 1]).toBe("refuted");
    expect(CONTRADICTION_RESOLVE_STATUSES.length).toBe(7);
  });
});

describe("verifier S2/S6/S8 component", () => {
  it("single edge: exact path/method/body, no refutedBy, trimmed, pending, outcome+reminder", async () => {
    let release: (r: Response) => void = () => {};
    const pending = new Promise<Response>((res) => { release = res; });
    const { client, seen } = makeTransport((method, url) => {
      if (method === "GET") return json([base({ affectedRelationshipIds: ["rel:only"] })]);
      return pending;
    });
    render(<ContradictionActions client={client} stackId={STACK} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");
    expect(within(form).queryAllByRole("checkbox")).toHaveLength(0);
    fireEvent.change(within(form).getByTestId("contradiction-actions-refute-reason"), { target: { value: "  motivo  " } });
    fireEvent.change(within(form).getByTestId("contradiction-actions-refute-actor"), { target: { value: " ana " } });
    fireEvent.submit(form);
    await waitFor(() => expect(within(form).getByTestId("contradiction-actions-refute-pending")).toBeTruthy());
    expect((within(form).getByTestId("contradiction-actions-refute-submit") as HTMLButtonElement).disabled).toBe(true);
    const posts = seen.filter((e) => e.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe(`/api/stacks/${encodeURIComponent(STACK)}/contradictions/${encodeURIComponent(FID)}/resolve`);
    const bodyText = posts[0]!.body as string;
    expect(JSON.parse(bodyText)).toEqual({ status: "refuted", reason: "motivo", actor: "ana" });
    expect(Object.keys(JSON.parse(bodyText))).toEqual(["status", "reason", "actor"]);
    expect(bodyText.includes("refutedBy")).toBe(false);
    release(json({ outcome: "resolved", status: "refuted", findingId: FID, message: "server msg", refutedRelationshipIds: ["rel:only"] }));
    await waitFor(() => expect(within(form).getByTestId("contradiction-actions-refute-outcome").textContent).toBe("server msg"));
    expect(within(form).getByTestId("contradiction-actions-refute-retired").textContent).toBe("Aristas retiradas: rel:only");
    expect(within(form).getByTestId("contradiction-actions-refute-high-reminder").textContent).toBe(
      "Si esta contradicción tiene un HIGH block, sigue pendiente hasta que lo responda.");
  });

  it("two edges: legend+2 checkboxes, empty selection zero requests, subset in finding order", async () => {
    const { client, seen } = makeTransport((method) =>
      method === "GET"
        ? json([base({ affectedRelationshipIds: ["rel:a", "rel:b"] })])
        : json({ outcome: "resolved", status: "refuted", findingId: FID, message: "ok", refutedRelationshipIds: ["rel:a"] }));
    render(<ContradictionActions client={client} stackId={STACK} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");
    const boxes = within(form).getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    expect(within(form).getAllByRole("checkbox", { hidden: false })).toHaveLength(2);
    fireEvent.change(within(form).getByTestId("contradiction-actions-refute-reason"), { target: { value: "r" } });
    fireEvent.change(within(form).getByTestId("contradiction-actions-refute-actor"), { target: { value: "a" } });
    fireEvent.submit(form);
    await waitFor(() => expect(within(form).getByTestId("contradiction-actions-refute-selection-validation").textContent).toBe(
      "Seleccione al menos una arista afectada en refutedBy."));
    expect(seen.filter((e) => e.method === "POST")).toHaveLength(0);
    fireEvent.click(within(form).getByTestId("contradiction-actions-refuted-by-rel:b"));
    fireEvent.click(within(form).getByTestId("contradiction-actions-refuted-by-rel:a"));
    fireEvent.submit(form);
    await waitFor(() => expect(seen.filter((e) => e.method === "POST")).toHaveLength(1));
    const body = JSON.parse(seen.filter((e) => e.method === "POST")[0]!.body as string);
    expect(body).toEqual({ status: "refuted", reason: "r", actor: "a", refutedBy: ["rel:a", "rel:b"] });
    expect(Object.keys(body)).toEqual(["status", "reason", "actor", "refutedBy"]);
  });

  it("zero affected edges: form opens, no checkbox, no refutedBy sent, 422 string detail shown", async () => {
    const said = "finding has no affected relationship to retire";
    const { client, seen } = makeTransport((method) =>
      method === "GET" ? json([base()]) : json({ detail: said }, 422));
    render(<ContradictionActions client={client} stackId={STACK} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");
    expect(within(form).queryAllByRole("checkbox")).toHaveLength(0);
    fireEvent.change(within(form).getByTestId("contradiction-actions-refute-reason"), { target: { value: "r" } });
    fireEvent.change(within(form).getByTestId("contradiction-actions-refute-actor"), { target: { value: "a" } });
    fireEvent.submit(form);
    await waitFor(() => expect(within(form).getByTestId("contradiction-actions-refute-error").textContent).toContain(said));
    const body = JSON.parse(seen.filter((e) => e.method === "POST")[0]!.body as string);
    expect(Object.keys(body)).toEqual(["status", "reason", "actor"]);
    expect((within(form).getByTestId("contradiction-actions-refute-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("409 detail shown, whitespace-only fields refused with zero requests", async () => {
    const said = "already resolved";
    const { client, seen } = makeTransport((method) =>
      method === "GET" ? json([base({ affectedRelationshipIds: ["e1"] })]) : json({ detail: said }, 409));
    render(<ContradictionActions client={client} stackId={STACK} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-refuted"));
    const form = await screen.findByTestId("contradiction-actions-refute-form");
    fireEvent.change(within(form).getByTestId("contradiction-actions-refute-reason"), { target: { value: " \t " } });
    fireEvent.change(within(form).getByTestId("contradiction-actions-refute-actor"), { target: { value: "a" } });
    fireEvent.submit(form);
    await waitFor(() => expect(within(form).getByTestId("contradiction-actions-refute-validation").textContent).toBe(
      "Complete reason y actor: ninguno puede quedar vacío."));
    expect(seen.filter((e) => e.method === "POST")).toHaveLength(0);
    fireEvent.change(within(form).getByTestId("contradiction-actions-refute-reason"), { target: { value: "r" } });
    fireEvent.submit(form);
    await waitFor(() => expect(within(form).getByTestId("contradiction-actions-refute-error").textContent).toContain(said));
  });

  it("existing status button still sends exactly {status}", async () => {
    const { client, seen } = makeTransport((method) =>
      method === "GET"
        ? json([base()])
        : json({ outcome: "resolved", findingId: FID, status: "reject_claim", message: "done" }));
    render(<ContradictionActions client={client} stackId={STACK} />);
    fireEvent.click(await screen.findByTestId("contradiction-actions-resolve-reject_claim"));
    await waitFor(() => expect(seen.filter((e) => e.method === "POST")).toHaveLength(1));
    const body = JSON.parse(seen.filter((e) => e.method === "POST")[0]!.body as string);
    expect(Object.keys(body)).toEqual(["status"]);
    expect(body).toEqual({ status: "reject_claim" });
  });

  it("S7 listing: badge and evidence rows; none when not refuted; empty arrays rendered empty", async () => {
    const { client } = makeTransport(() => json([
      base({ status: "refuted", documentId: "doc:1", affectedRelationshipIds: ["e1", "e2"], refutedRelationshipIds: ["e1"] }),
      base({ findingId: "other", threat: "HIGH", status: "reported" }),
      base({ findingId: "empty", status: "refuted", affectedRelationshipIds: [], refutedRelationshipIds: [] }),
    ]));
    render(<ContradictionActions client={client} stackId={STACK} />);
    const rows = await screen.findAllByTestId("contradiction-actions-row");
    const fields = (row: HTMLElement) =>
      [...row.querySelectorAll('[data-testid="contradiction-actions-field"]')].map((n) => [n.getAttribute("data-field"), n.textContent]);
    expect(rows[0]!.querySelector('[data-testid="contradiction-actions-refuted-badge"]')?.textContent).toBe("refutada");
    const f0 = fields(rows[0]!);
    expect(f0).toContainEqual(["documentId", "documentId: doc:1"]);
    expect(f0).toContainEqual(["affectedRelationshipIds", "affectedRelationshipIds: e1, e2"]);
    expect(f0).toContainEqual(["refutedRelationshipIds", "refutedRelationshipIds: e1"]);
    expect(rows[1]!.querySelector('[data-testid="contradiction-actions-refuted-badge"]')).toBeNull();
    expect(rows[2]!.querySelector('[data-testid="contradiction-actions-refuted-badge"]')?.textContent).toBe("refutada");
    const f2 = fields(rows[2]!);
    expect(f2).toContainEqual(["affectedRelationshipIds", "affectedRelationshipIds: "]);
    expect(f2).toContainEqual(["refutedRelationshipIds", "refutedRelationshipIds: "]);
    expect(f2.some(([k]) => k === "documentId")).toBe(false);
  });

  it("S12 exact new texts", () => {
    expect(ingestText("lintContradictionsActionsRefute")).toBe("Refutar la afirmación");
    expect(ingestText("lintContradictionsActionsRefutedByLegend")).toBe("refutedBy (seleccione al menos una arista afectada)");
    expect(ingestText("lintContradictionsActionsRefuteSubmit")).toBe("Confirmar refutación");
    expect(ingestText("lintContradictionsActionsRefuteSubmitting")).toBe("Refutación en curso…");
    expect(ingestText("lintContradictionsActionsRefuteValidation")).toBe("Complete reason y actor: ninguno puede quedar vacío.");
    expect(ingestText("lintContradictionsActionsRefuteSelectionValidation")).toBe("Seleccione al menos una arista afectada en refutedBy.");
    expect(ingestText("lintContradictionsActionsRefuteRetired")("a, b")).toBe("Aristas retiradas: a, b");
    expect(ingestText("lintContradictionsActionsRefuteHighReminder")).toBe("Si esta contradicción tiene un HIGH block, sigue pendiente hasta que lo responda.");
    expect(ingestText("lintContradictionsActionsRefutedBadge")).toBe("refutada");
  });
});
