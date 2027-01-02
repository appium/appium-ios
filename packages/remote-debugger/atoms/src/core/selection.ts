/**
 * Utilities for working with selections in `<input>`/`<textarea>` elements — replaces
 * `goog.dom.selection`, trimmed to the modern `selectionStart`/`selectionEnd` path (the vendored
 * source's IE `TextRange` fallback is unreachable on this build's target) — plus `contenteditable`
 * elements, which have no `selectionStart`/`.value` and are instead driven through
 * `window.getSelection()`/`Range`.
 */

import {isContentEditable, setElementValue} from './dom.js';
import {fire, EventType} from './events.js';

type TextField = HTMLInputElement | HTMLTextAreaElement;

/** Sets where the selection should start inside a textarea, text input, or content-editable element. */
export function setStart(textfield: Element, pos: number): void {
  if (isContentEditable(textfield)) {
    const [, end] = getContentEditableOffsets(textfield);
    setContentEditableOffsets(textfield, pos, Math.max(pos, end));
    return;
  }
  if (hasNativeSelectionSupport(textfield)) {
    (textfield as TextField).selectionStart = pos;
  }
}

/**
 * Returns where the selection starts inside a textarea, text input, or content-editable element,
 * or 0 if unable to find the position or no selection exists.
 */
export function getStart(textfield: Element): number {
  return getEndPoints(textfield)[0];
}

/** Sets where the selection should end inside a textarea, text input, or content-editable element. */
export function setEnd(textfield: Element, pos: number): void {
  if (isContentEditable(textfield)) {
    const [start] = getContentEditableOffsets(textfield);
    setContentEditableOffsets(textfield, Math.min(start, pos), pos);
    return;
  }
  if (hasNativeSelectionSupport(textfield)) {
    (textfield as TextField).selectionEnd = pos;
  }
}

/**
 * Returns where the selection ends inside a textarea, text input, or content-editable element, or
 * 0 if none exists.
 */
export function getEnd(textfield: Element): number {
  return getEndPoints(textfield)[1];
}

/**
 * Returns the start and end points of the selection inside a textarea, text input, or
 * content-editable element, or [0, 0] if unable to find the positions or no selection exists.
 */
export function getEndPoints(textfield: Element): [number, number] {
  if (isContentEditable(textfield)) {
    return getContentEditableOffsets(textfield);
  }
  let startPos = 0;
  let endPos = 0;
  if (hasNativeSelectionSupport(textfield)) {
    const el = textfield as TextField;
    startPos = el.selectionStart as number;
    endPos = el.selectionEnd as number;
  }
  return [startPos, endPos];
}

/** Sets the cursor position within a textfield or content-editable element. */
export function setCursorPosition(textfield: Element, pos: number): void {
  if (isContentEditable(textfield)) {
    setContentEditableOffsets(textfield, pos, pos);
    return;
  }
  if (hasNativeSelectionSupport(textfield)) {
    const el = textfield as TextField;
    el.selectionStart = pos;
    el.selectionEnd = pos;
  }
}

/**
 * Puts the cursor at the end, wherever it is now, as several positions have that offset.
 * @return The length of the text.
 */
export function setCursorAtEnd(element: Element): number {
  if (isContentEditable(element)) {
    element.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
  }
  const length = getLength(element);
  setCursorPosition(element, length);
  return length;
}

/**
 * Sets the selected text inside a textarea, text input, or content-editable element.
 * @param deleteType The `inputType` of a content-editable deletion.
 * @return Whether the text was set: a `beforeinput` listener may cancel it.
 */
export function setText(textfield: Element, text: string, deleteType: string = 'deleteContentBackward'): boolean {
  if (isContentEditable(textfield)) {
    return setContentEditableText(textfield, text, deleteType);
  }
  if (!hasNativeSelectionSupport(textfield)) {
    throw new Error('Cannot set the selection end');
  }
  const el = textfield as TextField;
  const value = el.value;
  const oldSelectionStart = el.selectionStart as number;
  const before = value.slice(0, oldSelectionStart);
  const after = value.slice(el.selectionEnd as number);
  setElementValue(el, before + text + after);
  el.selectionStart = oldSelectionStart;
  el.selectionEnd = oldSelectionStart + text.length;
  return true;
}

/**
 * Checks that the cursor position can be updated for the given element.
 * @throws If the cursor position cannot be updated for the given element.
 * @see https://code.google.com/p/chromium/issues/detail?id=330456
 */
export function checkCanUpdateSelection(element: Element): void {
  if (hasSelectionSupport(element)) {
    return;
  }
  throw new Error('Element does not support selection');
}

/** Whether the given element supports the input-selection API. */
export function supportsSelection(element: Element): boolean {
  return hasSelectionSupport(element);
}

/** Returns the current text length of a textfield or content-editable element. */
export function getLength(element: Element): number {
  if (isContentEditable(element)) {
    return (element.textContent ?? '').length;
  }
  return ((element as TextField).value ?? '').length;
}

function hasSelectionSupport(el: Element): boolean {
  return isContentEditable(el) || hasNativeSelectionSupport(el);
}

function hasNativeSelectionSupport(el: Element): boolean {
  return typeof (el as TextField).selectionStart === 'number';
}

/**
 * Replaces the current selection inside a content-editable element with `text`. Mutates the DOM
 * manually rather than via `execCommand('insertText', ...)`, whose own native `input` event would
 * double up with the `input` event which `Keyboard.updateOnCharacter()` fires.
 */
function setContentEditableText(element: Element, text: string, deleteType: string): boolean {
  const doc = element.ownerDocument;
  const [start, end] = getContentEditableOffsets(element);
  // not re-added if it's already there, which would lose its direction
  if (!getSelectionRange(element)) {
    setContentEditableOffsets(element, start, end);
  }

  // Fire (and check) `beforeinput` before mutating, so a listener's preventDefault() can cancel it.
  const args = text.length > 0 ? {inputType: 'insertText', data: text} : {inputType: deleteType, data: null};
  if (!fire(element, EventType.BEFOREINPUT, args)) {
    return false;
  }

  const range = doc.createRange();
  const [startPos, endPos] = findPositions(element, start, end);
  // what replaces text goes into its node, e.g. an emptied line, but for Delete the caret stays
  const from =
    start < end && deleteType !== 'deleteContentForward' ? findNodeAndOffset(element, start, true) : startPos;
  range.setStart(from.node, from.offset);
  range.setEnd(endPos.node, endPos.offset);
  range.deleteContents();
  // where the edit happened, as the plain-text offset of the caret may stand for another line
  const caret = {node: range.startContainer, offset: range.startOffset};
  if (text.length > 0 && caret.node.nodeType === Node.TEXT_NODE) {
    // extends the node, as a node per typed character makes typing quadratic and worse
    (caret.node as Text).insertData(caret.offset, text);
    caret.offset += text.length;
  } else if (text.length > 0) {
    caret.node = doc.createTextNode(text);
    range.insertNode(caret.node);
    caret.offset = text.length;
  }

  select(element, caret, caret);
  return true;
}

/** Reads the current selection's start/end offsets as plain-text character offsets from the start of `element`. */
function getContentEditableOffsets(element: Element): [number, number] {
  const range = getSelectionRange(element);
  if (!range) {
    return [0, 0];
  }
  return [
    getTextOffset(element, range.startContainer, range.startOffset),
    getTextOffset(element, range.endContainer, range.endOffset),
  ];
}

/** The selection, if it is inside `element`, also in shadow trees, which `getRangeAt` does not look into. */
function getSelectionRange(element: Element): AbstractRange | undefined {
  const sel = element.ownerDocument.defaultView?.getSelection();
  if (!sel) {
    return;
  }
  const shadowRoots: ShadowRoot[] = [];
  // not `'host' in root`, as a named element of a page adds `document.host`
  for (
    let root = element.getRootNode();
    root.nodeType === Node.DOCUMENT_FRAGMENT_NODE && (root as ShadowRoot).host;
    root = (root as ShadowRoot).host.getRootNode()
  ) {
    shadowRoots.push(root as ShadowRoot);
  }
  let range: AbstractRange | undefined;
  if (shadowRoots.length && sel.getComposedRanges) {
    try {
      range = sel.getComposedRanges({shadowRoots})[0];
    } catch {
      // Safari 18 takes the roots as arguments instead
      const getComposedRanges = sel.getComposedRanges as unknown as (...roots: ShadowRoot[]) => StaticRange[];
      range = getComposedRanges.apply(sel, shadowRoots)[0];
    }
  } else if (sel.rangeCount) {
    range = sel.getRangeAt(0);
  }
  return range && element.contains(range.startContainer) && element.contains(range.endContainer) ? range : undefined;
}

/** Converts a (node, offset) DOM position within `root` into a plain-text character offset. */
function getTextOffset(root: Element, node: Node, offset: number): number {
  const range = root.ownerDocument.createRange();
  range.selectNodeContents(root);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** Sets the window selection inside `element` to the given plain-text character offsets. */
function setContentEditableOffsets(element: Element, start: number, end: number): void {
  const [startPos, endPos] = findPositions(element, start, end);
  select(element, startPos, endPos);
}

function select(element: Element, startPos: {node: Node; offset: number}, endPos: {node: Node; offset: number}): void {
  const doc = element.ownerDocument;
  const sel = doc.defaultView?.getSelection();
  if (!sel) {
    return;
  }
  // `addRange` is ignored inside a shadow tree, and only it may end next to non-editable content
  if (element.getRootNode() !== doc) {
    sel.setBaseAndExtent(startPos.node, startPos.offset, endPos.node, endPos.offset);
    return;
  }
  const range = doc.createRange();
  range.setStart(startPos.node, startPos.offset);
  range.setEnd(endPos.node, endPos.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * The DOM positions of plain-text offsets: those of the selection if it is there already, as several
 * positions have the same offset, e.g. the one in an empty line. A deletion may leave a selection of
 * no text across elements, which is not kept.
 */
function findPositions(element: Element, start: number, end: number): {node: Node; offset: number}[] {
  const range = getSelectionRange(element);
  if (range && (start !== end || range.collapsed)) {
    const {startContainer, startOffset, endContainer, endOffset} = range;
    if (
      getTextOffset(element, startContainer, startOffset) === start &&
      getTextOffset(element, endContainer, endOffset) === end
    ) {
      return [
        {node: startContainer, offset: startOffset},
        {node: endContainer, offset: endOffset},
      ];
    }
  }
  return [findNodeAndOffset(element, start), findNodeAndOffset(element, end)];
}

/**
 * Finds the (text node, offset) pair `targetOffset` plain-text characters into `root`.
 * @param after Takes the start of the next node rather than the end of one.
 */
function findNodeAndOffset(root: Element, targetOffset: number, after = false): {node: Node; offset: number} {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let remaining = targetOffset;
  let lastTextNode: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    lastTextNode = textNode;
    if (remaining < textNode.length || (!after && remaining === textNode.length)) {
      return {node: textNode, offset: remaining};
    }
    remaining -= textNode.length;
  }
  // No text node reaches the target offset (e.g. the element is empty): position at its end.
  if (lastTextNode) {
    return {node: lastTextNode, offset: lastTextNode.length};
  }
  // before the `br` which holds an empty line open
  const {length} = root.childNodes;
  return {node: root, offset: root.lastChild?.nodeName === 'BR' ? length - 1 : length};
}
