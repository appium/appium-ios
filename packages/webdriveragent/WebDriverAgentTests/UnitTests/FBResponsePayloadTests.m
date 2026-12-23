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
#import "FBResponsePayload.h"
#import "FBResponseJSONPayload.h"
#import "FBSettings.h"
#import "FBSnapshotTreeDouble.h"
#import "RouteResponse.h"
#import "XCTestPrivateSymbols.h"
#import "XCUIElement+FBCaching.h"
#import "XCUIElement+FBUID.h"
#import "XCUIElement+FBUtilities.h"

static NSString *const W3C_KEY = @"element-6066-11e4-a52e-4f735466cecf";
static NSString *const JSONWP_KEY = @"ELEMENT";
static NSString *const ELEMENT_UID = @"test-uid";

// Minimal stand-in for the XCUIElement members read by FBDictionaryResponseWithElement
@interface FBResponseElementDouble : NSObject
@property (nonatomic, strong, nullable) id fb_boundAccessibilityElement;
@property (nonatomic, copy, nullable) NSString *fb_cacheId;
@property (nonatomic, strong, nullable) id lastSnapshot;
@property (nonatomic, strong, nullable) id fb_cachedSnapshot;
@property (nonatomic, strong, nullable) id customSnapshot;
@property (nonatomic, assign) BOOL failsOnSnapshot;
@end

@implementation FBResponseElementDouble
- (id)fb_customSnapshot
{
  if (self.failsOnSnapshot) {
    @throw [NSException exceptionWithName:@"FBTestException" reason:@"snapshot failure" userInfo:nil];
  }
  return self.customSnapshot;
}
@end

@interface FBResponsePayloadTests : XCTestCase
@property (nonatomic, copy) NSString *originalResponseAttributes;
@property (nonatomic, strong) FBSnapshotTreeDouble *snapshot;
@property (nonatomic, strong) FBResponseElementDouble *element;
@end

@implementation FBResponsePayloadTests

- (void)setUp
{
  [super setUp];
  self.originalResponseAttributes = FBConfiguration.sharedInstance.elementResponseAttributes;
  FBConfiguration.sharedInstance.elementResponseAttributes = @"type,label";

  FBSnapshotTreeDouble *snapshot = [FBSnapshotTreeDouble type:XCUIElementTypeButton label:@"Alerts" children:nil];
  snapshot.identifier = @"Alerts";
  snapshot.value = nil;
  snapshot.enabled = YES;
  snapshot.selected = NO;
  snapshot.frame = CGRectMake(10, 20, 100, 50);
  snapshot.additionalAttributes[FB_XCAXAIsVisibleAttribute] = @YES;
  self.snapshot = snapshot;

  FBResponseElementDouble *element = [FBResponseElementDouble new];
  element.fb_boundAccessibilityElement = [NSObject new];
  element.fb_cacheId = ELEMENT_UID;
  element.lastSnapshot = snapshot;
  self.element = element;
}

- (void)tearDown
{
  FBConfiguration.sharedInstance.elementResponseAttributes = self.originalResponseAttributes;
  FBConfiguration.sharedInstance.elementsCacheOverflowPolicy = FBElementsCacheOverflowPolicyTruncate;
  [super tearDown];
}

- (NSDictionary *)responseWithCompact:(BOOL)compact
{
  return FBDictionaryResponseWithElement((XCUIElement *)self.element, compact);
}

- (void)assertElementKeysIn:(NSDictionary *)fields
{
  XCTAssertEqualObjects(fields[JSONWP_KEY], ELEMENT_UID);
  XCTAssertEqualObjects(fields[W3C_KEY], ELEMENT_UID);
}

- (void)testCompactResponseYes
{
  NSDictionary *fields = [self responseWithCompact:YES];
  [self assertElementKeysIn:fields];
  XCTAssertEqual(fields.count, 2);
}

- (void)testCompactResponseNo
{
  NSDictionary *fields = [self responseWithCompact:NO];
  [self assertElementKeysIn:fields];
  XCTAssertEqualObjects(fields[@"type"], @"XCUIElementTypeButton");
  XCTAssertEqualObjects(fields[@"label"], @"Alerts");
  XCTAssertEqual(fields.count, 4);
}

- (void)testCompactResponseYesWithResponseAttributesSet
{
  FBConfiguration.sharedInstance.elementResponseAttributes = @"name,text,enabled";
  NSDictionary *fields = [self responseWithCompact:YES];
  [self assertElementKeysIn:fields];
  XCTAssertEqual(fields.count, 2);
}

- (void)testCompactResponseNoWithResponseAttributesSet
{
  FBConfiguration.sharedInstance.elementResponseAttributes = @"name,text,enabled";
  NSDictionary *fields = [self responseWithCompact:NO];
  [self assertElementKeysIn:fields];
  XCTAssertEqualObjects(fields[@"name"], @"XCUIElementTypeButton");
  XCTAssertEqualObjects(fields[@"text"], @"Alerts");
  XCTAssertEqualObjects(fields[@"enabled"], @(YES));
  XCTAssertEqual(fields.count, 5);
}

- (void)testInvalidAttribute
{
  FBConfiguration.sharedInstance.elementResponseAttributes = @"invalid_field,name";
  NSDictionary *fields = [self responseWithCompact:NO];
  [self assertElementKeysIn:fields];
  XCTAssertEqualObjects(fields[@"name"], @"XCUIElementTypeButton");
  XCTAssertEqual(fields.count, 3);
}

- (void)testKnownAttributes
{
  FBConfiguration.sharedInstance.elementResponseAttributes = @"name,type,label,text,rect,enabled,displayed,selected";
  NSDictionary *fields = [self responseWithCompact:NO];
  [self assertElementKeysIn:fields];
  XCTAssertEqualObjects(fields[@"name"], @"XCUIElementTypeButton");
  XCTAssertEqualObjects(fields[@"type"], @"XCUIElementTypeButton");
  XCTAssertEqualObjects(fields[@"label"], @"Alerts");
  XCTAssertEqualObjects(fields[@"text"], @"Alerts");
  NSDictionary *expectedRect = @{@"x": @10, @"y": @20, @"width": @100, @"height": @50};
  XCTAssertEqualObjects(fields[@"rect"], expectedRect);
  XCTAssertEqualObjects(fields[@"enabled"], @(YES));
  XCTAssertEqualObjects(fields[@"displayed"], @(YES));
  XCTAssertEqualObjects(fields[@"selected"], @(NO));
  XCTAssertEqual(fields.count, 10);
}

- (void)testArbitraryAttributes
{
  FBConfiguration.sharedInstance.elementResponseAttributes = @"attribute/name,attribute/value";
  NSDictionary *fields = [self responseWithCompact:NO];
  [self assertElementKeysIn:fields];
  XCTAssertEqualObjects(fields[@"attribute/name"], @"Alerts");
  XCTAssertEqualObjects(fields[@"attribute/value"], [NSNull null]);
  XCTAssertEqual(fields.count, 4);
}

- (void)testSnapshotSourcePrecedence
{
  FBSnapshotTreeDouble *cached = [FBSnapshotTreeDouble type:XCUIElementTypeSwitch label:@"cached" children:nil];
  FBSnapshotTreeDouble *custom = [FBSnapshotTreeDouble type:XCUIElementTypeLink label:@"custom" children:nil];
  self.element.fb_cachedSnapshot = cached;
  self.element.customSnapshot = custom;
  XCTAssertEqualObjects([self responseWithCompact:NO][@"label"], @"Alerts", @"lastSnapshot wins");

  self.element.lastSnapshot = nil;
  XCTAssertEqualObjects([self responseWithCompact:NO][@"label"], @"cached", @"cached snapshot is next");

  self.element.fb_cachedSnapshot = nil;
  XCTAssertEqualObjects([self responseWithCompact:NO][@"label"], @"custom", @"custom snapshot is the last resort");
}

- (NSArray<FBResponseElementDouble *> *)boundElementsWithCount:(NSUInteger)count
{
  NSMutableArray *elements = [NSMutableArray arrayWithCapacity:count];
  for (NSUInteger i = 0; i < count; i++) {
    FBResponseElementDouble *element = [FBResponseElementDouble new];
    element.fb_boundAccessibilityElement = [NSObject new];
    element.fb_cacheId = [NSString stringWithFormat:@"uid-%lu", (unsigned long)i];
    [elements addObject:element];
  }
  return elements;
}

- (NSArray<NSString *> *)returnedIdsOf:(id<FBResponsePayload>)payload
{
  RouteResponse *response = [RouteResponse new];
  [payload dispatchWithResponse:response];
  NSDictionary *parsed = [NSJSONSerialization JSONObjectWithData:response.responseData options:0 error:nil];
  NSMutableArray *ids = [NSMutableArray array];
  for (NSDictionary *item in parsed[@"value"]) {
    [ids addObject:item[W3C_KEY]];
  }
  return ids;
}

- (void)testCachedElementsWithinCacheSizeAreAllReturned
{
  FBElementCache *cache = [FBElementCache new];
  NSArray *elements = [self boundElementsWithCount:ELEMENT_CACHE_SIZE];
  NSArray<NSString *> *ids = [self returnedIdsOf:FBResponseWithCachedElements(elements, cache, YES)];
  XCTAssertEqual(ids.count, (NSUInteger)ELEMENT_CACHE_SIZE);
  for (NSString *uid in ids) {
    XCTAssertTrue([cache hasElementWithUUID:uid]);
  }
}

- (void)testCachedElementsBeyondCacheSizeAreTruncatedToTheFirstOnes
{
  FBElementCache *cache = [FBElementCache new];
  NSArray *elements = [self boundElementsWithCount:ELEMENT_CACHE_SIZE + 50];
  NSArray<NSString *> *ids = [self returnedIdsOf:FBResponseWithCachedElements(elements, cache, YES)];
  XCTAssertEqual(ids.count, (NSUInteger)ELEMENT_CACHE_SIZE);
  for (NSUInteger i = 0; i < ids.count; i++) {
    NSString *uid = ids[i];
    XCTAssertEqualObjects(uid, ([NSString stringWithFormat:@"uid-%lu", (unsigned long)i]));
    XCTAssertTrue([cache hasElementWithUUID:uid]);
  }
  NSString *firstDropped = [NSString stringWithFormat:@"uid-%d", ELEMENT_CACHE_SIZE];
  XCTAssertFalse([cache hasElementWithUUID:firstDropped]);
}

- (void)testCachedElementsBeyondCacheSizeFailIfConfiguredToThrow
{
  FBConfiguration.sharedInstance.elementsCacheOverflowPolicy = FBElementsCacheOverflowPolicyThrow;
  FBElementCache *cache = [FBElementCache new];
  NSArray *elements = [self boundElementsWithCount:ELEMENT_CACHE_SIZE + 1];
  RouteResponse *response = [RouteResponse new];
  [FBResponseWithCachedElements(elements, cache, YES) dispatchWithResponse:response];
  XCTAssertEqual(response.statusCode, 400);
  NSDictionary *parsed = [NSJSONSerialization JSONObjectWithData:response.responseData options:0 error:nil];
  XCTAssertEqualObjects(parsed[@"value"][@"error"], @"invalid argument");
  NSString *message = parsed[@"value"][@"message"];
  NSString *found = [NSString stringWithFormat:@"Found %d elements", ELEMENT_CACHE_SIZE + 1];
  XCTAssertTrue([message containsString:found]);
  XCTAssertTrue([message containsString:FB_SETTING_ELEMENTS_CACHE_OVERFLOW_POLICY]);
  XCTAssertFalse([cache hasElementWithUUID:@"uid-0"], @"nothing is cached if the find fails");
}

- (void)testCachedElementsWithinCacheSizeAreReturnedIfConfiguredToThrow
{
  FBConfiguration.sharedInstance.elementsCacheOverflowPolicy = FBElementsCacheOverflowPolicyThrow;
  FBElementCache *cache = [FBElementCache new];
  NSArray *elements = [self boundElementsWithCount:ELEMENT_CACHE_SIZE];
  NSArray<NSString *> *ids = [self returnedIdsOf:FBResponseWithCachedElements(elements, cache, YES)];
  XCTAssertEqual(ids.count, (NSUInteger)ELEMENT_CACHE_SIZE);
}

- (void)testLastMatchesAreEvictedFirst
{
  FBElementCache *cache = [FBElementCache new];
  NSArray *elements = [self boundElementsWithCount:ELEMENT_CACHE_SIZE];
  [self returnedIdsOf:FBResponseWithCachedElements(elements, cache, YES)];
  FBResponseElementDouble *extra = [FBResponseElementDouble new];
  extra.fb_boundAccessibilityElement = [NSObject new];
  extra.fb_cacheId = @"extra";
  [cache storeElement:(XCUIElement *)extra];
  NSString *last = [NSString stringWithFormat:@"uid-%d", ELEMENT_CACHE_SIZE - 1];
  XCTAssertFalse([cache hasElementWithUUID:last]);
  XCTAssertTrue([cache hasElementWithUUID:@"uid-0"]);
}

- (void)testCachedElementsDropSnapshotsWhenBuildingResponseThrows
{
  FBElementCache *cache = [FBElementCache new];
  NSArray<FBResponseElementDouble *> *elements = [self boundElementsWithCount:10];
  for (FBResponseElementDouble *element in elements) {
    element.lastSnapshot = self.snapshot;
  }
  // The ones after the failing element have not been processed yet when it throws
  FBResponseElementDouble *failing = elements[5];
  failing.fb_boundAccessibilityElement = nil;
  failing.lastSnapshot = nil;
  failing.failsOnSnapshot = YES;
  XCTAssertThrowsSpecificNamed(FBResponseWithCachedElements(elements, cache, YES), NSException, @"FBTestException");
  for (FBResponseElementDouble *element in elements) {
    XCTAssertNil(element.lastSnapshot);
  }
}

- (void)testCachedIdsSurviveWhenBuildingResponseThrows
{
  FBElementCache *cache = [FBElementCache new];
  NSArray<FBResponseElementDouble *> *earlier = [self boundElementsWithCount:ELEMENT_CACHE_SIZE];
  for (FBResponseElementDouble *element in earlier) {
    element.fb_cacheId = [@"earlier-" stringByAppendingString:element.fb_cacheId];
    [cache storeElement:(XCUIElement *)element];
  }
  NSArray<FBResponseElementDouble *> *elements = [self boundElementsWithCount:ELEMENT_CACHE_SIZE];
  FBResponseElementDouble *failing = elements.lastObject;
  failing.fb_boundAccessibilityElement = nil;
  failing.failsOnSnapshot = YES;
  XCTAssertThrowsSpecificNamed(FBResponseWithCachedElements(elements, cache, YES), NSException, @"FBTestException");
  for (FBResponseElementDouble *element in earlier) {
    XCTAssertTrue([cache hasElementWithUUID:element.fb_cacheId]);
  }
  XCTAssertFalse([cache hasElementWithUUID:@"uid-0"]);
}

@end
