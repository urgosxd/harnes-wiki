import { Children, type ReactNode } from "react";

/**
 * ONE MECHANISM FOR "LABEL AND VALUE ON ONE ROW", AND THE SEPARATOR IS A TEXT NODE.
 *
 * A flex `gap` is LAYOUT, not text. Seven places on the job panel used to render a label and a
 * value as adjacent siblings with nothing between them, so the row looked right and read wrong:
 * `textContent` - which is what a copy-paste carries and what a screen reader announces - came
 * out `Ingestsucceeded`, `Stageno current stage`, `#1in flight`,
 * `ing_01J8Z4Q7X3https://example.com/article`, `Lint gate — job-level resultfindings`.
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
 * The parts of `children`, with a space text node between each pair.
 *
 * `Children.toArray` drops what React never renders (`null`, `undefined`, booleans) and flattens
 * arrays, so a conditional part - an error line that only exists when the attempt rolled back -
 * does not leave a doubled or trailing separator behind.
 */
function separate(children: ReactNode): ReactNode[] {
  return Children.toArray(children).flatMap((part, index) =>
    index === 0 ? [part] : [PART_SEPARATOR, part],
  );
}

export function SpacedParts({ as: Element = "span", children, ...rest }: SpacedPartsProps) {
  return <Element {...rest}>{separate(children)}</Element>;
}
