import type {Element} from '@xmldom/xmldom';

/** A rectangle in points. */
export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What tells a view apart in the hierarchy XML and in Detox's attributes. */
export interface ViewKey {
  className: string;
  id: string;
  label: string;
  /** In the coordinates of the superview (`elementFrame` in Detox's attributes). */
  frame: Frame;
}

/** A view of the hierarchy XML. */
export interface ViewNode extends ViewKey {
  element: Element;
  /** Position among the views of the hierarchy (document order). */
  index: number;
  parent?: ViewNode;
  /** Position of the view in the coordinates of the root, as far as the XML tells (it has no scroll offsets). */
  origin: {x: number; y: number};
}
