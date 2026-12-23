/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <Foundation/Foundation.h>

@class XCUIElement;

NS_ASSUME_NONNULL_BEGIN

// This constant defines the size of the element cache, which puts an upper limit
// on the amount of elements which can be stored in the cache.
// A cached element is small, but resolving it makes its query keep the whole
// application tree. See releaseResolvedSnapshots.
extern const int ELEMENT_CACHE_SIZE;

@interface FBElementCache : NSObject

/**
 Stores element in cache

 @param element element to store
 @return element's uuid or nil in case the element uid cannnot be extracted
 */
- (nullable NSString *)storeElement:(XCUIElement *)element;

/**
 Matches beyond the cache size would evict the ids of the first ones before they are returned.

 @param elements all matches of a lookup
 @param overflow set to YES if some matches were left out
 @return the first matches, as many as the cache holds
 */
- (NSArray<XCUIElement *> *)takeFittingElements:(NSArray<XCUIElement *> *)elements
                                       overflow:(nullable BOOL *)overflow;

/**
 Stores a batch so that its first elements are evicted last, as they are the most likely to be used.
 Elements without an uid are skipped.

 @param elements the matches of a lookup, at most the cache size of them
 */
- (void)storeElements:(NSArray<XCUIElement *> *)elements;

/**
 Returns cached element resolved with default snapshot attributes

 @param uuid uuid of element to fetch
 @return element
 @throws FBInvalidArgumentException if uuid is nil
 */
- (XCUIElement *)elementForUUID:(NSString *)uuid;

/**
 Returns cached element resolved with default snapshot attributes

 @param uuid uuid of element to fetch
 @param checkStaleness Whether to throw FBStaleElementException if the found element is not present in DOM anymore
 @return element
 @throws FBStaleElementException if `checkStaleness` is enabled
 @throws FBInvalidArgumentException if uuid is nil
 */
- (XCUIElement *)elementForUUID:(NSString *)uuid checkStaleness:(BOOL)checkStaleness;

/**
 Drops the application trees kept by the queries of the elements resolved since the last call.
 A tree is only valid for the command that resolved the element, so call it when the command ends.
 The elements stay cached and usable, they take a new snapshot when needed.
 */
- (void)releaseResolvedSnapshots;

/**
 Returns the cached element with the current modal policy applied to descendant searches.
 */
- (XCUIElement *)searchScopeForUUID:(NSString *)uuid;

/// Also validates an already-bound scope when the command requires a live target.
- (XCUIElement *)searchScopeForUUID:(NSString *)uuid checkStaleness:(BOOL)checkStaleness;

/**
 Checks element existence in the cache

 @returns YES if the element with the given UUID is present in cache
 */
- (BOOL)hasElementWithUUID:(nullable NSString *)uuid;

@end

NS_ASSUME_NONNULL_END
