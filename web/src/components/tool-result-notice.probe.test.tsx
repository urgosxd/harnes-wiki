import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ToolResultNotice } from "./ToolResultNotice.tsx";

it("keeps a failed replace_document answer verbatim when the error body carries replacement keys", () => {
  const errorText = JSON.stringify(
    { status: 409, code: "hash_conflict", detail: "dup", existingDocumentId: "doc-9", sourceHash: "abc", retiredEdges: [] },
    null,
    2,
  );
  const { container } = render(<ToolResultNotice tool="replace_document" text={errorText} isError={true} />);
  expect(screen.getByRole("alert")).toBeDefined();
  expect(container.querySelector(".tool-result--error")).not.toBeNull();
  expect(container.querySelector("pre")?.textContent).toBe(errorText);
  expect(screen.queryByTestId("replace-document-result")).toBeNull();
});

it("shows the explicit no-retired-edges line when every edge is unreadable or the array is absent", () => {
  const cases = [
    { retiredEdges: [{ from: "a" }, { from: 1, to: "b", type: "t" }, { from: "a", to: "b", type: "   " }] },
    { retiredEdges: "not-an-array" },
    {},
  ];
  for (const extra of cases) {
    const view = render(
      <ToolResultNotice
        tool="replace_document"
        text={JSON.stringify({ sourceHash: "b".repeat(64), chunks: 0, ...extra })}
        isError={false}
      />,
    );
    expect(screen.getByTestId("replace-document-no-retired-edges").textContent).toBe("sin aristas retiradas");
    expect(screen.queryAllByTestId("replace-document-retired-edge")).toHaveLength(0);
    expect(screen.getByTestId("replace-document-chunks").textContent).toBe("0");
    view.unmount();
  }
});

it("reads a non-string or unknown wikiSource as the neutral unknown sentence", () => {
  for (const wikiSource of [null, 3, "pending"]) {
    const view = render(
      <ToolResultNotice
        tool="replace_document"
        text={JSON.stringify({ sourceHash: "b".repeat(64), chunks: 1, retiredEdges: [], wikiSource })}
        isError={false}
      />,
    );
    const message = screen.getByTestId("replace-document-wiki-state").textContent ?? "";
    expect(message).not.toContain("actualizado");
    expect(message).not.toContain("sin cambios");
    expect(message).not.toContain("no alimenta");
    view.unmount();
  }
});

it("keeps a non-replacement answer from replace_document verbatim", () => {
  for (const raw of [JSON.stringify({ foo: "bar" }, null, 2), "plain refusal text", "null"]) {
    const view = render(<ToolResultNotice tool="replace_document" text={raw} isError={false} />);
    expect(view.container.querySelector("pre")?.textContent).toBe(raw);
    expect(screen.queryByTestId("replace-document-result")).toBeNull();
    view.unmount();
  }
});
