/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <Foundation/Foundation.h>

#if !TARGET_OS_TV && !TARGET_OS_WATCH

NS_ASSUME_NONNULL_BEGIN

// Limit waits outside XCTest for both keyboard and touch input.
#define MAX_ACTIONS_PAUSES_MS 300000

typedef NS_ENUM(NSUInteger, FBW3CSourceKind) {
  FBW3CSourceNone,
  FBW3CSourceKey,
  FBW3CSourceTouch,
  FBW3CSourceMouse,
  FBW3CSourcePen,
};

typedef NS_ENUM(NSUInteger, FBW3CActionKind) {
  FBW3CPause,
  FBW3CKeyDown,
  FBW3CKeyUp,
  FBW3CPointerMove,
  FBW3CPointerDown,
  FBW3CPointerUp,
};

/** One normalized input. Times are in milliseconds on the shared clock. */
@interface FBW3CAction : NSObject
@property (nonatomic, readonly) FBW3CActionKind kind;
@property (nonatomic, readonly) double offset;
/** Effective duration of this action and the maximum duration across its tick. */
@property (nonatomic, readonly) double duration;
@property (nonatomic, readonly) double tickDuration;
/** First composed character for key actions, empty for all other actions. */
@property (nonatomic, readonly, copy) NSString *value;
/** Original attributes, including unresolved element references. */
@property (nonatomic, readonly, copy) NSDictionary<NSString *, id> *actionItem;
@end

/** A nonempty input source. Each item occupies one tick, even after cancellation. */
@interface FBW3CInputSource : NSObject
@property (nonatomic, readonly, copy) NSString *identifier;
@property (nonatomic, readonly) FBW3CSourceKind kind;
@property (nonatomic, readonly, copy) NSArray<FBW3CAction *> *items;
@property (nonatomic, readonly) BOOL isIdle;
@property (nonatomic, readonly) BOOL hasRepeatedKeyDown;
@end

/** Parsed input shared by keyboard routing and pointer synthesis. */
@interface FBW3CActionTimeline : NSObject

/** Validate and tokenize one request without resolving elements or consulting XCTest. */
+ (nullable instancetype)parseActions:(NSArray *)actions error:(NSError *_Nullable *_Nullable)error;

@property (nonatomic, readonly, copy) NSArray<FBW3CInputSource *> *sources;
/** Tick starts followed by the end of the final tick, in milliseconds. */
@property (nonatomic, readonly, copy) NSArray<NSNumber *> *tickOffsets;
/** The only keyboard when all other inputs are idle, otherwise nil. */
@property (nonatomic, readonly, nullable) FBW3CInputSource *singleKeyboard;
@end

NS_ASSUME_NONNULL_END

#endif
