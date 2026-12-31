#import "FBIntegrationTestCase.h"
#import "XCUIApplication+FBTouchAction.h"

@interface FBInputEventsIntegrationTests : FBIntegrationTestCase
@end

@implementation FBInputEventsIntegrationTests

- (NSDictionary *)report
{
  NSString *json = self.testedApplication.staticTexts[@"event_history"].label;
  return [NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding]
                                        options:0 error:nil];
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
  [buttons[@"input_read"] tap];
  XCTAssertEqualObjects(self.report[@"eventCount"], @0);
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
