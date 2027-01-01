#import "FBIntegrationTestCase.h"
#import "FBW3CActionsHelpers.h"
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

- (void)checkPenStrokeWithSharedTicks
{
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  XCUIElement *pad = buttons[@"input_pad"];
  CGRect frame = pad.frame;
  NSDictionary *pen = @{
    @"type": @"pointer", @"id": @"stylus", @"parameters": @{@"pointerType": @"pen"},
    @"actions": @[
      @{@"type": @"pointerMove", @"origin": pad, @"x": @(-50), @"y": @0, @"duration": @0},
      @{@"type": @"pointerDown", @"button": @0, @"altitudeAngle": @0.7, @"azimuthAngle": @1.1,
        @"twist": @70, @"pressure": @0.65},
      @{@"type": @"pause", @"duration": @0},
      @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @100, @"y": @0, @"tiltX": @0, @"tiltY": @45},
      @{@"type": @"pointerUp", @"button": @0},
    ],
  };
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock", @"actions": @[
    @{@"type": @"pause"}, @{@"type": @"pause"}, @{@"type": @"pause", @"duration": @100},
    @{@"type": @"pause", @"duration": @300},
  ]};
  NSError *error = nil;
  BOOL success = [self.testedApplication fb_performW3CActions:@[pen, clock] elementCache:nil error:&error];
  [buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  if (UIDevice.currentDevice.userInterfaceIdiom != UIUserInterfaceIdiomPad
      || NSProcessInfo.processInfo.operatingSystemVersion.majorVersion < 17) {
    XCTAssertFalse(success);
    XCTAssertEqualObjects(error.domain, FBW3CUnsupportedOperationDomain);
    XCTAssertEqualObjects(report[@"eventCount"], @0);
    return;
  }
  XCTAssertTrue(success, @"%@", error);
  NSArray *contacts = [self contactsInReport:report];
  XCTAssertEqualObjects([contacts valueForKey:@"action"], (@[@"ACTION_DOWN", @"ACTION_UP"]));
  XCTAssertGreaterThan([report[@"events"] count], 2u);
  for (NSDictionary *event in report[@"events"]) {
    XCTAssertEqualObjects(event[@"pointers"][0][@"toolType"], @(UITouchTypePencil));
  }
  NSDictionary *start = contacts.firstObject[@"pointers"][0];
  NSDictionary *end = contacts.lastObject[@"pointers"][0];
  XCTAssertEqualWithAccuracy([start[@"x"] doubleValue], CGRectGetMidX(frame) - 50, 2);
  XCTAssertEqualWithAccuracy([end[@"x"] doubleValue], CGRectGetMidX(frame) + 50, 2);
  XCTAssertEqualWithAccuracy([end[@"y"] doubleValue], CGRectGetMidY(frame), 2);
  XCTAssertEqualWithAccuracy([start[@"altitude"] doubleValue], 0.7, 0.01);
  XCTAssertEqualWithAccuracy([start[@"azimuth"] doubleValue], 1.1, 0.01);
  if (@available(iOS 17.5, *)) {
    XCTAssertEqualWithAccuracy([start[@"roll"] doubleValue], 70 * M_PI / 180, 0.01);
  }
  XCTAssertEqualWithAccuracy([end[@"altitude"] doubleValue], M_PI_4, 0.01);
  XCTAssertEqualWithAccuracy([end[@"azimuth"] doubleValue], M_PI_2, 0.01);
  XCTAssertEqualWithAccuracy([contacts.lastObject[@"eventTime"] doubleValue]
                             - [contacts.firstObject[@"eventTime"] doubleValue], 400, 65);
  XCTAssertEqualObjects(report[@"activePointers"], @0);
}

- (void)testPenStrokeWithSharedTicks
{
  [self launchApplication];
  [self.testedApplication.buttons[@"input-events"] tap];
  [self checkPenStrokeWithSharedTicks];
}

- (void)testPenStrokeInLandscape
{
  XCTSkipUnless(UIDevice.currentDevice.userInterfaceIdiom == UIUserInterfaceIdiomPad, @"Requires iPad");
  [self launchApplication];
  XCUIDevice *device = XCUIDevice.sharedDevice;
  UIDeviceOrientation original = device.orientation;
  [self addTeardownBlock:^{ [device fb_setDeviceInterfaceOrientation:original]; }];
  [self.testedApplication.buttons[@"input-events"] tap];
  for (NSNumber *orientation in @[@(UIDeviceOrientationLandscapeLeft), @(UIDeviceOrientationLandscapeRight)]) {
    XCTAssertTrue([device fb_setDeviceInterfaceOrientation:orientation.integerValue]);
    [self.testedApplication.buttons[@"input_reset"] tap];
    [self checkPenStrokeWithSharedTicks];
  }
}

- (void)testPenRepeatedTapsAndHold
{
  XCTSkipIf(UIDevice.currentDevice.userInterfaceIdiom != UIUserInterfaceIdiomPad
            || NSProcessInfo.processInfo.operatingSystemVersion.majorVersion < 17, @"Requires iPadOS 17 or later");
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  NSDictionary *pen = @{
    @"type": @"pointer", @"id": @"stylus", @"parameters": @{@"pointerType": @"pen"},
    @"actions": @[
      @{@"type": @"pointerMove", @"origin": buttons[@"input_pad"], @"x": @0, @"y": @0},
      @{@"type": @"pointerDown"}, @{@"type": @"pointerUp"},
      @{@"type": @"pause", @"duration": @100},
      @{@"type": @"pointerDown"}, @{@"type": @"pause", @"duration": @650}, @{@"type": @"pointerUp"},
    ],
  };
  NSError *error = nil;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:@[pen] elementCache:nil error:&error], @"%@", error);
  [buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  NSArray *contacts = [self contactsInReport:report];
  XCTAssertEqualObjects([contacts valueForKey:@"action"], (@[@"ACTION_DOWN", @"ACTION_UP", @"ACTION_DOWN", @"ACTION_UP"]));
  if (contacts.count != 4) {
    return;
  }
  for (NSDictionary *event in contacts) {
    XCTAssertEqualObjects(event[@"pointers"][0][@"toolType"], @(UITouchTypePencil));
  }
  XCTAssertEqualWithAccuracy([contacts[2][@"eventTime"] doubleValue] - [contacts[1][@"eventTime"] doubleValue], 100, 50);
  XCTAssertEqualWithAccuracy([contacts[3][@"eventTime"] doubleValue] - [contacts[2][@"eventTime"] doubleValue], 650, 65);
  XCTAssertEqualObjects(report[@"activePointers"], @0);
}

- (void)testMouseButtonsAndDrag
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  XCUIElement *pad = buttons[@"input_pad"];
  CGRect frame = pad.frame;
  NSDictionary *mouse = @{
    @"type": @"pointer", @"id": @"mouse", @"parameters": @{@"pointerType": @"mouse"},
    @"actions": @[
      @{@"type": @"pointerMove", @"origin": pad, @"x": @(-40), @"y": @0, @"duration": @0},
      @{@"type": @"pointerDown", @"button": @0}, @{@"type": @"pointerUp", @"button": @0},
      @{@"type": @"pause", @"duration": @100},
      @{@"type": @"pointerDown", @"button": @1}, @{@"type": @"pause", @"duration": @60},
      @{@"type": @"pointerUp", @"button": @1},
      @{@"type": @"pause", @"duration": @100},
      @{@"type": @"pointerDown", @"button": @2}, @{@"type": @"pause", @"duration": @60},
      @{@"type": @"pointerUp", @"button": @2},
      @{@"type": @"pause", @"duration": @100},
      @{@"type": @"pointerDown", @"button": @0},
      @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @40, @"y": @0, @"duration": @150},
      @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @40, @"y": @0, @"duration": @150},
      @{@"type": @"pointerUp", @"button": @0},
    ],
  };
  NSError *error = nil;
  BOOL success = [self.testedApplication fb_performW3CActions:@[mouse] elementCache:nil error:&error];
  [buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  if (UIDevice.currentDevice.userInterfaceIdiom == UIUserInterfaceIdiomPhone) {
    XCTAssertFalse(success);
    XCTAssertEqualObjects(error.domain, FBW3CUnsupportedOperationDomain);
    XCTAssertEqualObjects(report[@"eventCount"], @0);
    return;
  }
  XCTAssertTrue(success, @"%@", error);
  NSArray *contacts = [self contactsInReport:report];
  XCTAssertEqualObjects([contacts valueForKey:@"action"], (@[@"ACTION_DOWN", @"ACTION_UP", @"ACTION_DOWN", @"ACTION_UP",
                                                          @"ACTION_DOWN", @"ACTION_UP", @"ACTION_DOWN", @"ACTION_UP"]));
  XCTAssertEqualObjects([contacts valueForKey:@"buttonState"], (@[@1, @1, @4, @4, @2, @2, @1, @1]));
  XCTAssertTrue([[report[@"events"] valueForKey:@"action"] containsObject:@"ACTION_MOVE"]);
  // Sharing a timestamp with either the press or the first drag used to
  // make XCTest wait an extra movement duration before starting the drag.
  XCTAssertEqualWithAccuracy([report[@"lastDurationMs"] doubleValue], 300, 65);
  for (NSDictionary *event in report[@"events"]) {
    XCTAssertEqualObjects(event[@"pointers"][0][@"toolType"], @(UITouchTypeIndirectPointer));
  }
  XCTAssertEqualWithAccuracy([contacts.firstObject[@"pointers"][0][@"x"] doubleValue], CGRectGetMidX(frame) - 40, 2);
  XCTAssertEqualWithAccuracy([contacts.lastObject[@"pointers"][0][@"x"] doubleValue], CGRectGetMidX(frame) + 40, 2);
  XCTAssertEqualWithAccuracy([contacts.lastObject[@"pointers"][0][@"y"] doubleValue], CGRectGetMidY(frame), 2);
  XCTAssertEqualObjects(report[@"activePointers"], @0);
}

- (void)checkOneWayHoverAfterTapWithPause:(NSUInteger)pause duration:(NSUInteger)duration
{
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  XCUIElement *pad = buttons[@"input_pad"];
  CGRect frame = pad.frame;
  [buttons[@"input_reset"] tap];
  NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[
    @{@"type": @"pause", @"duration": @(pause)},
    @{@"type": @"pointerMove", @"origin": pad, @"x": @(-50), @"y": @0, @"duration": @0},
    @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @100, @"y": @0, @"duration": @(duration)},
  ]};
  NSError *error = nil;
  NSTimeInterval started = NSProcessInfo.processInfo.systemUptime;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:@[mouse] elementCache:nil error:&error], @"%@", error);
  XCTAssertGreaterThanOrEqual(NSProcessInfo.processInfo.systemUptime - started, (pause + duration) / 1000.0 - 0.05);
  [buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  XCTAssertEqualObjects(report[@"eventCount"], @0);
  // A hover count alone can include repeated events at the starting point.
  NSArray<NSDictionary *> *points = report[@"mouseHoverPoints"];
  CGFloat center = CGRectGetMidX(frame);
  BOOL crossedPad = NO;
  for (NSDictionary *point in points) {
    if (fabs([point[@"x"] doubleValue] - center) < 45) {
      crossedPad = YES;
      break;
    }
  }
  XCTAssertTrue(crossedPad, @"%@", points);
  XCTAssertEqualWithAccuracy([points.lastObject[@"x"] doubleValue], center + 50, 2);
  XCTAssertEqualWithAccuracy([points.lastObject[@"y"] doubleValue], CGRectGetMidY(frame), 2);
}

- (void)testMouseHoverWithoutClick
{
  XCTSkipIf(UIDevice.currentDevice.userInterfaceIdiom != UIUserInterfaceIdiomPad, @"Requires iPad pointer interaction");
  [self launchApplication];
  [self.testedApplication.buttons[@"input-events"] tap];
  [self checkOneWayHoverAfterTapWithPause:0 duration:600];

  XCUIDevice *device = XCUIDevice.sharedDevice;
  UIDeviceOrientation original = device.orientation;
  [self addTeardownBlock:^{
    [device fb_setDeviceInterfaceOrientation:original];
  }];
  UIDeviceOrientation rotated = UIDeviceOrientationIsLandscape(original)
    ? UIDeviceOrientationPortrait : UIDeviceOrientationLandscapeLeft;
  XCTAssertTrue([device fb_setDeviceInterfaceOrientation:rotated]);
  [self checkOneWayHoverAfterTapWithPause:1500 duration:1500];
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

- (void)testLiftingOneFingerKeepsTheOtherInPlace
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  NSDictionary *left = [self finger:@"left" offset:@(-40)];
  NSMutableDictionary *right = [self finger:@"right" offset:@40].mutableCopy;
  NSMutableArray *items = [right[@"actions"] mutableCopy];
  [items insertObject:@{@"type": @"pause", @"duration": @0} atIndex:3];
  [items insertObject:@{@"type": @"pause", @"duration": @500} atIndex:4];
  right[@"actions"] = items;
  for (NSArray *sources in @[@[left, right], @[right, left]]) {
    [buttons[@"input_reset"] tap];
    NSError *error = nil;
    XCTAssertTrue([self.testedApplication fb_performW3CActions:sources elementCache:nil error:&error], @"%@", error);
    [buttons[@"input_read"] tap];
    NSDictionary *report = self.report;
    NSArray *events = [self contactsInReport:report];
    XCTAssertEqualObjects(report[@"activePointers"], @0);
    XCTAssertEqualObjects([events valueForKey:@"action"],
                          (@[@"ACTION_DOWN", @"ACTION_POINTER_DOWN", @"ACTION_POINTER_UP", @"ACTION_UP"]));
    if (events.count != 4) {
      continue;
    }
    // UIKit assigns touch IDs in either order. Identify the held finger by its initial x.
    NSArray *both = events[1][@"pointers"];
    XCTAssertEqual(both.count, 2u);
    if (both.count != 2) {
      continue;
    }
    NSDictionary *held = [both[0][@"x"] doubleValue] > [both[1][@"x"] doubleValue] ? both[0] : both[1];
    NSArray *remaining = events[3][@"pointers"];
    XCTAssertEqualObjects([remaining valueForKey:@"id"], @[held[@"id"]]);
    XCTAssertGreaterThanOrEqual([events[3][@"eventTime"] doubleValue] - [events[2][@"eventTime"] doubleValue], 450);
    for (NSDictionary *event in report[@"events"]) {
      for (NSDictionary *pointer in event[@"pointers"]) {
        if ([pointer[@"id"] isEqual:held[@"id"]]) {
          XCTAssertEqualWithAccuracy([pointer[@"x"] doubleValue], [held[@"x"] doubleValue], 1);
        }
      }
    }
  }
}

- (void)testFirstFingerStaysInPlaceDuringLaterPresses
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  NSMutableDictionary *held = [self finger:@"held" offset:@(-40)].mutableCopy;
  NSMutableDictionary *other = [self finger:@"other" offset:@40].mutableCopy;
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
  NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
  held[@"actions"] = @[held[@"actions"][0], down, wait, zero, wait, zero, wait, zero, wait, zero, wait, up];
  NSArray *once = @[other[@"actions"][0], zero, wait, down, wait, up];
  NSArray *twice = [once arrayByAddingObjectsFromArray:@[wait, down, wait, up]];
  NSArray *instant = @[other[@"actions"][0], zero, wait, down, up];
  BOOL stream = NO;
  if (@available(iOS 17.0, *)) {
    stream = YES;
  }
  for (NSArray *actions in (stream ? @[once, twice, instant] : @[once, twice])) {
    other[@"actions"] = actions;
    [buttons[@"input_reset"] tap];
    NSError *error = nil;
    NSArray *sources = actions == once ? @[other, held] : @[held, other];
    XCTAssertTrue([self.testedApplication fb_performW3CActions:sources elementCache:nil error:&error], @"%@", error);
    [buttons[@"input_read"] tap];
    NSDictionary *report = self.report;
    NSArray *events = [self contactsInReport:report];
    XCTAssertEqualObjects(report[@"activePointers"], @0);
    XCTAssertEqualObjects(events.firstObject[@"action"], @"ACTION_DOWN");
    XCTAssertEqualObjects(events.lastObject[@"action"], @"ACTION_UP");
    double start = [events.firstObject[@"eventTime"] doubleValue];
    XCTAssertGreaterThanOrEqual([events.lastObject[@"eventTime"] doubleValue] - start, 450);
    // Count every edge, including zero-duration contacts. Filtering on
    // duration alone would hide the unwanted early press and release.
    if (stream) {
      NSArray *pair = @[@"ACTION_POINTER_DOWN", @"ACTION_POINTER_UP"];
      NSArray *edges = [@[@"ACTION_DOWN"] arrayByAddingObjectsFromArray:pair];
      if (actions == twice) {
        edges = [edges arrayByAddingObjectsFromArray:pair];
      }
      XCTAssertEqualObjects([events valueForKey:@"action"], [edges arrayByAddingObject:@"ACTION_UP"]);
    }
    double pressedAt = 0;
    NSUInteger presses = 0;
    for (NSDictionary *event in events) {
      if ([event[@"action"] isEqual:@"ACTION_POINTER_DOWN"]) {
        pressedAt = [event[@"eventTime"] doubleValue];
        if (stream) {
          XCTAssertGreaterThanOrEqual(pressedAt - start, 75);
          NSArray *points = event[@"pointers"];
          XCTAssertEqualWithAccuracy([points.lastObject[@"x"] doubleValue] - [points.firstObject[@"x"] doubleValue], 80, 1);
          XCTAssertEqualWithAccuracy([points.lastObject[@"y"] doubleValue], [points.firstObject[@"y"] doubleValue], 1);
        }
      } else if ([event[@"action"] isEqual:@"ACTION_POINTER_UP"] && [event[@"eventTime"] doubleValue] - pressedAt >= 75) {
        presses++;
      }
    }
    XCTAssertEqual(presses, actions == instant ? 0u : actions == once ? 1u : 2u);
    NSDictionary *finger = events.firstObject[@"pointers"][0];
    for (NSDictionary *event in report[@"events"]) {
      NSDictionary *first = event[@"pointers"][0];
      XCTAssertEqualObjects(first[@"id"], finger[@"id"]);
      XCTAssertEqualWithAccuracy([first[@"x"] doubleValue], [finger[@"x"] doubleValue], 1);
      XCTAssertEqualWithAccuracy([first[@"y"] doubleValue], [finger[@"y"] doubleValue], 1);
    }
  }
}

- (void)verifySeparateLiftsAtOffsets:(NSArray<NSNumber *> *)offsets
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  NSMutableArray *sources = [NSMutableArray array];
  for (NSNumber *offset in offsets) {
    NSMutableDictionary *finger = [self finger:offset.stringValue offset:offset].mutableCopy;
    NSMutableArray *items = [finger[@"actions"] mutableCopy];
    for (NSUInteger i = 0; i < sources.count; i++) {
      [items insertObject:@{@"type": @"pause", @"duration": @150} atIndex:3];
    }
    finger[@"actions"] = items;
    [sources addObject:finger];
  }
  if (offsets.count == 5) {
    // Send the last finger to lift first in the source list.
    [sources insertObject:sources.lastObject atIndex:0];
    [sources removeLastObject];
  }
  NSError *error = nil;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:sources elementCache:nil error:&error], @"%@", error);
  [buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  NSArray *contacts = [self contactsInReport:report];
  XCTAssertEqualObjects(report[@"activePointers"], @0);
  NSMutableArray *edges = [NSMutableArray arrayWithObject:@"ACTION_DOWN"];
  for (NSUInteger i = 1; i < offsets.count; i++) {
    [edges addObject:@"ACTION_POINTER_DOWN"];
  }
  for (NSUInteger i = 1; i < offsets.count; i++) {
    [edges addObject:@"ACTION_POINTER_UP"];
  }
  [edges addObject:@"ACTION_UP"];
  XCTAssertEqualObjects([contacts valueForKey:@"action"], edges);
  if (contacts.count != edges.count) {
    return;
  }
  // UIKit can report simultaneous presses in any order. Track each ID
  // from its initial position through all samples, including moves.
  NSMutableDictionary<NSNumber *, NSDictionary *> *positions = [NSMutableDictionary dictionary];
  for (NSDictionary *event in report[@"events"]) {
    for (NSDictionary *point in event[@"pointers"]) {
      NSNumber *identifier = point[@"id"];
      if (!positions[identifier]) {
        positions[identifier] = point;
      }
      XCTAssertEqualWithAccuracy([point[@"x"] doubleValue], [positions[identifier][@"x"] doubleValue], 1);
      XCTAssertEqualWithAccuracy([point[@"y"] doubleValue], [positions[identifier][@"y"] doubleValue], 1);
    }
  }
  XCTAssertEqual(positions.count, offsets.count);
  NSArray *expected = [[positions.allValues valueForKey:@"x"] sortedArrayUsingSelector:@selector(compare:)];
  NSMutableArray *released = [NSMutableArray array];
  for (NSDictionary *event in [contacts subarrayWithRange:NSMakeRange(offsets.count, offsets.count)]) {
    NSUInteger index = [event[@"actionIndex"] unsignedIntegerValue];
    NSArray *pointers = event[@"pointers"];
    XCTAssertLessThan(index, pointers.count);
    if (index < pointers.count) {
      [released addObject:positions[pointers[index][@"id"]][@"x"]];
    }
  }
  XCTAssertEqualObjects(released, expected);
}

- (void)testThreeFingersLiftInPlaceInSeparateTicks
{
  [self verifySeparateLiftsAtOffsets:@[@(-60), @0, @60]];
}

- (void)testStaggeredFingersLiftInPressOrder
{
  if (@available(iOS 17.0, *)) {
    [self launchApplication];
    XCUIElementQuery *buttons = self.testedApplication.buttons;
    [buttons[@"input-events"] tap];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
    NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
    for (NSArray *offsets in @[@[@(-40), @40], @[@(-50), @0, @50], @[@(-100), @(-50), @0, @50, @100]]) {
      [buttons[@"input_reset"] tap];
      NSUInteger count = offsets.count;
      NSMutableArray *sources = [NSMutableArray array];
      for (NSUInteger i = 0; i < count; i++) {
        NSMutableDictionary *finger = [self finger:@(i).stringValue offset:offsets[i]].mutableCopy;
        NSMutableArray *items = [NSMutableArray arrayWithObject:finger[@"actions"][0]];
        // Press one finger per tick, then lift in the same order.
        for (NSUInteger j = 0; j <= count + i; j++) {
          [items addObject:j == i ? down : j == count + i ? up : zero];
          [items addObject:wait];
        }
        finger[@"actions"] = items;
        [sources insertObject:finger atIndex:0];
      }
      NSError *error = nil;
      XCTAssertTrue([self.testedApplication fb_performW3CActions:sources elementCache:nil error:&error], @"%@", error);
      [buttons[@"input_read"] tap];
      NSDictionary *report = self.report;
      XCTAssertEqualObjects(report[@"activePointers"], @0);
      NSArray *events = [self contactsInReport:report];
      XCTAssertEqual(events.count, 2 * count);
      if (events.count != 2 * count) {
        continue;
      }
      NSMutableDictionary *positions = [NSMutableDictionary dictionary];
      NSMutableArray *ids = [NSMutableArray array];
      double start = [events.firstObject[@"eventTime"] doubleValue];
      for (NSUInteger i = 0; i < events.count; i++) {
        NSDictionary *event = events[i];
        NSString *phase = i < count ? (i == 0 ? @"ACTION_DOWN" : @"ACTION_POINTER_DOWN")
          : (i + 1 == events.count ? @"ACTION_UP" : @"ACTION_POINTER_UP");
        XCTAssertEqualObjects(event[@"action"], phase);
        XCTAssertEqualWithAccuracy([event[@"eventTime"] doubleValue] - start, 100.0 * (double)i, 45);
        NSUInteger index = [event[@"actionIndex"] unsignedIntegerValue];
        NSArray *points = event[@"pointers"];
        XCTAssertLessThan(index, points.count);
        if (index >= points.count) {
          break;
        }
        NSDictionary *point = points[index];
        NSNumber *identifier = point[@"id"];
        if (i < count) {
          XCTAssertNil(positions[identifier]);
          if (i > 0) {
            double dx = [point[@"x"] doubleValue] - [positions[ids[0]][@"x"] doubleValue];
            XCTAssertEqualWithAccuracy(dx, [offsets[i] doubleValue] - [offsets[0] doubleValue], 1);
          }
          positions[identifier] = point;
          [ids addObject:identifier];
        } else {
          XCTAssertEqualObjects(identifier, ids[i - count]);
        }
      }
      for (NSDictionary *event in report[@"events"]) {
        for (NSDictionary *point in event[@"pointers"]) {
          NSDictionary *initial = positions[point[@"id"]];
          XCTAssertNotNil(initial);
          XCTAssertEqualWithAccuracy([point[@"x"] doubleValue], [initial[@"x"] doubleValue], 1);
          XCTAssertEqualWithAccuracy([point[@"y"] doubleValue], [initial[@"y"] doubleValue], 1);
        }
      }
    }
  }
}

- (void)testRepeatedStaggeredTouchesKeepTheReleaseToPressGap
{
  if (@available(iOS 17.0, *)) {
    [self launchApplication];
    XCUIElementQuery *buttons = self.testedApplication.buttons;
    [buttons[@"input-events"] tap];
    [self verifyRepeatedStaggeredTouchesAtOffsets:@[@(-50), @0, @50]];
    [buttons[@"input_reset"] tap];
    [self verifyRepeatedStaggeredTouchesAtOffsets:@[@(-100), @(-50), @0, @50, @100]];
  }
}

- (void)verifyRepeatedStaggeredTouchesAtOffsets:(NSArray<NSNumber *> *)offsets
{
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *zero = @{@"type": @"pause"};
  NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
  // Press left to right, swap the first two lifts and repeat after 100 ms.
  NSMutableArray *order = [NSMutableArray array];
  for (NSUInteger i = 0; i < offsets.count; i++) {
    [order addObject:@(i)];
  }
  [order addObjectsFromArray:order.copy];
  [order exchangeObjectAtIndex:offsets.count withObjectAtIndex:offsets.count + 1];
  NSMutableArray *sources = [NSMutableArray array];
  for (NSUInteger i = 0; i < offsets.count; i++) {
    NSMutableDictionary *finger = [self finger:@(i).stringValue offset:offsets[i]].mutableCopy;
    NSMutableArray *items = [NSMutableArray arrayWithObject:finger[@"actions"][0]];
    for (NSUInteger tick = 0; tick < 2 * order.count; tick++) {
      NSUInteger step = tick % order.count;
      NSDictionary *edge = step < offsets.count ? down : up;
      [items addObject:[order[step] unsignedIntegerValue] == i ? edge : zero];
      [items addObject:wait];
    }
    finger[@"actions"] = items;
    [sources insertObject:finger atIndex:0];
  }
  NSError *error = nil;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:sources elementCache:nil error:&error], @"%@", error);
  [buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  XCTAssertEqualObjects(report[@"activePointers"], @0);
  NSArray *events = [self contactsInReport:report];
  XCTAssertEqual(events.count, 2 * order.count);
  if (events.count != 2 * order.count) {
    return;
  }
  double gap = [events[order.count][@"eventTime"] doubleValue] - [events[order.count - 1][@"eventTime"] doubleValue];
  XCTAssertEqualWithAccuracy(gap, 100, 40);
  for (NSUInteger i = 0; i < events.count; i++) {
    NSUInteger step = i % order.count;
    NSString *phase = step < offsets.count ? (step == 0 ? @"ACTION_DOWN" : @"ACTION_POINTER_DOWN")
      : (step + 1 == order.count ? @"ACTION_UP" : @"ACTION_POINTER_UP");
    XCTAssertEqualObjects(events[i][@"action"], phase);
    NSUInteger finger = [order[step] unsignedIntegerValue];
    NSDictionary *press = events[i - step + finger];
    NSDictionary *initial = press[@"pointers"][[press[@"actionIndex"] unsignedIntegerValue]];
    NSDictionary *point = events[i][@"pointers"][[events[i][@"actionIndex"] unsignedIntegerValue]];
    XCTAssertEqualObjects(point[@"id"], initial[@"id"]);
    double dx = [point[@"x"] doubleValue] - [events[0][@"pointers"][0][@"x"] doubleValue];
    XCTAssertEqualWithAccuracy(dx, [offsets[finger] doubleValue] - [offsets[0] doubleValue], 1);
  }
}

- (void)testFiveFingersLiftInPlaceInSeparateTicks
{
  if (@available(iOS 17.0, *)) {
    [self verifySeparateLiftsAtOffsets:@[@(-100), @(-50), @0, @50, @100]];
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

- (void)testShortTapGapsUseTheSharedClock
{
  if (@available(iOS 17.0, *)) {
    [self launchApplication];
    [self.testedApplication.buttons[@"input-events"] tap];
    NSDictionary *move = [self finger:@"finger" offset:@(-40)][@"actions"][0];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
    NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
    NSDictionary *right = @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @80, @"y": @0, @"duration": @0};
    NSArray *items = @[move, down, up, zero, down, wait, up, wait, right, down, up];
    NSDictionary *report = [self recordSequence:items withClock:@[zero, zero, zero, wait]];
    NSArray *events = [self contactsInReport:report];
    // The first two taps must activate UIKit's double-tap recognizer.
    XCTAssertEqualObjects(report[@"doubleTaps"], @1);
    XCTAssertEqualObjects(report[@"clicks"], @3);
    XCTAssertEqualObjects([events valueForKey:@"action"], (@[@"ACTION_DOWN", @"ACTION_UP", @"ACTION_DOWN",
                                                              @"ACTION_UP", @"ACTION_DOWN", @"ACTION_UP"]));
    if (events.count == 6) {
      // Check the first gap, the second press and the second gap independently.
      for (NSUInteger i = 1; i <= 3; i++) {
        double elapsed = [events[i + 1][@"eventTime"] doubleValue] - [events[i][@"eventTime"] doubleValue];
        XCTAssertEqualWithAccuracy(elapsed, 100, 40);
      }
      double x = [events[0][@"pointers"][0][@"x"] doubleValue];
      XCTAssertEqualWithAccuracy([events[4][@"pointers"][0][@"x"] doubleValue], x + 80, 1);
    }
  }
}

- (void)testLongPressesKeepTheirReleaseToPressGaps
{
  if (@available(iOS 17.0, *)) {
    [self launchApplication];
    XCUIElementQuery *buttons = self.testedApplication.buttons;
    [buttons[@"input-events"] tap];
    NSDictionary *move = @{@"type": @"pointerMove", @"origin": buttons[@"input_hold"], @"duration": @0,
                           @"x": @0, @"y": @0};
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *hold = @{@"type": @"pause", @"duration": @750};
    NSArray *items = @[move, down, hold, up, @{@"type": @"pause", @"duration": @100},
                       down, hold, up, @{@"type": @"pause", @"duration": @500}, down, hold, up];
    NSDictionary *report = [self recordSequence:items withClock:@[]];
    XCTAssertEqualObjects(report[@"longClicks"], @3);
    NSArray *events = [self contactsInReport:report];
    XCTAssertEqualObjects([events valueForKey:@"action"], (@[@"ACTION_DOWN", @"ACTION_UP", @"ACTION_DOWN",
                                                              @"ACTION_UP", @"ACTION_DOWN", @"ACTION_UP"]));
    if (events.count == 6) {
      NSArray *intervals = @[@750, @100, @750, @500, @750];
      for (NSUInteger i = 0; i < intervals.count; i++) {
        double delta = [events[i + 1][@"eventTime"] doubleValue] - [events[i][@"eventTime"] doubleValue];
        XCTAssertEqualWithAccuracy(delta, [intervals[i] doubleValue], 45);
      }
    }
  }
}

- (void)testTwoFingersJoinAnExistingHoldTwice
{
  if (@available(iOS 17.0, *)) {
    [self launchApplication];
    XCUIElementQuery *buttons = self.testedApplication.buttons;
    [buttons[@"input-events"] tap];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *zero = @{@"type": @"pause"};
    NSDictionary *gap = @{@"type": @"pause", @"duration": @200};
    NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
    NSMutableArray *sources = [NSMutableArray array];
    for (NSNumber *offset in @[@(-50), @0, @50]) {
      NSMutableDictionary *finger = [self finger:offset.stringValue offset:offset].mutableCopy;
      NSDictionary *move = finger[@"actions"][0];
      finger[@"actions"] = sources.count == 0
        ? @[move, down, gap, zero, wait, zero, gap, zero, wait, zero, gap, up]
        : @[move, zero, gap, down, wait, up, gap, down, wait, up];
      [sources addObject:finger];
    }
    NSError *error = nil;
    XCTAssertTrue([self.testedApplication fb_performW3CActions:sources elementCache:nil error:&error], @"%@", error);
    [buttons[@"input_read"] tap];
    NSDictionary *report = self.report;
    NSArray *events = [self contactsInReport:report];
    XCTAssertEqualObjects(report[@"activePointers"], @0);
    NSArray *pair = @[@"ACTION_POINTER_DOWN", @"ACTION_POINTER_DOWN", @"ACTION_POINTER_UP", @"ACTION_POINTER_UP"];
    NSMutableArray *expected = [NSMutableArray arrayWithObject:@"ACTION_DOWN"];
    [expected addObjectsFromArray:pair];
    [expected addObjectsFromArray:pair];
    [expected addObject:@"ACTION_UP"];
    XCTAssertEqualObjects([events valueForKey:@"action"], expected);
    if (events.count == expected.count) {
      NSDictionary *held = events.firstObject[@"pointers"][0];
      for (NSDictionary *event in report[@"events"]) {
        NSDictionary *first = event[@"pointers"][0];
        XCTAssertEqualObjects(first[@"id"], held[@"id"]);
        XCTAssertEqualWithAccuracy([first[@"x"] doubleValue], [held[@"x"] doubleValue], 1);
      }
      for (NSDictionary *both in @[events[2], events[6]]) {
        NSArray *xs = [[both[@"pointers"] valueForKey:@"x"] sortedArrayUsingSelector:@selector(compare:)];
        XCTAssertEqual(xs.count, 3u);
        if (xs.count == 3) {
          XCTAssertEqualWithAccuracy([xs[1] doubleValue] - [held[@"x"] doubleValue], 50, 1);
          XCTAssertEqualWithAccuracy([xs[2] doubleValue] - [held[@"x"] doubleValue], 100, 1);
        }
      }
    }
  }
}

- (void)testRapidRepeatedTapsRemainSeparate
{
  [self launchApplication];
  [self.testedApplication.buttons[@"input-events"] tap];
  NSMutableArray *items = [NSMutableArray arrayWithObject:[self finger:@"finger" offset:@0][@"actions"][0]];
  for (NSUInteger i = 0; i < 10; i++) {
    [items addObjectsFromArray:@[@{@"type": @"pointerDown"}, @{@"type": @"pointerUp"}]];
  }
  NSDictionary *report = [self recordSequence:items withClock:@[]];
  XCTAssertEqualObjects(report[@"clicks"], @10);
  NSArray *events = [self contactsInReport:report];
  XCTAssertEqual(events.count, 20u);
  for (NSUInteger i = 0; i < events.count; i++) {
    XCTAssertEqualObjects(events[i][@"action"], i % 2 == 0 ? @"ACTION_DOWN" : @"ACTION_UP");
  }
}

- (void)testSharedPauseSeparatesTwoDoubleTaps
{
  [self launchApplication];
  [self.testedApplication.buttons[@"input-events"] tap];
  NSDictionary *move = [self finger:@"finger" offset:@0][@"actions"][0];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
  NSArray *clock = @[zero, zero, zero, zero, zero, zero, @{@"type": @"pause", @"duration": @1000}];
  NSArray *items = @[move, down, up, zero, down, up, zero, down, up, zero, down, up];
  NSDictionary *report = [self recordSequence:items withClock:clock];
  NSArray *events = [self contactsInReport:report];
  XCTAssertEqualObjects(report[@"clicks"], @4);
  XCTAssertEqualObjects(report[@"doubleTaps"], @2);
  XCTAssertEqual(events.count, 8u);
  if (events.count == 8) {
    long long gap = [events[4][@"eventTime"] longLongValue] - [events[3][@"eventTime"] longLongValue];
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

- (void)verifyTwoFingerTapsWithHold:(NSNumber *)duration
{
  [self launchApplication];
  XCUIElementQuery *buttons = self.testedApplication.buttons;
  [buttons[@"input-events"] tap];
  NSMutableArray *actions = [NSMutableArray array];
  for (NSNumber *offset in @[@(-40), @40]) {
    NSMutableDictionary *finger = [self finger:offset.stringValue offset:offset].mutableCopy;
    NSMutableArray *items = [finger[@"actions"] mutableCopy];
    items[2] = @{@"type": @"pause", @"duration": duration};
    [items addObjectsFromArray:@[items[1], items[2], items[3]]];
    finger[@"actions"] = items;
    [actions addObject:finger];
  }
  NSError *error = nil;
  XCTAssertTrue([self.testedApplication fb_performW3CActions:actions elementCache:nil error:&error], @"%@", error);
  [buttons[@"input_read"] tap];
  NSDictionary *report = self.report;
  XCTAssertEqualObjects(report[@"activePointers"], @0);
  NSArray *events = [self contactsInReport:report];
  NSArray *pair = @[@"ACTION_DOWN", @"ACTION_POINTER_DOWN", @"ACTION_POINTER_UP", @"ACTION_UP"];
  XCTAssertEqualObjects([events valueForKey:@"action"], [pair arrayByAddingObjectsFromArray:pair]);
}

- (void)testTwoFingerTapsStayTogetherAcrossRepetitions
{
  [self verifyTwoFingerTapsWithHold:@100];
}

- (void)testRapidTwoFingerTapsStayTogether
{
  [self verifyTwoFingerTapsWithHold:@0];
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
