/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBElementCache.h"

#import <objc/runtime.h>

#import "FBConfiguration.h"
#import "LRUCache.h"
#import "FBAlert.h"
#import "FBExceptions.h"
#import "FBXCodeCompatibility.h"
#import "XCTestPrivateSymbols.h"
#import "XCUIElement.h"
#import "XCUIElement+FBCaching.h"
#import "XCUIElement+FBUtilities.h"
#import "XCUIElement+FBWebDriverAttributes.h"
#import "XCUIElement+FBUID.h"
#import "XCUIElement+FBResolve.h"
#import "XCUIElementQuery.h"

static char FBCachedWithModalPruningKey;

const int ELEMENT_CACHE_SIZE = 1024;

@interface FBElementCache ()
@property (nonatomic, strong) LRUCache *elementCache;
@end

@implementation FBElementCache

- (instancetype)init
{
  self = [super init];
  if (!self) {
    return nil;
  }
  _elementCache = [[LRUCache alloc] initWithCapacity:ELEMENT_CACHE_SIZE];
  return self;
}

- (NSString *)storeElement:(XCUIElement *)element
{
  NSString *uuid = element.fb_cacheId;
  if (nil == uuid) {
    return nil;
  }
  [self storeElement:element forUUID:uuid];
  return uuid;
}

- (void)storeElement:(XCUIElement *)element forUUID:(NSString *)uuid
{
  @synchronized (self.elementCache) {
    if (FBConfiguration.sharedInstance.excludeNonModalElements) {
      objc_setAssociatedObject(element, &FBCachedWithModalPruningKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    [self.elementCache setObject:element forKey:uuid];
  }
}

- (XCUIElement *)elementForUUID:(NSString *)uuid
{
  return [self elementForUUID:uuid checkStaleness:NO];
}

- (XCUIElement *)elementForUUID:(NSString *)uuid checkStaleness:(BOOL)checkStaleness
{
  if (!uuid) {
    NSString *reason = [NSString stringWithFormat:@"Cannot extract cached element for UUID: %@", uuid];
    @throw [NSException exceptionWithName:FBInvalidArgumentException reason:reason userInfo:@{}];
  }

  XCUIElement *element;
  @synchronized (self.elementCache) {
    element = [self.elementCache objectForKey:uuid];
  }
  if (nil == element) {
    NSString *reason = [NSString stringWithFormat:@"The element identified by \"%@\" is either not present or it has expired from the internal cache. Try to find it again", uuid];
    @throw [NSException exceptionWithName:FBStaleElementException reason:reason userInfo:@{}];
  }
  if (checkStaleness) {
    @try {
      [element fb_standardSnapshot];
    } @catch (NSException *exception) {
      //  if the snapshot method threw FBStaleElementException (implying the element is stale) we need to explicitly remove it from the cache, PR: https://github.com/appium/WebDriverAgent/pull/985
      if ([exception.name isEqualToString:FBStaleElementException]) {
        // AX identity may change with the element state, so retry by uid before giving up
        XCUIElement *stable = nil == element.fb_boundAccessibilityElement ? nil : [element fb_stableInstanceWithUid:uuid];
        if (nil != stable && stable != element) {
          [self storeElement:stable forUUID:uuid];
          return stable;
        }
        @synchronized (self.elementCache) {
          [self.elementCache removeObjectForKey:uuid];
        }
      }
      @throw exception;
    }
  }
  return element;
}

- (XCUIElement *)searchScopeForUUID:(NSString *)uuid
{
  XCUIElement *scope = [self elementForUUID:uuid];
  if ([scope isKindOfClass:XCUIApplication.class]) {
    return scope;
  }
  if (FBConfiguration.sharedInstance.excludeNonModalElements) {
    return scope.excludingNonModalElements;
  }
  if (objc_getAssociatedObject(scope, &FBCachedWithModalPruningKey)) {
    // The cached query can carry pruning in its ancestors. Rebind the same accessibility
    // identity from the application so the entire search uses XCTest's default policy.
    NSPredicate *identity = [NSPredicate predicateWithFormat:@"%K == %@", FBStringify(FBXCElementSnapshotWrapper, fb_uid), uuid];
    XCUIElementQuery *descendants = [scope.application.fb_query descendantsMatchingType:XCUIElementTypeAny];
    XCUIElementQuery *matches = [descendants matchingPredicate:identity];
    // Bind to the AX element so subsequent child lookups do not replay the identity predicate.
    XCUIElement *rebound = matches.allElementsBoundByAccessibilityElement.firstObject;
    if (nil == rebound) {
      return matches.element;
    }
    @synchronized (self.elementCache) {
      if ([self.elementCache objectForKey:uuid] == scope) {
        [self.elementCache setObject:rebound forKey:uuid];
      }
    }
    return rebound;
  }
  return scope;
}

- (BOOL)hasElementWithUUID:(NSString *)uuid
{
  if (nil == uuid) {
    return NO;
  }
  @synchronized (self.elementCache) {
    return nil != [self.elementCache objectForKey:(NSString *)uuid];
  }
}

@end
