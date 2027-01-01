/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import "FBW3CActionsHelpers.h"
#import "FBW3CActionsSynthesizer.h"
#import "FBXCodeCompatibility.h"
#import "XCPointerEvent.h"
#import "XCPointerEventPath.h"

@interface FBW3CActionsSynthesizer (FBW3CKeyActionsTests)

- (nullable NSArray<XCPointerEventPath *> *)eventPathsWithKeyAction:(NSDictionary<NSString *, id> *)actionDescription
                                                        forActionId:(NSString *)actionId
                                                              error:(NSError **)error;
- (nullable NSArray<NSDictionary<NSString *, id> *> *)validatedActionsWithError:(NSError **)error;

@end

static NSString *K(unichar code)
{
  return [NSString stringWithFormat:@"%C", code];
}

static NSDictionary<NSString *, id> *Down(NSString *value)
{
  return @{@"type": @"keyDown", @"value": value};
}

static NSDictionary<NSString *, id> *Up(NSString *value)
{
  return @{@"type": @"keyUp", @"value": value};
}

static NSDictionary<NSString *, id> *Pause(id duration)
{
  return nil == duration ? @{@"type": @"pause"} : @{@"type": @"pause", @"duration": duration};
}

// A key press, which consists of the paired down and up items
static NSArray<NSDictionary<NSString *, id> *> *Press(NSString *value)
{
  return @[Down(value), Up(value)];
}

static NSArray<NSDictionary<NSString *, id> *> *Flat(NSArray<id> *parts)
{
  NSMutableArray *result = [NSMutableArray array];
  for (id part in parts) {
    if ([part isKindOfClass:NSArray.class]) {
      [result addObjectsFromArray:part];
    } else {
      [result addObject:part];
    }
  }
  return result.copy;
}

static NSArray<NSDictionary<NSString *, id> *> *KeyActions(NSArray<NSDictionary<NSString *, id> *> *items)
{
  return @[@{@"type": @"key", @"id": @"keyboard", @"actions": items}];
}

@interface FBW3CKeyActionsTests : XCTestCase
@end

@implementation FBW3CKeyActionsTests

- (FBW3CActionsSynthesizer *)synthesizerWithActions:(NSArray *)actions
{
  NSError *error;
  FBW3CActionsSynthesizer *synthesizer = [[FBW3CActionsSynthesizer alloc] initWithActions:actions
                                                                           forApplication:(id)nil
                                                                             elementCache:nil
                                                                                    error:&error];
  XCTAssertNotNil(synthesizer, @"%@", error);
  return synthesizer;
}

// Compact representation of the planned actions
- (nullable NSArray<NSString *> *)plan:(NSArray *)parts error:(NSError **)error
{
  NSArray<FBKeyAction *> *actions = [[self synthesizerWithActions:KeyActions(Flat(parts))] keyActionsWithError:error];
  if (nil == actions) {
    return nil;
  }
  NSMutableArray<NSString *> *result = [NSMutableArray array];
  for (FBKeyAction *action in actions) {
    switch (action.kind) {
      case FBKeyActionKindDelay:
        [result addObject:[NSString stringWithFormat:@"delay:%@", @(action.delay)]];
        break;
      case FBKeyActionKindModifiers:
        [result addObject:[NSString stringWithFormat:@"mod:%@", @(action.modifierFlags)]];
        break;
      case FBKeyActionKindText:
        [result addObject:[NSString stringWithFormat:@"text:%@", action.value]];
        break;
      case FBKeyActionKindKey:
        [result addObject:[NSString stringWithFormat:@"key:%@@%@", action.value, @(action.modifierFlags)]];
        break;
    }
  }
  return result.copy;
}

- (void)assertPlan:(NSArray *)parts equals:(NSArray<NSString *> *)expected
{
  NSError *error;
  XCTAssertEqualObjects([self plan:parts error:&error], expected, @"%@", error);
}

- (void)assertPlanFails:(NSArray *)parts
{
  NSError *error;
  XCTAssertNil([self plan:parts error:&error]);
  XCTAssertNotNil(error);
}

#pragma mark - Helpers

- (void)testModifierMapping
{
  XCTAssertEqualObjects(FBToMetaModifier(K(0xE008)), @2);
  XCTAssertEqualObjects(FBToMetaModifier(K(0xE050)), @2);
  XCTAssertEqualObjects(FBToMetaModifier(K(0xE009)), @4);
  XCTAssertEqualObjects(FBToMetaModifier(K(0xE051)), @4);
  XCTAssertEqualObjects(FBToMetaModifier(K(0xE00A)), @8);
  XCTAssertEqualObjects(FBToMetaModifier(K(0xE052)), @8);
  XCTAssertEqualObjects(FBToMetaModifier(K(0xE03D)), @16);
  XCTAssertEqualObjects(FBToMetaModifier(K(0xE053)), @16);
  XCTAssertEqualObjects(FBToMetaModifier(K(0xE000)), @0);
  XCTAssertNil(FBToMetaModifier(@"a"));
  XCTAssertNil(FBToMetaModifier(@""));
  XCTAssertNil(FBToMetaModifier(@"ab"));
}

- (void)testKeyboardKeyMapping
{
  XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE012)), K(0x2190));
  XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE013)), K(0x2191));
  XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE014)), K(0x2192));
  XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE015)), K(0x2193));
  XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE011)), K(0xF729));
  XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE010)), K(0xF72B));
  XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE00E)), K(0xF72C));
  XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE00F)), K(0xF72D));
  XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE031)), K(0xF704));
  XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE03C)), K(0xF70F));
  XCTAssertNil(FBMapToXCUIKeyboardKey(@"a"));
  XCTAssertNil(FBMapToXCUIKeyboardKey(K(0xE003)));
}

- (void)testNumpadKeysMapLikeTheKeysTheyStandFor
{
  // PageUp, PageDown, End, Home and the arrows of the numpad
  for (unichar offset = 0; offset < 8; ++offset) {
    XCTAssertEqualObjects(FBMapToXCUIKeyboardKey(K(0xE054 + offset)), FBMapToXCUIKeyboardKey(K(0xE00E + offset)));
  }
  // Insert and Delete of the numpad
  XCTAssertEqualObjects(FBMapIfSpecialCharacter(K(0xE05C)), FBMapIfSpecialCharacter(K(0xE016)));
  XCTAssertEqualObjects(FBMapIfSpecialCharacter(K(0xE05D)), FBMapIfSpecialCharacter(K(0xE017)));
  XCTAssertEqualObjects(FBMapIfSpecialCharacter(K(0xE00D)), @" ");
}

- (void)testRequiresKeyRecordPredicate
{
  // No text representation
  XCTAssertTrue(FBRequiresKeyRecord(K(0xE008)));
  XCTAssertTrue(FBRequiresKeyRecord(K(0xE012)));
  XCTAssertTrue(FBRequiresKeyRecord(K(0xE031)));
  XCTAssertTrue(FBRequiresKeyRecord(K(0xE016)));
  // Can be typed as text
  XCTAssertFalse(FBRequiresKeyRecord(@"a"));
  XCTAssertFalse(FBRequiresKeyRecord(K(0xE003)));
  XCTAssertFalse(FBRequiresKeyRecord(K(0xE006)));
  XCTAssertFalse(FBRequiresKeyRecord(K(0xE00D)));
  // The NULL key is a no-op for plain text
  XCTAssertFalse(FBRequiresKeyRecord(K(0xE000)));
  XCTAssertFalse(FBRequiresKeyRecord(@""));
}

#pragma mark - Routing

- (void)testRequiresKeyRecords
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }

  XCTAssertFalse([self synthesizerWithActions:KeyActions(Flat(@[Press(@"a"), Press(K(0xE003))]))].requiresKeyRecords);
  XCTAssertFalse([self synthesizerWithActions:KeyActions(Flat(@[Press(K(0xE000))]))].requiresKeyRecords);
  XCTAssertTrue([self synthesizerWithActions:KeyActions(Flat(@[Down(K(0xE009)), Press(@"a"), Up(K(0xE009))]))].requiresKeyRecords);
  XCTAssertTrue([self synthesizerWithActions:KeyActions(Flat(@[Press(K(0xE012))]))].requiresKeyRecords);
  // Repeated key downs are only supported by the planner
  XCTAssertTrue([self synthesizerWithActions:KeyActions(Flat(@[Down(@"a"), Down(@"a"), Up(@"a")]))].requiresKeyRecords);
  XCTAssertFalse([self synthesizerWithActions:KeyActions(Flat(@[Press(@"a"), Press(@"a")]))].requiresKeyRecords);

  NSArray *pointer = @[@{@"type": @"pointer", @"id": @"mouse", @"actions": @[]}];
  XCTAssertFalse([self synthesizerWithActions:pointer].requiresKeyRecords);
  NSDictionary *activePointer = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[@{@"type": @"pointerMove", @"x": @1, @"y": @2}]};
  NSArray *mixed = @[KeyActions(Flat(@[Press(K(0xE012))])).firstObject, activePointer];
  XCTAssertFalse([self synthesizerWithActions:mixed].requiresKeyRecords);
}

- (void)testPauseValueDoesNotSelectKeyboardPlanner
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSDictionary *pause = @{@"type": @"pause", @"duration": @100, @"value": K(0xE012)};
  NSArray *actions = KeyActions(Flat(@[Press(@"a"), pause, Press(@"b")]));
  XCTAssertFalse([self synthesizerWithActions:actions].requiresKeyRecords);
}

- (void)testIdleSourcesDoNotDisableKeyRecords
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSDictionary *keyboard = KeyActions(Flat(@[Press(K(0xE012))])).firstObject;
  NSDictionary *(^touch)(id) = ^(id duration) {
    return @{@"type": @"pointer", @"id": @"mouse", @"parameters": @{@"pointerType": @"touch"},
             @"actions": @[Pause(@0), Pause(duration)]};
  };
  NSDictionary *idleMouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[Pause(@0)]};
  XCTAssertTrue([self synthesizerWithActions:(@[idleMouse, keyboard])].requiresKeyRecords);
  XCTAssertTrue([self synthesizerWithActions:(@[touch(@0), keyboard])].requiresKeyRecords);
  FBW3CActionsSynthesizer *synth = [self synthesizerWithActions:@[touch(@50), keyboard]];
  XCTAssertTrue(synth.requiresKeyRecords);
  NSError *error = nil;
  NSArray<FBKeyAction *> *plan = [synth keyActionsWithError:&error];
  XCTAssertEqual(plan.count, 2u, @"%@", error);
  XCTAssertEqual(plan.firstObject.kind, FBKeyActionKindKey);
  XCTAssertEqual(plan.lastObject.kind, FBKeyActionKindDelay);
  XCTAssertEqualWithAccuracy(plan.lastObject.delay, 0.05, 0.001);
  XCTAssertFalse([self synthesizerWithActions:(@[touch(@NO), keyboard])].requiresKeyRecords);
}

- (void)testCancelledPointerMoveLeavesShiftAndKeyboardTimingIntact
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSString *shift = K(0xE008);
  NSDictionary *keys = KeyActions(@[Down(shift), Pause(@100), Down(@"a"), Up(@"a"), Up(shift)]).firstObject;
  NSDictionary *finger = @{
    @"type": @"pointer", @"id": @"finger", @"parameters": @{@"pointerType": @"touch"},
    @"actions": @[
      @{@"type": @"pointerMove", @"x": @10, @"y": @20, @"duration": @500},
      @{@"type": @"pointerCancel"},
    ],
  };
  FBW3CActionsSynthesizer *synth = [self synthesizerWithActions:@[finger, keys]];
  XCTAssertTrue(synth.requiresKeyRecords);
  NSError *error = nil;
  NSArray<FBKeyAction *> *plan = [synth keyActionsWithError:&error];
  XCTAssertEqual(plan.count, 4u, @"%@", error);
  if (plan.count == 4) {
    XCTAssertEqual(plan[0].kind, FBKeyActionKindModifiers);
    XCTAssertEqualWithAccuracy(plan[1].delay, 0.1, 0.001);
    XCTAssertEqualObjects(plan[2].value, @"A");
    XCTAssertEqual(plan[3].kind, FBKeyActionKindModifiers);
  }
}

- (void)testRepeatedKeyDownWithIdleTouchUsesKeyboardPlanner
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSDictionary *keyboard = KeyActions(@[Down(@"a"), Down(@"a"), Up(@"a")]).firstObject;
  NSDictionary *idle = @{@"type": @"pointer", @"id": @"finger", @"parameters": @{@"pointerType": @"touch"},
                         @"actions": @[Pause(@0), Pause(@0), Pause(@100)]};
  FBW3CActionsSynthesizer *synth = [self synthesizerWithActions:@[keyboard, idle]];
  XCTAssertTrue(synth.requiresKeyRecords);
  NSError *error = nil;
  NSArray<FBKeyAction *> *plan = [synth keyActionsWithError:&error];
  XCTAssertEqual(plan.count, 2u, @"%@", error);
  XCTAssertEqualObjects(plan.firstObject.value, @"aa");
  XCTAssertEqualWithAccuracy(plan.lastObject.delay, 0.1, 0.001);
}

- (void)testIdleTicksKeepModifiersHeldAndIncludeTrailingWait
{
  NSString *shift = K(0xE008);
  NSDictionary *keyboard = KeyActions(@[Down(shift), Pause(@50), Down(@"a"), Up(@"a"), Up(shift)]).firstObject;
  NSDictionary *clock = @{@"type": @"none", @"id": @"timer",
                          @"actions": @[Pause(@0), Pause(@100), Pause(@0), Pause(@0), Pause(@0), Pause(@80)]};
  NSError *error = nil;
  NSArray<FBKeyAction *> *plan = [[self synthesizerWithActions:@[keyboard, clock]] keyActionsWithError:&error];
  XCTAssertEqual(plan.count, 5u, @"%@", error);
  if (plan.count == 5) {
    XCTAssertEqual(plan[0].kind, FBKeyActionKindModifiers);
    XCTAssertEqualWithAccuracy(plan[1].delay, 0.1, 0.001);
    XCTAssertEqualObjects(plan[2].value, @"A");
    XCTAssertEqual(plan[3].kind, FBKeyActionKindModifiers);
    XCTAssertEqualWithAccuracy(plan[4].delay, 0.08, 0.001);
  }
}

- (void)testEmptySourcesDoNotAffectRouting
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }

  NSDictionary *keyboard = KeyActions(Flat(@[Down(K(0xE008)), Press(@"a"), Up(K(0xE008))])).firstObject;
  NSDictionary *emptyKeyboard = @{@"type": @"key", @"id": @"keyboard2", @"actions": @[]};
  NSDictionary *emptyPointer = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[]};
  NSArray *withEmptyKeyboard = @[keyboard, emptyKeyboard];
  NSArray *withEmptySources = @[emptyPointer, keyboard, emptyKeyboard];
  XCTAssertTrue([self synthesizerWithActions:withEmptyKeyboard].requiresKeyRecords);
  XCTAssertTrue([self synthesizerWithActions:withEmptySources].requiresKeyRecords);

  // Invalid empty sources are left to the regular path, which reports them
  NSDictionary *noId = @{@"type": @"key", @"actions": @[]};
  NSDictionary *duplicateId = @{@"type": @"key", @"id": @"keyboard", @"actions": @[]};
  NSArray *withNoId = @[keyboard, noId];
  NSArray *withDuplicateId = @[keyboard, duplicateId];
  XCTAssertFalse([self synthesizerWithActions:withNoId].requiresKeyRecords);
  XCTAssertFalse([self synthesizerWithActions:withDuplicateId].requiresKeyRecords);

  // The ids of empty sources are reserved regardless of the order
  NSArray *duplicateFirst = @[duplicateId, keyboard];
  for (NSArray *sources in @[withDuplicateId, duplicateFirst]) {
    NSError *validationError;
    XCTAssertNil([[self synthesizerWithActions:sources] validatedActionsWithError:&validationError]);
    XCTAssertTrue([validationError.localizedDescription containsString:@"is not unique"]);
  }

  NSError *error;
  NSArray<FBKeyAction *> *plan = [[self synthesizerWithActions:withEmptyKeyboard] keyActionsWithError:&error];
  XCTAssertNotNil(plan, @"%@", error);
  XCTAssertEqual(plan.count, 3u);
  XCTAssertEqualObjects(plan[1].value, @"A");
}

#pragma mark - Planning

- (void)testPlainKeysAreBatchedIntoSingleText
{
  [self assertPlan:@[Press(@"a"), Press(@"b"), Press(@"c")] equals:@[@"text:abc"]];
}

- (void)testPauseSplitsText
{
  [self assertPlan:@[Press(@"a"), Pause(@100), Press(@"b")]
            equals:@[@"text:a", @"delay:0.1", @"text:b"]];
}

- (void)testPausesWithoutPositiveDurationAreIgnored
{
  [self assertPlan:@[Press(@"a"), Pause(nil), Press(@"b")] equals:@[@"text:ab"]];
  [self assertPlan:@[Press(@"a"), Pause(@0), Press(@"b")] equals:@[@"text:ab"]];
  [self assertPlan:@[Pause(nil), Press(@"a"), Pause(nil)] equals:@[@"text:a"]];
}

- (void)testHeldModifierAcrossPause
{
  NSString *shift = K(0xE008);
  [self assertPlan:@[Down(shift), Press(@"a"), Pause(@100), Press(@"b"), Up(shift), Press(@"c")]
            equals:@[@"mod:2", @"text:A", @"delay:0.1", @"text:B", @"mod:0", @"text:c"]];
}

- (void)testModifierCombination
{
  NSString *command = K(0xE03D);
  [self assertPlan:@[Press(@"a"), Press(@"b"), Down(command), Press(@"a"), Up(command), Press(@"x")]
            equals:@[@"text:ab", @"mod:16", @"key:a@16", @"mod:0", @"text:x"]];
}

- (void)testSeveralModifiersAreCombined
{
  [self assertPlan:@[Down(K(0xE009)), Down(K(0xE008)), Press(@"a"), Up(K(0xE008)), Press(@"b"), Up(K(0xE009))]
            equals:@[@"mod:4", @"mod:6", @"key:a@6", @"mod:4", @"key:b@4", @"mod:0"]];
}

- (void)testLeftAndRightVariantsAreCountedSeparately
{
  NSString *left = K(0xE008);
  NSString *right = K(0xE050);
  [self assertPlan:@[Down(left), Down(right), Up(left), Press(@"a"), Up(right), Press(@"b")]
            equals:@[@"mod:2", @"text:A", @"mod:0", @"text:b"]];
}

- (void)testRepeatedModifierPressIsARepeat
{
  NSString *shift = K(0xE008);
  [self assertPlan:@[Down(shift), Down(shift), Up(shift), Press(@"a")]
            equals:@[@"mod:2", @"mod:0", @"text:a"]];
}

- (void)testRepeatedKeyDownIsDispatchedEachTime
{
  NSString *shift = K(0xE008);
  [self assertPlan:@[Down(shift), Down(@"a"), Down(@"a"), Up(@"a"), Up(shift)]
            equals:@[@"mod:2", @"text:AA", @"mod:0"]];
  [self assertPlan:@[Down(@"a"), Down(@"a"), Up(@"a")] equals:@[@"text:aa"]];
}

- (void)testKeyIsTypedWithModifiersPressedAtKeyDown
{
  NSString *command = K(0xE03D);
  NSArray *expected = @[@"mod:16", @"key:a@16", @"mod:0"];
  // The order of the releases must not matter
  [self assertPlan:@[Down(command), Down(@"a"), Up(command), Up(@"a")] equals:expected];
  [self assertPlan:@[Down(command), Down(@"a"), Up(@"a"), Up(command)] equals:expected];
  // The modifier pressed after the key does not apply to it
  [self assertPlan:@[Down(@"a"), Down(command), Up(@"a"), Up(command)]
            equals:@[@"text:a", @"mod:16", @"mod:0"]];
}

- (void)testShiftedLettersAreTypedAsText
{
  NSString *shift = K(0xE008);
  [self assertPlan:@[Down(shift), Press(@"a"), Press(@"1"), Up(shift)]
            equals:@[@"mod:2", @"text:A", @"key:1@2", @"mod:0"]];
  // Other modifiers keep the letter as a key
  [self assertPlan:@[Down(K(0xE009)), Down(shift), Press(@"a"), Up(shift), Up(K(0xE009))]
            equals:@[@"mod:4", @"mod:6", @"key:a@6", @"mod:4", @"mod:0"]];
}

- (void)testNullKeyReleasesAllModifiers
{
  NSString *control = K(0xE009);
  NSString *shift = K(0xE008);
  [self assertPlan:@[Down(control), Down(shift), Press(K(0xE000)), Press(@"a"), Up(shift), Up(control)]
            equals:@[@"mod:4", @"mod:6", @"mod:0", @"text:a"]];
}

- (void)testNullKeepsOrdinaryKeysPressed
{
  NSString *shift = K(0xE008);
  [self assertPlan:@[Down(shift), Down(@"a"), Press(K(0xE000)), Up(@"a"), Up(shift), Press(@"b")]
            equals:@[@"mod:2", @"text:A", @"mod:0", @"text:b"]];
}

- (void)testNullKeyReleasesModifiersWithoutKeyUp
{
  NSString *shift = K(0xE008);
  NSArray *expected = @[@"mod:2", @"mod:0", @"text:a"];
  [self assertPlan:@[Down(shift), Down(K(0xE000)), Up(K(0xE000)), Down(@"a"), Up(@"a")] equals:expected];
  // The key up of the released modifier is still accepted
  [self assertPlan:@[Down(shift), Down(K(0xE000)), Up(K(0xE000)), Down(@"a"), Up(@"a"), Up(shift)] equals:expected];
}

- (void)testRepeatedNullKeyReleasesModifiersEachTime
{
  NSString *shift = K(0xE008);
  NSString *null = K(0xE000);
  [self assertPlan:@[Down(null), Down(shift), Down(null), Up(null), Down(@"a"), Up(@"a")]
            equals:@[@"mod:2", @"mod:0", @"text:a"]];
}

- (void)testNavigationKeysSeparateText
{
  [self assertPlan:@[Press(@"a"), Press(@"b"), Press(K(0xE012)), Press(K(0xE003))]
            equals:@[@"text:ab", [NSString stringWithFormat:@"key:%@@0", K(0x2190)], @"text:\b"]];
}

- (void)testNumpadKeysArePlannedLikeTheKeysTheyStandFor
{
  [self assertPlan:@[Press(@"a"), Press(K(0xE058)), Press(K(0xE05D))]
            equals:@[@"text:a", [NSString stringWithFormat:@"key:%@@0", K(0x2190)], @"text:\x7F"]];
}

- (void)testArrowKeyUnderModifier
{
  NSString *shift = K(0xE008);
  [self assertPlan:@[Down(shift), Press(K(0xE012)), Up(shift)]
            equals:@[@"mod:2", [NSString stringWithFormat:@"key:%@@2", K(0x2190)], @"mod:0"]];
}

- (void)testSpecialCharacterIsTypedAsKeyUnderModifier
{
  NSString *control = K(0xE009);
  [self assertPlan:@[Down(control), Press(K(0xE006)), Up(control)]
            equals:@[@"mod:4", @"key:\r@4", @"mod:0"]];
}

#pragma mark - Validation

- (void)testUnbalancedKeysAreRejected
{
  [self assertPlanFails:@[Up(@"a")]];
  [self assertPlanFails:@[Down(@"a")]];
  [self assertPlanFails:@[Down(K(0xE009)), Press(@"a")]];
  [self assertPlanFails:@[Down(@"a"), Up(@"b")]];
}

- (void)testFirstUnmatchedKeyDownIsReportedInInputOrder
{
  NSError *error;
  NSArray *sequence = @[Down(@"a"), Up(@"a"), Down(@"b"), Down(@"a")];
  XCTAssertNil([self plan:sequence error:&error]);
  XCTAssertTrue([error.localizedDescription containsString:@"'b'"], @"%@", error);
}

- (void)testBalancedKeysAcrossPauseAreAccepted
{
  NSString *control = K(0xE009);
  [self assertPlan:@[Down(control), Pause(@100), Up(control)] equals:@[@"mod:4", @"delay:0.1", @"mod:0"]];
}

- (void)testUnsupportedKeysAreRejected
{
  NSString *insert = K(0xE016);
  [self assertPlanFails:@[Press(insert)]];
  [self assertPlanFails:@[Down(K(0xE009)), Press(insert), Up(K(0xE009))]];
}

- (void)testDeleteKeysUnderModifierAreRejected
{
  NSString *shift = K(0xE008);
  [self assertPlanFails:@[Down(shift), Press(K(0xE003)), Up(shift)]];
  [self assertPlanFails:@[Down(shift), Press(K(0xE017)), Up(shift)]];
  [self assertPlanFails:@[Down(shift), Press(K(0xE05D)), Up(shift)]];
}

- (void)testInvalidPausesAreRejected
{
  [self assertPlanFails:@[Press(@"a"), Pause(@-1)]];
  // The total pause duration is limited
  [self assertPlanFails:@[Pause(@200000), Press(@"a"), Pause(@200000)]];
  [self assertPlan:@[Pause(@300000)] equals:@[@"delay:300"]];
}

- (void)testCumulativeKeyPauseLimit
{
  [self assertPlan:@[Pause(@200000), Pause(@100000)] equals:@[@"delay:200", @"delay:100"]];

  NSArray *overLimit = @[Pause(@200000), Pause(@100001)];
  NSError *error = nil;
  XCTAssertNil([self plan:overLimit error:&error]);
  XCTAssertEqualObjects(error.domain, FBW3CInvalidArgumentDomain);
}

- (void)testKeyActionRequiresId
{
  NSArray *actions = @[@{@"type": @"key", @"actions": Press(@"a")}];
  NSError *error;
  XCTAssertNil([[self synthesizerWithActions:actions] keyActionsWithError:&error]);
  XCTAssertNotNil(error);
}

#pragma mark - Text typing path

- (NSArray<NSString *> *)typedTextsOf:(NSArray *)parts
{
  NSError *error;
  NSArray<XCPointerEventPath *> *paths = [[self synthesizerWithActions:KeyActions(Flat(parts))]
                                          eventPathsWithKeyAction:KeyActions(Flat(parts)).firstObject
                                          forActionId:@"keyboard"
                                          error:&error];
  XCTAssertNotNil(paths, @"%@", error);
  NSMutableArray<NSString *> *result = [NSMutableArray array];
  for (XCPointerEventPath *path in paths) {
    for (XCPointerEvent *event in path.pointerEvents) {
      [result addObject:event.string ?: @""];
    }
  }
  return result.copy;
}

- (void)assertTyped:(NSArray *)parts equals:(NSArray<NSString *> *)expected
{
  XCTAssertEqualObjects([self typedTextsOf:parts], expected);
}

- (void)testPauseWithDurationSplitsTypedText
{
  [self assertTyped:@[Press(@"a"), Pause(@100), Press(@"b")] equals:@[@"a", @"b"]];
}

- (void)testPauseWithoutDurationDoesNotSplitTypedText
{
  [self assertTyped:@[Press(@"a"), Pause(nil), Press(@"b")] equals:@[@"ab"]];
  [self assertTyped:@[Press(@"a"), Pause(@0), Press(@"b")] equals:@[@"ab"]];
}

- (void)testTrailingPauseWithoutDurationKeepsTypedText
{
  [self assertTyped:@[Press(@"a"), Pause(nil)] equals:@[@"a"]];
}

@end
