/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import "FBConfiguration.h"
#import "FBElementCache.h"
#import "FBExceptions.h"
#import "FBFindElementCommands.h"
#import "FBIntegrationTestCase.h"
#import "FBResponsePayload.h"
#import "FBRouteRequest-Private.h"
#import "FBSession.h"
#import "RouteResponse.h"
#import "FBTestMacros.h"

#import "FBMacros.h"
#import "XCUIElement+FBIsVisible.h"
#import "XCUIElement+FBScrolling.h"
#import "XCUIElement+FBClassChain.h"
#import "FBXCodeCompatibility.h"

@interface FBFindElementCommands (FBModalCellTesting)
+ (id<FBResponsePayload>)handleFindVisibleCells:(FBRouteRequest *)request;
+ (id<FBResponsePayload>)handleFindSubElements:(FBRouteRequest *)request;
@end

@interface FBScrollingTests : FBIntegrationTestCase
@property (nonatomic, strong) XCUIElement *scrollView;
@end

@implementation FBScrollingTests

+ (BOOL)shouldShowCells
{
  return YES;
}

- (void)setUp
{
  [super setUp];
  [self launchApplication];
  [self goToScrollPageWithCells:YES];
  self.scrollView = [[self.testedApplication.query descendantsMatchingType:XCUIElementTypeAny] matchingIdentifier:@"scrollView"].element;
}

- (void)testCellVisibility
{
  FBAssertVisibleCell(@"0");
  FBAssertVisibleCell(@"10");
  XCUIElement *cell10 = FBCellElementWithLabel(@"10");
  XCTAssertEqual([cell10 isWDHittable], [cell10 isHittable]);
  FBAssertInvisibleCell(@"30");
  FBAssertInvisibleCell(@"50");
  XCUIElement *cell50 = FBCellElementWithLabel(@"50");
  XCTAssertEqual([cell50 isWDHittable], [cell50 isHittable]);
}

- (void)testVisibleCellsOnCoveredTable
{
  FBSession *session = [FBSession initWithApplication:nil];
  FBConfiguration *config = FBConfiguration.sharedInstance;
  @try {
    NSString *uid = [session.elementCache storeElement:self.scrollView];
    NSDictionary *parameters = @{@"uuid": uid};
    FBRouteRequest *visible = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:[NSString stringWithFormat:@"/wda/element/%@/getVisibleCells", uid]]
                                                       parameters:parameters arguments:@{}];
    visible.session = session;
    RouteResponse *response = [RouteResponse new];
    [[FBFindElementCommands handleFindVisibleCells:visible] dispatchWithResponse:response];
    NSDictionary *json = [NSJSONSerialization JSONObjectWithData:response.responseData options:0 error:nil];
    XCTAssertGreaterThan([json[@"value"] count], 0u);

    [self.testedApplication.buttons[@"Show Alert"] tap];
    XCTAssertTrue([self.testedApplication.alerts.firstMatch waitForExistenceWithTimeout:5]);
    config.excludeNonModalElements = YES;
    XCTAssertThrowsSpecificNamed([FBFindElementCommands handleFindVisibleCells:visible], NSException, FBStaleElementException);

    // Restore the original reference so both routes start from the same cached table.
    config.excludeNonModalElements = NO;
    XCTAssertEqualObjects([session.elementCache storeElement:self.scrollView], uid);
    config.excludeNonModalElements = YES;
    FBRouteRequest *find = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:[NSString stringWithFormat:@"/element/%@/elements", uid]]
                                                    parameters:parameters
                                                     arguments:@{@"using": @"class name", @"value": @"XCUIElementTypeCell"}];
    find.session = session;
    XCTAssertThrowsSpecificNamed([FBFindElementCommands handleFindSubElements:find], NSException, FBStaleElementException);
  } @finally {
    config.excludeNonModalElements = NO;
    [session kill];
  }
}

- (void)testSimpleScroll
{
  if (SYSTEM_VERSION_LESS_THAN(@"16.0")) {
    XCTSkip(@"Requires iOS 16.0+");
  }

  FBAssertVisibleCell(@"0");
  FBAssertVisibleCell(@"10");
  [self.scrollView fb_scrollDownByNormalizedDistance:1.0];
  FBAssertInvisibleCell(@"0");
  FBAssertInvisibleCell(@"10");
  XCTAssertTrue(self.testedApplication.staticTexts.count > 0);
  [self.scrollView fb_scrollUpByNormalizedDistance:1.0];
  FBAssertVisibleCell(@"0");
  FBAssertVisibleCell(@"10");
}

- (void)testScrollToVisible
{
  NSString *cellName = @"30";
  FBAssertInvisibleCell(cellName);
  NSError *error;
  XCTAssertTrue([FBCellElementWithLabel(cellName) fb_scrollToVisibleWithError:&error]);
  XCTAssertNil(error);
  FBAssertVisibleCell(cellName);
}

// The far (multi-swipe) variant is covered by testAttributeWithNullScrollToVisible
- (void)testNativeFarScrollToVisible
{
  if (SYSTEM_VERSION_LESS_THAN(@"16.0")) {
    XCTSkip(@"Requires iOS 16.0+");
  }

  NSString *cellName = @"80";
  NSError *error;
  FBAssertInvisibleCell(cellName);
  XCTAssertTrue([FBCellElementWithLabel(cellName) fb_nativeScrollToVisibleWithError:&error]);
  XCTAssertNil(error);
  FBAssertVisibleCell(cellName);
}

- (void)testAttributeWithNullScrollToVisible
{
  NSError *error;
  NSArray<XCUIElement *> *queryMatches = [self.testedApplication fb_descendantsMatchingClassChain:@"**/XCUIElementTypeTable/XCUIElementTypeCell[60]" shouldReturnAfterFirstMatch:NO];
  XCTAssertEqual(queryMatches.count, 1);
  XCUIElement *element = queryMatches.firstObject;
  XCTAssertFalse(element.fb_isVisible);
  [element fb_scrollToVisibleWithError:&error];
  XCTAssertNil(error);
  XCTAssertTrue(element.fb_isVisible);
  
  if (SYSTEM_VERSION_LESS_THAN(@"16.0")) {
    XCTSkip(@"Requires iOS 16.0+");
  }

  [element tap];
  XCTAssertTrue(element.wdSelected);
}

@end

