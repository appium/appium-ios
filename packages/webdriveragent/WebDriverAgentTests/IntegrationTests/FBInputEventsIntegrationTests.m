#import "FBIntegrationTestCase.h"
#import "XCUIApplication+FBTouchAction.h"
#import "XCUIDevice+FBRotation.h"
#import "XCUIDevice+FBHinge.h"

@interface FBInputEventsIntegrationTests : FBIntegrationTestCase
@end

@implementation FBInputEventsIntegrationTests

- (NSDictionary *)report
{
  NSString *json = self.testedApplication.staticTexts[@"event_history"].label;
  return [NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding]
                                        options:0 error:nil];
}

// UIKit can deliver additional move samples while a finger stays down.
- (NSArray *)contactsInReport:(NSDictionary *)report
{
  return [report[@"events"] filteredArrayUsingPredicate:
          [NSPredicate predicateWithFormat:@"action != %@", @"ACTION_MOVE"]];
}

- (NSDictionary *)finger:(NSString *)name offset:(NSNumber *)offset
{
  return @{
    @"type": @"pointer", @"id": name, @"parameters": @{@"pointerType": @"touch"},
    @"actions": @[
      @{@"type": @"pointerMove", @"duration": @0, @"origin": self.testedApplication.buttons[@"input_pad"],
        @"x": offset, @"y": @0},
      @{@"type": @"pointerDown"},
      @{@"type": @"pause", @"duration": @100},
      @{@"type": @"pointerUp"},
    ],
  };
}

- (void)testTwoFingerRecording
{
  [self launchApplication];
  [self.testedApplication.buttons[@"input-events"] tap];
  NSDictionary *initial = self.report;
  NSError *error = nil;
  NSArray *actions = @[[self finger:@"left" offset:@(-40)], [self finger:@"right" offset:@40]];
  XCTAssertTrue([self.testedApplication fb_performW3CActions:actions elementCache:nil error:&error], @"%@", error);
  XCTAssertEqualObjects(self.report, initial);
  [self.testedApplication.buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  XCTAssertGreaterThan([report[@"revision"] integerValue], [initial[@"revision"] integerValue]);
  XCTAssertEqualObjects(report[@"activePointers"], @0);
  NSArray *events = report[@"events"];
  XCTAssertEqualObjects(events.firstObject[@"action"], @"ACTION_DOWN");
  XCTAssertEqualObjects(events.lastObject[@"action"], @"ACTION_UP");
  XCTAssertTrue([[events valueForKey:@"action"] containsObject:@"ACTION_POINTER_DOWN"]);
  XCTAssertTrue([[events valueForKey:@"action"] containsObject:@"ACTION_POINTER_UP"]);
  [self.testedApplication.buttons[@"input_reset"] tap];
  XCTAssertEqualObjects(self.report[@"eventCount"], @0);
}

- (void)testBothFingersLiftAfterTheLongerPause
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  NSMutableDictionary *left = [self finger:@"left" offset:@(-40)].mutableCopy;
  NSMutableDictionary *right = [self finger:@"right" offset:@40].mutableCopy;
  for (NSMutableDictionary *finger in @[left, right]) {
    NSMutableArray *items = [finger[@"actions"] mutableCopy];
    items[2] = @{@"type": @"pause", @"duration": finger == left ? @50 : @400};
    finger[@"actions"] = items;
  }
  NSError *error = nil;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:(@[left, right]) elementCache:nil error:&error], @"%@", error);
  [buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  NSArray *events = [self contactsInReport:report];
  XCTAssertEqualObjects(report[@"activePointers"], @0);
  XCTAssertEqualObjects([events valueForKey:@"action"],
                        (@[@"ACTION_DOWN", @"ACTION_POINTER_DOWN", @"ACTION_POINTER_UP", @"ACTION_UP"]));
  if (events.count == 4) {
    long long start = [events[0][@"eventTime"] longLongValue];
    long long firstLift = [events[2][@"eventTime"] longLongValue];
    XCTAssertGreaterThanOrEqual(firstLift - start, 350);
    XCTAssertEqualWithAccuracy([events[3][@"eventTime"] doubleValue], firstLift, 50);
  }
}

- (void)testTrailingPauseStartsAfterLift
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  NSMutableDictionary *finger = [self finger:@"finger" offset:@0].mutableCopy;
  finger[@"actions"] = [finger[@"actions"] arrayByAddingObject:@{@"type": @"pause", @"duration": @300}];
  NSError *error = nil;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:@[finger] elementCache:nil error:&error], @"%@", error);
  double returnedAt = NSProcessInfo.processInfo.systemUptime * 1000;
  [buttons[@"input_read"] tap];
  NSDictionary *lift = [self contactsInReport:self.report].lastObject;
  XCTAssertEqualObjects(lift[@"action"], @"ACTION_UP");
  // UIKit timestamps and systemUptime share a clock. Allow for rounding to milliseconds.
  XCTAssertGreaterThanOrEqual(returnedAt - [lift[@"eventTime"] doubleValue], 299);
}

- (void)testOmittedMoveDurationUsesPauseOfNoneSource
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  NSMutableDictionary *finger = [self finger:@"finger" offset:@(-80)].mutableCopy;
  NSMutableArray *items = [finger[@"actions"] mutableCopy];
  items[2] = @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @160, @"y": @0, @"pressure": @0.5};
  finger[@"actions"] = items;
  NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock",
                          @"actions": @[zero, zero, @{@"type": @"pause", @"duration": @400}]};
  NSError *error = nil;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:(@[finger, clock]) elementCache:nil error:&error], @"%@", error);
  [buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  NSArray *events = report[@"events"];
  XCTAssertEqualObjects(report[@"activePointers"], @0);
  XCTAssertGreaterThanOrEqual([report[@"lastDurationMs"] integerValue], 350);
  double startX = [events.firstObject[@"pointers"][0][@"x"] doubleValue];
  XCTAssertGreaterThan([events.lastObject[@"pointers"][0][@"x"] doubleValue] - startX, 140);
  BOOL crossedMiddle = NO;
  for (NSDictionary *event in events) {
    double dx = [event[@"pointers"][0][@"x"] doubleValue] - startX;
    crossedMiddle |= dx > 30 && dx < 130;
  }
  XCTAssertTrue(crossedMiddle);
}

- (void)testInvalidFinalPressureDoesNotInjectAnyTouch
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  NSMutableDictionary *finger = [self finger:@"finger" offset:@0].mutableCopy;
  NSMutableArray *items = [finger[@"actions"] mutableCopy];
  // A malformed release in the second tap must also prevent the first.
  [items addObjectsFromArray:@[items[1], @{@"type": @"pointerUp", @"pressure": @1.1}]];
  finger[@"actions"] = items;
  NSError *error = nil;
  XCTAssertFalse([self.testedApplication fb_performW3CActions:@[finger] elementCache:nil error:&error]);
  XCTAssertTrue([error.localizedDescription containsString:@"Pressure"]);
  XCTAssertFalse([self.testedApplication fb_performW3CActions:@[finger] elementCache:nil error:nil]);
  XCTAssertFalse([self.testedApplication fb_performW3CActions:@[] elementCache:nil error:nil]);
  [buttons[@"input_read"] tap];
  XCTAssertEqualObjects(self.report[@"eventCount"], @0);
}

- (NSDictionary *)recordSequence:(NSArray *)items withClock:(NSArray *)pauses
{
  NSMutableDictionary *source = [self finger:@"finger" offset:@0].mutableCopy;
  source[@"actions"] = items;
  NSMutableArray *actions = [NSMutableArray arrayWithObject:source];
  if (pauses.count > 0) {
    [actions addObject:@{@"type": @"none", @"id": @"timer", @"actions": pauses}];
  }
  NSError *error = nil;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:actions elementCache:nil error:&error], @"%@", error);
  [self.testedApplication.buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  XCTAssertEqualObjects(report[@"activePointers"], @0);
  return report;
}

- (void)testRepeatedTapsKeepGapsAndPointerPosition
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  NSDictionary *move = [self finger:@"finger" offset:@(-50)][@"actions"][0];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
  NSDictionary *right = @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @100, @"y": @0};
  NSArray *clock = @[zero, zero, zero, @{@"type": @"pause", @"duration": @1000}];
  NSDictionary *report = [self recordSequence:@[move, down, up, zero, down, up, right, down, up] withClock:clock];
  NSArray *events = [self contactsInReport:report];
  XCTAssertEqualObjects(report[@"clicks"], @3);
  XCTAssertEqualObjects([events valueForKey:@"action"], (@[@"ACTION_DOWN", @"ACTION_UP", @"ACTION_DOWN",
                                                            @"ACTION_UP", @"ACTION_DOWN", @"ACTION_UP"]));
  if (events.count == 6) {
    double startX = [events[0][@"pointers"][0][@"x"] doubleValue];
    XCTAssertEqualWithAccuracy([events[2][@"pointers"][0][@"x"] doubleValue], startX, 1);
    XCTAssertEqualWithAccuracy([events[4][@"pointers"][0][@"x"] doubleValue], startX + 100, 1);
    long long gap = [events[2][@"eventTime"] longLongValue] - [events[1][@"eventTime"] longLongValue];
    XCTAssertGreaterThanOrEqual(gap, 900);
  }
}

- (void)testElementRelativeTapsUseInterfaceAxesInLandscape
{
  XCUIDevice *device = XCUIDevice.sharedDevice;
  XCTSkipIf(device.fb_canAttemptSimulatedHingeAngleInjection, @"Requires a rotating display");
  [self launchApplication];
  UIDeviceOrientation original = device.orientation;
  [self addTeardownBlock:^{ [device fb_setDeviceInterfaceOrientation:original]; }];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  for (NSNumber *orientation in @[@(UIDeviceOrientationLandscapeLeft), @(UIDeviceOrientationLandscapeRight)]) {
    XCTAssertTrue([device fb_setDeviceInterfaceOrientation:orientation.integerValue]);
    [buttons[@"input_reset"] tap];
    NSDictionary *move = [self finger:@"finger" offset:@(-40)][@"actions"][0];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *relative = @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @80, @"y": @10};
    NSArray *items = @[move, down, up, @{@"type": @"pause", @"duration": @100}, relative, down, up];
    NSArray *events = [self contactsInReport:[self recordSequence:items withClock:@[]]];
    XCTAssertEqual(events.count, 4u);
    if (events.count == 4) {
      NSDictionary *first = events[0][@"pointers"][0];
      NSDictionary *second = events[2][@"pointers"][0];
      XCTAssertEqualWithAccuracy([second[@"x"] doubleValue] - [first[@"x"] doubleValue], 80, 1);
      XCTAssertEqualWithAccuracy([second[@"y"] doubleValue] - [first[@"y"] doubleValue], 10, 1);
    }
  }
}

- (void)testSecondTapResolvesMovedElementAfterFirstTap
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"gesture-timing"] tap];
  XCUIElement *target = buttons[@"input_target"];
  CGFloat startX = CGRectGetMidX(target.frame);
  NSDictionary *(^move)(XCUIElement *) = ^(XCUIElement *button) {
    return @{@"type": @"pointerMove", @"origin": button, @"x": @0, @"y": @0};
  };
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSArray *items = @[move(buttons[@"input_shift"]), down, up, move(target), down, up];
  NSDictionary *report = [self recordSequence:items withClock:@[]];
  XCTAssertGreaterThan(CGRectGetMidX(target.frame), startX);
  XCTAssertEqualObjects(report[@"clicks"], @2);
  XCTAssertEqualObjects(report[@"lastClicked"], @"input_target");
}

- (void)testRightwardDragStaysOnRecorder
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  XCUIElement *pad = buttons[@"input_pad"];
  NSArray *actions = @[@{
    @"type": @"pointer", @"id": @"finger", @"parameters": @{@"pointerType": @"touch"},
    @"actions": @[
      @{@"type": @"pointerMove", @"duration": @0, @"origin": pad, @"x": @(-100), @"y": @0},
      @{@"type": @"pointerDown"},
      @{@"type": @"pointerMove", @"duration": @400, @"origin": pad, @"x": @120, @"y": @0},
      @{@"type": @"pointerUp"},
    ],
  }];
  NSError *error = nil;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:actions elementCache:nil error:&error], @"%@", error);
  [buttons[@"input_read"] tap];
  NSArray *events = self.report[@"events"];
  XCTAssertEqualObjects(events.firstObject[@"action"], @"ACTION_DOWN");
  XCTAssertEqualObjects(events.lastObject[@"action"], @"ACTION_UP");
  CGFloat start = [events.firstObject[@"pointers"][0][@"x"] doubleValue];
  CGFloat end = [events.lastObject[@"pointers"][0][@"x"] doubleValue];
  XCTAssertGreaterThan(end - start, 180);
}

- (void)testPadAndHoldCallbacks
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  [buttons[@"input_pad"] doubleTap];
  [buttons[@"input_hold"] pressForDuration:0.8];
  [buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  XCTAssertEqualObjects(report[@"doubleTaps"], @1);
  XCTAssertEqualObjects(report[@"longClicks"], @1);
  XCTAssertEqualObjects(report[@"lastClicked"], @"input_pad");
  XCTAssertGreaterThanOrEqual([report[@"lastDurationMs"] integerValue], 500);
  [buttons[@"input_reset"] tap];
  [buttons[@"input_pad"] swipeUp];
  [buttons[@"input_read"] tap];
  NSArray *events = self.report[@"events"];
  XCTAssertTrue([[events valueForKey:@"action"] containsObject:@"ACTION_MOVE"]);
  XCTAssertEqualObjects(events.lastObject[@"action"], @"ACTION_UP");
}

- (void)testTimingControls
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"gesture-timing"] tap];
  XCUIElement *target = buttons[@"input_target"];
  CGFloat start = CGRectGetMinX(target.frame);
  [buttons[@"input_shift"] tap];
  XCTAssertGreaterThan(CGRectGetMinX(target.frame), start);
  [buttons[@"input_load"] tap];
  [buttons[@"input_check"] tap];
  [buttons[@"input_read"] tap];
  XCTAssertEqualObjects(self.report[@"clicks"], @2);
  XCTAssertEqualObjects(self.report[@"lastClicked"], @"input_check");
  [buttons[@"input_reset"] tap];
  XCTAssertEqualWithAccuracy(CGRectGetMinX(target.frame), start, 1);
  XCTAssertFalse(buttons[@"input_check"].selected);
  XCTAssertTrue([buttons[@"input_load"].label containsString:@"120 ms"]);
  XCTAssertEqualObjects(self.report[@"clicks"], @0);
}

@end
