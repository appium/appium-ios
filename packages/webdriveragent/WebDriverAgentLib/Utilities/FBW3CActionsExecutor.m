/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBW3CActionsExecutor.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

#import "FBExceptions.h"
#import "FBW3CActionsSynthesizer-Private.h"
#import "FBXCTestDaemonsProxy.h"
#import "FBW3CTouchStream.h"

@interface FBW3CActionsExecutor () <FBW3CTapPlayback>
@property (nonatomic, readonly) FBW3CActionsSynthesizer *synthesizer;
@end

@implementation FBW3CActionsExecutor

- (instancetype)initWithSynthesizer:(FBW3CActionsSynthesizer *)synthesizer
{
  self = [super init];
  if (self) {
    _synthesizer = synthesizer;
  }
  return self;
}

+ (BOOL)handleSynthesisError:(NSError *)error
{
  if ([error.localizedDescription containsString:@"not visible"]) {
    [[NSException exceptionWithName:FBElementNotVisibleException
                             reason:error.localizedDescription
                           userInfo:error.userInfo] raise];
  }
  return NO;
}

- (BOOL)executeWithError:(NSError **)error
{
  FBW3CActionsSynthesizer *synthesizer = self.synthesizer;
  if (![synthesizer timelineWithError:error]) {
    return NO;
  }
  if (synthesizer.requiresKeyRecords) {
    return [self performKeyActionsWithError:error];
  }
  XCSynthesizedEventRecord *eventRecord = [synthesizer synthesizeWithError:error];
  if (nil == eventRecord) {
    return error && [self.class handleSynthesisError:*error];
  }
  if (synthesizer.hasRepeatedTaps) {
    if (![self performRepeatedTapsWithError:error]) {
      return error && [self.class handleSynthesisError:*error];
    }
    return YES;
  }
  if (eventRecord.eventPaths.count > 0 && ![self dispatchTouchRecord:eventRecord error:error]) {
    return NO;
  }
  [self waitForTrailingPause];
  return YES;
}

// Only successful playback starts the final pause. A pause-only request
// spends the entire sequence here without sending an empty XCTest record.
- (void)waitForTrailingPause
{
  NSTimeInterval pause = self.synthesizer.trailingPause;
  if (pause > 0) {
    [self waitUntil:self.currentTime + pause];
  }
}

- (BOOL)performKeyActionsWithError:(NSError **)error
{
  NSArray<FBKeyActionStep *> *steps = [self.synthesizer keyActionStepsWithError:error];
  if (nil == steps) {
    return NO;
  }

  BOOL areModifiersPressed = NO;
  @try {
    for (FBKeyActionStep *step in steps) {
      XCSynthesizedEventRecord *record = step.record;
      if (nil == record) {
        [NSThread sleepForTimeInterval:step.delay];
        continue;
      }
      areModifiersPressed |= step.beginsPersistentState;
      if (![FBXCTestDaemonsProxy synthesizeEventWithRecord:record error:error]) {
        return NO;
      }
      if (step.endsPersistentState) {
        areModifiersPressed = NO;
      }
    }
    return YES;
  } @finally {
    if (areModifiersPressed) {
      // Do not leave the modifiers pressed if something went wrong
      XCSynthesizedEventRecord *record = [self.synthesizer modifierReleaseRecord];
      if (nil != record) {
        [FBXCTestDaemonsProxy synthesizeEventWithRecord:record error:nil];
      }
    }
  }
}

#pragma mark - Deferred taps

- (NSTimeInterval)currentTime
{
  return NSProcessInfo.processInfo.systemUptime;
}

- (BOOL)waitUntil:(NSTimeInterval)deadline
{
  NSTimeInterval remaining = deadline - self.currentTime;
  if (remaining <= 0) {
    return NO;
  }
  [NSThread sleepForTimeInterval:remaining];
  return YES;
}

// The only playback decision. A rejected dispatch may already have
// delivered touches, so fallback must happen before calling XCTest.
- (BOOL)dispatchTouchRecord:(XCSynthesizedEventRecord *)record
                     stream:(XCSynthesizedEventRecord *)stream
                     player:(nullable FBW3CTouchStream *)player
                      error:(NSError **)error
{
  if (stream) {
    return [player dispatchRecord:stream error:error];
  }
  // Hover does not generate the button event XCTest normally waits up to
  // five seconds to confirm. Bound only the confirmation, never the move.
  if ([self.synthesizer isStandaloneHover:record.eventPaths]) {
    if (self.synthesizer.hoverDelay > 0) {
      [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:self.synthesizer.hoverDelay]];
      record = [self.synthesizer hoverRecordAfterDelay:record error:error];
      if (!record) {
        return NO;
      }
    }
    id proxy = FBXCTestDaemonsProxy.eventSynthesisProxy;
    if (proxy) {
      return [FBXCTestDaemonsProxy synthesizeEventWithRecord:record proxy:proxy confirmationInterval:0.1 error:error];
    }
  }
  return [FBXCTestDaemonsProxy synthesizeEventWithRecord:record wakeOnCompletion:self.synthesizer.hasRepeatedTaps error:error];
}

- (BOOL)dispatchTouchRecord:(XCSynthesizedEventRecord *)record error:(NSError **)error
{
  if (self.synthesizer.penStream) {
    return [self.synthesizer.penStream dispatchRecord:record error:error];
  }
  FBW3CTouchStream *player = [self.synthesizer playerForTouchRecord];
  XCSynthesizedEventRecord *stream = player ? [self.synthesizer recordForStream:player] : nil;
  return [self dispatchTouchRecord:record stream:stream player:player error:error];
}

- (BOOL)performRepeatedTapsWithError:(NSError **)error
{
  FBW3CTouchStream *player = [self.synthesizer playerForContinuousTaps];
  XCSynthesizedEventRecord *stream = player ? [self.synthesizer continuousRecordForPlayer:player] : nil;
  // A rejected dispatch could already have delivered events. Never retry it.
  BOOL sent = stream ? [player dispatchRecord:stream error:error]
                     : [self.synthesizer enumerateTapRecordsWithPlayback:self error:error];
  if (sent) {
    [self waitForTrailingPause];
  }
  return sent;
}

@end
#endif
