/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import "FBElementCache.h"
#import "XCUIElementDouble.h"
#import "XCUIElement+FBCaching.h"
#import "XCUIElement+FBUtilities.h"

@interface FBThrowingSnapshotElementDouble : XCUIElementDouble
@end

@implementation FBThrowingSnapshotElementDouble
- (id _Nonnull)fb_standardSnapshot
{
  @throw [NSException exceptionWithName:NSInternalInconsistencyException reason:@"boom" userInfo:nil];
}
@end

@interface FBElementCacheTests : XCTestCase
@property (nonatomic, strong) FBElementCache *cache;
@end

@implementation FBElementCacheTests

- (void)setUp
{
  [super setUp];
  self.cache = [FBElementCache new];
}

- (void)testStoringElement
{
  XCUIElementDouble *el1 = XCUIElementDouble.new;
  el1.wdUID = @"1";
  XCUIElementDouble *el2 = XCUIElementDouble.new;
  el2.wdUID = @"2";
  NSString *firstUUID = [self.cache storeElement:(XCUIElement *)el1];
  NSString *secondUUID = [self.cache storeElement:(XCUIElement *)el2];
  XCTAssertEqualObjects(firstUUID, el1.wdUID);
  XCTAssertEqualObjects(secondUUID, el2.wdUID);
}

- (void)testFetchingElement
{
  XCUIElement *element = (XCUIElement *)XCUIElementDouble.new;
  NSString *uuid = [self.cache storeElement:element];
  XCTAssertNotNil(uuid, @"Stored index should be higher than 0");
  XCUIElement *cachedElement = [self.cache elementForUUID:uuid];
  XCTAssertEqual(element, cachedElement);
}

- (void)testFetchingBadIndex
{
  XCTAssertThrows([self.cache elementForUUID:@"random"]);
}

- (NSArray<XCUIElement *> *)elementsWithCount:(NSUInteger)count
{
  NSMutableArray *elements = [NSMutableArray arrayWithCapacity:count];
  for (NSUInteger i = 0; i < count; i++) {
    XCUIElementDouble *el = XCUIElementDouble.new;
    el.wdUID = [NSString stringWithFormat:@"%lu", (unsigned long)i];
    [elements addObject:(XCUIElement *)el];
  }
  return elements;
}

- (void)testTakingFittingElementsKeepsAllThatFit
{
  NSArray *elements = [self elementsWithCount:ELEMENT_CACHE_SIZE];
  BOOL overflow = YES;
  XCTAssertEqualObjects([self.cache takeFittingElements:elements overflow:&overflow], elements);
  XCTAssertFalse(overflow);
}

- (void)testTakingFittingElementsKeepsTheFirstOnes
{
  NSArray *elements = [self elementsWithCount:ELEMENT_CACHE_SIZE + 5];
  BOOL overflow = NO;
  NSArray *fitting = [self.cache takeFittingElements:elements overflow:&overflow];
  XCTAssertTrue(overflow);
  XCTAssertEqualObjects(fitting, [elements subarrayWithRange:NSMakeRange(0, ELEMENT_CACHE_SIZE)]);
  XCTAssertEqual([self.cache takeFittingElements:elements overflow:NULL].count, (NSUInteger)ELEMENT_CACHE_SIZE);
}

- (void)testStoringElementsEvictsTheLastOnesFirst
{
  NSArray<XCUIElement *> *elements = [self elementsWithCount:ELEMENT_CACHE_SIZE];
  [self.cache storeElements:elements];
  XCUIElement *extra = (XCUIElement *)XCUIElementDouble.new;
  ((XCUIElementDouble *)extra).wdUID = @"extra";
  [self.cache storeElement:extra];
  NSString *last = [NSString stringWithFormat:@"%d", ELEMENT_CACHE_SIZE - 1];
  XCTAssertFalse([self.cache hasElementWithUUID:last]);
  XCTAssertTrue([self.cache hasElementWithUUID:@"0"]);
}

- (void)testLinearCacheExpulsion
{
  const int ELEMENT_COUNT = 1050;
  
  NSMutableArray *elements = [NSMutableArray arrayWithCapacity:ELEMENT_COUNT];
  NSMutableArray *elementIds = [NSMutableArray arrayWithCapacity:ELEMENT_COUNT];
  for(int i = 0; i < ELEMENT_COUNT; i++) {
    XCUIElementDouble *el = XCUIElementDouble.new;
    el.wdUID = [NSString stringWithFormat:@"%@", @(i)];
    [elements addObject:(XCUIElement *)el];
  }
  
  // The capacity of the cache is limited to 1024 elements. Add 1050
  // elements and make sure:
  // - The first 26 elements are no longer present in the cache
  // - The remaining 1024 elements are present in the cache
  for(int i = 0; i < ELEMENT_COUNT; i++) {
    [elementIds addObject:[self.cache storeElement:elements[i]]];
  }
  
  for(int i = 0; i < ELEMENT_COUNT - ELEMENT_CACHE_SIZE; i++) {
    XCTAssertThrows([self.cache elementForUUID:elementIds[i]]);
  }
  for(int i = ELEMENT_COUNT - ELEMENT_CACHE_SIZE; i < ELEMENT_COUNT; i++) {
    XCTAssertEqual(elements[i], [self.cache elementForUUID:elementIds[i]]);
  }
}

- (void)testMRUCacheExpulsion
{
  const int ELEMENT_COUNT = 1050;
  const int ACCESSED_ELEMENT_COUNT = 24;
  
  NSMutableArray *elements = [NSMutableArray arrayWithCapacity:ELEMENT_COUNT];
  NSMutableArray *elementIds = [NSMutableArray arrayWithCapacity:ELEMENT_COUNT];
  for(int i = 0; i < ELEMENT_COUNT; i++) {
    XCUIElementDouble *el = XCUIElementDouble.new;
    el.wdUID = [NSString stringWithFormat:@"%@", @(i)];
    [elements addObject:(XCUIElement *)el];
  }
  
  // The capacity of the cache is limited to 1024 elements. Add 1050
  // elements, but with a twist: access the first 24 elements before
  // adding the last 50 elements. Then, make sure:
  // - The first 24 elements are present in the cache
  // - The next 26 elements are not present in the cache
  // - The remaining 1000 elements are present in the cache
  for(int i = 0; i < ELEMENT_CACHE_SIZE; i++) {
    [elementIds addObject:[self.cache storeElement:elements[i]]];
  }
  
  for(int i = 0; i < ACCESSED_ELEMENT_COUNT; i++) {
    [self.cache elementForUUID:elementIds[i]];
  }
     
  for(int i = ELEMENT_CACHE_SIZE; i < ELEMENT_COUNT; i++) {
    [elementIds addObject:[self.cache storeElement:elements[i]]];
  }
  
  for(int i = 0; i < ACCESSED_ELEMENT_COUNT; i++) {
    XCTAssertEqual(elements[i], [self.cache elementForUUID:elementIds[i]]);
  }
  for(int i = ACCESSED_ELEMENT_COUNT; i < ELEMENT_COUNT - ELEMENT_CACHE_SIZE + ACCESSED_ELEMENT_COUNT; i++) {
    XCTAssertThrows([self.cache elementForUUID:elementIds[i]]);
  }
  for(int i = ELEMENT_COUNT - ELEMENT_CACHE_SIZE + ACCESSED_ELEMENT_COUNT; i < ELEMENT_COUNT; i++) {
    XCTAssertEqual(elements[i], [self.cache elementForUUID:elementIds[i]]);
  }
}

- (NSArray<XCUIElementDouble *> *)storedDoublesWithCount:(NSUInteger)count
{
  NSArray<XCUIElement *> *elements = [self elementsWithCount:count];
  [self.cache storeElements:elements];
  return (NSArray<XCUIElementDouble *> *)elements;
}

- (void)testReleasingSnapshotsCoversStoredElements
{
  NSArray<XCUIElementDouble *> *doubles = [self storedDoublesWithCount:2];
  [self.cache releaseResolvedSnapshots];
  XCTAssertEqual(doubles[0].releasedSnapshotsCount, (NSUInteger)1);
  XCTAssertEqual(doubles[1].releasedSnapshotsCount, (NSUInteger)1);
}

- (void)testReleasingSnapshotsOnlyAffectsElementsTouchedSinceTheLastRelease
{
  NSArray<XCUIElementDouble *> *doubles = [self storedDoublesWithCount:3];
  [self.cache releaseResolvedSnapshots];
  [self.cache elementForUUID:doubles[0].wdUID];
  [self.cache elementForUUID:doubles[1].wdUID checkStaleness:NO];
  [self.cache releaseResolvedSnapshots];
  XCTAssertEqual(doubles[0].releasedSnapshotsCount, (NSUInteger)2);
  XCTAssertEqual(doubles[1].releasedSnapshotsCount, (NSUInteger)2);
  XCTAssertEqual(doubles[2].releasedSnapshotsCount, (NSUInteger)1);
}

- (void)testReleasingSnapshotsCoversSearchScopes
{
  NSArray<XCUIElementDouble *> *doubles = [self storedDoublesWithCount:1];
  [self.cache releaseResolvedSnapshots];
  [self.cache searchScopeForUUID:doubles[0].wdUID];
  [self.cache releaseResolvedSnapshots];
  XCTAssertEqual(doubles[0].releasedSnapshotsCount, (NSUInteger)2);
}

- (void)testReleasingSnapshotsOfAnElementTouchedTwiceHappensOnce
{
  NSArray<XCUIElementDouble *> *doubles = [self storedDoublesWithCount:1];
  [self.cache releaseResolvedSnapshots];
  [self.cache elementForUUID:doubles[0].wdUID];
  [self.cache elementForUUID:doubles[0].wdUID];
  [self.cache releaseResolvedSnapshots];
  XCTAssertEqual(doubles[0].releasedSnapshotsCount, (NSUInteger)2);
}

- (void)testReleasingSnapshotsForgetsTheElementsAfterwards
{
  NSArray<XCUIElementDouble *> *doubles = [self storedDoublesWithCount:1];
  [self.cache releaseResolvedSnapshots];
  [self.cache releaseResolvedSnapshots];
  XCTAssertEqual(doubles[0].releasedSnapshotsCount, (NSUInteger)1);
  [self.cache elementForUUID:doubles[0].wdUID];
  [self.cache releaseResolvedSnapshots];
  XCTAssertEqual(doubles[0].releasedSnapshotsCount, (NSUInteger)2);
}

- (void)testReleasingSnapshotsCoversElementsWhoseStalenessCheckThrows
{
  FBThrowingSnapshotElementDouble *element = FBThrowingSnapshotElementDouble.new;
  element.wdUID = @"throwing";
  [self.cache storeElement:(XCUIElement *)element];
  [self.cache releaseResolvedSnapshots];
  XCTAssertThrows([self.cache elementForUUID:element.wdUID checkStaleness:YES]);
  [self.cache releaseResolvedSnapshots];
  XCTAssertEqual(element.releasedSnapshotsCount, (NSUInteger)2);
}

- (void)testTrackingDoesNotKeepEvictedElementsAlive
{
  NSPointerArray *weakElements = [NSPointerArray weakObjectsPointerArray];
  @autoreleasepool {
    for (XCUIElement *element in [self elementsWithCount:ELEMENT_CACHE_SIZE * 2]) {
      [weakElements addPointer:(__bridge void *)element];
      [self.cache storeElement:element];
    }
  }
  NSUInteger alive = 0;
  for (NSUInteger i = 0; i < weakElements.count; i++) {
    alive += nil == [weakElements pointerAtIndex:i] ? 0 : 1;
  }
  XCTAssertEqual(alive, (NSUInteger)ELEMENT_CACHE_SIZE);
}

- (void)testReleasingSnapshotsKeepsElementsCached
{
  NSArray<XCUIElementDouble *> *doubles = [self storedDoublesWithCount:1];
  [self.cache elementForUUID:doubles[0].wdUID];
  [self.cache releaseResolvedSnapshots];
  XCTAssertTrue([self.cache hasElementWithUUID:doubles[0].wdUID]);
  XCTAssertEqual([self.cache elementForUUID:doubles[0].wdUID], (XCUIElement *)doubles[0]);
}

@end
