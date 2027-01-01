/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import "FBIntegrationTestCase.h"
#import "XCUIElement.h"
#import "XCUIElement+FBTyping.h"
#import "XCUIApplication+FBTouchAction.h"
#import "XCUIElement+FBWebDriverAttributes.h"
#import "FBRuntimeUtils.h"
#import "FBW3CActionsHelpers.h"
#import "FBXCodeCompatibility.h"


@interface FBW3CTypeActionsTests : FBIntegrationTestCase
@end

@implementation FBW3CTypeActionsTests

- (void)setUp
{
  [super setUp];
  [self launchApplication];
  [self goToAttributesPage];
}

- (void)testTextTyping
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }

  XCUIElement *textField = self.testedApplication.textFields[@"aIdentifier"];
  [textField tap];
  NSArray<NSDictionary<NSString *, id> *> *typeAction =
    @[
      @{
      @"type": @"key",
      @"id": @"keyboard2",
      @"actions": @[
          @{@"type": @"pause", @"duration": @500},
          @{@"type": @"keyDown", @"value": @"🏀"},
          @{@"type": @"keyUp", @"value": @"🏀"},
          @{@"type": @"keyDown", @"value": @"N"},
          @{@"type": @"keyUp", @"value": @"N"},
          @{@"type": @"keyDown", @"value": @"B"},
          @{@"type": @"keyUp", @"value": @"B"},
          @{@"type": @"keyDown", @"value": @"A"},
          @{@"type": @"keyUp", @"value": @"A"},
          @{@"type": @"keyDown", @"value": @"a"},
          @{@"type": @"keyUp", @"value": @"a"},
          @{@"type": @"keyDown", @"value": [NSString stringWithFormat:@"%C", 0xE003]},
          @{@"type": @"keyUp", @"value": [NSString stringWithFormat:@"%C", 0xE003]},
          @{@"type": @"pause", @"duration": @500},
          ],
      },
    ];
  NSError *error;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:typeAction
                                                elementCache:nil
                                                       error:&error]);
  XCTAssertNil(error);
  XCTAssertEqualObjects(textField.wdValue, @"🏀NBA");
}


static NSDictionary<NSString *, id> *FBKeyDown(NSString *value) { return @{@"type": @"keyDown", @"value": value}; }
static NSDictionary<NSString *, id> *FBKeyUp(NSString *value) { return @{@"type": @"keyUp", @"value": value}; }

- (void)performKeyActions:(NSArray<NSDictionary<NSString *, id> *> *)items
{
  NSArray *actions = @[@{@"type": @"key", @"id": @"keyboard", @"actions": items}];
  NSError *error;
  BOOL result = [self.testedApplication fb_performW3CActions:actions elementCache:nil error:&error];
  XCTAssertTrue(result, @"%@", error);
  XCTAssertNil(error);
}

- (void)testRejectedMixedKeysDoNotTapOrType
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  XCUIElement *field = self.testedApplication.textFields[@"aIdentifier"];
  [field tap];
  XCUIElement *toggle = self.testedApplication.switches.element;
  CGRect frame = toggle.frame;
  NSString *initialValue = toggle.wdValue;
  NSDictionary *finger = @{
    @"type": @"pointer", @"id": @"finger", @"parameters": @{@"pointerType": @"touch"},
    @"actions": @[
      @{@"type": @"pointerMove", @"x": @(CGRectGetMidX(frame)), @"y": @(CGRectGetMidY(frame))},
      @{@"type": @"pointerDown"},
      // A zero-duration tap can leave the switch unchanged even if it was dispatched.
      @{@"type": @"pause", @"duration": @100},
      @{@"type": @"pointerUp"},
    ],
  };
  NSArray *repeat = @[FBKeyDown(@"a"), FBKeyDown(@"a"), FBKeyUp(@"a")];
  NSString *shift = @"\uE008";
  NSArray *modified = @[FBKeyDown(shift), @{@"type": @"pause", @"duration": @100},
                        FBKeyDown(@"a"), FBKeyUp(@"a"), FBKeyUp(shift)];
  NSArray *plain = @[FBKeyDown(@"a"), FBKeyUp(@"a")];
  // Wait 500 ms after the tap ends. Even with a gap, XCTest can deliver only one source.
  NSDictionary *idleTick = @{@"type": @"pause"};
  NSArray *afterTap = @[idleTick, idleTick, idleTick, idleTick, @{@"type": @"pause", @"duration": @500},
                        FBKeyDown(@"a"), FBKeyUp(@"a")];
  for (NSArray *items in @[plain, repeat, modified, afterTap]) {
    NSDictionary *keys = @{@"type": @"key", @"id": @"keyboard", @"actions": items};
    for (NSArray *actions in @[@[finger, keys], @[keys, finger]]) {
      NSError *error = nil;
      XCTAssertFalse([self.testedApplication fb_performW3CActions:actions elementCache:nil error:&error]);
      XCTAssertEqualObjects(error.domain, FBW3CInvalidArgumentDomain);
      XCTAssertEqualObjects(toggle.wdValue, initialValue);
      XCTAssertNil(field.wdValue);
    }
  }
  [self performKeyActions:repeat];
  XCTAssertEqualObjects(field.wdValue, @"aa");

  NSDictionary *idle = @{@"type": @"pointer", @"id": @"finger", @"parameters": @{@"pointerType": @"touch"},
                         @"actions": @[@{@"type": @"pause", @"duration": @0}]};
  NSDictionary *keyboard = @{@"type": @"key", @"id": @"keyboard", @"actions": modified};
  NSError *error = nil;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:(@[idle, keyboard]) elementCache:nil error:&error], @"%@", error);
  XCTAssertEqualObjects(field.wdValue, @"aaA");
}

- (void)testHeldShiftModifier
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }

  XCUIElement *textField = self.testedApplication.textFields[@"aIdentifier"];
  [textField tap];
  NSString *shift = [NSString stringWithFormat:@"%C", 0xE008];
  [self performKeyActions:@[
    FBKeyDown(shift),
    FBKeyDown(@"a"), FBKeyUp(@"a"),
    @{@"type": @"pause", @"duration": @100},
    FBKeyDown(@"b"), FBKeyUp(@"b"),
    FBKeyUp(shift),
    FBKeyDown(@"c"), FBKeyUp(@"c"),
  ]];
  XCTAssertEqualObjects(textField.wdValue, @"ABc");
}

- (void)testHeldCommandSelectAll
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }

  XCUIElement *textField = self.testedApplication.textFields[@"aIdentifier"];
  [textField tap];
  NSString *command = [NSString stringWithFormat:@"%C", 0xE03D];
  [self performKeyActions:@[
    FBKeyDown(@"a"), FBKeyUp(@"a"), FBKeyDown(@"b"), FBKeyUp(@"b"),
    FBKeyDown(command), FBKeyDown(@"a"), FBKeyUp(@"a"), FBKeyUp(command),
    FBKeyDown(@"x"), FBKeyUp(@"x"),
  ]];
  XCTAssertEqualObjects(textField.wdValue, @"x");
}

- (void)testHeldShiftWithArrowKey
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }

  XCUIElement *textField = self.testedApplication.textFields[@"aIdentifier"];
  [textField tap];
  NSString *shift = [NSString stringWithFormat:@"%C", 0xE008];
  NSString *left = [NSString stringWithFormat:@"%C", 0xE012];
  [self performKeyActions:@[
    FBKeyDown(@"a"), FBKeyUp(@"a"), FBKeyDown(@"b"), FBKeyUp(@"b"),
    FBKeyDown(shift), FBKeyDown(left), FBKeyUp(left), FBKeyUp(shift),
    FBKeyDown(@"x"), FBKeyUp(@"x"),
  ]];
  XCTAssertEqualObjects(textField.wdValue, @"ax");
}

- (void)testBackspaceAfterNavigationKey
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }

  XCUIElement *textField = self.testedApplication.textFields[@"aIdentifier"];
  [textField tap];
  NSString *left = [NSString stringWithFormat:@"%C", 0xE012];
  NSString *backspace = [NSString stringWithFormat:@"%C", 0xE003];
  [self performKeyActions:@[
    FBKeyDown(@"a"), FBKeyUp(@"a"), FBKeyDown(@"b"), FBKeyUp(@"b"), FBKeyDown(@"c"), FBKeyUp(@"c"),
    FBKeyDown(left), FBKeyUp(left),
    FBKeyDown(backspace), FBKeyUp(backspace),
  ]];
  XCTAssertEqualObjects(textField.wdValue, @"ac");
}

@end
