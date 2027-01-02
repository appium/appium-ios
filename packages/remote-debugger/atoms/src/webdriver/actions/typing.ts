/** The keyboard of the atoms, made to type as a physical keyboard does. */
import {isTextual} from '../../core/dom.js';
import {INCOMPLETE_NUMBER_END, type Key, Keyboard, Keys, MODIFIERS} from '../../core/keyboard.js';
import * as selection from '../../core/selection.js';

/** The start of a number as `<input type="number">` takes it, e.g. `-` or `1.`. */
const PARTIAL_NUMBER = /^-?\d*(\.\d*)?(e[+-]?\d*)?$/i;

/** What typing remembers from key to key, also between atom calls. */
export interface TypingState {
  /** The typed text of a number input, whose `value` only gets the complete part of it. */
  draft: {element: Element; text: string; value: string} | null;
  /** The end of the selection which SHIFT moves. */
  caret: {element: Element; pos: number} | null;
}

/** Writes only into textual fields, and no character with CONTROL or META. */
export class ActionsKeyboard extends Keyboard {
  /** Whether the page did not cancel the last SPACE pressed in a textual element. */
  spacePassed = false;
  /** Moved on from an element which was typed into, and no key but modifiers was pressed since. */
  private focusMoved = false;
  /** Whether a key other than a modifier was pressed in the current element. */
  private typed = false;

  constructor(private readonly typing: TypingState) {
    super();
    this.currentPos = this.getCaret(this.getElement());
  }

  /** Types into `element` from now on, as if the focus had moved there. */
  retarget(element: Element): void {
    if (element !== this.getElement()) {
      this.setTarget(element);
      this.focusMoved ||= this.typed;
      this.typed = false;
    }
  }

  /** Takes the current target as the one the caller meant, rather than one the page moved to. */
  acceptTarget(): void {
    this.focusMoved = false;
  }

  /** Marks a key as held down without firing events, for a state kept between atom calls. */
  restorePressed(key: Key): void {
    this.setKeyPressed(key, true);
  }

  override pressKey(key: Key): void {
    if (key === Keys.SPACE) {
      this.spacePassed = false;
    }
    super.pressKey(key);
    if (!MODIFIERS.includes(key)) {
      this.focusMoved = false;
      this.typed = true;
    }
  }

  /** Also modifiers: a physical key which is held repeats. */
  protected override canRepeat(_key: Key): boolean {
    return true;
  }

  protected override followActiveElement(): boolean {
    return super.followActiveElement() || this.focusMoved;
  }

  protected override canEdit(element: Element): boolean {
    // not e.g. `range` or `file` inputs, which a physical keyboard does not write into
    return super.canEdit(element) && isTextual(element);
  }

  protected override editsWith(key: Key): boolean {
    // only asked about keys which the page did not cancel
    this.spacePassed ||= key === Keys.SPACE;
    return !key.character || !(this.isPressed(Keys.CONTROL) || this.isPressed(Keys.META));
  }

  /** Of a selection, the end which SHIFT moved last. */
  protected override getCaret(element: Element): number {
    if (!selection.supportsSelection(element)) {
      return 0;
    }
    const [start, end] = selection.getEndPoints(element);
    const {caret} = this.typing;
    return caret?.element === element && (caret.pos === start || caret.pos === end) ? caret.pos : end;
  }

  protected override updateCurrentPos(pos: number): void {
    super.updateCurrentPos(pos);
    this.typing.caret = {element: this.getElement(), pos};
  }

  protected override trimDeleted(_element: HTMLInputElement, rest: string): string {
    return rest; // the draft keeps all of it
  }

  protected override getUnselectableText(element: HTMLInputElement): string {
    const {draft} = this.typing;
    // unless the page changed the value since
    return draft?.element === element && draft.value === element.value ? draft.text : element.value;
  }

  protected override setUnselectableValue(element: HTMLInputElement, text: string): void {
    if (element.type !== 'number') {
      super.setUnselectableValue(element, text);
      return;
    }
    // an invalid value reads as empty, which would lose a sign or a decimal point typed before digits
    super.setUnselectableValue(element, PARTIAL_NUMBER.test(text) ? text.replace(INCOMPLETE_NUMBER_END, '') : text);
    // also text which is no number, else the next characters would start over
    this.typing.draft = {element, text, value: element.value};
  }
}
