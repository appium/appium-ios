/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "XCUIElement+FBWebDriverAttributes.h"

#import "FBConfiguration.h"
#import "FBDisplayGeometry.h"
#import "FBElementTypeTransformer.h"
#import "FBElementHelpers.h"
#import "FBLogger.h"
#import "FBMacros.h"
#import "FBXCElementSnapshotWrapper.h"
#import "FBXCAXClientProxy.h"
#import "XCUIDevice+FBHinge.h"
#import "XCUIElement+FBAccessibility.h"
#import "XCUIElement+FBIsVisible.h"
#import "XCUIElement+FBUID.h"
#import "XCUIElement.h"
#import "XCUIElement+FBUtilities.h"
#import "FBElementUtils.h"
#import "XCTestPrivateSymbols.h"
#import "XCUIHitPointResult.h"
#import "FBAccessibilityTraits.h"
#import "XCUIElement+FBMinMax.h"
#import "XCUIElement+FBCustomActions.h"

#define BROKEN_RECT CGRectMake(-1, -1, 0, 0)

typedef NS_ENUM(NSUInteger, FBAttributeSnapshotKind) {
  FBAttributeSnapshotStandard,
  FBAttributeSnapshotCustom,
  FBAttributeSnapshotNative,
  FBAttributeSnapshotDisplay,
};

static BOOL FBNeedsDisplayCorrection(void)
{
#if !TARGET_OS_TV && !TARGET_OS_WATCH
  return FBConfiguration.sharedInstance.currentDisplayId != nil || XCUIDevice.sharedDevice.fb_supportsHingeAngleReading;
#else
  return NO;
#endif
}

@implementation XCUIElement (WebDriverAttributesForwarding)

- (FBAttributeSnapshotKind)fb_snapshotKindForAttributeName:(NSString *)name
{
  // https://github.com/appium/appium-xcuitest-driver/pull/2565
  if ([name isEqualToString:FBStringify(XCUIElement, isWDHittable)]) {
    return FBAttributeSnapshotNative;
  }
  // Application snapshots: https://github.com/appium/appium-xcuitest-driver/issues/2552
  BOOL isValueRequest = [name isEqualToString:FBStringify(XCUIElement, wdValue)];
  // Custom snapshot override: https://github.com/appium/WebDriverAgent/issues/1085
  BOOL isCustomSnapshot = FBConfiguration.sharedInstance.enforceCustomSnapshots
    || isValueRequest
    || (![self isKindOfClass:XCUIApplication.class]
        && ([name isEqualToString:FBStringify(XCUIElement, isWDAccessible)]
            || [name isEqualToString:FBStringify(XCUIElement, isWDAccessibilityContainer)]
            || [name isEqualToString:FBStringify(XCUIElement, wdIndex)]));
  BOOL needsDisplaySnapshot = [name isEqualToString:FBStringify(XCUIElement, wdRect)]
    || [name isEqualToString:FBStringify(XCUIElement, wdFrame)];
#if TARGET_OS_SIMULATOR
  // All simulators can use this lookup for /displayed. It returns the original
  // snapshot when no display correction is needed. Hardware keeps using XCTest.
  needsDisplaySnapshot |= [name isEqualToString:FBStringify(XCUIElement, isWDVisible)];
#endif
  if (needsDisplaySnapshot) {
    return FBAttributeSnapshotDisplay;
  }
  return isCustomSnapshot ? FBAttributeSnapshotCustom : FBAttributeSnapshotStandard;
}

- (id<FBXCElementSnapshot>)fb_snapshotForAttributeKind:(FBAttributeSnapshotKind)kind
{
  if (kind == FBAttributeSnapshotNative) {
    return [self fb_nativeSnapshot];
  }
  if (kind == FBAttributeSnapshotDisplay) {
    return FBSnapshotForDisplayGeometry(self, FBConfiguration.sharedInstance.enforceCustomSnapshots);
  }
  return kind == FBAttributeSnapshotCustom ? [self fb_customSnapshot] : [self fb_standardSnapshot];
}

- (id<FBXCElementSnapshot>)fb_snapshotForAttributeName:(NSString *)name
{
  return [self fb_snapshotForAttributeKind:[self fb_snapshotKindForAttributeName:name]];
}

- (nullable id<FBXCElementSnapshot>)fb_shallowSnapshotForGetters:(NSSet<NSString *> *)getters
{
#if !TARGET_OS_TV && !TARGET_OS_WATCH
  // Only direct attributes. A detached snapshot has no ancestors or descendants
  // and cannot supply display-specific geometry or an identifier's label fallback.
  if (FBConfiguration.sharedInstance.enforceCustomSnapshots
      || ![getters isSubsetOfSet:[NSSet setWithObjects:FBStringify(XCUIElement, wdRect),
                                  FBStringify(XCUIElement, wdName),
                                  FBStringify(XCUIElement, isWDNativeAccessibilityElement), nil]]
      || FBNeedsDisplayCorrection()) {
    return nil;
  }
  id<FBXCAccessibilityElement> ax = self.fb_boundAccessibilityElement;
  if (nil == ax || nil == FB_XCAXAIsElementAttributeName || nil == FB_XCAXAIsElementAttribute) {
    return nil;
  }
  NSString *uid = [FBElementUtils uidWithAccessibilityElement:ax];
  if (nil == uid) {
    return nil;
  }
  NSArray *attributes = @[@"XC_kAXXCAttributeFrame", @"XC_kAXXCAttributeIdentifier", FB_XCAXAIsElementAttributeName];
  id<FBXCElementSnapshot> snapshot = [FBXCAXClientProxy.sharedClient snapshotForElement:ax
                                                                            attributes:attributes
                                                                               inDepth:NO
                                                                                 error:nil];
  if (nil != snapshot && !CGRectIsEmpty(snapshot.frame)
      && snapshot.identifier.length > 0
      && [snapshot.additionalAttributes[FB_XCAXAIsElementAttribute] isKindOfClass:NSNumber.class]
      && [[FBXCElementSnapshotWrapper wdUIDWithSnapshot:snapshot] isEqualToString:uid]) {
    return snapshot;
  }
#endif
  return nil;
}

- (NSDictionary<NSString *, id> *)fb_valuesForWDAttributeNames:(NSArray<NSString *> *)names
{
  NSMutableDictionary<NSString *, NSString *> *mapping = [NSMutableDictionary dictionary];
  for (NSString *name in names) {
    mapping[name] = [FBElementUtils wdAttributeNameForAttributeName:name];
  }
  id<FBXCElementSnapshot> shallow = [self fb_shallowSnapshotForGetters:[NSSet setWithArray:mapping.allValues]];
  FBXCElementSnapshotWrapper *direct = shallow ? [FBXCElementSnapshotWrapper ensureWrapped:shallow] : nil;
  // Do not promote the entire batch to a custom snapshot. On windowed iPadOS
  // that can shift rect by the window origin when adding e.g. value or index.
  NSMutableDictionary<NSNumber *, FBXCElementSnapshotWrapper *> *snapshots = [NSMutableDictionary dictionary];
  NSMutableDictionary *result = [NSMutableDictionary dictionary];
  for (NSString *name in mapping) {
    NSString *getter = mapping[name];
    FBXCElementSnapshotWrapper *source = direct;
    if (nil == source) {
      FBAttributeSnapshotKind kind = [self fb_snapshotKindForAttributeName:getter];
      if (kind == FBAttributeSnapshotDisplay && !FBNeedsDisplayCorrection()) {
        kind = FBConfiguration.sharedInstance.enforceCustomSnapshots ? FBAttributeSnapshotCustom : FBAttributeSnapshotStandard;
      }
      source = snapshots[@(kind)];
      if (nil == source) {
        source = [FBXCElementSnapshotWrapper ensureWrapped:[self fb_snapshotForAttributeKind:kind]];
        snapshots[@(kind)] = source;
      }
    }
    id value = [source valueForKey:getter];
    // A failed AX lookup defaults to NO in the single-attribute API. Avoid
    // reporting that as an observed false value in the batch.
    if ([getter isEqualToString:FBStringify(XCUIElement, isWDNativeAccessibilityElement)]
        && nil == source.additionalAttributes[FB_XCAXAIsElementAttribute]) {
      value = nil;
    }
    // KVC boxes CGRect as NSValue, which cannot be serialized as JSON.
    if ([getter isEqualToString:FBStringify(XCUIElement, wdFrame)]
        || [getter isEqualToString:FBStringify(XCUIElement, wdNativeFrame)]) {
      value = NSStringFromCGRect([value CGRectValue]);
    }
    result[name] = value ?: NSNull.null;
  }
  return result.copy;
}

- (id)fb_valueForWDAttributeName:(NSString *)name
{
  NSString *wdAttributeName = [FBElementUtils wdAttributeNameForAttributeName:name];
  id<FBXCElementSnapshot> snapshot = [self fb_snapshotForAttributeName:wdAttributeName];
  return [[FBXCElementSnapshotWrapper ensureWrapped:snapshot] fb_valueForWDAttributeName:name];
}

- (id)forwardingTargetForSelector:(SEL)aSelector
{
  static dispatch_once_t onceToken;
  static NSSet<NSString *> *fbElementAttributeNames;
  dispatch_once(&onceToken, ^{
    fbElementAttributeNames = [FBElementUtils selectorNamesWithProtocol:@protocol(FBElement)];
  });
  NSString* attributeName = NSStringFromSelector(aSelector);
  return [fbElementAttributeNames containsObject:attributeName]
    ? [FBXCElementSnapshotWrapper ensureWrapped:[self fb_snapshotForAttributeName:attributeName]]
    : nil;
}

@end


@implementation FBXCElementSnapshotWrapper (WebDriverAttributes)

- (id)fb_valueForWDAttributeName:(NSString *)name
{
  return [self valueForKey:[FBElementUtils wdAttributeNameForAttributeName:name]];
}

- (NSNumber *)wdMinValue
{
  return self.fb_minValue;
}

- (NSNumber *)wdMaxValue
{
  return self.fb_maxValue;
}

- (NSString *)wdValue
{
  id value = self.value;
  XCUIElementType elementType = self.elementType;
  if (elementType == XCUIElementTypeStaticText) {
    NSString *label = self.label;
    value = FBFirstNonEmptyValue(value, label);
  } else if (elementType == XCUIElementTypeButton) {
    NSNumber *isSelected = self.isSelected ? @YES : nil;
    value = FBFirstNonEmptyValue(value, isSelected);
  } else if (elementType == XCUIElementTypeSwitch) {
    value = @([value boolValue]);
  } else if (FBDoesElementSupportInnerText(elementType)) {
    NSString *placeholderValue = self.placeholderValue;
    value = FBFirstNonEmptyValue(value, placeholderValue);
  }
  value = FBTransferEmptyStringToNil(value);
  if (value) {
    value = [NSString stringWithFormat:@"%@", value];
  }
  return value;
}

+ (NSString *)wdNameWithSnapshot:(id<FBXCElementSnapshot>)snapshot
{
  NSString *identifier = snapshot.identifier;
  if (nil != identifier && identifier.length != 0) {
    return identifier;
  }
  NSString *label = snapshot.label;
  return FBTransferEmptyStringToNil(label);
}

- (NSString *)wdName
{
  return [self.class wdNameWithSnapshot:self.snapshot];
}

- (NSString *)wdLabel
{
  XCUIElementType elementType = self.elementType;
  return (elementType == XCUIElementTypeTextField
          || elementType == XCUIElementTypeSecureTextField)
    ? self.label
    : FBTransferEmptyStringToNil(self.label);
}

- (NSString *)wdPlaceholderValue
{
  return FBDoesElementSupportInnerText(self.elementType)
    ? self.placeholderValue
    : FBTransferEmptyStringToNil(self.placeholderValue);
}

- (NSString *)wdType
{
  return [FBElementTypeTransformer stringWithElementType:self.elementType];
}

- (NSString *)wdUID
{
  return self.fb_uid;
}

- (CGRect)wdFrame
{
  CGRect frame = FBFrameForDisplayGeometry(self.snapshot);
  // It is mandatory to replace all Infinity values with numbers to avoid JSON parsing
  // exceptions like https://github.com/facebook/WebDriverAgent/issues/639#issuecomment-314421206
  // caused by broken element dimensions returned by XCTest
  return (isinf(frame.size.width) || isinf(frame.size.height)
          || isinf(frame.origin.x) || isinf(frame.origin.y))
    ? CGRectIntegral(BROKEN_RECT)
    : CGRectIntegral(frame);
}

- (CGRect)wdNativeFrame
{
  // To avoid confusion regarding the frame returned by `wdFrame`,
  // the current property is provided to represent the element's
  // actual rendered frame.
  return self.frame;
}

/**
 Returns a comma-separated string of accessibility traits for the element.
 This method converts the element's accessibility traits bitmask into human-readable strings
 using FBAccessibilityTraitsToStringsArray. The traits represent various accessibility
 characteristics of the element such as Button, Link, Image, etc.
 You can find the list of possible traits in the Apple documentation:
 https://developer.apple.com/documentation/uikit/uiaccessibilitytraits?language=objc

 @return A comma-separated string of accessibility traits, or an empty string if no traits are set
 */
- (NSString *)wdTraits
{
  NSArray<NSString *> *traits = FBAccessibilityTraitsToStringsArray(self.snapshot.traits);
  return [traits componentsJoinedByString:@", "];
}

- (BOOL)isWDVisible
{
  return self.fb_isVisible;
}

- (BOOL)isWDFocused
{
  return self.hasFocus;
}

- (BOOL)isWDNativeAccessibilityElement
{
  return self.fb_isAccessibilityElement;
}

- (BOOL)isWDAccessible
{
  XCUIElementType elementType = self.elementType;
  // Special cases:
  // Table view cell: we consider it accessible if it's container is accessible
  // Text fields: actual accessible element isn't text field itself, but nested element
  if (elementType == XCUIElementTypeCell) {
    if (!self.fb_isAccessibilityElement) {
      id<FBXCElementSnapshot> containerView = [[self children] firstObject];
      if (![FBXCElementSnapshotWrapper ensureWrapped:containerView].fb_isAccessibilityElement) {
        return NO;
      }
    }
  } else if (elementType != XCUIElementTypeTextField && elementType != XCUIElementTypeSecureTextField) {
    if (!self.fb_isAccessibilityElement) {
      return NO;
    }
  }
  id<FBXCElementSnapshot> parentSnapshot = self.parent;
  while (parentSnapshot) {
    // In the scenario when table provides Search results controller, table could be marked as accessible element, even though it isn't
    // As it is highly unlikely that table view should ever be an accessibility element itself,
    // for now we work around that by skipping Table View in container checks
    if (parentSnapshot.elementType != XCUIElementTypeTable
        && [FBXCElementSnapshotWrapper ensureWrapped:parentSnapshot].fb_isAccessibilityElement) {
      return NO;
    }
    parentSnapshot = parentSnapshot.parent;
  }
  return YES;
}

- (BOOL)isWDAccessibilityContainer
{
  NSArray<id<FBXCElementSnapshot>> *children = self.children;
  for (id<FBXCElementSnapshot> child in children) {
    FBXCElementSnapshotWrapper *wrappedChild = [FBXCElementSnapshotWrapper ensureWrapped:child];
    if (wrappedChild.isWDAccessibilityContainer || wrappedChild.fb_isAccessibilityElement) {
      return YES;
    }
  }
  return NO;
}

- (BOOL)isWDEnabled
{
  return self.isEnabled;
}

- (BOOL)isWDSelected
{
  return self.isSelected;
}

- (NSUInteger)wdIndex
{
  if (nil != self.parent) {
    for (NSUInteger index = 0; index < self.parent.children.count; ++index) {
      if ([self.parent.children objectAtIndex:index] == self.snapshot) {
        return index;
      }
    }
  }

  return 0;
}

- (BOOL)isWDHittable
{
  // See fb_isVisible. hitPoint: shares the visible-point code, so this is expected to apply (unverified).
  if (CGRectIsEmpty(self.frame)) {
    return NO;
  }
  XCUIHitPointResult *result = [self hitPoint:nil];
  return nil == result ? NO : result.hittable;
}

- (NSDictionary *)wdRect
{
  CGRect frame = self.wdFrame;
  return @{
    @"x": @(CGRectGetMinX(frame)),
    @"y": @(CGRectGetMinY(frame)),
    @"width": @(CGRectGetWidth(frame)),
    @"height": @(CGRectGetHeight(frame)),
  };
 }

- (NSString *)wdCustomActions
{
    return self.fb_customActions;
}

@end
