/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBBaseActionsSynthesizer.h"

NS_ASSUME_NONNULL_BEGIN

#if !TARGET_OS_TV && !TARGET_OS_WATCH
typedef NS_ENUM(NSUInteger, FBKeyActionKind) {
  /*! Wait for `delay` seconds */
  FBKeyActionKindDelay,
  /*! Set the pressed modifiers to `modifierFlags` (zero releases all of them) */
  FBKeyActionKindModifiers,
  /*! Type the `value` text */
  FBKeyActionKindText,
  /*! Type the `value` key with `modifierFlags` pressed */
  FBKeyActionKindKey,
};

/** One keyboard operation. The kind determines which fields apply. */
@interface FBKeyAction : NSObject

@property (nonatomic) FBKeyActionKind kind;
@property (nonatomic) NSTimeInterval delay;
@property (nonatomic) NSUInteger modifierFlags;
@property (nullable, nonatomic, copy) NSString *value;

@end

/** Transform parsed W3C ticks into XCTest records without sending events. */
@interface FBW3CActionsSynthesizer : FBBaseActionsSynthesizer

/**
 Validate all sources and prepare their XCTest paths without dispatching events.
 After success, check `hasRepeatedTaps` to choose the playback method.
 Return nil and set `error` if validation or coordinate resolution fails.
 */
- (nullable XCSynthesizedEventRecord *)synthesizeWithError:(NSError **)error;

/** Seconds to wait after successful dispatch, or the full wait for a pause-only sequence. */
@property (readonly, nonatomic) NSTimeInterval trailingPause;

/*! Whether the validated sequence contains independent groups of taps. */
@property (readonly, nonatomic) BOOL hasRepeatedTaps;

@end

@interface FBW3CActionsSynthesizer (Keyboard)

/** Whether a single active keyboard needs separate records for modifiers, special keys or repeated key downs. */
@property (readonly, nonatomic) BOOL requiresKeyRecords;

/**
 Plan the active keyboard source without sending events. Include delays from
 idle sources. Return nil and set `error` if the key sequence is invalid.
 */
- (nullable NSArray<FBKeyAction *> *)keyActionsWithError:(NSError **)error;

@end
#endif

NS_ASSUME_NONNULL_END
