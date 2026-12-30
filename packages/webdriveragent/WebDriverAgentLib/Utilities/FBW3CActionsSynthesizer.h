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

/*! A device independent step of performing key actions */
@interface FBKeyAction : NSObject

@property (nonatomic) FBKeyActionKind kind;
@property (nonatomic) NSTimeInterval delay;
@property (nonatomic) NSUInteger modifierFlags;
@property (nullable, nonatomic, copy) NSString *value;

@end

@interface FBW3CActionsSynthesizer : FBBaseActionsSynthesizer

/*! Total duration in seconds of the last synthesized tick sequence, including trailing pauses. */
@property (readonly, nonatomic) NSTimeInterval duration;

/*! Dispatch a validated touch record, preserving its original paths for timing. */
- (BOOL)dispatchTouchRecord:(XCSynthesizedEventRecord *)record error:(NSError **)error;

/*! Whether the validated sequence contains independent groups of taps. */
@property (readonly, nonatomic) BOOL hasRepeatedTaps;

/*! Dispatch the validated tap groups, preserving waits on the shared tick clock. */
- (BOOL)performRepeatedTapsWithError:(NSError **)error;

/*! YES if the actions are a single key source with modifiers or special keys, which plain text cannot express */
@property (readonly, nonatomic) BOOL requiresKeyRecords;

/**
 Plans the steps of the single key source, which are performed by `performKeyActionsWithError:`
 */
- (nullable NSArray<FBKeyAction *> *)keyActionsWithError:(NSError **)error;

/*! Performs the actions as single-key records that keep modifiers pressed. Requires `requiresKeyRecords` */
- (BOOL)performKeyActionsWithError:(NSError **)error;

@end
#endif

NS_ASSUME_NONNULL_END
