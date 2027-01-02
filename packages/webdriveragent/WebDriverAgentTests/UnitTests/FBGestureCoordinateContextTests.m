/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>
#import <objc/runtime.h>

#import "FBConfiguration.h"
#import "FBElementCommands.h"
#import "FBGestureCoordinateContext.h"
#import "FBW3CActionDoubles.h"
#import "FBScreen.h"
#import "FBW3CActionsSynthesizer.h"
#import "FBW3CActionsExecutor.h"
#import "FBXCTestDaemonsProxy.h"
#import "XCPointerEvent.h"
#import "XCPointerEventPath.h"
#import "XCSynthesizedEventRecord.h"
#import "XCUIElement.h"
#import "XCUIScreen.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

@interface FBElementCommands (GestureContextTestable)
+ (nullable NSArray<XCUICoordinate *> *)gestureCoordinatesWithOffsets:(NSArray<NSValue *> *)offsets
                                                              element:(XCUIElement *)element
                                                                error:(NSError **)error;
@end

@interface FBGestureCoordinateContext (GestureContextTestable)
+ (nullable id)windowAnchorWithApplication:(XCUIElement *)application screen:(XCUIScreen *)screen error:(NSError **)error;
@end

/** Stands in for the private window anchor: resolves offsets straight to screen points. */
@interface FBGestureContextAnchorDouble : NSObject
@property (nonatomic) CGRect frame;
@property (nonatomic, copy, nullable) void (^onResolve)(void);
- (XCUICoordinate *)coordinateWithOffset:(CGVector)offset;
@end

@implementation FBGestureContextAnchorDouble

- (XCUICoordinate *)coordinateWithOffset:(CGVector)offset
{
  if (self.onResolve) {
    self.onResolve();
  }
  // Like XCTest on iPad, report screen points in portrait axes.
  if (self.frame.size.width > self.frame.size.height) {
    return [FBW3CPointCoordinate coordinateWithPoint:CGPointMake(self.frame.size.height - offset.dy, offset.dx)];
  }
  return [FBW3CPointCoordinate coordinateWithPoint:CGPointMake(offset.dx, offset.dy)];
}

@end

@interface FBRotatingApplicationDouble : FBW3CElementDouble
@property (nonatomic) BOOL landscapeOnce;
@end

@implementation FBRotatingApplicationDouble
- (UIInterfaceOrientation)interfaceOrientation
{
  if (self.landscapeOnce) {
    self.landscapeOnce = NO;
    return UIInterfaceOrientationLandscapeRight;
  }
  return self.frame.size.width > self.frame.size.height
    ? UIInterfaceOrientationLandscapeRight : UIInterfaceOrientationPortrait;
}
@end

@interface FBGestureCoordinateContextTests : XCTestCase
@property (nonatomic, nullable) NSNumber *previousDisplayId;
@property (nonatomic) FBW3CElementDouble *application;
@end

@implementation FBGestureCoordinateContextTests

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

- (NSDictionary<NSString *, id> *)moveFrom:(id)origin x:(NSInteger)x y:(NSInteger)y duration:(NSUInteger)duration
{
  return @{@"type": @"pointerMove", @"origin": origin, @"x": @(x), @"y": @(y), @"duration": @(duration)};
}

- (FBW3CActionsSynthesizer *)synthesizerWithSequences:(NSArray<NSArray<NSDictionary<NSString *, id> *> *> *)moveSequences
{
  NSMutableArray<NSDictionary<NSString *, id> *> *actions = [NSMutableArray array];
  for (NSUInteger index = 0; index < moveSequences.count; index++) {
    [actions addObject:@{
      @"type": @"pointer", @"id": [NSString stringWithFormat:@"finger%lu", (unsigned long)index],
      @"parameters": @{@"pointerType": @"touch"}, @"actions": moveSequences[index],
    }];
  }
  NSError *error = nil;
  FBW3CActionsSynthesizer *synthesizer = [[FBW3CActionsSynthesizer alloc] initWithActions:actions
                                                                           forApplication:(XCUIApplication *)self.application
                                                                             elementCache:nil
                                                                                    error:&error];
  XCTAssertNotNil(synthesizer, @"%@", error);
  return synthesizer;
}

- (void)verifyResolutionCountsWithMultipleDisplays:(BOOL)multipleDisplays
{
  __block NSUInteger enumerations = 0;
  __block NSUInteger anchors = 0;
  [self stubClassMethod:@selector(hasMultipleScreensWithError:)
                onClass:FBScreen.class
              withBlock:^NSNumber *(id receiver, NSError **error) {
    enumerations++;
    return @(multipleDisplays);
  }];
  [self stubClassMethod:@selector(windowAnchorWithApplication:screen:error:)
                onClass:FBGestureCoordinateContext.class
              withBlock:^id(id receiver, XCUIElement *application, XCUIScreen *screen, NSError **error) {
    anchors++;
    return [FBGestureContextAnchorDouble new];
  }];
  FBW3CElementDouble *canvas = [FBW3CElementDouble doubleWithType:XCUIElementTypeOther
                                                            frame:CGRectMake(50, 100, 300, 300)];

  // Exercise the sharing between independent pointer sources
  NSArray<NSDictionary<NSString *, id> *> *finger = @[
    [self moveFrom:@"viewport" x:100 y:100 duration:0],
    [self moveFrom:self.application x:0 y:0 duration:100],
    [self moveFrom:canvas x:0 y:0 duration:100],
    [self moveFrom:@"pointer" x:10 y:10 duration:100],
    [self moveFrom:@"viewport" x:120 y:120 duration:100],
  ];
  FBW3CActionsSynthesizer *synthesizer = [self synthesizerWithSequences:@[finger, finger]];
  // Even the same synthesizer must resolve a fresh anchor for each command
  for (NSUInteger invocation = 1; invocation <= 2; invocation++) {
    NSError *error = nil;
    XCTAssertNotNil([synthesizer synthesizeWithError:&error], @"%@", error);
    XCTAssertNil(error);
    XCTAssertEqual(enumerations, invocation);
    XCTAssertEqual(anchors, multipleDisplays ? invocation : 0);
  }

  NSArray<NSValue *> *offsets = @[
    [NSValue valueWithCGVector:CGVectorMake(100, 100)],
    [NSValue valueWithCGVector:CGVectorMake(120, 120)],
  ];
  // A native drag shares one resolution between its endpoints
  for (NSUInteger invocation = 3; invocation <= 4; invocation++) {
    NSError *error = nil;
    NSArray<XCUICoordinate *> *coordinates = [FBElementCommands gestureCoordinatesWithOffsets:offsets
                                                                                      element:self.application
                                                                                        error:&error];
    XCTAssertEqual(coordinates.count, (NSUInteger)2);
    XCTAssertNil(error);
    XCTAssertEqual(enumerations, invocation);
    XCTAssertEqual(anchors, multipleDisplays ? invocation : 0);
  }
  NSError *error = nil;
  XCTAssertEqual([FBElementCommands gestureCoordinatesWithOffsets:offsets element:canvas error:&error].count, (NSUInteger)2);
  XCTAssertNil(error);
  // Ordinary element gestures do not enumerate displays
  XCTAssertEqual(enumerations, (NSUInteger)4);
  XCTAssertEqual(anchors, multipleDisplays ? 4 : 0);
}

- (void)testDisplayAndWindowResolutionRunsOncePerCommandOnMultipleDisplays
{
  [self verifyResolutionCountsWithMultipleDisplays:YES];
}

- (void)testDisplayResolutionRunsOncePerCommandOnSingleDisplay
{
  [self verifyResolutionCountsWithMultipleDisplays:NO];
}

- (void)setUpRotatingDisplay
{
  // Exercise separate records on runtimes without stream playback.
  [self stubClassMethod:@selector(testRunnerProxy) onClass:FBXCTestDaemonsProxy.class
              withBlock:^id(id cls) { return nil; }];
  CGRect portrait = CGRectMake(0, 0, 400, 800);
  FBW3CElementDouble *app = [FBRotatingApplicationDouble doubleWithType:XCUIElementTypeApplication frame:portrait];
  self.application = app;
  [self stubClassMethod:@selector(hasMultipleScreensWithError:) onClass:FBScreen.class
              withBlock:^NSNumber *(id receiver, NSError **error) { return @YES; }];
}

- (NSArray *)playTaps:(FBW3CActionsSynthesizer *)synth afterTap:(void (^)(NSUInteger count))onTap
{
  NSError *error = nil;
  XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
  NSMutableArray *points = [NSMutableArray array];
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:)
                onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id receiver, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
    XCPointerEventPath *path = record.eventPaths.firstObject;
    XCPointerEvent *press = path.pointerEvents.firstObject;
    CGPoint point = press.coordinate;
    [points addObject:@[@(point.x), @(point.y)]];
    onTap(points.count);
    return YES;
  }];
  XCTAssertTrue([[[FBTapClockExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error], @"%@", error);
  return points;
}

- (void)verifyTapPositionsFromElement:(BOOL)fromElement
{
  [self setUpRotatingDisplay];
  FBW3CElementDouble *app = self.application;
  CGRect portrait = app.frame;
  __block NSUInteger anchors = 0;
  __block NSUInteger lookups = 0;
  [self stubClassMethod:@selector(windowAnchorWithApplication:screen:error:)
                onClass:FBGestureCoordinateContext.class
              withBlock:^id(id receiver, XCUIElement *application, XCUIScreen *screen, NSError **error) {
    anchors++;
    FBGestureContextAnchorDouble *anchor = [FBGestureContextAnchorDouble new];
    anchor.frame = app.frame;
    anchor.onResolve = ^{ lookups++; };
    return anchor;
  }];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  NSDictionary *pause = @{@"type": @"pause", @"duration": @1};
  // A button's center plus (10, 10) starts at (100, 150) in portrait.
  FBW3CElementDouble *button = [FBW3CElementDouble doubleWithType:XCUIElementTypeButton
                                                            frame:CGRectMake(70, 120, 40, 40)];
  NSDictionary *move = fromElement ? [self moveFrom:button x:10 y:10 duration:0]
                                   : [self moveFrom:@"viewport" x:100 y:150 duration:0];
  FBW3CActionsSynthesizer *synth = [self synthesizerWithSequences:@[@[
    move, down, up, pause,
    down, up, pause,
    [self moveFrom:@"pointer" x:20 y:30 duration:0], down, up, pause,
    [self moveFrom:@"pointer" x:0 y:0 duration:0], down, up, pause,
    down, up, pause,
    [self moveFrom:@"viewport" x:140 y:180 duration:0], down, up,
  ]]];
  NSArray *points = [self playTaps:synth afterTap:^(NSUInteger count) {
    if (count == 1 || count == 5) {
      app.stubFrame = CGRectMake(0, 0, 800, 400);
      button.stubFrame = CGRectMake(300, 100, 40, 40);
    } else if (count == 2) {
      lookups = 0;
    } else if (count == 4) {
      XCTAssertEqual(lookups, 0u);
      app.stubFrame = portrait;
    }
  }];
  XCTAssertEqualObjects(points, (@[@[@100, @150], @[@250, @100], @[@220, @120],
                                  @[@220, @120], @[@120, @180], @[@220, @140]]));
  XCTAssertEqual(anchors, 4u);
}

- (void)testRepeatedTapsKeepViewportPositionsAcrossRotation
{
  [self verifyTapPositionsFromElement:NO];
}

- (void)testRepeatedTapsKeepElementPositionsAcrossRotation
{
  [self verifyTapPositionsFromElement:YES];
}

- (void)testElementPositionSurvivesLandscapeToPortraitBeforeARelativeMove
{
  [self setUpRotatingDisplay];
  FBW3CElementDouble *app = self.application;
  app.stubFrame = CGRectMake(0, 0, 800, 400);
  [self stubClassMethod:@selector(windowAnchorWithApplication:screen:error:)
                onClass:FBGestureCoordinateContext.class
              withBlock:^id(id receiver, XCUIElement *application, XCUIScreen *screen, NSError **error) {
    FBGestureContextAnchorDouble *anchor = [FBGestureContextAnchorDouble new];
    anchor.frame = app.frame;
    return anchor;
  }];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  // The app center plus (-300, -50) is (100, 150) in the landscape viewport.
  FBW3CActionsSynthesizer *synth = [self synthesizerWithSequences:@[@[
    [self moveFrom:app x:-300 y:-50 duration:0], down, up, @{@"type": @"pause", @"duration": @1},
    [self moveFrom:@"pointer" x:20 y:30 duration:0], down, up,
  ]]];
  NSArray *points = [self playTaps:synth afterTap:^(NSUInteger count) {
    app.stubFrame = CGRectMake(0, 0, 400, 800);
  }];
  XCTAssertEqualObjects(points, (@[@[@250, @100], @[@120, @180]]));
}

- (void)verifyLookupRotatingBackWithPause:(NSUInteger)pause
{
  [self setUpRotatingDisplay];
  FBRotatingApplicationDouble *app = (FBRotatingApplicationDouble *)self.application;
  __block NSUInteger anchors = 0;
  __block BOOL interruptLookup = NO;
  [self stubClassMethod:@selector(windowAnchorWithApplication:screen:error:)
                onClass:FBGestureCoordinateContext.class
              withBlock:^id(id receiver, XCUIElement *application, XCUIScreen *screen, NSError **error) {
    anchors++;
    FBGestureContextAnchorDouble *anchor = [FBGestureContextAnchorDouble new];
    anchor.frame = app.frame;
    __weak FBGestureContextAnchorDouble *weakAnchor = anchor;
    anchor.onResolve = ^{
      if (interruptLookup) {
        interruptLookup = NO;
        // The UI is back in portrait by the next record. The interrupted
        // lookup returned landscape geometry and poisoned the old anchor.
        app.landscapeOnce = YES;
        weakAnchor.frame = CGRectMake(0, 0, 800, 400);
      }
    };
    return anchor;
  }];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  FBW3CActionsSynthesizer *synth = [self synthesizerWithSequences:@[@[
    [self moveFrom:@"viewport" x:100 y:150 duration:0], down, @{@"type": @"pause", @"duration": @1}, up,
    @{@"type": @"pause", @"duration": @(pause)},
    [self moveFrom:@"viewport" x:120 y:180 duration:0], down, up,
  ]]];
  NSArray *points = [self playTaps:synth afterTap:^(NSUInteger count) { interruptLookup = count == 1; }];
  XCTAssertEqualObjects(points, (@[@[@100, @150], @[@120, @180]]));
  XCTAssertEqual(anchors, 2u);
}

- (void)testRotationBackBeforeRecordRetryDropsTheInterruptedLookup
{
  [self verifyLookupRotatingBackWithPause:0];
}

- (void)testRotationBackAfterEarlyLookupDropsTheInterruptedLookup
{
  [self verifyLookupRotatingBackWithPause:100];
}

- (void)verifyRotationDuringLookupWithChanges:(NSUInteger)changes
{
  // Inspect the ordinary path coordinates after the orientation retry.
  [self stubClassMethod:@selector(testRunnerProxy) onClass:FBXCTestDaemonsProxy.class
              withBlock:^id(id cls) { return nil; }];
  CGRect portrait = CGRectMake(0, 0, 400, 800);
  CGRect landscape = CGRectMake(0, 0, 800, 400);
  FBW3CElementDouble *app = [FBRotatingApplicationDouble doubleWithType:XCUIElementTypeApplication frame:portrait];
  self.application = app;
  [self stubClassMethod:@selector(hasMultipleScreensWithError:) onClass:FBScreen.class
              withBlock:^NSNumber *(id receiver, NSError **error) { return @YES; }];
  __block NSUInteger remaining = 0;
  [self stubClassMethod:@selector(windowAnchorWithApplication:screen:error:)
                onClass:FBGestureCoordinateContext.class
              withBlock:^id(id receiver, XCUIElement *application, XCUIScreen *screen, NSError **error) {
    FBGestureContextAnchorDouble *anchor = [FBGestureContextAnchorDouble new];
    anchor.frame = app.frame;
    anchor.onResolve = ^{
      if (remaining > 0) {
        remaining--;
        app.stubFrame = CGRectEqualToRect(app.frame, portrait) ? landscape : portrait;
      }
    };
    return anchor;
  }];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  FBW3CActionsSynthesizer *synth = [self synthesizerWithSequences:@[@[
    [self moveFrom:@"viewport" x:100 y:150 duration:0], down, up,
    [self moveFrom:@"pointer" x:20 y:30 duration:0], down, up,
  ]]];
  NSError *error = nil;
  XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
  remaining = changes;
  NSMutableArray *points = [NSMutableArray array];
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:)
                onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id receiver, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
    for (XCPointerEventPath *path in record.eventPaths) {
      XCPointerEvent *press = path.pointerEvents.firstObject;
      [points addObject:@[@(press.coordinate.x), @(press.coordinate.y)]];
    }
    return YES;
  }];
  if (changes == 1) {
    XCTAssertTrue([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error], @"%@", error);
    XCTAssertEqualObjects(points, (@[@[@250, @100], @[@220, @120]]));
  } else {
    XCTAssertFalse([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error]);
    XCTAssertNotNil(error);
    XCTAssertEqual(points.count, 0u);
  }
}

- (void)testRotationDuringLookupRebuildsOnlyTheUnsentRecord
{
  [self verifyRotationDuringLookupWithChanges:1];
}

- (void)testRepeatedRotationDuringLookupDoesNotSendAnUnstableRecord
{
  [self verifyRotationDuringLookupWithChanges:NSUIntegerMax];
}

- (void)testRotationStopsRepeatedTapsIfTheWindowIsGone
{
  // Exercise separate records on runtimes without stream playback.
  [self stubClassMethod:@selector(testRunnerProxy) onClass:FBXCTestDaemonsProxy.class
              withBlock:^id(id cls) { return nil; }];
  FBW3CElementDouble *app = [FBRotatingApplicationDouble doubleWithType:XCUIElementTypeApplication
                                                                  frame:CGRectMake(0, 0, 400, 800)];
  self.application = app;
  NSError *expected = [NSError errorWithDomain:@"WindowAnchorLookup" code:1 userInfo:nil];
  [self stubClassMethod:@selector(hasMultipleScreensWithError:) onClass:FBScreen.class
              withBlock:^NSNumber *(id receiver, NSError **error) { return @YES; }];
  [self stubClassMethod:@selector(windowAnchorWithApplication:screen:error:)
                onClass:FBGestureCoordinateContext.class
              withBlock:^id(id receiver, XCUIElement *application, XCUIScreen *screen, NSError **error) {
    if (UIInterfaceOrientationIsLandscape([(FBRotatingApplicationDouble *)app interfaceOrientation])) {
      if (NULL != error) {
        *error = expected;
      }
      return nil;
    }
    return [FBGestureContextAnchorDouble new];
  }];
  NSDictionary *down = @{@"type": @"pointerDown"};
  NSDictionary *up = @{@"type": @"pointerUp"};
  FBW3CActionsSynthesizer *synth = [self synthesizerWithSequences:@[@[
    [self moveFrom:@"viewport" x:100 y:150 duration:0], down, up, @{@"type": @"pause", @"duration": @1}, down, up,
  ]]];
  NSError *error = nil;
  XCTAssertNotNil([synth synthesizeWithError:&error], @"%@", error);
  __block NSUInteger dispatches = 0;
  [self stubClassMethod:@selector(synthesizeEventWithRecord:wakeOnCompletion:error:)
                onClass:FBXCTestDaemonsProxy.class
              withBlock:^BOOL(id receiver, XCSynthesizedEventRecord *record, BOOL wake, NSError **outError) {
    dispatches++;
    app.stubFrame = CGRectMake(0, 0, 800, 400);
    return YES;
  }];
  XCTAssertFalse([[[FBW3CActionsExecutor alloc] initWithSynthesizer:synth] performRepeatedTapsWithError:&error]);
  XCTAssertEqualObjects(error, expected);
  XCTAssertEqual(dispatches, 1u);
}

- (void)testWindowAnchorCacheDoesNotHideAnotherApplicationsFailure
{
  FBW3CElementDouble *otherApplication = [FBW3CElementDouble doubleWithType:XCUIElementTypeApplication
                                                                      frame:CGRectMake(0, 0, 300, 600)];
  NSError *expectedError = [NSError errorWithDomain:@"WindowAnchorLookup" code:1 userInfo:nil];
  __block NSUInteger sessionAppCalls = 0;
  __block NSUInteger otherAppCalls = 0;
  [self stubClassMethod:@selector(hasMultipleScreensWithError:)
                onClass:FBScreen.class
              withBlock:^NSNumber *(id receiver, NSError **error) { return @YES; }];
  [self stubClassMethod:@selector(windowAnchorWithApplication:screen:error:)
                onClass:FBGestureCoordinateContext.class
              withBlock:^id(id receiver, XCUIElement *application, XCUIScreen *screen, NSError **error) {
    if (application == (XCUIElement *)otherApplication) {
      otherAppCalls++;
      if (NULL != error) {
        *error = expectedError;
      }
      return nil;
    }
    sessionAppCalls++;
    return [FBGestureContextAnchorDouble new];
  }];
  FBW3CActionsSynthesizer *synthesizer = [self synthesizerWithSequences:@[@[
    [self moveFrom:@"viewport" x:100 y:100 duration:0],
    [self moveFrom:self.application x:0 y:0 duration:100],
    [self moveFrom:otherApplication x:0 y:0 duration:100],
  ]]];
  NSError *error = nil;
  XCTAssertNil([synthesizer synthesizeWithError:&error]);
  XCTAssertEqualObjects(error, expectedError);
  XCTAssertEqual(sessionAppCalls, (NSUInteger)1);
  XCTAssertEqual(otherAppCalls, (NSUInteger)1);
}

- (void)testDisplayEnumerationFailureStopsGestureResolution
{
  NSError *expectedError = [NSError errorWithDomain:@"DisplayEnumeration" code:1 userInfo:nil];
  [self stubClassMethod:@selector(hasMultipleScreensWithError:)
                onClass:FBScreen.class
              withBlock:^NSNumber *(id receiver, NSError **error) {
    if (NULL != error) {
      *error = expectedError;
    }
    return nil;
  }];
  NSError *error = nil;
  NSArray<NSValue *> *offsets = @[[NSValue valueWithCGVector:CGVectorMake(100, 100)],
                                  [NSValue valueWithCGVector:CGVectorMake(120, 120)]];
  XCTAssertNil([FBElementCommands gestureCoordinatesWithOffsets:offsets element:self.application error:&error]);
  XCTAssertEqualObjects(error, expectedError);

  error = nil;
  FBW3CActionsSynthesizer *synthesizer = [self synthesizerWithSequences:@[@[[self moveFrom:@"viewport" x:100 y:100 duration:0]]]];
  XCTAssertNil([synthesizer synthesizeWithError:&error]);
  XCTAssertEqualObjects(error, expectedError);
}

@end

#endif
