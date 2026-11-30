import { Children, Fragment, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";

/**
 * ONE MECHANISM FOR "LABEL AND VALUE ON ONE ROW", AND THE SEPARATOR IS A TEXT NODE.
 *
 * A flex `gap` is LAYOUT, not text. Seven places on the job panel used to render a label and a
 * value as adjacent siblings with nothing between them, so the row looked right and read wrong:
 * `textContent` - which is what a copy-paste carries and what a screen reader announces - came
 * out `Ingestsucceeded`, `Stageno current stage`, `#1in flight`,
 * `ing_01J8Z4Q7X3https://example.com/article`, and the lint strip's title welded to its badge
 * (`Decisión de lintfindings`).
 *
 * `SpacedParts` renders its children with a real space TEXT NODE between each pair, which is
 * exactly what a flex container does not lay out (a whitespace-only run generates no flex item)
 * and exactly what `textContent`, the clipboard and assistive tech do see. So the row looks
 * unchanged and reads as a sentence.
 *
 * ## Why a component and not a `{" "}` at each site
 *
 * An ad-hoc literal fixes the one place it was written and nothing else: the next label somebody
 * adds is welded again. Here the separator is between whatever children the element is given, so
 * a new part picks it up by default - and `ingest-jobs.test.tsx` walks the rendered DOM and fails
 * on any welded boundary, so a part that bypasses this component is caught rather than shipped.
 *
 * The children are NOT wrapped in elements: wrapping would have added boxes to someone else's
 * flex row. Nothing here is `aria-hidden` either - the pause is part of the reading.
 *
 * ## Fragments are parts too, and a group of parts is not one part
 *
 * `Children.toArray` flattens ARRAYS but not FRAGMENTS, so a caller that grouped its parts in a
 * `<>...</>` - a `cond && <>...</>` arm, a `map` that returns a fragment - used to get its own
 * children rendered welded: `<>a b</>` came out `ab` inside the one component whose entire job is
 * that nothing is welded. That was a silent hole, not a documented boundary, so the parts are now
 * flattened through fragments at any depth before the separator goes in: a fragment contributes
 * its children as separate parts, and its non-rendering children (`null`, `undefined`, `false`)
 * vanish like any other, so no separator is left standing beside a hole.
 */
export const PART_SEPARATOR = " ";

/**
 * The tags a label/value row is built on.
 *
 * Closed on purpose: every site on this panel uses one of these, and a closed set means no site
 * has to cast a tag to keep the mechanism. Opening it is a one-line change here, not seven.
 */
type SpacedPartsTag = "span" | "p" | "h3" | "li" | "header" | "div";

export interface SpacedPartsProps {
  /** The element that owns the parts. `span` by default, because most rows are inline. */
  as?: SpacedPartsTag;
  className?: string;
  children?: ReactNode;
  /** A row's own attributes travel to the element unchanged. */
  readonly [attribute: `data-${string}`]: string | number | undefined;
}

/**
 * A fragment is a call site's grouping, not a part: `<>{a}{b}</>` renders two parts, not one.
 */
function isFragment(node: ReactNode): node is ReactElement<{ children?: ReactNode }> {
  return isValidElement(node) && node.type === Fragment;
}

/**
 * The parts of `children`, in order, with fragments opened and their children promoted.
 *
 * `Children.toArray` drops what React never renders (`null`, `undefined`, booleans) and flattens
 * arrays, so a conditional part - an error line that only exists when the attempt rolled back -
 * does not survive as a hole to leave a doubled or trailing separator beside. It does NOT open
 * fragments, so that is done here, recursively: a nested `<>` is a group of a group, and its
 * parts are still parts of the row.
 */
function partsOf(children: ReactNode, into: ReactNode[] = []): ReactNode[] {
  for (const child of Children.toArray(children)) {
    if (isFragment(child)) partsOf(child.props.children, into);
    else into.push(child);
  }
  return into;
}

/**
 * The parts of `children`, with a space text node between each pair.
 *
 * The separator stays a real text node: it is what `textContent`, the clipboard and assistive tech
 * read, and it is the one thing a stylesheet `gap` cannot provide.
 */
function separate(children: ReactNode): ReactNode[] {
  return partsOf(children).flatMap((part, index) => {
    // The key is the PART'S POSITION here, not whatever key the caller gave it: every fragment
    // numbers its own children from zero, so a flattened `<>a b</>` beside a plain sibling would
    // hand two parts the same key and React would warn about a duplicate. Re-keying by position
    // cannot collide, because a position in this array is unique by construction.
    const node = isValidElement(part) ? cloneElement(part, { key: `part-${index}` }) : part;
    return index === 0 ? [node] : [PART_SEPARATOR, node];
  });
}

export function SpacedParts({ as: Element = "span", children, ...rest }: SpacedPartsProps) {
  return <Element {...rest}>{separate(children)}</Element>;
}
