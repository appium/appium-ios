/**
* Copyright (c) 2015-present, Facebook, Inc.
* All rights reserved.
*
* This source code is licensed under the BSD-style license found in the
* LICENSE file in the root directory of this source tree.
*/

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/*! Validation failures which the actions endpoint reports as invalid argument. */
FOUNDATION_EXPORT NSErrorDomain const FBW3CInvalidArgumentDomain;
/*! Set the validation error for an invalid action argument. */
void FBInvalidActionArgument(NSString *message, NSError **_Nullable error);

/*! Validate supplied pointer properties before constructing any XCTest events. */
BOOL FBValidatePointerProperties(NSDictionary<NSString *, id> *item, BOOL isMove, NSError **_Nullable error);

/**
 * Extracts value property for a key action
 *
 * @param actionItem Action item dictionary
 * @param error Contains the acttual error in case of failure
 * @returns Either the extracted value or nil in case of failure
 */
NSString *_Nullable FBRequireValue(NSDictionary<NSString *, id> *actionItem, NSError **error);

/**
 * Extracts duration property for an action
 *
 * @param actionItem Action item dictionary
 * @param defaultValue The default duration value if it is not present. If nil then the error will be set
 * @param error Contains the acttual error in case of failure
 * @returns Either the extracted value or nil in case of failure
 */
NSNumber *_Nullable FBOptDuration(NSDictionary<NSString *, id> *actionItem, NSNumber *_Nullable defaultValue, NSError **_Nullable error);

/**
 * Maps W3C meta modifier to XCUITest compatible-one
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
