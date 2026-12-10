import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {errors} from 'appium/driver.js';

import {isNotVisibleFailure, toW3CError} from '../../lib/error-mapping.js';
import {DetoxAppDisconnectedError, DetoxRequestTimeoutError, DetoxTestFailedError} from '../../lib/errors.js';

describe('toW3CError', () => {
  const noElements = new DetoxTestFailedError('No elements found for "MATCHER(id == a)"');

  it('maps "no elements" to no such element, or stale for a returned element', () => {
    assert.ok(toW3CError(noElements) instanceof errors.NoSuchElementError);
    assert.ok(toW3CError(noElements, {element: true}) instanceof errors.StaleElementReferenceError);
  });

  it('maps non-interactable failures', () => {
    // Wording Detox reports for a tap on a clipped view
    const clipped =
      'View is not hittable at its visible point. Error: View is not visible around point.\n- view point: {37, 10}';
    assert.ok(toW3CError(new DetoxTestFailedError(clipped)) instanceof errors.ElementNotInteractableError);
    assert.ok(
      toW3CError(new DetoxTestFailedError('The view is not hittable')) instanceof errors.ElementNotInteractableError,
    );
  });

  it('maps other failures, timeouts and disconnects', () => {
    assert.ok(toW3CError(new DetoxTestFailedError('boom')) instanceof errors.UnknownError);
    assert.ok(toW3CError(new DetoxRequestTimeoutError('invoke', 5)) instanceof errors.TimeoutError);
    assert.ok(toW3CError(new DetoxAppDisconnectedError()) instanceof errors.UnknownError);
  });

  it('passes unrelated errors through', () => {
    const err = new Error('x');
    assert.equal(toW3CError(err), err);
  });

  it('recognises a failed visibility expectation only', () => {
    assert.equal(
      isNotVisibleFailure(
        new DetoxTestFailedError(
          `Failed expectation: TOBEVISIBLE WITH MATCHER(class ⊇ “UITableViewCell”) AT INDEX(17), View “<UITableViewCell: 0x1>” is not visible: View is clipped by one or more of its superviews' bounds and does not pass visibility percent threshold (75)`,
        ),
      ),
      true,
    );
    assert.equal(isNotVisibleFailure(noElements), false);
    assert.equal(isNotVisibleFailure(new DetoxTestFailedError('boom')), false);
    assert.equal(
      isNotVisibleFailure(new DetoxTestFailedError('Failed expectation: TOBEVISIBLE, internal error')),
      false,
    );
    assert.equal(isNotVisibleFailure(new Error('not visible')), false);
  });
});
