import { describe, it, expect } from "vitest";
import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { PART_SEPARATOR, SpacedParts } from "./spaced-parts.tsx";

/**
 * WHAT THIS FILE PINS, AND WHY IT IS A DOM TEST RATHER THAN A STRING TEST
 *
 * `SpacedParts` exists because a flex `gap` is LAYOUT and not text: a row of adjacent siblings
 * looked right and read `Ingestsucceeded`, `Stagefinal`, `#1in flight`. The fix is a real space
 * TEXT NODE between the parts, which is what `textContent`, the clipboard and assistive tech see.
 *
 * So the assertions below do not check a rendered sentence with `toContain` - that would pass on
 * substring luck and on CSS nobody renders. They walk `childNodes` and require the separator to be
 * a node of type 3 sitting BETWEEN the parts, and they require the parts' own nodes to stay
 * unwrapped, because wrapping them would have added boxes inside someone else's flex row.
 *
 * The parts are passed as SIBLING JSX CHILDREN, which is how every call site uses the component:
 * the mechanism separates the element's own children, and `Children.toArray` flattens arrays but
 * not fragments, so a caller that wrapped its parts in a `<>...</>` would get no separator at all.
 * That boundary is deliberate here - these cases test the documented mechanism, one level out.
 *
 * The last case pins `PART_SEPARATOR` itself: a non-breaking space or an empty string would satisfy
 * a `textContent` comparison while still welding or collapsing the words, so the constant is
 * required to be whitespace that survives `trim()` as nothing.
 *
 * The component arrived with the delivery this file covers, so its own behaviour was already green
 * when these cases were written; what they add is the property the welding fix rests on, at the
 * mechanism instead of at seven call sites.
 */

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

/** The rendered children, as the DOM actually holds them - no string coercion anywhere. */
function childNodes(element: ReactElement): Node[] {
  const { container } = render(element);
  const paragraph = container.querySelector("p");
  expect(paragraph).not.toBeNull();
  return Array.from((paragraph as HTMLParagraphElement).childNodes);
}

describe("SpacedParts: the separator is a rendered text node", () => {
  it("renders exactly [a, separator, b] and the middle node is a text node", () => {
    const nodes = childNodes(
      <SpacedParts as="p">
        <span>a</span>
        <span>b</span>
      </SpacedParts>,
    );

    expect(nodes).toHaveLength(3);

    const [first, middle, last] = nodes as [Node, Node, Node];

    expect(first.nodeType).toBe(ELEMENT_NODE);
    expect((first as Element).tagName).toBe("SPAN");
    expect(first.textContent).toBe("a");

    // The whole point: a NODE of type 3, not layout, not CSS, not a pseudo-element.
    expect(middle.nodeType).toBe(TEXT_NODE);
    expect(middle.textContent).toBe(PART_SEPARATOR);

    expect(last.nodeType).toBe(ELEMENT_NODE);
    expect((last as Element).tagName).toBe("SPAN");
    expect(last.textContent).toBe("b");

    // And the parts are not wrapped: a wrapper would be a box inside a caller's flex row.
    expect(nodes.filter((node) => node.nodeType === ELEMENT_NODE)).toHaveLength(2);
  });

  it("leaves no doubled or trailing separator around parts React does not render", () => {
    const nodes = childNodes(
      <SpacedParts as="p">
        {null}
        <span>a</span>
        {undefined}
        <span>b</span>
        {false}
        <span>c</span>
        {null}
      </SpacedParts>,
    );

    // Three parts, two separators - never four, and never one beside a hole.
    expect(nodes).toHaveLength(5);
    expect(nodes.map((node) => (node.nodeType === TEXT_NODE ? "sep" : node.textContent))).toEqual([
      "a",
      "sep",
      "b",
      "sep",
      "c",
    ]);
    expect(nodes.filter((node) => node.nodeType === TEXT_NODE)).toHaveLength(2);

    const text = nodes.map((node) => node.textContent).join("");
    expect(text).toBe("a b c");
    expect(text).not.toContain("  ");
  });

  it("keeps PART_SEPARATOR a whitespace character", () => {
    expect(PART_SEPARATOR).toMatch(/^\s+$/);
    expect(PART_SEPARATOR.trim()).toBe("");
  });
});
