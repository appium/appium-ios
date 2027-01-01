/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import "FBIntegrationTestCase.h"
#import "FBFindElementCommands.h"
#import "FBElementCache.h"
#import "FBElementCommands.h"
#import "FBExceptions.h"
#import "FBResponsePayload.h"
#import "FBRouteRequest-Private.h"
#import "FBSession.h"
#import "RouteResponse.h"
#import "FBTestMacros.h"
#import "FBXCodeCompatibility.h"
#import "XCUIElement+FBAccessibility.h"
#import "XCUIElement+FBCustomActions.h"
#import "XCUIElement+FBIsVisible.h"
#import "XCUIElement+FBWebDriverAttributes.h"

@interface FBElementCommands (FBAttributeTesting)
+ (id<FBResponsePayload>)handleGetAttributes:(FBRouteRequest *)request;
+ (id<FBResponsePayload>)handleGetMultipleElementAttributes:(FBRouteRequest *)request;
@end

@interface FBElementAttributeTests : FBIntegrationTestCase
@end

@implementation FBElementAttributeTests

- (void)setUp
{
  [super setUp];
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    [self launchApplication];
    [self goToAttributesPage];
  });
}

- (void)testBatchAttributes
{
  FBSession *session = [FBSession initWithApplication:nil];
  @try {
    XCUIElement *button = self.testedApplication.buttons[@"Button"];
    NSString *uid = [session.elementCache storeElement:button];
    NSArray *attributes = @[@"name", @"wdName", @"name", @"rect", @"nativeAccessibilityElement",
                            @"enabled", @"accessibilityContainer", @"placeholderValue", @"hittable", @"value"];
    FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"/wda/element/id/attributes"]
                                                       parameters:@{@"uuid": uid}
                                                        arguments:@{@"attributes": attributes}];
    request.session = session;
    RouteResponse *response = [RouteResponse new];
    [[FBElementCommands handleGetAttributes:request] dispatchWithResponse:response];
    NSDictionary *json = [NSJSONSerialization JSONObjectWithData:response.responseData options:0 error:nil];
    NSDictionary *values = json[@"value"];
    XCTAssertEqual(values.count, [NSSet setWithArray:attributes].count);
    for (NSString *name in attributes) {
      XCTAssertEqualObjects(values[name], [button fb_valueForWDAttributeName:name] ?: NSNull.null, @"%@", name);
    }
  } @finally {
    [session kill];
  }
}

- (void)testBatchValidatesAllNamesBeforeResolvingElement
{
  for (id invalid in @[@[], @"name", @[@"rect", @42], @[@"name", @"unknown"], @[@""]]) {
    FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"/wda/element/id/attributes"]
                                                       parameters:@{@"uuid": @"id"}
                                                        arguments:@{@"attributes": invalid}];
    RouteResponse *response = [RouteResponse new];
    [[FBElementCommands handleGetAttributes:request] dispatchWithResponse:response];
    NSDictionary *json = [NSJSONSerialization JSONObjectWithData:response.responseData options:0 error:nil];
    XCTAssertEqualObjects(json[@"value"][@"error"], @"invalid argument");
  }
}

- (NSDictionary *)readAttributesForElements:(id)items session:(FBSession *)session
{
  FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"/wda/elements/attributes"]
                                                     parameters:@{}
                                                      arguments:@{@"elements": items}];
  request.session = session;
  RouteResponse *response = [RouteResponse new];
  [[FBElementCommands handleGetMultipleElementAttributes:request] dispatchWithResponse:response];
  NSDictionary *json = [NSJSONSerialization JSONObjectWithData:response.responseData options:0 error:nil];
  return json[@"value"];
}

- (void)testMultipleElementAttributes
{
  FBSession *session = [FBSession initWithApplication:nil];
  @try {
    XCUIElement *button = self.testedApplication.buttons[@"Button"];
    XCUIElement *toggle = self.testedApplication.switches.allElementsBoundByAccessibilityElement.firstObject;
    NSString *first = [session.elementCache storeElement:button];
    NSString *second = [session.elementCache storeElement:toggle];
    NSDictionary *item = @{@"id": first, @"attributes": @[@"rect"]};
    NSArray *items = @[item, @{@"id": second, @"attributes": @[@"name", @"wdRect", @"nativeAccessibilityElement"]}];
    NSDictionary *values = [self readAttributesForElements:items session:session];
    XCTAssertEqual(values.count, 2u);
    XCTAssertEqualObjects(values[first], (@{@"rect": button.wdRect}));
    XCTAssertEqualObjects(values[second], (@{@"name": NSNull.null, @"wdRect": toggle.wdRect,
                                             @"nativeAccessibilityElement": @(toggle.isWDNativeAccessibilityElement)}));
    NSArray *stale = @[item, @{@"id": @"missing", @"attributes": @[@"name"]}];
    XCTAssertThrowsSpecificNamed([self readAttributesForElements:stale session:session], NSException, FBStaleElementException);
  } @finally {
    [session kill];
  }
}

- (void)testMultipleElementAttributesValidatesBeforeLookup
{
  NSDictionary *item = @{@"id": @"missing", @"attributes": @[@"rect"]};
  for (id invalid in @[@[], NSNull.null, @"bad", @[item, item], @[item, NSNull.null],
                       @[@{@"id": @1}], @[@{@"id": @" ", @"attributes": @[@"name"]}],
                       @[item, @{@"id": @"second", @"attributes": @[@"unknown"]}]]) {
    NSDictionary *value = [self readAttributesForElements:invalid session:nil];
    XCTAssertEqualObjects(value[@"error"], @"invalid argument");
  }
}

- (void)testBatchFallsBackForBoundElementWithoutIdentifier
{
  XCUIElement *element = self.testedApplication.switches.allElementsBoundByAccessibilityElement.firstObject;
  XCTAssertNotNil(element);
  NSArray *names = @[@"rect", @"name", @"nativeAccessibilityElement"];
  NSDictionary *values = [element fb_valuesForWDAttributeNames:names];
  XCTAssertEqualObjects(values[@"rect"], element.wdRect);
  XCTAssertEqualObjects(values[@"name"], NSNull.null);
  XCTAssertEqualObjects(values[@"nativeAccessibilityElement"], @(element.isWDNativeAccessibilityElement));
  NSDictionary *mixed = [element fb_valuesForWDAttributeNames:[names arrayByAddingObject:@"value"]];
  XCTAssertEqualObjects(mixed[@"rect"], values[@"rect"]);
  XCTAssertEqualObjects(mixed[@"value"], element.wdValue);
}

- (void)testElementAccessibilityAttributes
{
  // "Button" is accessibility element, and therefore isn't accessibility container
  XCUIElement *buttonElement = self.testedApplication.buttons[@"Button"];
  XCTAssertTrue(buttonElement.exists);
  XCTAssertTrue(buttonElement.fb_isAccessibilityElement);
  XCTAssertFalse(buttonElement.isWDAccessibilityContainer);
}

- (void)testButtonAttributes
{
  XCUIElement *element = self.testedApplication.buttons[@"Button"];
  XCTAssertTrue(element.exists);
  XCTAssertEqualObjects(element.wdType, @"XCUIElementTypeButton");
  XCTAssertEqualObjects(element.wdName, @"Button");
  XCTAssertEqualObjects(element.wdLabel, @"Button");
  XCTAssertNil(element.wdValue);
  XCTAssertFalse(element.wdSelected);
  XCTAssertTrue(element.fb_isVisible);
  [element tap];
  XCTAssertTrue(element.wdValue.boolValue);
  XCTAssertTrue(element.wdSelected);
}

- (void)testSliderAttributes
{
  XCUIElement *element = self.testedApplication.sliders.element;
  XCTAssertTrue(element.exists);
  XCTAssertEqualObjects(element.wdType, @"XCUIElementTypeSlider");
  XCTAssertNil(element.wdName);
  XCTAssertNil(element.wdLabel);
  XCTAssertTrue([element.wdValue containsString:@"50"]);

  NSNumber *minValue = element.wdMinValue;
  NSNumber *maxValue = element.wdMaxValue;

  XCTAssertNotNil(minValue, @"Slider minValue should not be nil");
  XCTAssertNotNil(maxValue, @"Slider maxValue should not be nil");

  XCTAssertEqualObjects(minValue, @0);
  XCTAssertEqualObjects(maxValue, @1);
}


- (void)testSwitchAttributes
{
  XCUIElement *element = self.testedApplication.switches.element;
  XCTAssertTrue(element.exists);
  XCTAssertEqualObjects(element.wdType, @"XCUIElementTypeSwitch");
  XCTAssertNil(element.wdName);
  XCTAssertNil(element.wdLabel);
  XCTAssertNil(element.wdPlaceholderValue);
  XCTAssertEqualObjects(element.wdValue, @"1");
  XCTAssertFalse(element.wdSelected);
  XCTAssertEqual(element.wdHittable, element.hittable);
  [element tap];
  XCTAssertEqualObjects(element.wdValue, @"0");
  XCTAssertFalse(element.wdSelected);
}

- (void)testCustomActionsAttributes
{
  XCUIElement *buttonElement = self.testedApplication.buttons[@"Button"];
  XCTAssertTrue(buttonElement.exists);
  NSString *customActions = buttonElement.wdCustomActions;
  XCTAssertNotNil(customActions, @"Button should have custom actions");
  XCTAssertEqualObjects(customActions, @"Custom Action 1,Custom Action 2");
}

@end
