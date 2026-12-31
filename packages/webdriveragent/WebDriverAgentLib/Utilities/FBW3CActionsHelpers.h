/**
* Copyright (c) 2015-present, Facebook, Inc.
* All rights reserved.
*
* This source code is licensed under the BSD-style license found in the
* LICENSE file in the root directory of this source tree.
*/

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

static NSString *const FB_KEY_TYPE = @"type";
static NSString *const FB_ACTION_ITEM_TYPE_PAUSE = @"pause";
static NSString *const FB_KEY_ID = @"id";
static NSString *const FB_KEY_ACTIONS = @"actions";

/*! Validation failures which the actions endpoint reports as invalid argument. */
FOUNDATION_EXPORT NSErrorDomain const FBW3CInvalidArgumentDomain;
/** A valid action that this device or XCTest runtime cannot reproduce. */
FOUNDATION_EXPORT NSErrorDomain const FBW3CUnsupportedOperationDomain;
/** Set an unsupported operation error when an error pointer is supplied. */
void FBUnsupportedAction(NSString *message, NSError **_Nullable error);

/** Set `error` to a validation failure in `FBW3CInvalidArgumentDomain` when supplied. */
void FBInvalidActionArgument(NSString *message, NSError **_Nullable error);

/**
 Validate the properties of a move (`isMove` is YES) or a press or lift.
 Return NO and set `error` for an invalid property before sending any events.
 */
BOOL FBValidatePointerProperties(NSDictionary<NSString *, id> *item, BOOL isMove, NSError **_Nullable error);

/**
 * Return the first composed character from a key action’s nonempty value.
 *
 * @param actionItem Action item dictionary
 * @param error Receives the validation error on failure.
 * @returns Either the extracted value or nil in case of failure
 */
NSString *_Nullable FBRequireValue(NSDictionary<NSString *, id> *actionItem, NSError **error);

/**
 * Read the action duration as a non-negative safe integer in milliseconds.
 *
 * @param actionItem Action item dictionary
 * @param defaultValue The default duration value if it is not present. If nil then the error will be set
 * @param error Receives the validation error on failure.
 * @returns Either the extracted value or nil in case of failure
 */
NSNumber *_Nullable FBOptDuration(NSDictionary<NSString *, id> *actionItem, NSNumber *_Nullable defaultValue, NSError **_Nullable error);

/**
 * Map WebDriver special characters to their XCTest equivalents.
 * See https://w3c.github.io/webdriver/#keyboard-actions
 *
 * @param value key action value
 * @returns the mapped modifier value or the same input character
 * if no mapped value could be found for it.
 */
NSString * FBMapIfSpecialCharacter(NSString *value);

/**
 * Maps a W3C modifier key (left or right) to XCUIKeyModifierFlags. The NULL key maps to zero.
 *
 * @returns the modifier flags or nil if the value is not a modifier key
 */
NSNumber *_Nullable FBToMetaModifier(NSString *value);

/**
 * Maps W3C arrow, navigation and function keys to XCUIKeyboardKey values.
 *
 * @returns the mapped key or nil if the value has no such mapping
 */
NSString *_Nullable FBMapToXCUIKeyboardKey(NSString *value);

/**
 * Checks if the key has no text representation, i.e. it is a modifier, a navigation/function key
 * or a key that cannot be typed at all, and thus needs its own key event record.
 */
BOOL FBRequiresKeyRecord(NSString *value);

NS_ASSUME_NONNULL_END
