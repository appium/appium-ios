/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBW3CActionsSynthesizer-Private.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

#import "FBErrorBuilder.h"
#import "FBConfiguration.h"
#import "FBMacros.h"
#import "FBGestureCoordinateContext.h"
#import "FBW3CActionsHelpers.h"
#import "FBXCodeCompatibility.h"
#import "XCPointerEvent.h"

@implementation FBKeyAction

@end

@implementation FBKeyActionStep

@end

// Left and right modifiers share a flag but can be released independently.
static NSUInteger FBUpdateModifiers(NSMutableSet<NSString *> *modifiers, FBW3CAction *item, NSUInteger flag)
{
  if (item.kind == FBW3CKeyUp) {
    [modifiers removeObject:item.value];
  } else if (flag == 0) {
    // WebDriver NULL releases all modifiers.
    [modifiers removeAllObjects];
  } else {
    [modifiers addObject:item.value];
  }
  NSUInteger flags = 0;
  for (NSString *key in modifiers) {
    flags |= FBToMetaModifier(key).unsignedIntegerValue;
  }
  return flags;
}

// XCUIKeyModifierShift
#define FBKeyModifierShift 2

@implementation FBW3CActionsSynthesizer (Keyboard)

- (BOOL)requiresKeyRecords
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    return NO;
  }
  FBW3CInputSource *keyboard = [self timelineWithError:nil].singleKeyboard;
  if (keyboard.hasRepeatedKeyDown) {
    return YES;
  }
  for (FBW3CAction *item in keyboard.items) {
    if (item.kind == FBW3CKeyDown && FBRequiresKeyRecord(item.value)) {
      return YES;
    }
  }
  return NO;
}

+ (XCPointerEventPath *)modifiersPathWithFlags:(NSUInteger)flags
{
  XCPointerEventPath *path = [[XCPointerEventPath alloc] initForTextInput];
  // Presses/releases the actual modifier keys
  [path setModifiers:flags mergeWithCurrentModifierFlags:NO atOffset:0];
  return path;
}

- (nullable XCSynthesizedEventRecord *)keyRecordWithPath:(XCPointerEventPath *)path
                                   beginsPersistentState:(BOOL)begins
                                     endsPersistentState:(BOOL)ends
                                                   error:(NSError **)error
{
  FBGestureCoordinateContext *context = [FBGestureCoordinateContext contextWithDisplayRequired:NO error:error];
  XCSynthesizedEventRecord *record = nil == context ? nil : [self eventRecordForContext:context error:error];
  if (nil == record) {
    return nil;
  }
  [record addPointerEventPath:path];
  record.beginsPersistentState = begins;
  record.endsPersistentState = ends;
  return record;
}

- (nullable FBKeyActionStep *)keyStepWithPath:(XCPointerEventPath *)path
                        beginsPersistentState:(BOOL)begins
                          endsPersistentState:(BOOL)ends
                                        error:(NSError **)error
{
  XCSynthesizedEventRecord *record = [self keyRecordWithPath:path
                                       beginsPersistentState:begins
                                         endsPersistentState:ends
                                                       error:error];
  if (nil == record) {
    return nil;
  }
  FBKeyActionStep *step = [FBKeyActionStep new];
  step.record = record;
  step.beginsPersistentState = begins;
  step.endsPersistentState = ends;
  return step;
}

// Plans the accumulated text (if any) as a single action
static void FBFlushText(NSMutableString *text, NSMutableArray<FBKeyAction *> *actions)
{
  if (0 == text.length) {
    return;
  }
  FBKeyAction *action = [FBKeyAction new];
  action.kind = FBKeyActionKindText;
  action.value = text.copy;
  [actions addObject:action];
  [text setString:@""];
}

static void FBAppendDelay(double duration, NSMutableString *pendingText, NSMutableArray<FBKeyAction *> *result)
{
  if (duration > 0) {
    FBFlushText(pendingText, result);
    FBKeyAction *delay = [FBKeyAction new];
    delay.kind = FBKeyActionKindDelay;
    delay.delay = FBMillisToSeconds(duration);
    [result addObject:delay];
  }
}

static BOOL FBAppendKeyPress(NSString *value, NSString *actionId, NSUInteger flags,
                            NSMutableString *pendingText, NSMutableArray<FBKeyAction *> *result,
                            NSError **error)
{
  NSString *key = FBMapToXCUIKeyboardKey(value);
  NSString *text = FBMapIfSpecialCharacter(value);
  if (nil == key && 0 == text.length) {
    NSString *description = [NSString stringWithFormat:@"The key '%@' in '%@' is not supported", value, actionId];
    [[FBErrorBuilder.builder withDescription:description] buildError:error];
    return NO;
  }
  unichar code = [value characterAtIndex:0];
  BOOL isDeletion = 0xE003 == code || 0xE017 == code || 0xE05D == code;
  if (nil == key && flags > 0 && isDeletion) {
    // Delete keys are only delivered as text, which cannot carry modifiers
    NSString *description = [NSString stringWithFormat:@"The key '%@' in '%@' is not supported while modifier keys are pressed", value, actionId];
    [[FBErrorBuilder.builder withDescription:description] buildError:error];
    return NO;
  }
  NSString *shifted = text.uppercaseString;
  if (nil == key && FBKeyModifierShift == flags && shifted.length == text.length && ![shifted isEqualToString:text]) {
    // Shifted letters are typed as text: physical devices ignore them when sent as modified keys
    [pendingText appendString:shifted];
    return YES;
  }
  if (nil == key && 0 == flags) {
    [pendingText appendString:text];
    return YES;
  }
  FBFlushText(pendingText, result);
  FBKeyAction *keyAction = [FBKeyAction new];
  keyAction.kind = FBKeyActionKindKey;
  keyAction.value = key ?: text;
  keyAction.modifierFlags = flags;
  [result addObject:keyAction];
  return YES;
}

- (nullable NSArray<FBKeyAction *> *)keyActionsWithError:(NSError **)error
{
  FBW3CActionTimeline *timeline = [self timelineWithError:error];
  if (!timeline) {
    return nil;
  }
  FBW3CInputSource *keyboard = timeline.singleKeyboard;
  if (!keyboard) {
    FBInvalidActionArgument(@"Expected a single keyboard with no other active inputs", error);
    return nil;
  }
  NSString *actionId = keyboard.identifier;
  if (timeline.tickOffsets.lastObject.doubleValue > MAX_ACTIONS_PAUSES_MS) {
    FBInvalidActionArgument([NSString stringWithFormat:@"The total duration of pauses in '%@' must not exceed %@ seconds",
                             actionId, @(MAX_ACTIONS_PAUSES_MS / 1000)], error);
    return nil;
  }

  NSMutableArray<FBKeyAction *> *result = [NSMutableArray array];
  NSMutableString *pendingText = [NSMutableString string];
  NSMutableSet<NSString *> *modifiers = [NSMutableSet set];
  NSUInteger flags = 0;
  // Idle inputs can extend any tick, including ticks after the last key.
  NSArray<NSNumber *> *offsets = timeline.tickOffsets;
  for (NSUInteger i = 0; i < offsets.count; i++) {
    if (i > 0) {
      FBAppendDelay(offsets[i].doubleValue - offsets[i - 1].doubleValue, pendingText, result);
    }
    FBW3CAction *item = i < keyboard.items.count ? keyboard.items[i] : nil;
    if (!item || item.kind == FBW3CPause) {
      continue;
    }

    NSNumber *modifier = FBToMetaModifier(item.value);
    if (!modifier) {
      // Type every down, including repeats, with the modifiers held at that tick.
      if (item.kind == FBW3CKeyDown && !FBAppendKeyPress(item.value, actionId, flags, pendingText, result, error)) {
        return nil;
      }
      continue;
    }

    NSUInteger nextFlags = FBUpdateModifiers(modifiers, item, modifier.unsignedIntegerValue);
    if (nextFlags != flags) {
      FBFlushText(pendingText, result);
      FBKeyAction *change = [FBKeyAction new];
      change.kind = FBKeyActionKindModifiers;
      change.modifierFlags = nextFlags;
      [result addObject:change];
      flags = nextFlags;
    }
  }
  FBFlushText(pendingText, result);
  return result.copy;
}

@end

@implementation FBW3CActionsSynthesizer (KeyboardPaths)

// XCTest calculates modifier key events for a whole record upfront, so keys typed under a modifier
// go to their own records. The modifiers survive between the records thanks to the persistent state.
- (nullable NSArray<FBKeyActionStep *> *)keyActionStepsWithError:(NSError **)error
{
  NSArray<FBKeyAction *> *actions = [self keyActionsWithError:error];
  if (nil == actions) {
    return nil;
  }

  NSMutableArray<FBKeyActionStep *> *result = [NSMutableArray array];
  NSUInteger heldFlags = 0;
  for (FBKeyAction *action in actions) {
    if (FBKeyActionKindDelay == action.kind) {
      FBKeyActionStep *step = [FBKeyActionStep new];
      step.delay = action.delay;
      [result addObject:step];
      continue;
    }

    XCPointerEventPath *path;
    BOOL begins = NO, ends = NO;
    if (FBKeyActionKindModifiers == action.kind) {
      path = [self.class modifiersPathWithFlags:action.modifierFlags];
      begins = 0 == heldFlags;
      ends = 0 == action.modifierFlags;
      heldFlags = action.modifierFlags;
    } else if (FBKeyActionKindText == action.kind) {
      path = [[XCPointerEventPath alloc] initForTextInput];
      [path typeText:action.value
            atOffset:0
         typingSpeed:FBConfiguration.sharedInstance.maxTypingFrequency
        shouldRedact:YES];
    } else {
      path = [[XCPointerEventPath alloc] initForTextInput];
      [path typeKey:action.value modifiers:action.modifierFlags atOffset:0];
    }
    FBKeyActionStep *step = [self keyStepWithPath:path beginsPersistentState:begins endsPersistentState:ends error:error];
    if (nil == step) {
      return nil;
    }
    [result addObject:step];
  }
  return result.copy;
}

- (nullable XCSynthesizedEventRecord *)modifierReleaseRecord
{
  return [self keyRecordWithPath:[self.class modifiersPathWithFlags:0]
           beginsPersistentState:NO
             endsPersistentState:YES
                           error:nil];
}

// The chain is already validated. XCTest types text at release time, so
// group only key releases with the same shared offset.
- (nullable NSArray<XCPointerEventPath *> *)eventPathsForKeyboard:(FBW3CInputSource *)source
                                                           error:(NSError **)error
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    [[FBErrorBuilder.builder withDescription:@"Keyboard actions are not supported by this XCTest version"] buildError:error];
    return nil;
  }
  // One text release cannot represent several downs.
  if (source.hasRepeatedKeyDown) {
    FBInvalidActionArgument(@"Cannot combine repeated keyDown actions with another active input source", error);
    return nil;
  }

  NSMutableArray<XCPointerEventPath *> *paths = [NSMutableArray array];
  NSMutableString *text = [NSMutableString string];
  double offset = 0;
  for (FBW3CAction *item in source.items) {
    // A modifier may be released by NULL without a matching keyUp.
    if (item.kind == FBW3CKeyDown && FBRequiresKeyRecord(item.value)) {
      FBInvalidActionArgument(@"Cannot combine keys requiring separate records with another active input source", error);
      return nil;
    }
    if (item.kind != FBW3CKeyUp) {
      continue;
    }
    if (text.length && item.offset > offset) {
      [paths addObject:[self textPath:text atOffset:offset]];
      text = [NSMutableString string];
    }
    offset = item.offset;
    [text appendString:FBMapIfSpecialCharacter(item.value)];
  }
  if (text.length) {
    [paths addObject:[self textPath:text atOffset:offset]];
  }
  return paths;
}

- (XCPointerEventPath *)textPath:(NSString *)text atOffset:(double)offset
{
  XCPointerEventPath *path = [[XCPointerEventPath alloc] initForTextInput];
  [path typeText:text
        atOffset:FBMillisToSeconds(offset)
     typingSpeed:FBConfiguration.sharedInstance.maxTypingFrequency
    shouldRedact:YES];
  return path;
}

@end
#endif
