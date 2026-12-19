/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import "FBDisplayGeometry.h"
#import "FBSnapshotTreeDouble.h"
#import "FBXCElementSnapshotWrapper.h"
#import "XCTestPrivateSymbols.h"
#import "XCUIApplication+FBHelpers.h"
#import "XCUIElement+FBWebDriverAttributes.h"

@interface XCUIApplication (FBHelpersUnitTests)
+ (NSDictionary *)dictionaryForElement:(id<FBXCElementSnapshot>)snapshot
                      displaySnapshots:(FBDisplaySnapshotMap *)displaySnapshots
                             recursive:(BOOL)recursive
                    excludedAttributes:(NSSet<NSString *> *)excludedAttributes;
+ (NSDictionary *)accessibilityInfoForElement:(id<FBXCElementSnapshot>)snapshot
                             displaySnapshots:(FBDisplaySnapshotMap *)displaySnapshots;
@end

@interface FBVisibilityCountingSnapshotWrapper : FBXCElementSnapshotWrapper
@property (nonatomic, assign) NSUInteger visibilityQueryCount;
@property (nonatomic, assign) BOOL stubbedVisible;
@end

@implementation FBVisibilityCountingSnapshotWrapper
- (BOOL)isWDVisible
{
  self.visibilityQueryCount++;
  return self.stubbedVisible;
}
@end

@interface XCUIApplicationHelpersTests : XCTestCase
@end

@implementation XCUIApplicationHelpersTests

// Seeds AX attributes so serialization never hits a live accessibility fetch
- (FBSnapshotTreeDouble *)snapshotWithType:(XCUIElementType)type
                                     label:(NSString *)label
                                     frame:(CGRect)frame
                                  children:(NSArray<FBSnapshotTreeDouble *> *)children
{
  FBSnapshotTreeDouble *snapshot = [FBSnapshotTreeDouble type:type label:label children:children];
  snapshot.identifier = label;
  snapshot.frame = frame;
  snapshot.additionalAttributes[FB_XCAXAIsElementAttribute] = @YES;
  snapshot.additionalAttributes[FB_XCAXAIsVisibleAttribute] = @YES;
  snapshot.additionalAttributes[FB_XCAXACustomActionsAttribute] = @"Custom Action 1,Custom Action 2";
  return snapshot;
}

- (FBSnapshotTreeDouble *)sampleTree
{
  FBSnapshotTreeDouble *button = [self snapshotWithType:XCUIElementTypeButton label:@"Button"
                                                  frame:CGRectMake(10, 20, 100, 40) children:nil];
  FBSnapshotTreeDouble *text = [self snapshotWithType:XCUIElementTypeStaticText label:@"Label"
                                                frame:CGRectMake(10, 80, 100, 20) children:nil];
  FBSnapshotTreeDouble *group = [self snapshotWithType:XCUIElementTypeOther label:@"Group"
                                                 frame:CGRectMake(0, 10, 200, 200) children:@[button, text]];
  return [self snapshotWithType:XCUIElementTypeWindow label:@"Root"
                          frame:CGRectMake(0, 0, 390, 844) children:@[group]];
}

- (void)visitNodes:(NSDictionary *)tree block:(void (^)(NSDictionary *node))block
{
  block(tree);
  for (NSDictionary *child in tree[@"children"]) {
    [self visitNodes:child block:block];
  }
}

- (NSDictionary *)findNodeNamed:(NSString *)name inTree:(NSDictionary *)tree
{
  __block NSDictionary *result = nil;
  [self visitNodes:tree block:^(NSDictionary *node) {
    if (nil == result && [node[@"name"] isEqual:name]) {
      result = node;
    }
  }];
  return result;
}

- (void)testJSONGeometryUsesDisplayCounterpart
{
  FBSnapshotTreeDouble *button = [self snapshotWithType:XCUIElementTypeButton label:@"Alerts"
                                                  frame:CGRectMake(10, 20, 100, 40) children:nil];
  FBSnapshotTreeDouble *window = [self snapshotWithType:XCUIElementTypeWindow label:@"Window"
                                                  frame:CGRectMake(0, 0, 390, 844) children:nil];
  FBDisplaySnapshotMap *matches = [NSMapTable strongToStrongObjectsMapTable];
  [matches setObject:window forKey:button];

  NSDictionary *node = [XCUIApplication dictionaryForElement:button displaySnapshots:matches recursive:NO excludedAttributes:nil];
  FBXCElementSnapshotWrapper *geometry = [FBXCElementSnapshotWrapper ensureWrapped:window];
  XCTAssertEqualObjects(node[@"rect"], geometry.wdRect);
  XCTAssertEqualObjects(node[@"rect"], (@{@"x": @0, @"y": @0, @"width": @390, @"height": @844}));
  XCTAssertEqualObjects(node[@"frame"], NSStringFromCGRect(geometry.wdFrame));
  XCTAssertEqualObjects(node[@"nativeFrame"], NSStringFromCGRect(CGRectMake(10, 20, 100, 40)));

  // Without a counterpart the node's own geometry is used
  NSDictionary *own = [XCUIApplication dictionaryForElement:button displaySnapshots:nil recursive:NO excludedAttributes:nil];
  XCTAssertEqualObjects(own[@"rect"], (@{@"x": @10, @"y": @20, @"width": @100, @"height": @40}));
  XCTAssertEqualObjects(own[@"frame"], NSStringFromCGRect(CGRectMake(10, 20, 100, 40)));
  XCTAssertEqualObjects(own[@"nativeFrame"], node[@"nativeFrame"]);
}

- (void)testApplicationTreeAttributesFiltering
{
  FBSnapshotTreeDouble *root = [self sampleTree];
  NSDictionary *full = [XCUIApplication dictionaryForElement:root displaySnapshots:nil recursive:YES excludedAttributes:nil];
  __block NSUInteger nodesCount = 0;
  [self visitNodes:full block:^(NSDictionary *node) {
    nodesCount++;
    XCTAssertNotNil(node[@"isVisible"], @"'isVisible' must be present without exclusions");
  }];
  XCTAssertEqual(nodesCount, 4u);

  NSDictionary *filtered = [XCUIApplication dictionaryForElement:root
                                                displaySnapshots:nil
                                                       recursive:YES
                                              excludedAttributes:[NSSet setWithObject:@"visible"]];
  nodesCount = 0;
  [self visitNodes:filtered block:^(NSDictionary *node) {
    nodesCount++;
    XCTAssertNil(node[@"isVisible"], @"'isVisible' must be excluded from every node");
    for (NSString *key in @[@"isEnabled", @"isAccessible", @"isNativeAccessibilityElement", @"isFocused",
                            @"traits", @"nativeFrame", @"customActions", @"frame", @"rect", @"type", @"name"]) {
      XCTAssertTrue([node.allKeys containsObject:key], @"'%@' must remain", key);
    }
  }];
  XCTAssertEqual(nodesCount, 4u);
}

- (void)testCustomActionsInJSONTree
{
  FBSnapshotTreeDouble *root = [self sampleTree];
  NSDictionary *tree = [XCUIApplication dictionaryForElement:root displaySnapshots:nil recursive:YES excludedAttributes:nil];
  __block NSUInteger nodesCount = 0;
  __block NSUInteger customActionsCount = 0;
  [self visitNodes:tree block:^(NSDictionary *node) {
    nodesCount++;
    if (nil != node[@"customActions"]) {
      customActionsCount++;
    }
  }];
  XCTAssertEqual(nodesCount, 4u);
  XCTAssertEqual(customActionsCount, nodesCount);
  XCTAssertEqualObjects([self findNodeNamed:@"Button" inTree:tree][@"customActions"], @"Custom Action 1,Custom Action 2");

  tree = [XCUIApplication dictionaryForElement:root
                              displaySnapshots:nil
                                     recursive:YES
                            excludedAttributes:[NSSet setWithObject:@"customActions"]];
  XCTAssertNotNil([self findNodeNamed:@"Button" inTree:tree]);
  nodesCount = 0;
  customActionsCount = 0;
  [self visitNodes:tree block:^(NSDictionary *node) {
    nodesCount++;
    if (nil != node[@"customActions"]) {
      customActionsCount++;
    }
  }];
  XCTAssertEqual(nodesCount, 4u);
  XCTAssertEqual(customActionsCount, 0u);
}

- (void)testAccessibilityTreeRectInclusion
{
  FBSnapshotTreeDouble *button = [self snapshotWithType:XCUIElementTypeButton label:@"Button"
                                                  frame:CGRectMake(10, 20, 100, 40) children:nil];
  FBSnapshotTreeDouble *text = [self snapshotWithType:XCUIElementTypeStaticText label:@"Label"
                                                frame:CGRectMake(10, 80, 100, 20) children:nil];
  FBSnapshotTreeDouble *hidden = [self snapshotWithType:XCUIElementTypeButton label:@"Hidden"
                                                  frame:CGRectMake(0, 0, 50, 50) children:nil];
  hidden.additionalAttributes[FB_XCAXAIsVisibleAttribute] = @NO;

  FBSnapshotTreeDouble *container = [self snapshotWithType:XCUIElementTypeOther label:@"Container"
                                                     frame:CGRectMake(0, 10, 200, 200)
                                                  children:@[button, text, hidden]];
  container.additionalAttributes[FB_XCAXAIsElementAttribute] = @NO;

  FBSnapshotTreeDouble *root = [self snapshotWithType:XCUIElementTypeWindow label:@"Root"
                                                frame:CGRectMake(0, 0, 390, 844)
                                             children:@[container]];
  root.additionalAttributes[FB_XCAXAIsElementAttribute] = @NO;

  NSDictionary *rawTree = [XCUIApplication accessibilityInfoForElement:(id<FBXCElementSnapshot>)root
                                                      displaySnapshots:nil];
  XCTAssertNotNil(rawTree);
  XCTAssertNil([self findNodeNamed:@"Hidden" inTree:rawTree]);
  XCTAssertEqualObjects(rawTree[@"rect"], (@{@"x": @0, @"y": @0, @"width": @390, @"height": @844}));
  XCTAssertEqualObjects([self findNodeNamed:@"Container" inTree:rawTree][@"rect"],
                        (@{@"x": @0, @"y": @10, @"width": @200, @"height": @200}));
  XCTAssertEqualObjects([self findNodeNamed:@"Button" inTree:rawTree][@"rect"],
                        (@{@"x": @10, @"y": @20, @"width": @100, @"height": @40}));
  XCTAssertEqualObjects([self findNodeNamed:@"Label" inTree:rawTree][@"rect"],
                        (@{@"x": @10, @"y": @80, @"width": @100, @"height": @20}));

  FBSnapshotTreeDouble *containerCounterpart = [self snapshotWithType:XCUIElementTypeOther label:@"Container"
                                                                frame:CGRectMake(400, 10, 200, 200)
                                                             children:nil];
  FBDisplaySnapshotMap *displaySnapshots = [NSMapTable strongToStrongObjectsMapTable];
  [displaySnapshots setObject:(id<FBXCElementSnapshot>)containerCounterpart
                       forKey:(id<FBXCElementSnapshot>)container];

  NSDictionary *displayTree = [XCUIApplication accessibilityInfoForElement:(id<FBXCElementSnapshot>)root
                                                          displaySnapshots:displaySnapshots];
  NSDictionary *sourceTree = [XCUIApplication dictionaryForElement:(id<FBXCElementSnapshot>)root
                                                  displaySnapshots:displaySnapshots
                                                         recursive:YES
                                                excludedAttributes:nil];
  XCTAssertNotNil(displayTree);
  XCTAssertNil([self findNodeNamed:@"Hidden" inTree:displayTree]);
  XCTAssertEqualObjects([self findNodeNamed:@"Container" inTree:displayTree][@"rect"],
                        (@{@"x": @400, @"y": @10, @"width": @200, @"height": @200}));
  [self visitNodes:displayTree block:^(NSDictionary *node) {
    XCTAssertNotNil(node[@"rect"], @"'rect' must be present");
    NSDictionary *sourceNode = [self findNodeNamed:node[@"name"] inTree:sourceTree];
    XCTAssertEqualObjects(node[@"rect"], sourceNode[@"rect"],
                          @"'rect' must match /source for '%@'", node[@"name"]);
  }];
}

- (void)testAccessibilityTreeGeometryUsesDisplayCounterpart
{
  FBSnapshotTreeDouble *button = [self snapshotWithType:XCUIElementTypeButton label:@"Alerts"
                                                  frame:CGRectMake(10, 20, 100, 40) children:nil];
  FBSnapshotTreeDouble *window = [self snapshotWithType:XCUIElementTypeWindow label:@"Window"
                                                  frame:CGRectMake(0, 0, 390, 844) children:nil];
  FBDisplaySnapshotMap *matches = [NSMapTable strongToStrongObjectsMapTable];
  [matches setObject:(id<FBXCElementSnapshot>)window
              forKey:(id<FBXCElementSnapshot>)button];

  NSDictionary *rawNode = [XCUIApplication accessibilityInfoForElement:(id<FBXCElementSnapshot>)button
                                                      displaySnapshots:nil];
  XCTAssertEqualObjects(rawNode[@"rect"], (@{@"x": @10, @"y": @20, @"width": @100, @"height": @40}));

  NSDictionary *accessibleNode = [XCUIApplication accessibilityInfoForElement:(id<FBXCElementSnapshot>)button
                                                             displaySnapshots:matches];
  XCTAssertEqualObjects(accessibleNode[@"rect"], (@{@"x": @0, @"y": @0, @"width": @390, @"height": @844}));
}

- (void)testAccessibilityTreeVisibilityUsesDisplayCounterpartAndSkipsNonAccessible
{
  FBSnapshotTreeDouble *hiddenButton = [self snapshotWithType:XCUIElementTypeButton label:@"HiddenRaw"
                                                        frame:CGRectMake(10, 20, 100, 40) children:nil];
  hiddenButton.additionalAttributes[FB_XCAXAIsVisibleAttribute] = @NO;

  FBSnapshotTreeDouble *visibleButton = [self snapshotWithType:XCUIElementTypeButton label:@"VisibleRaw"
                                                         frame:CGRectMake(10, 80, 100, 40) children:nil];

  FBSnapshotTreeDouble *container = [self snapshotWithType:XCUIElementTypeOther label:@"Container"
                                                     frame:CGRectMake(0, 0, 390, 844)
                                                  children:@[hiddenButton, visibleButton]];
  container.additionalAttributes[FB_XCAXAIsElementAttribute] = @NO;

  FBVisibilityCountingSnapshotWrapper *containerWrapper = [FBVisibilityCountingSnapshotWrapper ensureWrapped:(id<FBXCElementSnapshot>)container];
  containerWrapper.stubbedVisible = YES;

  FBSnapshotTreeDouble *visibleCounterpart = [self snapshotWithType:XCUIElementTypeButton label:@"HiddenRaw"
                                                              frame:CGRectMake(400, 20, 100, 40) children:nil];
  FBVisibilityCountingSnapshotWrapper *visibleCounterpartWrapper = [FBVisibilityCountingSnapshotWrapper ensureWrapped:(id<FBXCElementSnapshot>)visibleCounterpart];
  visibleCounterpartWrapper.stubbedVisible = YES;

  FBSnapshotTreeDouble *hiddenCounterpart = [self snapshotWithType:XCUIElementTypeButton label:@"VisibleRaw"
                                                             frame:CGRectMake(400, 80, 100, 40) children:nil];
  FBVisibilityCountingSnapshotWrapper *hiddenCounterpartWrapper = [FBVisibilityCountingSnapshotWrapper ensureWrapped:(id<FBXCElementSnapshot>)hiddenCounterpart];
  hiddenCounterpartWrapper.stubbedVisible = NO;

  FBDisplaySnapshotMap *matches = [NSMapTable strongToStrongObjectsMapTable];
  [matches setObject:(id<FBXCElementSnapshot>)containerWrapper
              forKey:(id<FBXCElementSnapshot>)containerWrapper];
  [matches setObject:(id<FBXCElementSnapshot>)visibleCounterpartWrapper
              forKey:(id<FBXCElementSnapshot>)hiddenButton];
  [matches setObject:(id<FBXCElementSnapshot>)hiddenCounterpartWrapper
              forKey:(id<FBXCElementSnapshot>)visibleButton];

  // Without displaySnapshots, raw visibility applies
  NSDictionary *rawTree = [XCUIApplication accessibilityInfoForElement:(id<FBXCElementSnapshot>)containerWrapper
                                                      displaySnapshots:nil];
  XCTAssertNotNil(rawTree);
  XCTAssertNil([self findNodeNamed:@"HiddenRaw" inTree:rawTree]);
  XCTAssertNotNil([self findNodeNamed:@"VisibleRaw" inTree:rawTree]);
  XCTAssertEqual(containerWrapper.visibilityQueryCount, 0u);

  // With displaySnapshots, counterpart visibility and rect both apply (matching /source)
  NSDictionary *displayTree = [XCUIApplication accessibilityInfoForElement:(id<FBXCElementSnapshot>)containerWrapper
                                                          displaySnapshots:matches];
  XCTAssertNotNil(displayTree);
  NSDictionary *promotedNode = [self findNodeNamed:@"HiddenRaw" inTree:displayTree];
  XCTAssertNotNil(promotedNode);
  XCTAssertEqualObjects(promotedNode[@"rect"], (@{@"x": @400, @"y": @20, @"width": @100, @"height": @40}));
  XCTAssertNil([self findNodeNamed:@"VisibleRaw" inTree:displayTree]);
  XCTAssertEqual(containerWrapper.visibilityQueryCount, 0u);
  XCTAssertEqual(visibleCounterpartWrapper.visibilityQueryCount, 1u);
  XCTAssertEqual(hiddenCounterpartWrapper.visibilityQueryCount, 1u);
}

@end
