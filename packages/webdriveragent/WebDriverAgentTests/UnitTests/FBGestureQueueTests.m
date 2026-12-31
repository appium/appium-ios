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
#import "FBGestureQueue.h"
#import "FBRouteRequest-Private.h"
#import "FBXCTestDaemonsProxy.h"
#import "RouteResponse.h"
#import "XCUIApplication+FBTouchAction.h"
#import "XCUIElementDouble.h"
#import "XCSynthesizedEventRecord.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

@interface FBElementCommands (FastTapTestable)
+ (BOOL)getGestureIdByRequest:(FBRouteRequest *)request
                     gestureId:(NSString **)gestureId
                         error:(NSError **)error;
+ (id<FBResponsePayload>)tapElement:(XCUIElement *)element
                            offset:(nullable NSValue *)offset
                           request:(nullable FBRouteRequest *)request;
+ (id<FBResponsePayload>)handleDrag:(FBRouteRequest *)request;
@end

@interface FBGestureQueue (FastTapTestable)
+ (void)setMaxSynthesisAgeForTesting:(NSTimeInterval)age;
+ (void)setResultLifetimeForTesting:(NSTimeInterval)lifetime;
@end

@interface FBGestureQueueTests : XCTestCase
@property (nonatomic) dispatch_semaphore_t synthesisGate;
@property (nonatomic) IMP originalSynthesis;
@property (nonatomic) IMP replacementSynthesis;
@end

@implementation FBGestureQueueTests

- (void)setUp
{
  [super setUp];
  [FBGestureQueue resetSessionState];
  [FBGestureQueue setMaxSynthesisAgeForTesting:30.0];
  [FBGestureQueue setResultLifetimeForTesting:60.0];
  self.synthesisGate = dispatch_semaphore_create(0);
  [self stubSynthesis];
}

- (void)tearDown
{
  for (NSInteger i = 0; i < 32; i++) {
    dispatch_semaphore_signal(self.synthesisGate);
  }
  [FBGestureQueue waitUntilIdleWithTimeout:2.0];
  [FBGestureQueue resetSessionState];
  [self restoreSynthesis];
  [super tearDown];
}

- (void)stubSynthesis
{
  Method method = class_getClassMethod(FBXCTestDaemonsProxy.class,
                                       @selector(synthesizeEventWithRecord:error:));
  self.originalSynthesis = method_getImplementation(method);
  dispatch_semaphore_t gate = self.synthesisGate;
  self.replacementSynthesis = imp_implementationWithBlock(^BOOL(id target, XCSynthesizedEventRecord *record, NSError **error) {
    dispatch_semaphore_wait(gate, DISPATCH_TIME_FOREVER);
    return YES;
  });
  method_setImplementation(method, self.replacementSynthesis);
}

- (void)restoreSynthesis
{
  Method method = class_getClassMethod(FBXCTestDaemonsProxy.class,
                                       @selector(synthesizeEventWithRecord:error:));
  method_setImplementation(method, self.originalSynthesis);
  if (nil != self.replacementSynthesis) {
    imp_removeBlock(self.replacementSynthesis);
    self.replacementSynthesis = nil;
  }
}

- (XCSynthesizedEventRecord *)tapEvent
{
  return [XCUIApplication fb_tapEventFromPoint:CGPointMake(100, 100)
                                     displayID:0
                          interfaceOrientation:UIInterfaceOrientationPortrait];
}

- (void)waitForInFlightSynthesis
{
  for (NSInteger i = 0; i < 40; i++) {
    if ([[FBGestureQueue stats][@"inFlightSeconds"] doubleValue] > 0) {
      return;
    }
    [NSThread sleepForTimeInterval:0.05];
  }
  XCTFail(@"The synthesis did not start");
}

- (void)releaseSynthesisGate:(NSInteger)count
{
  for (NSInteger i = 0; i < count; i++) {
    dispatch_semaphore_signal(self.synthesisGate);
  }
}

- (void)testRejectsTheSeventeenthPendingGesture
{
  for (NSInteger i = 0; i < 16; i++) {
    FBGestureEnqueueResult result = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                           name:@"tap"
                                                      gestureId:[NSString stringWithFormat:@"cap-%ld", (long)i]];
    XCTAssertEqual(result, FBGestureEnqueueResultQueued);
  }
  FBGestureEnqueueResult overflow = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                           name:@"tap"
                                                      gestureId:@"cap-overflow"];
  XCTAssertEqual(overflow, FBGestureEnqueueResultQueueFull);
  [self releaseSynthesisGate:16];
  XCTAssertTrue([FBGestureQueue waitUntilIdleWithTimeout:2.0]);
}

- (void)testRejectsANonStringGestureId
{
  FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"http://localhost:8100/wda/tap"]
                                                       parameters:@{}
                                                        arguments:@{@"gestureId": @123}];
  NSString *gestureId = nil;
  NSError *error = nil;
  XCTAssertFalse([FBElementCommands getGestureIdByRequest:request gestureId:&gestureId error:&error]);
  XCTAssertEqualObjects(error.localizedDescription, @"gestureId must be a string");
}

- (void)testExpiresACompletedGestureIdAfterTheResultLifetime
{
  FBGestureEnqueueResult first = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                        name:@"tap"
                                                   gestureId:@"expire"];
  XCTAssertEqual(first, FBGestureEnqueueResultQueued);
  [self releaseSynthesisGate:1];
  XCTAssertTrue([FBGestureQueue waitUntilIdleWithTimeout:2.0]);
  [FBGestureQueue setResultLifetimeForTesting:0.1];
  [NSThread sleepForTimeInterval:0.2];
  FBGestureEnqueueResult second = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                         name:@"tap"
                                                    gestureId:@"expire"];
  XCTAssertEqual(second, FBGestureEnqueueResultQueued);
  [self releaseSynthesisGate:1];
  XCTAssertTrue([FBGestureQueue waitUntilIdleWithTimeout:2.0]);
}

- (void)testRecoversAStuckGesture
{
  [FBGestureQueue setMaxSynthesisAgeForTesting:0.1];
  FBGestureEnqueueResult first = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                        name:@"drag"
                                                   gestureId:@"stuck"];
  XCTAssertEqual(first, FBGestureEnqueueResultQueued);
  [self waitForInFlightSynthesis];
  [NSThread sleepForTimeInterval:0.2];
  FBGestureEnqueueResult second = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                         name:@"drag"
                                                    gestureId:@"after-stuck"];
  XCTAssertEqual(second, FBGestureEnqueueResultUnavailable);
  XCTAssertGreaterThanOrEqual([[FBGestureQueue stats][@"failed"] integerValue], 1);
  XCTAssertTrue([[FBGestureQueue stats][@"stranded"] boolValue]);
  [self releaseSynthesisGate:1];
  [NSThread sleepForTimeInterval:0.2];
  XCTAssertFalse([[FBGestureQueue stats][@"stranded"] boolValue]);
  FBGestureEnqueueResult after = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                         name:@"drag"
                                                    gestureId:@"after-stuck"];
  XCTAssertEqual(after, FBGestureEnqueueResultQueued);
  [self releaseSynthesisGate:1];
  XCTAssertTrue([FBGestureQueue waitUntilIdleWithTimeout:2.0]);
}

- (void)testRejectsNullFastFlag
{
  XCUIElementDouble *element = [XCUIElementDouble new];
  element.elementType = XCUIElementTypeButton;
  FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"http://localhost:8100/wda/tap"]
                                                       parameters:@{}
                                                        arguments:@{@"fast": [NSNull null]}];
  id<FBResponsePayload> payload = [FBElementCommands tapElement:(XCUIElement *)element
                                                         offset:nil
                                                        request:request];
  RouteResponse *response = [RouteResponse new];
  [payload dispatchWithResponse:response];
  XCTAssertEqual(response.statusCode, 400);
}

- (void)testRejectsAnOverlongGestureId
{
  FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"http://localhost:8100/wda/tap"]
                                                       parameters:@{}
                                                        arguments:@{@"gestureId": [@"" stringByPaddingToLength:129 withString:@"x" startingAtIndex:0]}];
  NSString *gestureId = nil;
  NSError *error = nil;
  XCTAssertFalse([FBElementCommands getGestureIdByRequest:request gestureId:&gestureId error:&error]);
  XCTAssertEqualObjects(error.localizedDescription, @"gestureId must be at most 128 characters");
}

- (void)testRejectsFastDragDurationAboveTheCap
{
  FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"http://localhost:8100/wda/dragfromtoforduration"]
                                                       parameters:@{}
                                                        arguments:@{@"fast": @YES, @"duration": @11}];
  id<FBResponsePayload> payload = [FBElementCommands handleDrag:request];
  RouteResponse *response = [RouteResponse new];
  [payload dispatchWithResponse:response];
  XCTAssertEqual(response.statusCode, 400);
}

- (void)testRejectsFastTapWhenADisplayIsSelected
{
  FBConfiguration.sharedInstance.currentDisplayId = @2;
  @try {
    XCUIElementDouble *element = [XCUIElementDouble new];
    element.elementType = XCUIElementTypeButton;
    FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"http://localhost:8100/wda/tap"]
                                                         parameters:@{}
                                                          arguments:@{@"fast": @YES}];
    id<FBResponsePayload> payload = [FBElementCommands tapElement:(XCUIElement *)element
                                                           offset:nil
                                                          request:request];
    RouteResponse *response = [RouteResponse new];
    [payload dispatchWithResponse:response];
    XCTAssertEqual(response.statusCode, 500);
  } @finally {
    FBConfiguration.sharedInstance.currentDisplayId = nil;
  }
}

- (void)testRejectsFastElementTaps
{
  XCUIElementDouble *element = [XCUIElementDouble new];
  element.elementType = XCUIElementTypeButton;
  FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"http://localhost:8100/wda/element/1/tap"]
                                                       parameters:@{@"uuid": @"1"}
                                                        arguments:@{@"fast": @YES}];
  id<FBResponsePayload> payload = [FBElementCommands tapElement:(XCUIElement *)element
                                                         offset:nil
                                                        request:request];
  RouteResponse *response = [RouteResponse new];
  [payload dispatchWithResponse:response];
  XCTAssertEqual(response.statusCode, 500);
}

- (void)testRejectsADuplicateLiveGestureId
{
  FBGestureEnqueueResult first = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                        name:@"tap"
                                                   gestureId:@"dup"];
  XCTAssertEqual(first, FBGestureEnqueueResultQueued);
  FBGestureEnqueueResult duplicate = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                            name:@"tap"
                                                       gestureId:@"dup"];
  XCTAssertEqual(duplicate, FBGestureEnqueueResultDuplicateGestureId);
  [self releaseSynthesisGate:1];
  XCTAssertTrue([FBGestureQueue waitUntilIdleWithTimeout:2.0]);
}

- (void)testResetAllowsTheSameGestureIdInTheNextSession
{
  FBGestureEnqueueResult first = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                        name:@"tap"
                                                   gestureId:@"stale"];
  XCTAssertEqual(first, FBGestureEnqueueResultQueued);
  [FBGestureQueue resetSessionState];
  XCTAssertEqual(0, [[FBGestureQueue stats][@"pending"] integerValue]);
  [self releaseSynthesisGate:1];
  [NSThread sleepForTimeInterval:0.2];
  XCTAssertFalse([[FBGestureQueue stats][@"stranded"] boolValue]);
  FBGestureEnqueueResult retry = [FBGestureQueue enqueueEvent:[self tapEvent]
                                                        name:@"tap"
                                                   gestureId:@"stale"];
  XCTAssertEqual(retry, FBGestureEnqueueResultQueued);
  [self releaseSynthesisGate:1];
  XCTAssertTrue([FBGestureQueue waitUntilIdleWithTimeout:2.0]);
}

@end

#endif
