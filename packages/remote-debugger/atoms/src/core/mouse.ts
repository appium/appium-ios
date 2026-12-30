import {Device} from './device.js';
import {isElement, getClientRect, isInteractable} from './dom.js';
import * as events from './events.js';
import {Coordinate} from './types.js';

/** A mouse which moves to an element and clicks it with the primary button. */
export class Mouse extends Device {
  private clientXY = new Coordinate(0, 0);

  /**
   * Given coordinates (x, y) relative to an element, moves the mouse to (x, y) of the element.
   * The element's top-left point is (0, 0).
   */
  move(element: Element, coords: Coordinate): void {
    // If the element is interactable at the start of the move, it receives the full event
    // sequence, even if hidden by an element mid-sequence.
    const toElemWasInteractable = isInteractable(element);

    const rect = getClientRect(element);
    this.clientXY.x = coords.x + rect.left;
    this.clientXY.y = coords.y + rect.top;
    const fromElement = this.getElement();

    if (element !== fromElement) {
      this.fire(events.EventType.MOUSEOUT, element);
      this.setElement(element);

      // As on a new page: the browser gives no relatedTarget for a mouse coming from the window.
      const isRoot = fromElement === document.documentElement || fromElement === document.body;
      this.fire(events.EventType.MOUSEOVER, isRoot ? null : fromElement, toElemWasInteractable);
    }

    this.fire(events.EventType.MOUSEMOVE, null, toElemWasInteractable);
  }

  /** Presses and releases the primary button on the element the mouse is over. */
  click(): void {
    const element = this.getElement();
    // A mousedown on an OPTION or SELECT could open the SELECT, so these get no press events.
    const isListControl = isElement(element, 'OPTION') || isElement(element, 'SELECT');
    const wasInteractable = isInteractable(element);

    // preventDefault() on pointerdown suppresses mousedown, mouseup and the focus change.
    // A false result for a non-interactable element means "not fired", not "cancelled".
    const cancelled = !isListControl && !this.fire(events.EventType.POINTERDOWN) && wasInteractable;
    // A pointerdown handler may disable the element; the rest of the click is still due.
    const disabledByPointerDown = !isListControl && wasInteractable && !isInteractable(element);
    if (!cancelled && (isListControl || this.fire(events.EventType.MOUSEDOWN, null, wasInteractable))) {
      this.focusOnElement();
    }

    this.maybeToggleOption();

    // If a mouseup event is dispatched to an interactable element, and that mouseup would
    // complete a click, the click event must be dispatched even if the element becomes
    // non-interactable after the mouseup.
    const interactableBeforeMouseup = disabledByPointerDown || isInteractable(element);
    // pairs a dispatched pointerdown, whatever the handlers did to the element since
    if (!isListControl && wasInteractable) {
      this.fire(events.EventType.POINTERUP, null, true);
    }
    if (!cancelled) {
      // a pointerup handler must not take away a mouseup which was due
      this.fire(events.EventType.MOUSEUP, null, interactableBeforeMouseup);
    }

    try {
      this.clickElement(this.clientXY, interactableBeforeMouseup);
    } catch {
      // Deliberately ignored, matching upstream Selenium behavior.
    }
  }

  private fire(type: events.EventTypeValue, relatedTarget: Element | null = null, force: boolean = false): boolean {
    return this.fireMouseEvent(type, this.clientXY, relatedTarget, force);
  }
}
