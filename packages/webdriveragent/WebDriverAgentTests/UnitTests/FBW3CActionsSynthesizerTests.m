/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>
#import <dlfcn.h>
#import <objc/runtime.h>

#import "FBConfiguration.h"
#import "FBExceptions.h"
#import "FBW3CActionDoubles.h"
#import "FBScreen.h"
#import "FBGestureCoordinateContext.h"
#import "FBW3CTouchStream.h"
#import "FBW3CActionsSynthesizer.h"
#import "FBW3CActionsExecutor.h"
#import "FBW3CActionsParser.h"
#import "FBW3CActionsHelpers.h"
#import "FBW3CPen.h"
#import "FBW3CPointerItems.h"
#import "FBXCTestDaemonsProxy.h"
#import "FBXCodeCompatibility.h"
#import "XCPointerEvent.h"
#import "XCPointerEventPath.h"
#import "XCSynthesizedEventRecord.h"
#import "XCUIDevice.h"
#import "XCUIElement.h"
#import "XCUIScreen.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

static NSDictionary<NSString *, id> *FBTouchSequence(NSString *sequenceId, NSArray<NSDictionary<NSString *, id> *> *actions)
{
  return @{
    @"type": @"pointer",
    @"id": sequenceId,
    @"parameters": @{@"pointerType": @"touch"},
    @"actions": actions,
  };
}

static NSDictionary *FBPenSequence(NSString *name, NSArray *actions)
{
  return @{@"type": @"pointer", @"id": name, @"parameters": @{@"pointerType": @"pen"}, @"actions": actions};
}

static NSDictionary<NSString *, id> *FBKeySequence(NSArray<NSDictionary<NSString *, id> *> *actions)
{
  return @{@"type": @"key", @"id": @"keyboard", @"actions": actions};
}

static NSDictionary<NSString *, id> *FBMove(NSInteger x, NSInteger y)
{
  return @{@"type": @"pointerMove", @"duration": @0, @"x": @(x), @"y": @(y)};
}

@interface FBPlanningStream : FBW3CTouchStream
@property (nonatomic, copy) NSArray<FBTouchStep *> *steps;
@end

@implementation FBPlanningStream
- (nullable XCSynthesizedEventRecord *)recordForSteps:(NSArray<FBTouchStep *> *)steps
{
  self.steps = steps;
  return nil;
}
@end

@interface FBW3CActionsSynthesizer (TapPlanningTests)
- (BOOL)canJoinViewportBatches;
- (nullable XCSynthesizedEventRecord *)continuousRecordForPlayer:(FBW3CTouchStream *)player;
- (NSUInteger)tapGroupCountForRecordAtIndex:(NSUInteger)index usingStream:(BOOL)usingStream;
@end

@interface FBFailedSynthesisDevice : NSObject
@end

@implementation FBFailedSynthesisDevice
- (id)eventSynthesizer
{
  return self;
}

- (void)synthesizeEvent:(id)event completion:(void (^)(BOOL, NSError *))completion
{
  completion(NO, nil);
}
@end

@interface FBInputDeviceDouble : NSObject
@end

@implementation FBInputDeviceDouble

- (BOOL)supportsPointerInteraction
{
  return YES;
}

- (BOOL)supportsPressureInteraction
{
  return YES;
}

@end

@interface FBTapElementDouble : FBW3CElementDouble
@property (nonatomic) BOOL removed;
@property (nonatomic) NSUInteger snapshots;
@end

@implementation FBTapElementDouble

- (BOOL)exists
{
  return !self.removed;
}

- (id)snapshotWithError:(id *)error
{
  self.snapshots++;
  return self.removed ? nil : self;
}

@end

@interface FBTouchStreamProxyDouble : NSObject
@property (nonatomic) NSUInteger calls;
@property (nonatomic) NSTimeInterval confirmationInterval;
@property (nonatomic) XCSynthesizedEventRecord *record;
@property (nonatomic) NSError *failure;
@end

@implementation FBTouchStreamProxyDouble
- (void)_XCT_synthesizeEvent:(XCSynthesizedEventRecord *)record
 implicitConfirmationInterval:(double)interval
                 completion:(void (^)(NSError *))completion
{
  self.calls++;
  self.confirmationInterval = interval;
  self.record = record;
  completion(self.failure);
}
@end

// Advance the playback clock without sleeping or changing the system clock.
@interface FBTapClockExecutor : FBW3CActionsExecutor
@property (nonatomic) NSTimeInterval now;
@end

@implementation FBTapClockExecutor

- (NSTimeInterval)currentTime
{
  return self.now;
}

- (BOOL)waitUntil:(NSTimeInterval)deadline
{
  if (deadline <= self.now) {
    return NO;
  }
  self.now = deadline;
  return YES;
}

@end

@interface FBW3CActionsSynthesizerTests : XCTestCase
@property (nonatomic) FBW3CElementDouble *application;
@property (nonatomic, nullable) NSNumber *previousDisplayId;
@end

@implementation FBW3CActionsSynthesizerTests

- (void)setUp
{
  [super setUp];
  self.previousDisplayId = FBConfiguration.sharedInstance.currentDisplayId;
  FBConfiguration.sharedInstance.currentDisplayId = nil;
  self.application = [FBW3CElementDouble doubleWithType:XCUIElementTypeApplication
                                                  frame:CGRectMake(0, 0, 400, 800)];
}

- (void)tearDown
{
  FBConfiguration.sharedInstance.currentDisplayId = self.previousDisplayId;
  [super tearDown];
}

- (nullable XCSynthesizedEventRecord *)synthesizeActions:(NSArray *)actions error:(NSError **)error
{
  FBW3CActionsSynthesizer *synthesizer = [[FBW3CActionsSynthesizer alloc] initWithActions:actions
                                                                           forApplication:(XCUIApplication *)self.application
                                                                             elementCache:nil
                                                                                    error:error];
  // Messaging a nil synthesizer keeps the initializer's error
  return [synthesizer synthesizeWithError:error];
}

- (void)stubClassMethod:(SEL)selector onClass:(Class)cls withBlock:(id)block
{
  Method method = class_getClassMethod(cls, selector);
  IMP original = method_getImplementation(method);
  IMP replacement = imp_implementationWithBlock(block);
  method_setImplementation(method, replacement);
  [self addTeardownBlock:^{
    method_setImplementation(method, original);
    imp_removeBlock(replacement);
  }];
}

- (FBTouchStreamProxyDouble *)stubTouchStreamProxy
{
  FBTouchStreamProxyDouble *proxy = [FBTouchStreamProxyDouble new];
  [self stubClassMethod:@selector(testRunnerProxy) onClass:FBXCTestDaemonsProxy.class
              withBlock:^id(id cls) { return proxy; }];
  return proxy;
}

- (void)disableTouchStream
{
  [self stubClassMethod:@selector(testRunnerProxy) onClass:FBXCTestDaemonsProxy.class
              withBlock:^id(id cls) { return nil; }];
}

// Each touch lists the x, y and offset in milliseconds of its events
- (void)verifySequences:(NSArray<NSDictionary<NSString *, id> *> *)sequences
      synthesizeTouches:(NSArray<NSArray<NSArray<NSNumber *> *> *> *)expectedTouches
{
  NSError *error = nil;
  XCSynthesizedEventRecord *record = [self synthesizeActions:sequences error:&error];
  XCTAssertNotNil(record, @"%@", error);
  NSMutableArray *touches = [NSMutableArray array];
  for (XCPointerEventPath *path in record.eventPaths) {
    NSMutableArray *events = [NSMutableArray array];
    for (XCPointerEvent *event in path.pointerEvents) {
      [events addObject:@[@(event.coordinate.x), @(event.coordinate.y), @(round(event.offset * 1000))]];
    }
    [touches addObject:events];
  }
  XCTAssertEqualObjects(touches, expectedTouches);
}

- (void)verifyRejectedGestures:(NSArray<NSDictionary<NSString *, id> *> *)cases
{
  for (NSDictionary<NSString *, id> *testCase in cases) {
    NSError *error = nil;
    XCSynthesizedEventRecord *record = [self synthesizeActions:testCase[@"gesture"] error:&error];
    XCTAssertNil(record, @"%@", testCase);
    XCTAssertNotNil(error, @"%@", testCase);
    XCTAssertTrue([error.localizedDescription containsString:testCase[@"error"]],
                  @"Expected '%@' in '%@' for %@", testCase[@"error"], error.localizedDescription, testCase);
  }
}

- (void)testPenSamplesPreserveInstantMovesAndInterpolateTimedMoves
{
  FBPointerDownItem *down = [FBPointerDownItem new];
  down.atPosition = [FBW3CPointCoordinate coordinateWithPoint:CGPointMake(10, 20)];
  FBPointerMoveItem *instant = [FBPointerMoveItem new];
  instant.atPosition = [FBW3CPointCoordinate coordinateWithPoint:CGPointMake(20, 30)];
  FBPointerMoveItem *drag = [FBPointerMoveItem new];
  drag.atPosition = [FBW3CPointCoordinate coordinateWithPoint:CGPointMake(80, 60)];
  drag.offset = 100;
  drag.duration = 100;
  FBPointerUpItem *up = [FBPointerUpItem new];
  up.offset = 200;
  NSError *error = nil;
  NSArray<FBW3CPenSample *> *samples = [FBW3CPenSample samplesForItems:@[down, instant, drag, up] error:&error];
  XCTAssertNil(error);
  XCTAssertEqual(samples.count, 9u);
  if (samples.count != 9) {
    return;
  }
  XCTAssertEqual(samples.firstObject.phase, FBPenDown);
  XCTAssertEqual(samples[1].phase, FBPenMove);
  XCTAssertEqual(samples[1].offset, 0);
  XCTAssertTrue(CGPointEqualToPoint(samples[1].point, CGPointMake(20, 30)));
  XCTAssertEqualWithAccuracy(samples[4].offset, 0.15, 0.0001);
  XCTAssertTrue(CGPointEqualToPoint(samples[4].point, CGPointMake(50, 45)));
  XCTAssertEqual(samples.lastObject.phase, FBPenUp);
  XCTAssertEqualWithAccuracy(samples.lastObject.offset, 0.2, 0.0001);
  XCTAssertTrue(CGPointEqualToPoint(samples.lastObject.point, CGPointMake(80, 60)));
}

- (void)testPenSampleLimitCountsExactFrameBoundariesOnce
{
  FBPointerDownItem *down = [FBPointerDownItem new];
  down.atPosition = [FBW3CPointCoordinate coordinateWithPoint:CGPointMake(10, 20)];
  FBPointerMoveItem *first = [FBPointerMoveItem new];
  first.atPosition = [FBW3CPointCoordinate coordinateWithPoint:CGPointMake(20, 30)];
  first.duration = 4150; // Exactly 249 samples at 60 Hz.
  FBPointerMoveItem *second = [FBPointerMoveItem new];
  second.atPosition = [FBW3CPointCoordinate coordinateWithPoint:CGPointMake(20, 40)];
  second.offset = first.duration;
  second.duration = 64083; // 3845 more. Down and up bring the total to 4096.
  FBPointerUpItem *up = [FBPointerUpItem new];
  up.offset = second.offset + second.duration;
  NSArray *items = @[down, first, second, up];
  NSError *error = nil;
  NSArray<FBW3CPenSample *> *samples = [FBW3CPenSample samplesForItems:items error:&error];
  XCTAssertEqual(samples.count, 4096U, @"%@", error);
  XCTAssertEqualWithAccuracy(samples.lastObject.offset, 68.233, 0.0001);

  second.duration += 1;
  up.offset += 1;
  error = nil;
  XCTAssertNil([FBW3CPenSample samplesForItems:items error:&error]);
  XCTAssertEqualObjects(error.domain, FBW3CInvalidArgumentDomain);
}

- (void)testPenRequiresCompatibleStreamAndNeverFallsBackToTouch
{
  [self disableTouchStream];
  NSDictionary *pen = FBPenSequence(@"tip", @[FBMove(20, 30), @{@"type": @"pointerDown"}, @{@"type": @"pointerUp"}]);
  NSError *error = nil;
  XCTAssertNil([self synthesizeActions:@[pen] error:&error]);
  XCTAssertEqualObjects(error.domain, FBW3CUnsupportedOperationDomain);
  XCTAssertTrue([error.localizedDescription containsString:@"Recap"]);
}

- (void)testPauseOnlyPenCanSupplyTickDurationWithoutAStream
{
  [self disableTouchStream];
  NSDictionary *idle = FBPenSequence(@"idle", @[@{@"type": @"pause", @"duration": @80}]);
  NSDictionary *touch = FBTouchSequence(@"finger", @[FBMove(30, 20), @{@"type": @"pointerDown"}, @{@"type": @"pointerUp"}]);
  [self verifySequences:@[idle, touch] synthesizeTouches:@[@[@[@30, @20, @80], @[@30, @20, @80]]]];
}

- (void)testUnsupportedPenActionsFailBeforePlayback
{
  NSDictionary *move = FBMove(20, 30);
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *pen = FBPenSequence(@"tip", @[move, down, up]);
  NSDictionary *touch = FBTouchSequence(@"finger", @[move, down, up]);
  [self verifyRejectedGestures:@[
    @{@"gesture": @[FBPenSequence(@"tip", @[move])], @"error": @"hover"},
    @{@"gesture": @[FBPenSequence(@"tip", @[move, down])], @"error": @"Release the pen"},
    @{@"gesture": @[FBPenSequence(@"tip", @[move, @{@"type": @"pointerDown", @"button": @2}, up])],
      @"error": @"button 0"},
    @{@"gesture": @[FBPenSequence(@"tip", @[move, down, @{@"type": @"pointerUp", @"button": @5}])],
      @"error": @"button 0"},
    @{@"gesture": @[pen, FBPenSequence(@"other", @[move, down, up])], @"error": @"one active pen"},
    @{@"gesture": @[touch, pen], @"error": @"other active input"},
    @{@"gesture": @[pen, touch], @"error": @"other active input"},
  ]];
}

- (void)testPenValidatesPropertiesAndBoundsRecordingSize
{
  for (NSDictionary *item in @[
    @{@"type": @"pointerMove", @"x": @20, @"y": @30, @"duration": @9007199254740991},
    @{@"type": @"pointerMove", @"x": @20, @"y": @30, @"tiltX": @91},
    @{@"type": @"pointerMove", @"x": @20, @"y": @30, @"altitudeAngle": @2},
    @{@"type": @"pause", @"duration": @300001},
  ]) {
    NSDictionary *pen = FBPenSequence(@"tip", @[FBMove(20, 30), @{@"type": @"pointerDown"}, item, @{@"type": @"pointerUp"}]);
    NSError *error = nil;
    XCTAssertNil([self synthesizeActions:@[pen] error:&error]);
    XCTAssertEqualObjects(error.domain, FBW3CInvalidArgumentDomain);
  }
}

- (void)enableMouse
{
  [self stubClassMethod:@selector(sharedDevice) onClass:XCUIDevice.class withBlock:^id(id cls) {
    return [FBInputDeviceDouble new];
  }];
}

- (void)testMouseUsesSharedTicksForHoverDragAndRelease
{
  [self enableMouse];
  NSDictionary *mouse = @{
    @"type": @"pointer", @"id": @"mouse", @"parameters": @{@"pointerType": @"mouse"},
    @"actions": @[
      @{@"type": @"pointerMove", @"x": @40, @"y": @80},
      @{@"type": @"pointerDown", @"button": @2},
      @{@"type": @"pause", @"duration": @0},
      @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @25, @"y": @(-10), @"duration": @50},
      @{@"type": @"pointerUp", @"button": @2},
    ],
  };
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock", @"actions": @[
    @{@"type": @"pause", @"duration": @100}, @{@"type": @"pause"},
    @{@"type": @"pause", @"duration": @150}, @{@"type": @"pause", @"duration": @200}
  ]};
  NSError *error = nil;
  XCSynthesizedEventRecord *record = [self synthesizeActions:@[mouse, clock] error:&error];
  XCTAssertEqual(record.eventPaths.count, 1U, @"%@", error);
  XCPointerEventPath *path = record.eventPaths.firstObject;
  NSArray<XCPointerEvent *> *events = path.pointerEvents;
  XCTAssertEqualWithAccuracy(events.firstObject.duration, 0.10, 0.0001);
  XCTAssertEqualWithAccuracy(events.lastObject.coordinate.x, 65, 0.01);
  XCTAssertEqualWithAccuracy(events.lastObject.coordinate.y, 70, 0.01);
  XCTAssertEqual(events.lastObject.buttonType, 2U);
  // XCTest stores the button on down/up and inserts timing markers after moves.
  NSArray *moves = [events filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"duration > 0"]];
  XCTAssertEqual(moves.count, 2U);
  XCPointerEvent *drag = moves.lastObject;
  XCTAssertEqualWithAccuracy(drag.offset, 0.25, 0.0001);
  XCTAssertEqualWithAccuracy(drag.duration, 0.05, 0.0001);
  XCTAssertEqualWithAccuracy(path.maximumOffset, 0.45, 0.0001);
}

- (void)testOneWayHoverSamplesTheSharedTickWithoutAddingTimeOrClicks
{
  [self enableMouse];
  NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[
    FBMove(100, 80), @{@"type": @"pause", @"duration": @50},
    @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @90, @"y": @(-30)},
  ]};
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock", @"actions": @[
    @{@"type": @"pause"}, @{@"type": @"pause"}, @{@"type": @"pause", @"duration": @300},
  ]};
  NSError *error = nil;
  XCSynthesizedEventRecord *record = [self synthesizeActions:@[mouse, clock] error:&error];
  XCTAssertEqual(record.eventPaths.count, 1U, @"%@", error);
  XCPointerEventPath *path = record.eventPaths.firstObject;
  NSArray<XCPointerEvent *> *moves = [path.pointerEvents filteredArrayUsingPredicate:
                                       [NSPredicate predicateWithFormat:@"duration > 0"]];
  XCTAssertGreaterThan(moves.count, 2U);
  NSTimeInterval previousEnd = 0.05;
  for (XCPointerEvent *move in moves) {
    if (move == moves.firstObject) {
      continue;
    }
    XCTAssertGreaterThanOrEqual(move.offset, previousEnd);
    previousEnd = move.offset + move.duration;
    double progress = (previousEnd - 0.05) / 0.30;
    XCTAssertEqualWithAccuracy(move.destination.x, 100 + 90 * progress, 0.01);
    XCTAssertEqualWithAccuracy(move.destination.y, 80 - 30 * progress, 0.01);
  }
  XCTAssertEqualWithAccuracy(path.maximumOffset, 0.35, 0.0001);
  for (XCPointerEvent *event in path.pointerEvents) {
    XCTAssertEqual(event.clickCount, 0U);
  }
}

- (void)testOnlyStandaloneHoverMovesTheLeadingWaitOutsideXCTest
{
  [self enableMouse];
  NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[
    @{@"type": @"pause"}, FBMove(10, 20), @{@"type": @"pause", @"duration": @100}, FBMove(30, 40),
  ]};
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock",
                          @"actions": @[@{@"type": @"pause", @"duration": @500}]};
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[mouse, clock]
                                                                   forApplication:(XCUIApplication *)self.application
                                                                     elementCache:nil error:&error];
  XCSynthesizedEventRecord *record = [synth synthesizeWithError:&error];
  XCTAssertNotNil(record, @"%@", error);
  XCPointerEventPath *path = record.eventPaths.firstObject;
  XCPointerEvent *first = path.pointerEvents.firstObject;
  XCTAssertEqualWithAccuracy(first.offset, 0, 0.0001);
  XCTAssertEqualWithAccuracy(path.maximumOffset, 0.102, 0.0001);
  XCTAssertEqualWithAccuracy(synth.trailingPause, 0.0, 0.0001);

  NSDictionary *touch = FBTouchSequence(@"finger", @[FBMove(20, 20), @{@"type": @"pointerDown"}, @{@"type": @"pointerUp"}]);
  record = [self synthesizeActions:@[mouse, clock, touch] error:&error];
  XCTAssertEqual(record.eventPaths.count, 2U, @"%@", error);
  path = record.eventPaths.firstObject;
  first = path.pointerEvents.firstObject;
  XCTAssertEqualWithAccuracy(first.offset, 0.5, 0.0001);

  NSDictionary *tooLong = @{@"type": @"none", @"id": @"timer",
                            @"actions": @[@{@"type": @"pause", @"duration": @300001}]};
  [self verifyRejectedGestures:@[@{@"gesture": @[mouse, tooLong], @"error": @"pauses"}]];
}

- (void)testStandaloneHoverSharesOneWaitLimitBeforeAndAfterMovement
{
  [self enableMouse];
  NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[
    @{@"type": @"pause", @"duration": @200000}, FBMove(10, 20),
    @{@"type": @"pause", @"duration": @110000},
  ]};
  [self verifyRejectedGestures:@[@{@"gesture": @[mouse], @"error": @"pauses"}]];
}

- (void)testRotationBeforeTheFirstHoverResolvesTheElementAgainAndDispatchesOnce
{
  [self enableMouse];
  FBTouchStreamProxyDouble *proxy = [self stubTouchStreamProxy];
  FBW3CElementDouble *pad = [FBW3CElementDouble doubleWithType:XCUIElementTypeButton
                                                       frame:CGRectMake(10, 20, 80, 40)];
  NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[
    @{@"type": @"pause", @"duration": @1},
    @{@"type": @"pointerMove", @"origin": pad, @"x": @0, @"y": @0},
    @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @60, @"y": @0, @"duration": @300},
  ]};
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[mouse]
                                                                   forApplication:(XCUIApplication *)self.application
                                                                     elementCache:nil error:&error];
  XCSynthesizedEventRecord *record = [synth synthesizeWithError:&error];
  XCTAssertNotNil(record, @"%@", error);
  self.application.stubOrientation = UIInterfaceOrientationLandscapeRight;
  pad.stubFrame = CGRectMake(200, 140, 80, 40);
  XCTAssertTrue([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] dispatchTouchRecord:record error:&error], @"%@", error);
  XCTAssertEqual(proxy.calls, 1U);
  XCTAssertEqual(proxy.record.interfaceOrientation, UIInterfaceOrientationLandscapeRight);
  XCPointerEventPath *path = proxy.record.eventPaths.firstObject;
  XCPointerEvent *last = path.pointerEvents.lastObject;
  XCTAssertEqualWithAccuracy(last.coordinate.x, 300, 0.01);
  XCTAssertEqualWithAccuracy(last.coordinate.y, 160, 0.01);
}

- (void)testLongHoverBoundsTheSampleCountAndKeepsTheDestination
{
  [self enableMouse];
  NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[
    FBMove(10, 20), @{@"type": @"pointerMove", @"x": @250, @"y": @120, @"duration": @60000},
  ]};
  NSError *error = nil;
  XCSynthesizedEventRecord *record = [self synthesizeActions:@[mouse] error:&error];
  XCPointerEventPath *path = record.eventPaths.firstObject;
  NSArray<XCPointerEvent *> *moves = [path.pointerEvents filteredArrayUsingPredicate:
                                       [NSPredicate predicateWithFormat:@"duration > 0"]];
  XCTAssertEqual(moves.count, 61U, @"%@", error);
  XCTAssertEqualWithAccuracy(moves.lastObject.destination.x, 250, 0.01);
  XCTAssertEqualWithAccuracy(moves.lastObject.destination.y, 120, 0.01);
  XCTAssertEqualWithAccuracy(path.maximumOffset, 60.002, 0.0001);
}

- (void)testAdjacentMouseDragsStartAfterThePreviousEventAndKeepTheirDeadlines
{
  [self enableMouse];
  NSDictionary *drag = @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @30, @"y": @0, @"duration": @150};
  NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[
    FBMove(10, 20), @{@"type": @"pointerDown"}, drag, drag, @{@"type": @"pointerUp"},
  ]};
  NSError *error = nil;
  XCSynthesizedEventRecord *record = [self synthesizeActions:@[mouse] error:&error];
  XCPointerEventPath *path = record.eventPaths.firstObject;
  NSArray<XCPointerEvent *> *moves = [path.pointerEvents filteredArrayUsingPredicate:
                                       [NSPredicate predicateWithFormat:@"duration > 0"]];
  XCTAssertEqual(moves.count, 3U, @"%@", error);
  if (moves.count != 3) {
    return;
  }
  XCTAssertEqualWithAccuracy(moves[0].offset, 0, 0.0001);
  XCTAssertEqualWithAccuracy(moves[1].offset, 0.003, 0.0001);
  XCTAssertEqualWithAccuracy(moves[1].offset + moves[1].duration, 0.150, 0.0001);
  XCTAssertEqualWithAccuracy(moves[2].offset, 0.151, 0.0001);
  XCTAssertEqualWithAccuracy(moves[2].offset + moves[2].duration, 0.300, 0.0001);
  XCTAssertEqualWithAccuracy(path.maximumOffset, 0.300, 0.0001);
}

- (void)testDefaultMouseHoverAndInstantClick
{
  [self enableMouse];
  NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[
    @{@"type": @"pause", @"duration": @0},
    @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @10, @"y": @20, @"duration": @1},
    @{@"type": @"pointerDown"}, @{@"type": @"pointerDown"},
    @{@"type": @"pointerUp"}, @{@"type": @"pointerUp"},
  ]};
  NSError *error = nil;
  XCSynthesizedEventRecord *record = [self synthesizeActions:@[mouse] error:&error];
  XCTAssertEqual(record.eventPaths.count, 1U, @"%@", error);
  XCPointerEventPath *path = record.eventPaths.firstObject;
  XCTAssertEqualWithAccuracy(path.maximumOffset, 0.002, 0.0001);
  NSArray<XCPointerEvent *> *events = path.pointerEvents;
  XCTAssertEqualWithAccuracy(events.firstObject.duration, 0.002, 0.0001);
  XCTAssertEqual(events.lastObject.buttonType, 1U);
  XCTAssertEqualWithAccuracy(events.lastObject.coordinate.x, 10, 0.01);
  XCTAssertEqualWithAccuracy(events.lastObject.coordinate.y, 20, 0.01);
  NSArray *buttons = [events filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"clickCount == 1"]];
  XCTAssertEqual(buttons.count, 2U);
}

- (void)testHoverLimitsConfirmationAndNeverRetriesFailedPlayback
{
  [self enableMouse];
  FBTouchStreamProxyDouble *proxy = [self stubTouchStreamProxy];
  proxy.failure = [NSError errorWithDomain:@"test" code:1 userInfo:nil];
  NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[FBMove(12, 34)]};
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[mouse]
                                                                   forApplication:(XCUIApplication *)self.application
                                                                     elementCache:nil error:&error];
  XCSynthesizedEventRecord *record = [synth synthesizeWithError:&error];
  XCTAssertNotNil(record, @"%@", error);
  XCTAssertFalse([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] dispatchTouchRecord:record error:&error]);
  XCTAssertEqualObjects(error, proxy.failure);
  XCTAssertEqual(proxy.record, record);
  XCTAssertEqual(proxy.calls, 1U);
  XCTAssertEqualWithAccuracy(proxy.confirmationInterval, 0.1, 0.001);
}

- (void)testPauseOnlyMouseDoesNotRequirePointerInteraction
{
  [self stubClassMethod:@selector(sharedDevice) onClass:XCUIDevice.class withBlock:^id(id cls) {
    return [NSObject new];
  }];
  NSDictionary *idle = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[
    @{@"type": @"pause", @"duration": @100}
  ]};
  NSDictionary *touch = FBTouchSequence(@"finger", @[FBMove(20, 20), @{@"type": @"pointerDown"}, @{@"type": @"pointerUp"}]);
  [self verifySequences:@[idle, touch] synthesizeTouches:@[@[@[@20, @20, @100], @[@20, @20, @100]]]];
}

- (void)testUnsupportedMouseDoesNotDiscardOtherSourcesOrBecomeTouch
{
  [self stubClassMethod:@selector(sharedDevice) onClass:XCUIDevice.class withBlock:^id(id cls) {
    return [NSObject new];
  }];
  NSDictionary *touch = FBTouchSequence(@"finger", @[FBMove(20, 20), @{@"type": @"pointerDown"}, @{@"type": @"pointerUp"}]);
  NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": @[FBMove(30, 40)]};
  NSError *error = nil;
  XCTAssertNil([self synthesizeActions:(@[touch, mouse]) error:&error]);
  XCTAssertEqualObjects(error.domain, FBW3CUnsupportedOperationDomain);
}

- (void)testTwoActiveMouseSourcesCannotShareTheCursor
{
  [self enableMouse];
  NSDictionary *first = @{@"type": @"pointer", @"id": @"one", @"actions": @[FBMove(10, 20)]};
  NSDictionary *second = @{@"type": @"pointer", @"id": @"two", @"actions": @[FBMove(30, 40)]};
  NSError *error = nil;
  XCTAssertNil([self synthesizeActions:(@[first, second]) error:&error]);
  XCTAssertEqualObjects(error.domain, FBW3CUnsupportedOperationDomain);
}

- (void)testUnsupportedMouseButtonsFailBeforeDispatch
{
  [self enableMouse];
  for (NSArray *actions in @[
    @[FBMove(10, 20), @{@"type": @"pointerDown", @"button": @5}],
    @[FBMove(10, 20), @{@"type": @"pointerDown"}, @{@"type": @"pointerDown", @"button": @2}],
    @[FBMove(10, 20), @{@"type": @"pointerDown"}, @{@"type": @"pointerUp", @"button": @2}],
  ]) {
    NSDictionary *mouse = @{@"type": @"pointer", @"id": @"mouse", @"actions": actions};
    NSError *error = nil;
    XCTAssertNil([self synthesizeActions:@[mouse] error:&error]);
    XCTAssertEqualObjects(error.domain, FBW3CUnsupportedOperationDomain);
  }
}

- (void)testParserClassifiesNativePointerSourcesBeforeSynthesis
{
  NSArray *pause = @[@{@"type": @"pause"}];
  NSArray *sources = @[
    @{@"id": @"default", @"type": @"pointer", @"actions": pause},
    @{@"id": @"mouse", @"type": @"pointer", @"parameters": @{@"pointerType": @"mouse"}, @"actions": pause},
    FBTouchSequence(@"touch", pause),
    @{@"id": @"pen", @"type": @"pointer", @"parameters": @{@"pointerType": @"pen"}, @"actions": pause},
  ];
  NSError *error;
  FBW3CActionTimeline *timeline = [FBW3CActionTimeline parseActions:sources error:&error];
  XCTAssertNotNil(timeline, @"%@", error);
  // Direct WDA requests follow the protocol default. The driver supplies touch explicitly.
  XCTAssertEqual(timeline.sources[0].kind, FBW3CSourceMouse);
  XCTAssertEqual(timeline.sources[1].kind, FBW3CSourceMouse);
  XCTAssertEqual(timeline.sources[2].kind, FBW3CSourceTouch);
  XCTAssertEqual(timeline.sources[3].kind, FBW3CSourcePen);
}

- (void)testParserSchedulesUnresolvedMovesAndPreservesExplicitZero
{
  NSDictionary *move = @{@"type": @"pointerMove", @"origin": @"element-id", @"x": @0, @"y": @0};
  NSDictionary *instant = @{@"type": @"pointerMove", @"duration": @0, @"x": @1, @"y": @2};
  NSDictionary *pause = @{@"type": @"pause", @"duration": @100};
  NSArray *actions = @[FBTouchSequence(@"finger", @[move, instant]),
                       @{@"type": @"none", @"id": @"clock", @"actions": @[pause, pause, pause]}];
  NSError *error;
  FBW3CActionTimeline *timeline = [FBW3CActionTimeline parseActions:actions error:&error];
  XCTAssertNotNil(timeline, @"%@", error);
  XCTAssertEqualObjects(timeline.tickOffsets, (@[@0, @100, @200, @300]));
  FBW3CInputSource *finger = timeline.sources.firstObject;
  XCTAssertEqual(finger.kind, FBW3CSourceTouch);
  XCTAssertEqual(finger.items.firstObject.kind, FBW3CPointerMove);
  XCTAssertEqualObjects(finger.items.firstObject.actionItem[@"origin"], @"element-id");
  XCTAssertEqual(finger.items.firstObject.duration, 100);
  XCTAssertEqual(finger.items.lastObject.offset, 100);
  XCTAssertEqual(finger.items.lastObject.duration, 0);
  XCTAssertEqual(finger.items.lastObject.tickDuration, 100);
}

- (void)testParserKeepsCancelledSlotsAndValidatesTheirProperties
{
  NSDictionary *cancel = @{@"type": @"pointerCancel"};
  NSDictionary *move = @{@"type": @"pointerMove", @"duration": @500, @"x": @1, @"y": @1};
  NSDictionary *keys = @{@"type": @"key", @"id": @"keyboard", @"actions": @[
    @{@"type": @"pause", @"duration": @50},
    @{@"type": @"keyDown", @"value": @"a"}, @{@"type": @"keyUp", @"value": @"a"},
  ]};
  NSArray *actions = @[FBTouchSequence(@"finger", @[move, cancel]), keys];
  FBW3CActionTimeline *timeline = [FBW3CActionTimeline parseActions:actions error:nil];
  XCTAssertEqualObjects(timeline.tickOffsets, (@[@0, @50, @50, @50]));
  XCTAssertTrue(timeline.sources.firstObject.isIdle);
  XCTAssertEqual(timeline.sources.firstObject.items.count, 2u);
  XCTAssertEqualObjects(timeline.singleKeyboard.items.lastObject.value, @"a");
  XCTAssertEqual(timeline.singleKeyboard.items.lastObject.offset, 50);
  NSDictionary *invalid = @{@"type": @"pointerDown", @"pressure": @2};
  XCTAssertNil([FBW3CActionTimeline parseActions:@[] error:nil]);
  XCTAssertNil([FBW3CActionTimeline parseActions:@[FBTouchSequence(@"finger", @[invalid, cancel])] error:nil]);
}

- (void)testErroneousPointerGesturesAreRejected
{
  NSArray<NSDictionary<NSString *, id> *> *down = @[@{@"type": @"pointerDown"},
                                                    @{@"type": @"pause", @"duration": @100},
                                                    @{@"type": @"pointerUp"}];
  NSDictionary *(^touchWith)(NSArray *) = ^NSDictionary *(NSArray *head) {
    return FBTouchSequence(@"finger1", [head arrayByAddingObjectsFromArray:down]);
  };
  [self verifyRejectedGestures:@[
    // Empty chain
    @{@"gesture": @[], @"error": @"Actions list cannot be empty"},
    // Chain element without 'actions' key
    @{@"gesture": @[@{@"type": @"pointer", @"id": @"finger1", @"parameters": @{@"pointerType": @"touch"}}],
      @"error": @"mandatory to have at least one item"},
    // Chain element without type
    @{@"gesture": @[@{@"id": @"finger1", @"parameters": @{@"pointerType": @"touch"}, @"actions": @[FBMove(100, 100)]}],
      @"error": @"Only actions of"},
    // Chain element without id
    @{@"gesture": @[@{@"type": @"pointer", @"parameters": @{@"pointerType": @"touch"}, @"actions": @[FBMove(100, 100)]}],
      @"error": @"field is missing or empty"},
    // Chain element with empty id
    @{@"gesture": @[@{@"type": @"pointer", @"id": @"", @"parameters": @{@"pointerType": @"touch"}, @"actions": @[FBMove(100, 100)]}],
      @"error": @"field is missing or empty"},
    // Chain element with unsupported type
    @{@"gesture": @[@{@"type": @"key", @"id": @"finger1", @"parameters": @{@"pointerType": @"touch"}, @"actions": @[FBMove(100, 100)]}],
      @"error": @"supported"},
    @{@"gesture": @[@{@"type": @"pointer", @"id": @"pointer", @"parameters": NSNull.null, @"actions": @[FBMove(100, 100)]}],
      @"error": @"parameters must be an object"},
    @{@"gesture": @[@{@"type": @"pointer", @"id": @"pen", @"parameters": @{@"pointerType": @"trackball"}, @"actions": @[FBMove(100, 100)]}],
      @"error": @"Unsupported pointer type 'trackball'"},
    // Action item without type
    @{@"gesture": @[touchWith(@[@{@"duration": @0, @"x": @1, @"y": @1}])],
      @"error": @"property is mandatory to set"},
    // Single up action
    @{@"gesture": @[FBTouchSequence(@"finger1", @[@{@"type": @"pointerUp"}])],
      @"error": @"must be preceded by"},
    // Action item without y coordinate
    @{@"gesture": @[touchWith(@[@{@"type": @"pointerMove", @"duration": @0, @"x": @1}])],
      @"error": @"Both 'x' and 'y'"},
    // Action item with an unknown type
    @{@"gesture": @[touchWith(@[@{@"type": @"pointerMoved", @"duration": @0, @"x": @1, @"y": @1}])],
      @"error": @"is not supported"},
    // pointerMove without coordinates
    @{@"gesture": @[touchWith(@[@{@"type": @"pointerMove", @"duration": @0}])],
      @"error": @"Both 'x' and 'y'"},
    // pointerMove cannot use the coordinates of a previous item that does not exist
    @{@"gesture": @[touchWith(@[@{@"type": @"pointerMove", @"duration": @0, @"origin": @"pointer"}])],
      @"error": @"There is no previous item"},
    // Negative duration
    @{@"gesture": @[FBTouchSequence(@"finger1", @[FBMove(1, 1), @{@"type": @"pointerDown"},
                                                  @{@"type": @"pause", @"duration": @-100}, @{@"type": @"pointerUp"}])],
      @"error": @"Duration must be a non-negative safe integer"},
    // Pressure that is not a number
    @{@"gesture": @[FBTouchSequence(@"finger1", @[FBMove(1, 1), @{@"type": @"pointerDown", @"pressure": @"1"}, @{@"type": @"pointerUp"}])],
      @"error": @"Pressure must be a number"},
    @{@"gesture": @[FBTouchSequence(@"finger1", @[FBMove(1, 1), @{@"type": @"pointerDown", @"pressure": @YES}, @{@"type": @"pointerUp"}])],
      @"error": @"Pressure must be a number"},
    @{@"gesture": @[FBTouchSequence(@"finger1", @[FBMove(1, 1), @{@"type": @"pointerDown", @"pressure": @NO}, @{@"type": @"pointerUp"}])],
      @"error": @"Pressure must be a number"},
    // A leading pause followed directly by pointerDown: no real pointerMove sets a position
    @{@"gesture": @[touchWith(@[@{@"type": @"pause", @"duration": @0}])],
      @"error": @"must be preceded by"},
    // A leading pause followed directly by a relative pointerMove: nothing to be relative to
    @{@"gesture": @[touchWith(@[@{@"type": @"pause", @"duration": @0},
                                @{@"type": @"pointerMove", @"duration": @0, @"origin": @"pointer"}])],
      @"error": @"There is no previous item"},
    // The canceled item is dropped, which leaves pointerDown without a preceding move
    @{@"gesture": @[FBTouchSequence(@"finger1", @[FBMove(1, 1), @{@"type": @"pointerCancel"}, @{@"type": @"pointerDown"},
                                                  @{@"type": @"pause", @"duration": @100}, @{@"type": @"pointerUp"}])],
      @"error": @"must be preceded by"},
    // One of the chains has a duplicated id
    @{@"gesture": @[touchWith(@[FBMove(1, 1)]), touchWith(@[FBMove(1, 1)])],
      @"error": @"is not unique"},
  ]];
}

- (void)testErroneousKeyGesturesAreRejected
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  [self verifyRejectedGestures:@[
    // Missing balance 1
    @{@"gesture": @[FBKeySequence(@[@{@"type": @"keyDown", @"value": @"h"}, @{@"type": @"keyUp", @"value": @"k"}])],
      @"error": @"is not balanced with a preceding Key Down"},
    // Missing balance 2
    @{@"gesture": @[FBKeySequence(@[@{@"type": @"keyDown", @"value": @"h"}])],
      @"error": @"must have a closing Key Up"},
    // Missing balance 3
    @{@"gesture": @[FBKeySequence(@[@{@"type": @"keyUp", @"value": @"h"}])],
      @"error": @"is not balanced with a preceding Key Down"},
    // Missing key value
    @{@"gesture": @[FBKeySequence(@[@{@"type": @"keyUp"}])],
      @"error": @"Key value must be present"},
    // Wrong key value
    @{@"gesture": @[FBKeySequence(@[@{@"type": @"keyUp", @"value": @500}])],
      @"error": @"Key value must be present"},
    // Wrong action item type
    @{@"gesture": @[FBKeySequence(@[@{@"type": @"duration", @"duration": @"bla"}])],
      @"error": @"is not supported"},
  ]];
}

- (void)testActionsWithoutItemsDoNothingWithoutError
{
  // With and without explicit pointer parameters
  NSArray<NSDictionary<NSString *, id> *> *sequences = @[
    FBTouchSequence(@"finger1", @[]),
    @{@"type": @"pointer", @"id": @"touch", @"actions": @[]},
  ];
  for (NSDictionary<NSString *, id> *sequence in sequences) {
    NSError *error = nil;
    XCSynthesizedEventRecord *record = [self synthesizeActions:@[sequence] error:&error];
    XCTAssertNotNil(record, @"%@", error);
    XCTAssertEqual(record.eventPaths.count, (NSUInteger)0);
    XCTAssertNil(error);
  }
}

- (void)testUnavailableDisplaySettingIsRejected
{
  // A display id no device can have, independent of the simulator's real screens
  FBConfiguration.sharedInstance.currentDisplayId = @(LLONG_MAX);
  NSError *error = nil;
  XCTAssertNil([self synthesizeActions:@[FBTouchSequence(@"finger", @[FBMove(100, 100),
                                                                     @{@"type": @"pointerDown", @"button": @0},
                                                                     @{@"type": @"pointerUp", @"button": @0}])]
                                 error:&error]);
  XCTAssertNotNil(error);
}

- (void)testDisplayIndependentActionsAfterSelectedDisplayDisappears
{
  NSMutableArray<NSDictionary<NSString *, id> *> *sequences = [NSMutableArray arrayWithObject:
    FBTouchSequence(@"finger", @[@{@"type": @"pause", @"duration": @10}])];
  if ([XCPointerEvent.class fb_areKeyEventsSupported]) {
    [sequences addObject:@{@"id": @"keyboard", @"type": @"key",
                           @"actions": @[@{@"type": @"keyDown", @"value": @"a"}, @{@"type": @"keyUp", @"value": @"a"}]}];
  }
  for (NSDictionary<NSString *, id> *sequence in sequences) {
    for (NSNumber *display in @[@1, @987654]) {
      FBConfiguration.sharedInstance.currentDisplayId = display;
      NSError *error = nil;
      XCSynthesizedEventRecord *record = [self synthesizeActions:@[sequence] error:&error];
      XCTAssertNotNil(record, @"Display-independent %@ should succeed: %@", sequence[@"type"], error);
    }
  }
}

- (void)testLeadingZeroDurationPauseDoesNotAddExtraTouch
{
  // A leading pause must not defeat the down-after-move dedup in FBPointerDownItem,
  // which would synthesize a second touch-down for the same finger.
  NSDictionary<NSString *, id> *(^sequenceWithLeadingPause)(BOOL) = ^NSDictionary<NSString *, id> *(BOOL withLeadingPause) {
    NSMutableArray<NSDictionary<NSString *, id> *> *actions = [NSMutableArray array];
    if (withLeadingPause) {
      [actions addObject:@{@"type": @"pause", @"duration": @0}];
    }
    [actions addObjectsFromArray:@[
      FBMove(100, 200),
      @{@"type": @"pointerDown"},
      @{@"type": @"pause", @"duration": @100},
      @{@"type": @"pointerUp"},
    ]];
    return FBTouchSequence(@"finger1", actions.copy);
  };

  NSError *error = nil;
  XCSynthesizedEventRecord *baselineRecord = [self synthesizeActions:@[sequenceWithLeadingPause(NO)] error:&error];
  XCTAssertNotNil(baselineRecord, @"%@", error);
  XCSynthesizedEventRecord *pausedRecord = [self synthesizeActions:@[sequenceWithLeadingPause(YES)] error:&error];
  XCTAssertNotNil(pausedRecord, @"%@", error);

  XCTAssertEqual(baselineRecord.eventPaths.count, (NSUInteger)1);
  XCTAssertEqual(pausedRecord.eventPaths.count, baselineRecord.eventPaths.count);

  XCPointerEventPath *baselinePath = baselineRecord.eventPaths.firstObject;
  XCPointerEventPath *pausedPath = pausedRecord.eventPaths.firstObject;
  XCTAssertEqual(pausedPath.pointerEvents.count, baselinePath.pointerEvents.count);
  for (NSUInteger i = 0; i < baselinePath.pointerEvents.count; i++) {
    XCPointerEvent *baselineEvent = baselinePath.pointerEvents[i];
    XCPointerEvent *pausedEvent = pausedPath.pointerEvents[i];
    XCTAssertEqual(pausedEvent.eventType, baselineEvent.eventType);
    XCTAssertEqualWithAccuracy(pausedEvent.offset, baselineEvent.offset, 0.001);
    XCTAssertEqualWithAccuracy(pausedEvent.coordinate.x, baselineEvent.coordinate.x, 0.001);
    XCTAssertEqualWithAccuracy(pausedEvent.coordinate.y, baselineEvent.coordinate.y, 0.001);
  }
  XCTAssertTrue(CGPointEqualToPoint(((XCPointerEvent *)pausedPath.pointerEvents.firstObject).coordinate, CGPointMake(100, 200)));
}

- (void)testMovesBetweenTouchesDoNotExtendTheLiftedPath
{
  NSDictionary *sequence = FBTouchSequence(@"finger1", @[
    FBMove(100, 200),
    @{@"type": @"pointerDown"},
    @{@"type": @"pause", @"duration": @70},
    @{@"type": @"pointerUp"},
    @{@"type": @"pause", @"duration": @90},
    FBMove(150, 200),
    @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @50, @"y": @0, @"duration": @30},
    @{@"type": @"pointerDown"},
    @{@"type": @"pointerMove", @"x": @250, @"y": @200, @"duration": @100},
    @{@"type": @"pointerUp"},
  ]);

  NSError *error = nil;
  XCSynthesizedEventRecord *record = [self synthesizeActions:@[sequence] error:&error];
  XCTAssertNotNil(record, @"%@", error);
  XCTAssertEqual(record.eventPaths.count, (NSUInteger)2);
  XCPointerEventPath *tap = record.eventPaths.firstObject;
  XCPointerEventPath *drag = record.eventPaths.lastObject;
  XCTAssertEqual(tap.pointerEvents.count, (NSUInteger)2);
  XCTAssertEqual(drag.pointerEvents.count, (NSUInteger)3);
  XCPointerEvent *down = drag.pointerEvents.firstObject;
  XCTAssertTrue(CGPointEqualToPoint(down.coordinate, CGPointMake(200, 200)));
  XCTAssertEqualWithAccuracy(down.offset, 0.19, 0.001);
  XCPointerEvent *move = drag.pointerEvents[1];
  XCTAssertTrue(CGPointEqualToPoint(move.coordinate, CGPointMake(250, 200)));
  XCTAssertEqualWithAccuracy(move.offset, 0.29, 0.001);
}

- (void)testMissingPositionIsRejectedEvenWithoutAnErrorReceiver
{
  NSDictionary *pause = @{@"type": @"pause"};
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *relative = @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @1, @"y": @1};
  NSDictionary *missingY = @{@"type": @"pointerMove", @"x": @1};
  for (NSArray *items in @[@[pause, down, up], @[relative, down, up], @[missingY, down, up]]) {
    NSArray *actions = @[FBTouchSequence(@"finger", items)];
    XCTAssertNil([self synthesizeActions:actions error:nil]);
  }
  NSArray *valid = @[FBTouchSequence(@"finger", @[pause, FBMove(10, 20), down, up])];
  XCTAssertNotNil([self synthesizeActions:valid error:nil]);
}

- (void)testFirstTouchStartsAtPointerDown
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *slowMove = @{@"type": @"pointerMove", @"x": @200, @"y": @300, @"duration": @300};
  NSDictionary *(^pause)(NSInteger) = ^(NSInteger duration) {
    return @{@"type": @"pause", @"duration": @(duration)};
  };

  [self verifySequences:@[FBTouchSequence(@"finger1", @[FBMove(100, 200), pause(500), down, up])]
      synthesizeTouches:@[@[@[@100, @200, @500], @[@100, @200, @500]]]];
  [self verifySequences:@[FBTouchSequence(@"finger1", @[FBMove(100, 200), slowMove, down, pause(50), up])]
      synthesizeTouches:@[@[@[@200, @300, @300], @[@200, @300, @350]]]];
  [self verifySequences:@[
    FBTouchSequence(@"finger1", @[FBMove(100, 200), pause(200), down, pause(50), up]),
    FBTouchSequence(@"finger2", @[FBMove(250, 200), down, pause(250), up]),
  ] synthesizeTouches:@[
    @[@[@100, @200, @200], @[@100, @200, @500]],
    @[@[@250, @200, @0], @[@250, @200, @450]],
  ]];
}

- (void)testTickDurationIsSharedWithoutStretchingExplicitMoves
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
  NSDictionary *pause = @{@"type": @"pause", @"duration": @300};
  NSDictionary *move = @{@"type": @"pointerMove", @"x": @30, @"y": @20};
  NSDictionary *shortMove = @{@"type": @"pointerMove", @"x": @30, @"y": @20, @"duration": @80};
  // Two shorter sources contribute durations to different ticks.
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock", @"actions": @[zero, zero, pause]};
  NSDictionary *timer = FBTouchSequence(@"timer", @[zero, zero, zero, pause]);
  for (NSDictionary *item in @[move, FBMove(30, 20), shortMove]) {
    NSDictionary *finger = FBTouchSequence(@"finger", @[FBMove(10, 20), down, item, zero, up]);
    NSNumber *end = item[@"duration"] ?: @300;
    NSMutableArray *events = [NSMutableArray arrayWithObjects:@[@10, @20, @0], @[@30, @20, end], nil];
    if (item[@"duration"]) {
      [events addObject:@[@30, @20, [end isEqual:@0] ? @1 : @300]];
    }
    [events addObject:@[@30, @20, @600]];
    [self verifySequences:@[finger, clock, timer] synthesizeTouches:@[events]];
    [self verifySequences:@[timer, clock, finger] synthesizeTouches:@[events]];
  }
  XCTAssertNil(move[@"duration"]);
}

- (void)testInitialPressureWaitsForTheSharedDownTick
{
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *press = @{@"type": @"pointerDown", @"pressure": @0.5};
  NSDictionary *slowMove = @{@"type": @"pointerMove", @"duration": @500, @"x": @90, @"y": @20};
  NSDictionary *a = FBTouchSequence(@"a", @[FBMove(10, 20), press, up]);
  NSDictionary *b = FBTouchSequence(@"b", @[slowMove, @{@"type": @"pointerDown"}, up]);
  [self verifySequences:@[a, b] synthesizeTouches:@[
    @[@[@10, @20, @500], @[@10, @20, @500]],
    @[@[@90, @20, @500], @[@90, @20, @500]],
  ]];
}

- (void)testCancelledMoveDoesNotExtendTheSharedTick
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *move = @{@"type": @"pointerMove", @"x": @30, @"y": @20, @"duration": @500};
  NSDictionary *cancel = @{@"type": @"pointerCancel"};
  NSDictionary *a = FBTouchSequence(@"a", @[FBMove(10, 20), down, move, cancel, up]);
  NSDictionary *b = FBTouchSequence(@"b", @[FBMove(90, 20), down, @{@"type": @"pause", @"duration": @100}, up]);
  [self verifySequences:@[a] synthesizeTouches:@[@[@[@10, @20, @0], @[@10, @20, @0]]]];
  NSArray *left = @[@[@10, @20, @0], @[@10, @20, @100]];
  NSArray *right = @[@[@90, @20, @0], @[@90, @20, @100]];
  [self verifySequences:@[a, b] synthesizeTouches:@[left, right]];
  [self verifySequences:@[b, a] synthesizeTouches:@[right, left]];
}

- (void)testAdjacentCancelsPreserveThePrecedingPause
{
  NSDictionary *cancel = @{@"type": @"pointerCancel"};
  NSDictionary *finger = FBTouchSequence(@"finger", @[
    FBMove(10, 20), @{@"type": @"pointerDown"}, @{@"type": @"pause", @"duration": @70},
    cancel, cancel, @{@"type": @"pointerUp"},
  ]);
  [self verifySequences:@[finger] synthesizeTouches:@[@[@[@10, @20, @0], @[@10, @20, @70]]]];
}

- (void)testFirstDownAfterPauseStartsAnOrdinaryTouchEvenWithPressure
{
  NSDictionary *finger = FBTouchSequence(@"finger", @[
    FBMove(10, 20), @{@"type": @"pause", @"duration": @500},
    @{@"type": @"pointerDown", @"pressure": @1}, @{@"type": @"pause", @"duration": @50},
    @{@"type": @"pointerUp"},
  ]);
  [self verifySequences:@[finger] synthesizeTouches:@[@[@[@10, @20, @500], @[@10, @20, @550]]]];
}

- (void)testActiveKeysFailWithActiveTouch
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSDictionary *finger = FBTouchSequence(@"finger", @[
    FBMove(10, 20), @{@"type": @"pointerDown"}, @{@"type": @"pointerUp"},
  ]);
  NSDictionary *shift = FBKeySequence(@[
    @{@"type": @"keyDown", @"value": @"\uE008"}, @{@"type": @"pause", @"duration": @100},
    @{@"type": @"keyDown", @"value": @"a"}, @{@"type": @"keyUp", @"value": @"a"},
    @{@"type": @"keyUp", @"value": @"\uE008"},
  ]);
  NSDictionary *arrow = FBKeySequence(@[
    @{@"type": @"keyDown", @"value": @"\uE012"}, @{@"type": @"keyUp", @"value": @"\uE012"},
  ]);
  NSDictionary *plain = FBKeySequence(@[
    @{@"type": @"keyDown", @"value": @"a"}, @{@"type": @"keyUp", @"value": @"a"},
  ]);
  for (NSArray *actions in @[@[plain, finger], @[finger, plain], @[shift, finger],
                             @[finger, shift], @[arrow, finger], @[finger, arrow]]) {
    NSError *error = nil;
    XCTAssertNil([self synthesizeActions:actions error:&error]);
    XCTAssertEqualObjects(error.domain, FBW3CInvalidArgumentDomain);
  }
}

- (void)testRepeatedKeyDownWithActiveTouchFailsBeforeDispatch
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSDictionary *down = @{@"type": @"keyDown", @"value": @"a"};
  NSDictionary *up = @{@"type": @"keyUp", @"value": @"a"};
  NSDictionary *finger = FBTouchSequence(@"finger", @[
    FBMove(10, 20), @{@"type": @"pointerDown"}, @{@"type": @"pointerUp"},
  ]);
  NSDictionary *keys = FBKeySequence(@[down, down, up]);
  NSDictionary *delayed = FBKeySequence(@[down, @{@"type": @"pause", @"duration": @100}, down, up]);
  for (NSArray *actions in @[@[keys, finger], @[finger, keys], @[finger, delayed]]) {
    NSError *error = nil;
    XCSynthesizedEventRecord *record = [self synthesizeActions:actions error:&error];
    XCTAssertNil(record);
    XCTAssertEqualObjects(error.domain, FBW3CInvalidArgumentDomain);
    XCTAssertTrue([error.localizedDescription containsString:@"repeated keyDown"]);
  }
}

- (void)testManyPausedKeysKeepTheirReleaseOffsets
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSArray *keystroke = @[
    @{@"type": @"keyDown", @"value": @"a"}, @{@"type": @"keyUp", @"value": @"a"},
    @{@"type": @"pause", @"duration": @100},
  ];
  NSMutableArray *items = [NSMutableArray array];
  for (NSUInteger i = 0; i < 3000; i++) {
    [items addObjectsFromArray:keystroke];
  }
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[FBKeySequence(items)]
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:&error];
  XCSynthesizedEventRecord *record = [synth synthesizeWithError:&error];
  XCTAssertEqualWithAccuracy(synth.trailingPause, 0.1, 0.001);
  XCTAssertNotNil(record, @"%@", error);
  XCTAssertEqual(record.eventPaths.count, 3000u);
  XCPointerEventPath *last = record.eventPaths.lastObject;
  XCPointerEvent *release = last.pointerEvents.firstObject;
  XCTAssertEqualWithAccuracy(release.offset, 299.9, 0.001);
}

- (void)testShorterFingerWaitsForTheLongestActionBeforeNextTick
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *move = @{@"type": @"pointerMove", @"x": @90, @"y": @20, @"duration": @350};
  NSDictionary *a = FBTouchSequence(@"a", @[FBMove(10, 20), down, move, up]);
  for (NSDictionary *pause in @[@{@"type": @"pause"}, @{@"type": @"pause", @"duration": @0},
                                 @{@"type": @"pause", @"duration": @50}]) {
    NSDictionary *b = FBTouchSequence(@"b", @[FBMove(50, 20), down, pause, up]);
    [self verifySequences:@[a, b] synthesizeTouches:@[
      @[@[@10, @20, @0], @[@90, @20, @350], @[@90, @20, @350]],
      @[@[@50, @20, @0], @[@50, @20, @350]],
    ]];
  }
}

- (void)testSimultaneousTapsRegisterTheLongerContactFirst
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *pause = @{@"type": @"pause", @"duration": @100};
  NSDictionary *left = FBTouchSequence(@"left", @[FBMove(10, 20), down, pause, up]);
  NSDictionary *right = FBTouchSequence(@"right", @[FBMove(50, 20), down, pause, pause, up]);
  for (NSArray *sources in @[@[left, right], @[right, left]]) {
    [self verifySequences:sources synthesizeTouches:@[
      @[@[@50, @20, @0], @[@50, @20, @200]],
      @[@[@10, @20, @0], @[@10, @20, @100]],
    ]];
  }
}

- (void)testFallbackPathsDuringAHoldOnlyChangeRegistrationOrder
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *zero = @{@"type": @"pause"};
  NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
  NSDictionary *held = FBTouchSequence(@"held", @[FBMove(10, 20), down, wait, zero, wait, zero,
                                                 wait, zero, wait, zero, wait, up]);
  NSDictionary *once = FBTouchSequence(@"tap", @[FBMove(50, 20), zero, wait, down, wait, up]);
  NSDictionary *twice = FBTouchSequence(@"tap", @[FBMove(50, 20), zero, wait, down, wait, up,
                                                 FBMove(60, 20), down, wait, up]);
  NSArray *hold = @[@[@10, @20, @0], @[@10, @20, @500]];
  NSArray *press = @[@[@50, @20, @100], @[@50, @20, @200]];
  NSArray *next = @[@[@60, @20, @300], @[@60, @20, @400]];
  for (NSArray *sources in @[@[held, once], @[once, held]]) {
    [self verifySequences:sources synthesizeTouches:@[hold, press]];
  }
  for (NSArray *sources in @[@[held, twice], @[twice, held]]) {
    [self verifySequences:sources synthesizeTouches:@[press, next, hold]];
  }
  NSDictionary *third = FBTouchSequence(@"third", @[FBMove(60, 20), zero, wait, zero, wait, zero, wait, down, wait, up]);
  [self verifySequences:@[held, once, third] synthesizeTouches:@[hold, press, next]];
}

- (void)testInstantaneousAndSharedLiftsDoNotChangeTheHeldPath
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *zero = @{@"type": @"pause"};
  NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
  NSDictionary *held = FBTouchSequence(@"held", @[FBMove(10, 20), down, wait, zero, zero, wait, up]);
  NSDictionary *instant = FBTouchSequence(@"tap", @[FBMove(50, 20), zero, wait, down, up]);
  NSDictionary *shared = FBTouchSequence(@"tap", @[FBMove(50, 20), zero, wait, down, zero, wait, up]);
  NSArray *hold = @[@[@10, @20, @0], @[@10, @20, @200]];
  [self verifySequences:@[instant, held] synthesizeTouches:@[@[@[@50, @20, @100], @[@50, @20, @100]], hold]];
  [self verifySequences:@[shared, held] synthesizeTouches:@[@[@[@50, @20, @100], @[@50, @20, @200]], hold]];
}

- (void)testStreamValidatesContactCountsAndTimingBeforeComposition
{
  if (@available(iOS 17.0, *)) {
    [self stubTouchStreamProxy];
    FBGestureCoordinateContext *context = [FBGestureCoordinateContext contextWithDisplayRequired:YES error:nil];
    FBW3CTouchStream *player = [FBW3CTouchStream streamForContext:context];
    XCTAssertNotNil(player);
    FBTouchStep *press = [FBTouchStep new];
    press.points = [NSMutableArray arrayWithObject:[NSValue valueWithCGPoint:CGPointMake(10, 10)]];
    FBTouchStep *lift = [FBTouchStep new];
    lift.lift = YES;
    lift.points = press.points;
    NSArray *steps = @[press, lift];
    XCTAssertNotNil([player recordForSteps:steps]);
    XCTAssertNil(([player recordForSteps:@[lift, press]]));
    XCTAssertNil([player recordForSteps:@[press]]);
    lift.liftIndexes = [NSIndexSet indexSetWithIndex:1];
    XCTAssertNil([player recordForSteps:steps]);
    lift.liftIndexes = nil;
    NSMutableArray *overlapping = [NSMutableArray array];
    for (NSUInteger i = 0; i <= FBMaxStreamFingers; i++) {
      [overlapping insertObject:press atIndex:0];
      [overlapping addObject:lift];
    }
    XCTAssertNil([player recordForSteps:overlapping]);
    press.offset = 0.1;
    XCTAssertNil([player recordForSteps:steps]);
    lift.offset = 0.2;
    for (NSUInteger i = 1; i <= FBMaxStreamFingers; i++) {
      [press.points addObject:[NSValue valueWithCGPoint:CGPointMake(10 + i, 10)]];
    }
    XCTAssertNil([player recordForSteps:steps]);
  }
}

- (void)testHoldUsesOriginalRecordWhenDaemonLacksStreamSelector
{
  // A test runner can expose a proxy without supporting stream playback.
  NSObject *proxy = [NSObject new];
  [self stubClassMethod:@selector(testRunnerProxy) onClass:FBXCTestDaemonsProxy.class
              withBlock:^id(id cls) { return proxy; }];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *zero = @{@"type": @"pause"};
  NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
  NSDictionary *held = FBTouchSequence(@"held", @[FBMove(10, 20), down, wait, zero, wait, zero, wait, up]);
  NSDictionary *tap = FBTouchSequence(@"tap", @[FBMove(50, 20), zero, wait, down, wait, up]);
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[tap, held]
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:&error];
  XCSynthesizedEventRecord *original = [synth synthesizeWithError:&error];
  XCTAssertEqual(original.eventPaths.count, 2u);
  __block NSUInteger calls = 0;
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
    calls++;
    XCTAssertEqual(record, original);
    XCTAssertEqualWithAccuracy(record.maximumOffset, 0.3, 0.00001);
    return YES;
  }];
  XCTAssertTrue([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] dispatchTouchRecord:original error:&error], @"%@", error);
  XCTAssertEqual(calls, 1u);
}

- (void)testSingleTapPrefersRecapWhileDragsStayOnOrdinaryPaths
{
  if (@available(iOS 17.0, *)) {
    FBTouchStreamProxyDouble *proxy = [self stubTouchStreamProxy];
    __block XCSynthesizedEventRecord *ordinary = nil;
    [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
                withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
      ordinary = record;
      return YES;
    }];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSArray *tap = @[FBMove(10, 20), down, up];
    NSArray *drag = @[FBMove(10, 20), down, FBMove(70, 20), up];
    for (NSArray *items in @[tap, drag]) {
      proxy.calls = 0;
      ordinary = nil;
      NSError *error = nil;
      NSArray *sources = @[FBTouchSequence(@"finger", items)];
      FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                        forApplication:(XCUIApplication *)self.application
                                                                          elementCache:nil error:&error];
      XCSynthesizedEventRecord *record = [synth synthesizeWithError:&error];
      XCTAssertNotNil(record, @"%@", error);
      XCTAssertTrue([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] dispatchTouchRecord:record error:&error], @"%@", error);
      XCTAssertEqual(proxy.calls, items == tap ? 1u : 0u);
      XCTAssertEqualObjects(ordinary, items == drag ? record : nil);
    }
  }
}

- (void)testNestedAndSharedLiftsNeverReplayAFailedStream
{
  if (@available(iOS 17.0, *)) {
    // The stream is emitted only at dispatch. The ordinary record
    // retains the original duration, even when the daemon reports an error.
    FBTouchStreamProxyDouble *proxy = [self stubTouchStreamProxy];
    proxy.failure = [NSError errorWithDomain:@"test" code:42 userInfo:nil];
    __block NSUInteger ordinary = 0;
    [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
                withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
      ordinary++;
      return YES;
    }];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *zero = @{@"type": @"pause"};
    NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
    NSDictionary *held = FBTouchSequence(@"held", @[FBMove(10, 20), down, wait, zero, wait, zero, wait, up]);
    NSDictionary *press = FBTouchSequence(@"tap", @[FBMove(50, 20), zero, wait, down, wait, up]);
    NSDictionary *shared = FBTouchSequence(@"tap", @[FBMove(50, 20), zero, wait, down, wait, zero, wait, up]);
    for (NSDictionary *other in @[press, shared]) {
      NSError *error = nil;
      FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[other, held]
                                                                        forApplication:(XCUIApplication *)self.application
                                                                          elementCache:nil error:&error];
      XCSynthesizedEventRecord *record = [synth synthesizeWithError:&error];
      XCTAssertNotNil(record, @"%@", error);
      XCTAssertEqualWithAccuracy(record.maximumOffset, 0.3, 0.00001);
      proxy.calls = 0;
      XCTAssertFalse([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] dispatchTouchRecord:record error:&error]);
      XCTAssertEqualObjects(error, proxy.failure);
      XCTAssertEqual(ordinary, 0u);
      XCTAssertEqual(proxy.calls, 1u);
      XCTAssertEqual(proxy.record.eventPaths.count, 1u);
      XCPointerEventPath *stream = proxy.record.eventPaths.firstObject;
      XCTAssertGreaterThan(stream.eventStream.length, 0u);
      XCTAssertFalse(CGRectIsEmpty(stream.targetFrame));
    }
  }
}

- (void)testThreeSimultaneousTapsPreserveReleaseTimesForEverySourceOrder
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *pause = @{@"type": @"pause", @"duration": @100};
  NSDictionary *a = FBTouchSequence(@"a", @[FBMove(10, 20), down, pause, up]);
  NSDictionary *b = FBTouchSequence(@"b", @[FBMove(20, 20), down, pause, pause, up]);
  NSDictionary *c = FBTouchSequence(@"c", @[FBMove(30, 20), down, pause, pause, pause, up]);
  for (NSArray *sources in @[@[a, b, c], @[a, c, b], @[b, a, c], @[b, c, a], @[c, a, b], @[c, b, a]]) {
    [self verifySequences:sources synthesizeTouches:@[
      @[@[@20, @20, @0], @[@20, @20, @200]],
      @[@[@10, @20, @0], @[@10, @20, @100]],
      @[@[@30, @20, @0], @[@30, @20, @300]],
    ]];
  }

  NSDictionary *other = FBTouchSequence(@"other", @[FBMove(40, 20), down, pause, up]);
  [self verifySequences:@[c, other, a] synthesizeTouches:@[
    @[@[@40, @20, @0], @[@40, @20, @100]],
    @[@[@10, @20, @0], @[@10, @20, @100]],
    @[@[@30, @20, @0], @[@30, @20, @300]],
  ]];
  [self verifySequences:@[a, b, FBTouchSequence(@"late", @[FBMove(50, 20), pause, down, pause, up])]
       synthesizeTouches:@[
    @[@[@10, @20, @0], @[@10, @20, @200]],
    @[@[@20, @20, @0], @[@20, @20, @300]],
    @[@[@50, @20, @100], @[@50, @20, @300]],
  ]];
}

- (void)testPauseBeforeMoveHoldsTheStartPosition
{
  NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
  NSDictionary *move = @{@"type": @"pointerMove", @"x": @90, @"y": @20, @"duration": @200};
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock",
                          @"actions": @[zero, zero, @{@"type": @"pause", @"duration": @350}]};
  NSDictionary *finger = FBTouchSequence(@"f", @[FBMove(10, 20), @{@"type": @"pointerDown"}, zero,
                                                 move, @{@"type": @"pointerUp"}]);
  [self verifySequences:@[finger, clock] synthesizeTouches:@[
    @[@[@10, @20, @0], @[@10, @20, @350], @[@90, @20, @550], @[@90, @20, @550]],
  ]];
}

- (void)testOtherSourceCanSeparateTextGroups
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock",
                          @"actions": @[zero, zero, @{@"type": @"pause", @"duration": @350}]};
  NSDictionary *keys = FBKeySequence(@[
    @{@"type": @"keyDown", @"value": @"a"}, @{@"type": @"keyUp", @"value": @"a"}, zero,
    @{@"type": @"keyDown", @"value": @"b"}, @{@"type": @"keyUp", @"value": @"b"},
  ]);
  NSError *error = nil;
  XCSynthesizedEventRecord *record = [self synthesizeActions:@[keys, clock] error:&error];
  XCTAssertNotNil(record, @"%@", error);
  XCTAssertEqual(record.eventPaths.count, (NSUInteger)2);
  XCPointerEventPath *path = record.eventPaths.lastObject;
  XCPointerEvent *event = path.pointerEvents.firstObject;
  XCTAssertEqualObjects(event.string, @"b");
  XCTAssertEqualWithAccuracy(event.offset, 0.35, 0.001);
}

- (void)testSharedWaitDoesNotBreakKeyPairsOrMergeEarlierText
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
  NSDictionary *wait = @{@"type": @"pause", @"duration": @200};
  NSDictionary *keys = FBKeySequence(@[
    @{@"type": @"keyDown", @"value": @"a"}, @{@"type": @"keyUp", @"value": @"a"},
    @{@"type": @"keyDown", @"value": @"b"}, zero, @{@"type": @"keyUp", @"value": @"b"},
  ]);
  // The clock can extend either the keyDown tick or the following pause.
  for (NSArray *ticks in @[@[zero, zero, wait], @[zero, zero, zero, wait]]) {
    NSError *error = nil;
    XCSynthesizedEventRecord *record = [self synthesizeActions:@[keys, FBTouchSequence(@"timer", ticks)] error:&error];
    XCTAssertNotNil(record, @"%@", error);
    XCTAssertEqual(record.eventPaths.count, (NSUInteger)2);
    XCPointerEventPath *first = record.eventPaths.firstObject;
    XCPointerEventPath *last = record.eventPaths.lastObject;
    XCPointerEvent *a = first.pointerEvents.firstObject;
    XCPointerEvent *b = last.pointerEvents.firstObject;
    XCTAssertEqualObjects(a.string, @"a");
    XCTAssertEqualWithAccuracy(a.offset, 0, 0.001);
    XCTAssertEqualObjects(b.string, @"b");
    XCTAssertEqualWithAccuracy(b.offset, 0.2, 0.001);
  }
}

- (void)testTrailingWaitExcludesTheContactAndUsesTheLongestPause
{
  NSDictionary *zero = @{@"type": @"pause"};
  NSDictionary *finger = FBTouchSequence(@"finger", @[
    FBMove(10, 20), @{@"type": @"pointerDown"}, @{@"type": @"pause", @"duration": @150},
    @{@"type": @"pointerUp"}, @{@"type": @"pause", @"duration": @50},
  ]);
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock",
                          @"actions": @[zero, zero, zero, zero, @{@"type": @"pause", @"duration": @300}]};
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[finger, clock]
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:&error];
  XCSynthesizedEventRecord *record = [synth synthesizeWithError:&error];
  XCTAssertNotNil(record, @"%@", error);
  XCTAssertEqualWithAccuracy(record.maximumOffset, 0.15, 0.001);
  XCTAssertEqualWithAccuracy(synth.trailingPause, 0.3, 0.001);
}

- (void)testTrailingPauseLimitAfterFractionalSeconds
{
  // 512.003 - 212.003 rounds to slightly more than 300 seconds.
  for (NSNumber *duration in @[@300000, @300001]) {
    NSDictionary *touch = FBTouchSequence(@"finger", @[
      FBMove(10, 20), @{@"type": @"pointerDown"}, @{@"type": @"pause", @"duration": @212003},
      @{@"type": @"pointerUp"}, @{@"type": @"pause", @"duration": duration},
    ]);
    NSError *error = nil;
    XCSynthesizedEventRecord *record = [self synthesizeActions:@[touch] error:&error];
    if (duration.integerValue == 300000) {
      XCTAssertNotNil(record, @"%@", error);
    } else {
      XCTAssertNil(record);
      XCTAssertEqualObjects(error.domain, FBW3CInvalidArgumentDomain);
    }
  }
}

- (void)testSharedKeyDelaysAfterRecordSynthesis
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSDictionary *keys = FBKeySequence(@[
    @{@"type": @"keyDown", @"value": @"a"}, @{@"type": @"keyUp", @"value": @"a"},
  ]);
  NSDictionary *clock = @{@"type": @"none", @"id": @"timer", @"actions": @[
    @{@"type": @"pause", @"duration": @40}, @{@"type": @"pause", @"duration": @80},
  ]};
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[keys, clock]
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:&error];
  XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
  NSArray<FBKeyAction *> *plan = [synth keyActionsWithError:&error];
  XCTAssertEqual(plan.count, 3u, @"%@", error);
  if (plan.count == 3) {
    XCTAssertEqualObjects(plan.firstObject.value, @"a");
    XCTAssertEqualWithAccuracy(plan[1].delay, 0.04, 0.001);
    XCTAssertEqualWithAccuracy(plan[2].delay, 0.08, 0.001);
  }
}

- (void)testPointerCancelCannotDiscardKeyboardActions
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    XCTSkip(@"Key events are not supported on this platform");
  }
  NSDictionary *keys = FBKeySequence(@[
    @{@"type": @"keyDown", @"value": @"a"}, @{@"type": @"pointerCancel"},
  ]);
  NSError *error = nil;
  XCTAssertNil([self synthesizeActions:@[keys] error:&error]);
  XCTAssertEqualObjects(error.domain, FBW3CInvalidArgumentDomain);
}

- (void)testPauseOnlySequenceHasDurationButNoPaths
{
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock",
                          @"actions": @[@{@"type": @"pause", @"duration": @350}, @{@"type": @"pause"}]};
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[clock]
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:&error];
  XCSynthesizedEventRecord *record = [synth synthesizeWithError:&error];
  XCTAssertNotNil(record, @"%@", error);
  XCTAssertEqual(record.eventPaths.count, (NSUInteger)0);
  XCTAssertEqualWithAccuracy(synth.trailingPause, 0.35, 0.001);
  [self verifyRejectedGestures:@[
    @{@"gesture": @[FBTouchSequence(@"a", @[@{@"type": @"pause", @"duration": @300001}])],
      @"error": @"Trailing pauses"},
  ]];
}

- (void)testInvalidDurationsAndPressureAreRejected
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  for (id bad in @[@YES, @NO, @"25", NSNull.null, @(-1), @1.5, @(NAN), @(INFINITY), @(9007199254740992LL)]) {
    NSDictionary *pause = @{@"type": @"pause", @"duration": bad};
    NSDictionary *move = @{@"type": @"pointerMove", @"x": @1, @"y": @1, @"duration": bad};
    [self verifyRejectedGestures:@[
      @{@"gesture": @[FBTouchSequence(@"a", @[move, down, up])], @"error": @"Duration"},
      @{@"gesture": @[FBTouchSequence(@"a", @[move, @{@"type": @"pointerCancel"}])], @"error": @"Duration"},
      @{@"gesture": @[@{@"type": @"none", @"id": @"clock", @"actions": @[pause]}], @"error": @"Duration"},
      @{@"gesture": @[FBTouchSequence(@"a", @[FBMove(1, 1), down, pause, up])], @"error": @"Duration"},
    ]];
  }
  for (id bad in @[@YES, @NO, @"0.5", @(-0.1), @1.1, @(NAN), @(INFINITY)]) {
    for (NSDictionary *item in @[FBMove(1, 1), down, up]) {
      NSMutableDictionary *invalid = item.mutableCopy;
      invalid[@"pressure"] = bad;
      [self verifyRejectedGestures:@[
        @{@"gesture": @[FBTouchSequence(@"a", @[FBMove(1, 1), down, invalid, up])], @"error": @"Pressure"},
      ]];
    }
  }
  [self verifyRejectedGestures:@[
    @{@"gesture": @[@{@"type": @"none", @"id": @"clock", @"actions": @[down]}], @"error": @"only supports pauses"},
  ]];
}

- (void)testMoveCoordinatesKeepDoublePrecision
{
  // Both values are finite doubles, but narrowing them to float produces infinities.
  NSDictionary *move = @{@"type": @"pointerMove", @"x": @1e39, @"y": @(-1e39)};
  NSDictionary *tap = FBTouchSequence(@"finger", @[move, @{@"type": @"pointerDown"}, @{@"type": @"pointerUp"}]);
  [self verifySequences:@[tap] synthesizeTouches:@[@[@[@1e39, @(-1e39), @0], @[@1e39, @(-1e39), @0]]]];
}

- (void)testPointerPropertiesAreValidatedBeforeDispatch
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *move = @{@"type": @"pointerMove", @"x": @1.5, @"y": @2.5};
  NSDictionary *valid = @{@"width": @0, @"height": @0.5, @"pressure": @1,
                          @"tangentialPressure": @(-1), @"tiltX": @(-90), @"tiltY": @90,
                          @"twist": @359, @"altitudeAngle": @(M_PI_2), @"azimuthAngle": @(2 * M_PI)};
  NSMutableDictionary *position = move.mutableCopy;
  [position addEntriesFromDictionary:valid];
  NSError *error = nil;
  XCTAssertNotNil([self synthesizeActions:@[FBTouchSequence(@"tap", @[position, down, up])] error:&error], @"%@", error);

  NSDictionary *bad = @{@"width": @(-0.1), @"height": @YES, @"tangentialPressure": @1.1,
                        @"tiltX": @(-91), @"tiltY": @1.5, @"twist": @360,
                        @"altitudeAngle": @1.6, @"azimuthAngle": @(-0.1), @"button": @0.5,
                        @"x": @"1", @"y": NSNull.null};
  for (NSString *key in bad) {
    BOOL coordinate = [key isEqual:@"x"] || [key isEqual:@"y"];
    NSArray *actions = coordinate ? @[move] : @[move, down, up];
    if ([key isEqual:@"button"]) {
      actions = @[down, up];
    }
    for (NSDictionary *action in actions) {
      NSMutableDictionary *invalid = action.mutableCopy;
      invalid[key] = bad[key];
      NSArray *items = @[move, down, up, action == move ? invalid : move,
                         action == down ? invalid : down, action == up ? invalid : up];
      error = nil;
      XCTAssertNil([self synthesizeActions:@[FBTouchSequence(@"tap", items)] error:&error], @"%@", invalid);
      XCTAssertEqualObjects(error.domain, FBW3CInvalidArgumentDomain, @"%@", invalid);
    }
  }
}

- (void)testPauseOnlyKeyboardKeepsRepeatedTapPlanning
{
  XCTSkipIf(![XCPointerEvent.class fb_areKeyEventsSupported], @"Requires keyboard events");
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *finger = FBTouchSequence(@"tap", @[FBMove(10, 20), down, up, down, up]);
  NSDictionary *clock = FBKeySequence(@[@{@"type": @"pause", @"duration": @100}]);
  for (NSArray *sources in @[@[clock, finger], @[finger, clock]]) {
    NSError *error = nil;
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:&error];
    XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
    XCTAssertTrue(synth.hasRepeatedTaps);
  }
}

- (void)testRepeatedTapPlanningRequiresAllContactsToLift
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
  NSDictionary *move = FBMove(10, 20);
  NSDictionary *twice = FBTouchSequence(@"first", @[move, down, up, down, up]);
  NSDictionary *held = FBTouchSequence(@"second", @[move, down, zero, zero, up]);
  NSDictionary *drag = FBTouchSequence(@"first", @[move, down, FBMove(10, 40), up, down, up]);
  NSDictionary *open = FBTouchSequence(@"first", @[move, down, up, down]);
  NSDictionary *trailingMove = FBTouchSequence(@"first", @[move, down, up, down, up, move]);
  NSDictionary *sameTick = FBTouchSequence(@"second", @[move, zero, down, up]);
  for (NSArray *sources in @[@[twice, held], @[held, twice], @[twice, sameTick], @[drag], @[open], @[trailingMove]]) {
    NSError *error = nil;
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:&error];
    XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
    XCTAssertFalse(synth.hasRepeatedTaps);
  }
  NSDictionary *longWait = @{@"type": @"pause", @"duration": @300001};
  [self verifyRejectedGestures:@[
    @{@"gesture": @[FBTouchSequence(@"a", @[move, down, up, longWait, down, up])], @"error": @"waits"},
  ]];
}

- (void)testFailedSynthesisWithoutAnErrorIsNotReportedAsSuccess
{
  XCSynthesizedEventRecord *record = [self synthesizeActions:@[FBTouchSequence(@"a", @[FBMove(10, 20),
    @{@"type": @"pointerDown"}, @{@"type": @"pointerUp"}])] error:nil];
  XCTAssertNotNil(record);
  [self stubClassMethod:@selector(sharedDevice) onClass:XCUIDevice.class withBlock:^id(id cls) {
    return [FBFailedSynthesisDevice new];
  }];
  for (NSNumber *wake in @[@NO, @YES]) {
    NSError *error = nil;
    XCTAssertFalse([FBXCTestDaemonsProxy synthesizeEventWithRecord:record wakeOnCompletion:wake.boolValue error:&error]);
    XCTAssertNotNil(error);
  }
}

- (void)testRepeatedTapWaitBudgetExcludesTimeWithAFingerDown
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *wait = @{@"type": @"pause", @"duration": @100000};
  NSArray *items = @[wait, FBMove(10, 20), down, wait, up, wait, down, up, wait];
  NSError *error = nil;
  XCTAssertNotNil([self synthesizeActions:@[FBTouchSequence(@"a", items)] error:&error], @"%@", error);
  NSArray *overLimit = [items arrayByAddingObject:@{@"type": @"pause", @"duration": @1}];
  XCTAssertNil([self synthesizeActions:@[FBTouchSequence(@"a", overLimit)] error:&error]);
  XCTAssertTrue([error.localizedDescription containsString:@"waits"], @"%@", error);
}

- (void)testInstantTapsShareARecordUntilTheClockAdvances
{
  // Exercise separate records on runtimes without stream playback.
  [self disableTouchStream];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *zero = @{@"type": @"pause", @"duration": @0};
  NSDictionary *right = @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @30, @"y": @0};
  NSDictionary *source = FBTouchSequence(@"tap", @[FBMove(10, 20), down, up, zero, down, up, zero,
                                                    down, up, right, down, up]);
  NSDictionary *clock = @{@"type": @"none", @"id": @"clock",
                          @"actions": @[zero, zero, zero, zero, zero, zero, @{@"type": @"pause", @"duration": @1}]};
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[source, clock]
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:&error];
  XCSynthesizedEventRecord *validated = [synth synthesizeWithError:&error];
  XCTAssertNotNil(validated, @"%@", error);
  XCTAssertEqualWithAccuracy(validated.maximumOffset, 0.001, 0.00001);
  NSMutableArray *records = [NSMutableArray array];
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wakeOnCompletion, NSError **outError) {
    XCTAssertTrue(wakeOnCompletion);
    NSMutableArray *edges = [NSMutableArray array];
    for (XCPointerEventPath *path in record.eventPaths) {
      for (XCPointerEvent *event in path.pointerEvents) {
        [edges addObject:@[@(event.coordinate.x), @(round(event.offset * 1000))]];
      }
    }
    [records addObject:edges];
    return YES;
  }];
  XCTAssertTrue([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error], @"%@", error);
  XCTAssertEqualObjects(records, (@[
    @[@[@10, @0], @[@10, @1], @[@10, @2], @[@10, @3]],
    @[@[@10, @0], @[@10, @1], @[@40, @2], @[@40, @3]],
  ]));
}

- (void)testShortGapsKeepTheValidatedDisplayAndSeparateRecords
{
  // Exercise separate records on runtimes without stream playback.
  [self disableTouchStream];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *pause = @{@"type": @"pause", @"duration": @100};
  NSDictionary *source = FBTouchSequence(@"tap", @[FBMove(10, 20), down, up, pause, down, up]);
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[source]
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:&error];
  XCSynthesizedEventRecord *validated = [synth synthesizeWithError:&error];
  XCTAssertNotNil(validated, @"%@", error);
  XCTAssertEqualWithAccuracy(validated.maximumOffset, 0.1, 0.00001);
  XCUIScreen *screen = XCUIScreen.mainScreen;
  __block NSUInteger lookups = 0;
  [self stubClassMethod:@selector(mainScreen) onClass:XCUIScreen.class withBlock:^id(id cls) {
    lookups++;
    return screen;
  }];
  __block NSUInteger dispatched = 0;
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wakeOnCompletion, NSError **outError) {
    XCTAssertTrue(wakeOnCompletion);
    XCTAssertEqual(record.eventPaths.count, 1u);
    XCTAssertEqualWithAccuracy(record.maximumOffset, 0, 0.00001);
    dispatched++;
    return YES;
  }];
  XCTAssertTrue([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error], @"%@", error);
  XCTAssertEqual(dispatched, 2u);
  XCTAssertEqual(lookups, 0u);
}

- (void)testShortGapsUseOneStreamAndNeverRetryAfterDispatch
{
  if (@available(iOS 17.0, *)) {
    FBTouchStreamProxyDouble *proxy = [self stubTouchStreamProxy];
    [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
                withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
      XCTFail(@"A timed stream must not also send the ordinary paths");
      return NO;
    }];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
    NSDictionary *zero = @{@"type": @"pause"};
    NSArray *items = @[down, up, zero, down, wait, up, wait, down, up];
    NSDictionary *a = FBTouchSequence(@"a", [@[FBMove(10, 20)] arrayByAddingObjectsFromArray:items]);
    NSDictionary *b = FBTouchSequence(@"b", [@[FBMove(70, 20)] arrayByAddingObjectsFromArray:items]);
    NSDictionary *clock = @{@"type": @"none", @"id": @"clock", @"actions": @[zero, zero, zero, wait]};
    for (NSArray *sources in @[@[a, clock], @[a, b, clock]]) {
      proxy.calls = 0;
      proxy.failure = sources.count == 3 ? [NSError errorWithDomain:@"test" code:42 userInfo:nil] : nil;
      NSError *error = nil;
      FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                        forApplication:(XCUIApplication *)self.application
                                                                          elementCache:nil error:&error];
      XCSynthesizedEventRecord *validated = [synth synthesizeWithError:&error];
      XCTAssertNotNil(validated, @"%@", error);
      XCTAssertEqualWithAccuracy(validated.maximumOffset, 0.3, 0.00001);
      XCTAssertEqual([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error], proxy.failure == nil);
      XCTAssertEqualObjects(error, proxy.failure);
      XCTAssertEqual(proxy.calls, 1u);
      XCTAssertEqual(proxy.record.eventPaths.count, 1u);
      XCPointerEventPath *path = proxy.record.eventPaths.firstObject;
      XCTAssertGreaterThan(path.eventStream.length, 0u);
    }
  }
}

- (void)testTouchStreamBoundariesAndFallback
{
  if (@available(iOS 17.0, *)) {
    // Fail the first dispatch on both paths so even the five-second
    // boundary can be checked without waiting or sending real touches.
    FBTouchStreamProxyDouble *proxy = [self stubTouchStreamProxy];
    proxy.failure = [NSError errorWithDomain:@"test" code:42 userInfo:nil];
    __block NSUInteger ordinary = 0;
    [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
                withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
      ordinary++;
      *outError = proxy.failure;
      return NO;
    }];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    void (^check)(NSUInteger, NSUInteger, NSUInteger, NSUInteger, BOOL) =
      ^(NSUInteger fingers, NSUInteger hold, NSUInteger gap, NSUInteger groups, BOOL firstUsesStream) {
      NSMutableArray *sources = [NSMutableArray array];
      NSDictionary *press = @{@"type": @"pause", @"duration": @(hold)};
      NSDictionary *wait = @{@"type": @"pause", @"duration": @(gap)};
      for (NSUInteger i = 0; i < fingers; i++) {
        NSArray *items = @[FBMove(10 + 30 * i, 20), down, press, up, wait, down, press, up];
        [sources addObject:FBTouchSequence(@(i).stringValue, items)];
      }
      NSError *error = nil;
      FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                        forApplication:(XCUIApplication *)self.application
                                                                          elementCache:nil error:&error];
      XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
      XCTAssertEqual([synth tapGroupCountForRecordAtIndex:0 usingStream:YES], groups);
      proxy.calls = ordinary = 0;
      XCTAssertFalse([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error]);
      XCTAssertEqualObjects(error, proxy.failure);
      XCTAssertEqual(proxy.calls, firstUsesStream ? 1u : 0u);
      XCTAssertEqual(ordinary, firstUsesStream ? 0u : 1u);
    };
    // Fingers, hold (ms), gap (ms), groups per record, Recap on first dispatch.
    check(1, 2000, 1000, 2, YES);
    check(1, 750, 0, 2, YES);
    check(1, 0, 0, 2, YES);
    check(2, 0, 0, 2, YES);
    check(3, 0, 0, 2, YES);
    check(5, 100, 500, 2, YES);
    check(6, 100, 500, 1, NO);
    check(1, 2001, 100, 1, YES);
    check(1, 5000, 100, 1, YES);
    check(1, 5001, 100, 1, NO);
    check(1, 750, 1001, 1, YES);
  }
}

- (void)testViewportValidationResolvesEachPointOncePerCommand
{
  Method method = class_getInstanceMethod(FBW3CPointCoordinate.class, @selector(screenPoint));
  IMP original = method_getImplementation(method);
  __block NSUInteger reads = 0;
  IMP replacement = imp_implementationWithBlock(^CGPoint(FBW3CPointCoordinate *coordinate) {
    reads++;
    return ((CGPoint (*)(id, SEL))original)(coordinate, @selector(screenPoint));
  });
  method_setImplementation(method, replacement);
  [self addTeardownBlock:^{
    method_setImplementation(method, original);
    imp_removeBlock(replacement);
  }];

  NSMutableArray *items = [NSMutableArray array];
  for (NSNumber *x in @[@10, @40, @10]) {
    [items addObjectsFromArray:@[
      @{@"type": @"pointerMove", @"origin": @"viewport", @"x": x, @"y": @20},
      @{@"type": @"pointerDown"}, @{@"type": @"pause", @"duration": @70}, @{@"type": @"pointerUp"},
      @{@"type": @"pause", @"duration": @55},
    ]];
  }
  for (NSUInteger run = 1; run <= 2; run++) {
    NSError *error = nil;
    XCSynthesizedEventRecord *record = [self synthesizeActions:@[FBTouchSequence(@"finger", items)] error:&error];
    XCTAssertEqual(record.eventPaths.count, 3u, @"%@", error);
    XCTAssertEqual(reads, 2 * run);
  }
}

- (void)testRepeatedHoldsUseOriginalOffsetsAcrossInnerTaps
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *idle = @{@"type": @"pause"};
  NSDictionary *move = @{@"type": @"pointerMove", @"x": @10, @"y": @20};
  NSDictionary *high = @{@"type": @"pointerMove", @"origin": @"viewport", @"x": @60, @"y": @20};
  for (NSNumber *gap in @[@50, @251]) {
    NSMutableArray *bass = [NSMutableArray array];
    NSMutableArray *melody = [NSMutableArray array];
    const NSUInteger repeats = 120;
    for (NSUInteger i = 0; i < repeats; i++) {
      [bass addObjectsFromArray:@[
        move, down, @{@"type": @"pause", @"duration": @300}, idle,
        @{@"type": @"pause", @"duration": @50}, idle, idle,
        @{@"type": @"pause", @"duration": @300}, up, @{@"type": @"pause", @"duration": gap},
      ]];
      [melody addObjectsFromArray:@[high, down, idle, up, idle, high, down, idle, up, idle]];
    }
    NSArray *actions = @[FBTouchSequence(@"bass", bass), FBTouchSequence(@"melody", melody)];
    NSError *error = nil;
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:actions
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:&error];
    XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
    FBPlanningStream *player = [FBPlanningStream new];
    [synth continuousRecordForPlayer:player];
    if (gap.integerValue > 250) {
      XCTAssertNil(player.steps);
      continue;
    }
    XCTAssertEqual(player.steps.count, 4 * repeats);
    if (player.steps.count != 4 * repeats) {
      return;
    }
    for (NSUInteger i = 0; i < repeats; i++) {
      XCTAssertEqual(player.steps[i * 4].points.count, 2u);
      XCTAssertEqual(player.steps[i * 4 + 1].points.count, 1u);
      XCTAssertEqual(player.steps[i * 4 + 2].points.count, 1u);
      XCTAssertEqual(player.steps[i * 4 + 3].points.count, 2u);
      for (NSUInteger j = 0; j < 4; j++) {
        FBTouchStep *step = player.steps[i * 4 + j];
        XCTAssertEqual(step.lift, j % 2 == 1);
        double offset = [@[@0, @300, @350, @650][j] doubleValue];
        XCTAssertEqualWithAccuracy(step.offset, (700 * i + offset) / 1000, 0.000001);
      }
    }
  }
}

- (void)testViewportBatchesShareOneClock
{
  for (NSNumber *gap in @[@0, @55, @250, @251]) {
    NSMutableArray *sources = [NSMutableArray array];
    for (NSUInteger finger = 0; finger < 3; finger++) {
      NSMutableArray *items = [NSMutableArray array];
      for (NSUInteger i = 0; i < 21; i++) {
        if (i > 0) {
          [items addObject:@{@"type": @"pause", @"duration": gap}];
        }
        [items addObjectsFromArray:@[
          @{@"type": @"pointerMove", @"x": @(10 + 30 * finger), @"y": @20},
          @{@"type": @"pointerDown"}, @{@"type": @"pause", @"duration": @70}, @{@"type": @"pointerUp"},
        ]];
      }
      [sources addObject:FBTouchSequence(@(finger).stringValue, items)];
    }
    NSError *error = nil;
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:&error];
    XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
    XCTAssertEqual([synth canJoinViewportBatches], gap.integerValue <= 250);
    if (gap.integerValue > 250) {
      continue;
    }
    FBPlanningStream *player = [FBPlanningStream new];
    [synth continuousRecordForPlayer:player];
    XCTAssertEqual([synth tapGroupCountForRecordAtIndex:0 usingStream:YES], 10u);
    XCTAssertEqual([synth tapGroupCountForRecordAtIndex:10 usingStream:YES], 10u);
    XCTAssertEqual([synth tapGroupCountForRecordAtIndex:20 usingStream:YES], 1u);
    XCTAssertEqual(player.steps.count, 42u);
    for (NSUInteger i = 0; i < player.steps.count; i++) {
      FBTouchStep *step = player.steps[i];
      BOOL lift = i % 2 == 1;
      double expectedMs = (i / 2) * (70 + gap.doubleValue) + (lift ? 70 : 0);
      XCTAssertEqual(step.lift, lift);
      XCTAssertEqual(step.offset, expectedMs / 1000.0);
      XCTAssertEqual(step.points.count, 3u);
    }
  }
}

- (void)testJoinedViewportStreamDoesNotRetryAfterDispatchFailure
{
  if (@available(iOS 17.0, *)) {
    FBTouchStreamProxyDouble *proxy = [self stubTouchStreamProxy];
    proxy.failure = [NSError errorWithDomain:@"test" code:42 userInfo:nil];
    [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
                withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
      XCTFail(@"A failed stream may have delivered touches already");
      return NO;
    }];
    NSMutableArray *items = [NSMutableArray array];
    for (NSUInteger i = 0; i < 11; i++) {
      [items addObjectsFromArray:@[
        @{@"type": @"pointerMove", @"origin": @"viewport", @"x": @10, @"y": @20},
        @{@"type": @"pointerDown"}, @{@"type": @"pause", @"duration": @70}, @{@"type": @"pointerUp"},
        @{@"type": @"pause", @"duration": @55},
      ]];
    }
    NSError *error = nil;
    NSArray *sources = @[FBTouchSequence(@"finger", items)];
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:&error];
    XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
    XCTAssertFalse([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error]);
    XCTAssertEqualObjects(error, proxy.failure);
    XCTAssertEqual(proxy.calls, 1u);
  }
}

- (void)testStaggeredStreamGapStartsAtTheLastLift
{
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *wait = @{@"type": @"pause", @"duration": @10};
  NSDictionary *zero = @{@"type": @"pause"};
  // Finger A lifts 10 ms before C. The 1 s limit applies from C's lift.
  for (NSNumber *gap in @[@1000, @1001]) {
    NSMutableArray *sources = [NSMutableArray array];
    NSArray *cycles = @[@[down, wait, wait, wait, up, zero],
                        @[wait, down, wait, up, wait, zero],
                        @[wait, wait, down, wait, wait, up]];
    for (NSUInteger i = 0; i < cycles.count; i++) {
      NSMutableArray *items = [NSMutableArray arrayWithObject:FBMove(10 + 30 * i, 20)];
      [items addObjectsFromArray:cycles[i]];
      [items addObject:@{@"type": @"pause", @"duration": gap}];
      [items addObjectsFromArray:cycles[i]];
      [sources addObject:FBTouchSequence(@(i).stringValue, items)];
    }
    NSError *error = nil;
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:&error];
    XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
    XCTAssertEqual([synth tapGroupCountForRecordAtIndex:0 usingStream:YES], gap.integerValue == 1000 ? 2u : 1u);
    XCTAssertEqual([synth tapGroupCountForRecordAtIndex:0 usingStream:NO], 1u);
  }
}

- (void)testStaggeredPressesUseAStreamForEitherLiftOrder
{
  if (@available(iOS 17.0, *)) {
    FBTouchStreamProxyDouble *proxy = [self stubTouchStreamProxy];
    __block NSUInteger ordinary = 0;
    [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
                withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
      ordinary++;
      return YES;
    }];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
    for (NSNumber *nested in @[@YES, @NO]) {
      NSMutableArray *sources = [NSMutableArray array];
      for (NSUInteger i = 0; i < 3; i++) {
        NSMutableArray *items = [NSMutableArray arrayWithObject:FBMove(10 + 30 * i, 20)];
        NSUInteger lift = nested.boolValue ? 5 - i : 3 + i;
        for (NSUInteger tick = 0; tick <= lift; tick++) {
          [items addObject:tick == i ? down : tick == lift ? up : wait];
        }
        [sources addObject:FBTouchSequence(@(i).stringValue, items)];
      }
      NSError *error = nil;
      FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                        forApplication:(XCUIApplication *)self.application
                                                                          elementCache:nil error:&error];
      XCSynthesizedEventRecord *record = [synth synthesizeWithError:&error];
      XCTAssertNotNil(record, @"%@", error);
      XCTAssertFalse(synth.hasRepeatedTaps);
      proxy.calls = ordinary = 0;
      // A failed indexed playback must never replay the ordinary paths.
      proxy.failure = nested.boolValue ? nil : [NSError errorWithDomain:@"test" code:42 userInfo:nil];
      XCTAssertEqual([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] dispatchTouchRecord:record error:&error], proxy.failure == nil);
      XCTAssertEqualObjects(error, proxy.failure);
      XCTAssertEqual(proxy.calls, 1u);
      XCTAssertEqual(ordinary, 0u);
      XCTAssertEqual(proxy.record.eventPaths.count, 1u);
      XCPointerEventPath *path = proxy.record.eventPaths.firstObject;
      XCTAssertGreaterThan(path.eventStream.length, 0u);
    }

    // A third finger joining after an indexed lift could take the
    // second finger's ID. Keep the entire group on ordinary paths.
    NSArray *interleaved = @[
      FBTouchSequence(@"a", @[FBMove(10, 20), down, wait, up]),
      FBTouchSequence(@"b", @[FBMove(40, 20), wait, down, wait, wait, up]),
      FBTouchSequence(@"c", @[FBMove(70, 20), wait, wait, wait, down, wait, up]),
    ];
    NSError *error = nil;
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:interleaved
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:&error];
    XCSynthesizedEventRecord *record = [synth synthesizeWithError:&error];
    XCTAssertEqual(record.eventPaths.count, 3u);
    XCTAssertFalse(synth.hasRepeatedTaps);
    proxy.calls = ordinary = 0;
    XCTAssertTrue([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] dispatchTouchRecord:record error:&error], @"%@", error);
    XCTAssertEqual(proxy.calls, 0u);
    XCTAssertEqual(ordinary, 1u);
  }
}

- (void)testCoincidentContactsDoNotDisableRecapForTheNextGroup
{
  if (@available(iOS 17.0, *)) {
    FBTouchStreamProxyDouble *proxy = [self stubTouchStreamProxy];
    __block NSUInteger ordinary = 0;
    [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
                withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
      ordinary++;
      XCTAssertEqual(record.eventPaths.count, 2u);
      return YES;
    }];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *gap = @{@"type": @"pause", @"duration": @1};
    NSArray *sources = @[
      FBTouchSequence(@"a", @[FBMove(10, 20), down, up, gap, FBMove(10, 20), down, up]),
      FBTouchSequence(@"b", @[FBMove(10, 20), down, up, gap, FBMove(40, 20), down, up]),
    ];
    NSError *error = nil;
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:&error];
    XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
    XCTAssertTrue([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error], @"%@", error);
    XCTAssertEqual(ordinary, 1u);
    XCTAssertEqual(proxy.calls, 1u);
  }
}

- (void)testFailedStreamCompositionAppliesRelativeMovesOnlyOnce
{
  if (@available(iOS 17.0, *)) {
    dlopen("/System/Library/PrivateFrameworks/Recap.framework/Recap", RTLD_LAZY);
    Class stream = NSClassFromString(@"RCPSyntheticEventStream");
    SEL factory = NSSelectorFromString(@"eventStreamWithEventActions:");
    XCTSkipUnless([stream respondsToSelector:factory], @"Requires Recap");
    __block NSUInteger attempts = 0;
    [self stubClassMethod:factory onClass:stream withBlock:^id(id cls, id actions) {
      attempts++;
      return nil;
    }];
    FBTouchStreamProxyDouble *proxy = [self stubTouchStreamProxy];
    NSMutableArray *positions = [NSMutableArray array];
    [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
                withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
      XCPointerEventPath *path = record.eventPaths.firstObject;
      XCPointerEvent *press = path.pointerEvents.firstObject;
      [positions addObject:@(press.coordinate.x)];
      return YES;
    }];
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *right = @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @5, @"y": @0};
    // A longer press commits the first position before we try the short pair.
    NSArray *items = @[FBMove(10, 20), down, @{@"type": @"pause", @"duration": @5001}, up,
                       right, down, up, @{@"type": @"pause", @"duration": @1}, right, down, up];
    NSError *error = nil;
    NSArray *sources = @[FBTouchSequence(@"tap", items)];
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:&error];
    XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
    XCTAssertTrue([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error], @"%@", error);
    // The short pair was tried once together, then once per group.
    XCTAssertEqual(attempts, 3u);
    XCTAssertEqual(proxy.calls, 0u);
    XCTAssertEqualObjects(positions, (@[@10, @15, @20]));
  }
}

- (void)testRepeatedCenterTapChecksTheNewFrameBeforeDispatch
{
  [self disableTouchStream];
  FBTapElementDouble *target = (FBTapElementDouble *)[FBTapElementDouble doubleWithType:XCUIElementTypeButton
                                                                                  frame:CGRectMake(20, 30, 40, 60)];
  NSDictionary *move = @{@"type": @"pointerMove", @"origin": target, @"x": @0, @"y": @0};
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *source = FBTouchSequence(@"tap", @[move, down, up, @{@"type": @"pause", @"duration": @1},
                                                    move, down, up, move, down, up]);
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[source]
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:&error];
  XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
  NSMutableArray *points = [NSMutableArray array];
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wakeOnCompletion, NSError **outError) {
    XCPointerEventPath *path = record.eventPaths.firstObject;
    XCPointerEvent *press = path.pointerEvents.firstObject;
    [points addObject:[NSValue valueWithCGPoint:press.coordinate]];
    target.stubFrame = points.count == 1 ? CGRectMake(80, 50, 60, 20) : CGRectZero;
    return YES;
  }];
  XCTAssertThrowsSpecificNamed([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] executeWithError:&error],
                               NSException, FBElementNotVisibleException);
  XCTAssertEqualObjects(points, (@[[NSValue valueWithCGPoint:CGPointMake(40, 60)],
                                  [NSValue valueWithCGPoint:CGPointMake(110, 60)]]));
  XCTAssertEqual(target.snapshots, 3u);
}

- (void)testLongTapSequencesUseBoundedRecords
{
  [self disableTouchStream];
  NSMutableArray *items = [NSMutableArray arrayWithObject:FBMove(10, 20)];
  for (NSUInteger i = 0; i < 21; i++) {
    [items addObjectsFromArray:@[@{@"type": @"pointerDown"}, @{@"type": @"pointerUp"}]];
  }
  NSError *error = nil;
  NSArray *sources = @[FBTouchSequence(@"tap", items)];
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:sources
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:&error];
  XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
  NSMutableArray *counts = [NSMutableArray array];
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wakeOnCompletion, NSError **outError) {
    XCTAssertTrue(wakeOnCompletion);
    [counts addObject:@(record.eventPaths.count)];
    return YES;
  }];
  XCTAssertTrue([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error], @"%@", error);
  XCTAssertEqualObjects(counts, (@[@10, @10, @1]));
}

- (void)testRemovedTapOriginStopsPlaybackWithStaleElement
{
  [self disableTouchStream];
  __block FBTapElementDouble *target;
  __block NSUInteger dispatched = 0;
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wakeOnCompletion, NSError **outError) {
    dispatched++;
    target.removed = YES;
    return YES;
  }];

  // Cover the center snapshot shortcut and the general offset lookup.
  for (NSNumber *x in @[@0, @5]) {
    target = (FBTapElementDouble *)[FBTapElementDouble doubleWithType:XCUIElementTypeButton
                                                               frame:CGRectMake(20, 30, 40, 60)];
    NSDictionary *move = @{@"type": @"pointerMove", @"origin": target, @"x": x, @"y": @0};
    NSDictionary *down = @{@"type": @"pointerDown"};
    NSDictionary *up = @{@"type": @"pointerUp"};
    NSDictionary *source = FBTouchSequence(@"tap", @[FBMove(10, 20), down, up, move, down, up]);
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[source]
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:nil];
    XCTAssertNotNil([synth synthesizeWithError:nil]);
    dispatched = 0;
    XCTAssertThrowsSpecificNamed([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:nil], NSException, FBStaleElementException);
    XCTAssertEqual(dispatched, 1u);
  }
}

- (void)testSlowDispatchDoesNotConsumeTheWaitBeforeAnElementTap
{
  [self disableTouchStream];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  FBTapElementDouble *target = (FBTapElementDouble *)[FBTapElementDouble doubleWithType:XCUIElementTypeButton
                                                                                  frame:CGRectMake(20, 30, 40, 60)];
  NSDictionary *move = @{@"type": @"pointerMove", @"origin": target, @"x": @0, @"y": @0};
  NSDictionary *source = FBTouchSequence(@"tap", @[FBMove(10, 20), down, up, @{@"type": @"pause", @"duration": @40},
                                                    move, down, up]);
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[source]
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:nil];
  FBTapClockExecutor *executor = [[FBTapClockExecutor alloc] initWithSynthesizer:synth];
  __block NSUInteger dispatched = 0;
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wakeOnCompletion, NSError **outError) {
    if (++dispatched == 1) {
      executor.now += 0.060;
      return YES;
    }
    return NO;
  }];
  XCTAssertFalse([executor executeWithError:nil]);
  XCTAssertEqual(dispatched, 2u);
  XCTAssertEqualWithAccuracy(executor.now, 0.060 + 0.040, 0.000001);
}

- (void)testTrailingPauseRunsOnceAndOnlyAfterSuccessfulPlayback
{
  [self disableTouchStream];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *wait = @{@"type": @"pause", @"duration": @100};
  NSDictionary *single = FBTouchSequence(@"tap", @[FBMove(10, 20), down, up, wait]);
  // A held second contact keeps these taps in separate records.
  NSDictionary *twice = FBTouchSequence(@"tap", @[FBMove(10, 20), down, up, down, wait, up, wait]);
  NSDictionary *idle = FBTouchSequence(@"idle", @[wait]);
  __block BOOL success = YES;
  __block NSUInteger dispatches = 0;
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wakeOnCompletion, NSError **outError) {
    dispatches++;
    return success;
  }];
  void (^check)(NSDictionary *, NSUInteger) = ^(NSDictionary *source, NSUInteger expectedDispatches) {
    FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[source]
                                                                      forApplication:(XCUIApplication *)self.application
                                                                        elementCache:nil error:nil];
    FBTapClockExecutor *executor = [[FBTapClockExecutor alloc] initWithSynthesizer:synth];
    dispatches = 0;
    XCTAssertEqual([executor executeWithError:nil], success);
    XCTAssertEqual(dispatches, expectedDispatches);
    XCTAssertEqualWithAccuracy(executor.now, success ? 0.100 : 0, 0.000001);
  };
  check(idle, 0);
  check(single, 1);
  check(twice, 2);
  success = NO;
  check(single, 1);
  check(twice, 1);
}

- (void)testRepeatedTapsStopOnFirstDispatchFailure
{
  [self disableTouchStream];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  // Force separate records on the ordinary path.
  NSDictionary *hold = @{@"type": @"pause", @"duration": @2001};
  NSDictionary *source = FBTouchSequence(@"tap", @[FBMove(10, 20), down, up, down, hold, up, down, up]);
  NSError *error = nil;
  FBW3CActionsSynthesizer *synth = [[FBW3CActionsSynthesizer alloc] initWithActions:@[source]
                                                                    forApplication:(XCUIApplication *)self.application
                                                                      elementCache:nil error:&error];
  XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
  XCTAssertTrue(synth.hasRepeatedTaps);
  __block NSUInteger dispatched = 0;
  NSError *failure = [NSError errorWithDomain:@"test" code:1 userInfo:nil];
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:) onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id cls, XCSynthesizedEventRecord *record, BOOL wakeOnCompletion, NSError **outError) {
    XCTAssertTrue(wakeOnCompletion);
    XCTAssertEqual(record.eventPaths.count, 1u);
    if (++dispatched == 2) {
      *outError = failure;
      return NO;
    }
    return YES;
  }];
  XCTAssertFalse([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error]);
  XCTAssertEqualObjects(error, failure);
  XCTAssertEqual(dispatched, 2u);
}

- (void)testFirstMoveStartsTheTouchWithoutARegularPointerDown
{
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *slowMove = @{@"type": @"pointerMove", @"x": @200, @"y": @300, @"duration": @300};

  [self verifySequences:@[FBTouchSequence(@"finger1", @[FBMove(100, 200), @{@"type": @"pause", @"duration": @80}, up])]
      synthesizeTouches:@[@[@[@100, @200, @0], @[@100, @200, @80]]]];
  [self verifySequences:@[FBTouchSequence(@"finger1", @[FBMove(100, 200), slowMove, up])]
      synthesizeTouches:@[@[@[@100, @200, @0], @[@200, @300, @300], @[@200, @300, @300]]]];
  [self verifySequences:@[FBTouchSequence(@"finger1", @[FBMove(100, 200), @{@"type": @"pointerDown", @"pressure": @1}, up])]
      synthesizeTouches:@[@[@[@100, @200, @0], @[@100, @200, @0]]]];
  [self verifySequences:@[FBTouchSequence(@"finger1", @[FBMove(100, 200), @{@"type": @"pause", @"duration": @0},
                                                        @{@"type": @"pointerDown", @"pressure": @1}, up])]
      synthesizeTouches:@[@[@[@100, @200, @0], @[@100, @200, @0]]]];
  [self verifySequences:@[FBTouchSequence(@"finger1", @[FBMove(100, 200), up, @{@"type": @"pointerDown"}, up])]
      synthesizeTouches:@[
    @[@[@100, @200, @0], @[@100, @200, @0]],
    @[@[@100, @200, @0], @[@100, @200, @0]],
  ]];
}

- (void)testZeroPressureIsARegularPointerDown
{
  NSDictionary *down = @{@"type": @"pointerDown", @"pressure": @0};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *pause = @{@"type": @"pause", @"duration": @500};

  [self verifySequences:@[FBTouchSequence(@"finger1", @[FBMove(100, 200), pause, down, up])]
      synthesizeTouches:@[@[@[@100, @200, @500], @[@100, @200, @500]]]];
  [self verifySequences:@[FBTouchSequence(@"finger1", @[FBMove(100, 200), down, up, down, up])]
      synthesizeTouches:@[
    @[@[@100, @200, @0], @[@100, @200, @0]],
    @[@[@100, @200, @0], @[@100, @200, @0]],
  ]];
}

- (void)testNullPressureIsARegularPointerDown
{
  NSArray *actions = @[FBMove(100, 200), @{@"type": @"pointerDown", @"pressure": NSNull.null}, @{@"type": @"pointerUp"}];

  [self verifySequences:@[FBTouchSequence(@"finger1", actions)]
      synthesizeTouches:@[@[@[@100, @200, @0], @[@100, @200, @0]]]];
}

- (void)testZeroPressureEndsAForcePressInTheSameTouch
{
  [self stubClassMethod:@selector(sharedDevice) onClass:XCUIDevice.class withBlock:^id(id cls) {
    return [[FBInputDeviceDouble alloc] init];
  }];
  NSArray *actions = @[
    FBMove(100, 200),
    @{@"type": @"pointerDown"},
    @{@"type": @"pointerDown", @"pressure": @1},
    @{@"type": @"pointerDown", @"pressure": @0},
    @{@"type": @"pointerUp"},
  ];

  [self verifySequences:@[FBTouchSequence(@"finger1", actions)]
      synthesizeTouches:@[@[@[@100, @200, @0], @[@100, @200, @0], @[@100, @200, @0], @[@100, @200, @0]]]];
}

- (void)testMixedOriginsRejectAnElementOnAnotherDisplay
{
  [self stubClassMethod:@selector(hasMultipleScreensWithError:)
                onClass:FBScreen.class
              withBlock:^NSNumber *(id receiver, NSError **error) { return @YES; }];
  FBW3CElementDouble *canvas = [FBW3CElementDouble doubleWithType:XCUIElementTypeOther
                                                            frame:CGRectMake(50, 100, 300, 300)];
  FBW3CScreenDouble *otherScreen = [FBW3CScreenDouble new];
  otherScreen.displayID = XCUIScreen.mainScreen.displayID + 1;
  canvas.stubScreen = otherScreen;
  NSDictionary<NSString *, id> *canvasMove = @{@"type": @"pointerMove", @"origin": canvas, @"x": @0, @"y": @0, @"duration": @0};
  NSError *error = nil;
  XCTAssertNil([self synthesizeActions:@[FBTouchSequence(@"finger", @[
    canvasMove,
    FBMove(100, 100),
    @{@"type": @"pointerMove", @"origin": @"pointer", @"x": @10, @"y": @10, @"duration": @0},
  ])] error:&error]);
  XCTAssertNotNil(error);
  XCTAssertTrue([error.localizedDescription containsString:@"element origin is not on the selected display"]);

  // The same element on the selected display resolves
  canvas.stubScreen = nil;
  error = nil;
  XCTAssertNotNil([self synthesizeActions:@[FBTouchSequence(@"finger", @[canvasMove])] error:&error], @"%@", error);
}

@end

#endif
