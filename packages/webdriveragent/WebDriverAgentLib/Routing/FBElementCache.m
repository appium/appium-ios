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

// A cached element can originate outside a WDA find command. Only a reference rebound
// from the application is known to carry the current policy in its entire query chain.
typedef NS_ENUM(NSUInteger, FBModalBinding) {
  FBModalBindingDefault = 0,
  FBModalBindingCachedWhilePruning,
  FBModalBindingReboundWhilePruning,
};

static char FBModalBindingKey;

const int ELEMENT_CACHE_SIZE = 1024;

@interface FBElementCache ()
@property (nonatomic, strong) LRUCache *elementCache;
@property (nonatomic, strong) NSHashTable<XCUIElement *> *resolvedElements;
- (XCUIElement *)resolveUUID:(NSString *)uuid checkStaleness:(BOOL)checkStaleness forSearchScope:(BOOL)forSearchScope;
/// Stores the reference under its WebDriver UUID with the modal policy active at insertion.
- (void)storeElement:(XCUIElement *)element forUUID:(NSString *)uuid;
/// Resolves the same identity under the current policy and evicts stale references.
- (XCUIElement *)rebindElement:(XCUIElement *)element forUUID:(NSString *)uuid;
@end

@implementation FBElementCache

- (instancetype)init
{
  self = [super init];
  if (!self) {
    return nil;
  }
  _elementCache = [[LRUCache alloc] initWithCapacity:ELEMENT_CACHE_SIZE];
  _resolvedElements = [NSHashTable hashTableWithOptions:(NSPointerFunctionsOptions)(NSPointerFunctionsWeakMemory | NSPointerFunctionsObjectPointerPersonality)];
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

- (NSArray<XCUIElement *> *)takeFittingElements:(NSArray<XCUIElement *> *)elements overflow:(BOOL *)overflow
{
  BOOL exceeds = elements.count > (NSUInteger)ELEMENT_CACHE_SIZE;
  if (nil != overflow) {
    *overflow = exceeds;
  }
  return exceeds ? [elements subarrayWithRange:NSMakeRange(0, (NSUInteger)ELEMENT_CACHE_SIZE)] : elements;
}

- (void)storeElements:(NSArray<XCUIElement *> *)elements
{
  for (XCUIElement *element in elements.reverseObjectEnumerator) {
    [self storeElement:element];
  }
}

- (XCUIElement *)elementForUUID:(NSString *)uuid
{
  return [self elementForUUID:uuid checkStaleness:NO];
}

- (XCUIElement *)elementForUUID:(NSString *)uuid checkStaleness:(BOOL)checkStaleness
{
  return [self trackElement:[self resolveUUID:uuid checkStaleness:checkStaleness forSearchScope:NO]];
}

- (XCUIElement *)searchScopeForUUID:(NSString *)uuid
{
  return [self searchScopeForUUID:uuid checkStaleness:NO];
}

- (XCUIElement *)searchScopeForUUID:(NSString *)uuid checkStaleness:(BOOL)checkStaleness
{
  return [self trackElement:[self resolveUUID:uuid checkStaleness:checkStaleness forSearchScope:YES]];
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

- (void)releaseResolvedSnapshots
{
  NSArray<XCUIElement *> *elements;
  @synchronized (self.resolvedElements) {
    elements = self.resolvedElements.allObjects;
    [self.resolvedElements removeAllObjects];
  }
  for (XCUIElement *element in elements) {
    [element fb_releaseSnapshots];
  }
}

#pragma mark - Private

- (XCUIElement *)trackElement:(XCUIElement *)element
{
  // The app is long-lived and keeps at most one tree, so it does not grow with the cache
  if (![element isKindOfClass:XCUIApplication.class]) {
    @synchronized (self.resolvedElements) {
      [self.resolvedElements addObject:element];
    }
  }
  return element;
}

- (XCUIElement *)resolveUUID:(NSString *)uuid checkStaleness:(BOOL)checkStaleness forSearchScope:(BOOL)forSearchScope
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
  if ((forSearchScope || checkStaleness) && ![element isKindOfClass:XCUIApplication.class]) {
    FBModalBinding binding = (FBModalBinding)[objc_getAssociatedObject(element, &FBModalBindingKey) unsignedIntegerValue];
    BOOL pruning = FBConfiguration.sharedInstance.excludeNonModalElements;
    BOOL policyChanged = pruning != (binding != FBModalBindingDefault);
    if (policyChanged || (forSearchScope && binding == FBModalBindingCachedWhilePruning)) {
      element = [self rebindElement:element forUUID:uuid];
      if (forSearchScope) {
        // The identity lookup already confirmed this scope exists.
        return element;
      }
    }
  }
  if (checkStaleness) {
    @try {
      [element fb_standardSnapshot];
    } @catch (NSException *exception) {
      // A failed check may still leave a snapshot on the query
      [self trackElement:element];
      //  if the snapshot method threw FBStaleElementException (implying the element is stale) we need to explicitly remove it from the cache, PR: https://github.com/appium/WebDriverAgent/pull/985
      if ([exception.name isEqualToString:FBStaleElementException]) {
        // AX identity may change with the element state, so retry by uid before giving up
        XCUIElement *stable = nil == element.fb_boundAccessibilityElement ? nil : [element fb_stableInstanceWithUid:uuid];
        if (nil != stable && stable != element) {
          [self storeElement:stable forUUID:uuid];
          return forSearchScope && FBConfiguration.sharedInstance.excludeNonModalElements
            ? [self rebindElement:stable forUUID:uuid] : stable;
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

- (void)storeElement:(XCUIElement *)element forUUID:(NSString *)uuid
{
  BOOL pruning = FBConfiguration.sharedInstance.excludeNonModalElements;
  BOOL isApplication = [element isKindOfClass:XCUIApplication.class];
  NSNumber *binding = objc_getAssociatedObject(element, &FBModalBindingKey);
  if (!pruning && binding && !isApplication) {
    // Keep stale errors visible to callers: returning a UUID here promises a usable reference.
    // Clearing the flag would leave the old policy in the query.
    element = [self rebindElement:element forUUID:uuid];
  }
  @synchronized (self.elementCache) {
    // A fresh reference needs one application-rooted lookup on its first scoped search.
    // Re-storing the same rebound instance preserves its verified query chain.
    binding = pruning && !isApplication ? (binding ?: @(FBModalBindingCachedWhilePruning)) : nil;
    objc_setAssociatedObject(element, &FBModalBindingKey, binding, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [self.elementCache setObject:element forKey:uuid];
  }
  // Find responses store elements whose queries still hold the matched tree
  [self trackElement:element];
}

- (XCUIElement *)rebindElement:(XCUIElement *)element forUUID:(NSString *)uuid
{
  // Start at the application to resolve the identity under the current modal policy.
  NSPredicate *identity = [NSPredicate predicateWithFormat:@"%K == %@", FBStringify(FBXCElementSnapshotWrapper, fb_uid), uuid];
  XCUIElementQuery *descendants = [element.application.fb_query descendantsMatchingType:XCUIElementTypeAny];
  XCUIElementQuery *matches = [descendants matchingPredicate:identity];
  XCUIElement *rebound = matches.allElementsBoundByAccessibilityElement.firstObject;
  @synchronized (self.elementCache) {
    if ([self.elementCache objectForKey:uuid] == element) {
      if (nil == rebound) {
        [self.elementCache removeObjectForKey:uuid];
      } else {
        NSNumber *binding = FBConfiguration.sharedInstance.excludeNonModalElements ? @(FBModalBindingReboundWhilePruning) : nil;
        objc_setAssociatedObject(rebound, &FBModalBindingKey, binding, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [self.elementCache setObject:rebound forKey:uuid];
      }
    }
  }
  if (nil == rebound) {
    NSString *reason = [NSString stringWithFormat:@"The element identified by %@ is no longer in the current hierarchy. Find it again.", uuid];
    @throw [NSException exceptionWithName:FBStaleElementException reason:reason userInfo:nil];
  }
  return rebound;
}

@end
