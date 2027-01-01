#import "FBW3CTouchStream.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

#import <dlfcn.h>

#import "FBGestureCoordinateContext.h"
#import "FBW3CDigitizer.h"
#import "FBW3CPen.h"
#import "FBXCTestDaemonsProxy.h"
#import "XCPointerEvent.h"
#import "XCPointerEventPath.h"
#import "XCSynthesizedEventRecord.h"
#import "XCUIScreen.h"

@implementation FBTouchStep
@end

// Compose a single timeline for XCTest. With separate paths, XCTest can
// briefly press and release a later finger before its scheduled down.
// https://github.com/appium/appium-ios/pull/360#issuecomment-8133404667
@protocol FBTouchStream <NSObject>
+ (instancetype)eventStreamWithEventActions:(void (^)(id<FBTouchStream>))actions;
- (CGSize)screenSize;
- (void)advanceTime:(NSTimeInterval)duration;
- (void)touchDown:(CGPoint)point;
- (void)liftUp:(CGPoint)point;
- (void)moveToPoints:(CGPoint *)points touchCount:(NSUInteger)count duration:(NSTimeInterval)duration;
- (void)touchDownAtPoints:(CGPoint *)points touchCount:(NSUInteger)count;
- (void)liftUpAtPoints:(CGPoint *)points touchCount:(NSUInteger)count;
- (void)liftUpActivePointsByIndex:(NSArray<NSNumber *> *)indexes;
- (NSArray *)events;
- (NSData *)dataRepresentation;
@end

static Class<FBTouchStream> FBTouchStreamClass(void)
{
  if (@available(iOS 17.0, *)) {
    static Class stream;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
      // NSBundle can miss the executable on the iOS 27.0 simulator.
      dlopen("/System/Library/PrivateFrameworks/Recap.framework/Recap", RTLD_LAZY);
      Class cls = NSClassFromString(@"RCPSyntheticEventStream");
      if ([cls respondsToSelector:@selector(eventStreamWithEventActions:)]
          && [cls instancesRespondToSelector:@selector(screenSize)]
          && [cls instancesRespondToSelector:@selector(advanceTime:)]
          && [cls instancesRespondToSelector:@selector(dataRepresentation)]
          && [XCSynthesizedEventRecord instancesRespondToSelector:@selector(initWithName:displayID:interfaceOrientation:)]
          && [XCPointerEventPath instancesRespondToSelector:@selector(initForEventStream:frame:speed:)]) {
        stream = cls;
      }
    });
    return stream;
  }
  return Nil;
}

// Single-contact holds and Pencil strokes use different selectors from chords.
static BOOL FBSupportsSingleContact(Class cls)
{
  return [cls instancesRespondToSelector:@selector(touchDown:)]
    && [cls instancesRespondToSelector:@selector(liftUp:)];
}

static XCSynthesizedEventRecord *FBTouchStreamRecord(XCUIScreen *screen,
                                                     void (^compose)(id<FBTouchStream>, CGAffineTransform),
                                                     BOOL (^prepare)(id<FBTouchStream>))
{
  Class<FBTouchStream> cls = FBTouchStreamClass();
  if (!cls) {
    return nil;
  }
  // XCUICoordinate.screenPoint already uses portrait screen coordinates.
  // The stream can still report the cover size on an open Duo. Normalize
  // against the selected panel, then play in its full portrait frame.
  CGSize pixels = screen.bounds.size;
  CGFloat scale = screen.scale;
  if (scale <= 0 || pixels.width <= 0 || pixels.height <= 0) {
    return nil;
  }
  CGSize target = CGSizeMake(MIN(pixels.width, pixels.height) / scale, MAX(pixels.width, pixels.height) / scale);
  __block BOOL composed = NO;
  id<FBTouchStream> stream = [cls eventStreamWithEventActions:^(id<FBTouchStream> composer) {
    CGSize size = composer.screenSize;
    if (size.width <= 0 || size.height <= 0) {
      return;
    }
    CGAffineTransform transform = CGAffineTransformMakeScale(size.width / target.width, size.height / target.height);
    compose(composer, transform);
    composed = YES;
  }];
  if (!composed || (prepare && !prepare(stream))) {
    return nil;
  }
  NSData *data = stream.dataRepresentation;
  if (data.length == 0) {
    return nil;
  }
  XCPointerEventPath *path = [[XCPointerEventPath alloc] initForEventStream:data
                                                                    frame:(CGRect){CGPointZero, target}
                                                                    speed:1];
  if (!path) {
    return nil;
  }
  XCSynthesizedEventRecord *result = [[XCSynthesizedEventRecord alloc] initWithName:@"W3C touch stream"
                                                                         displayID:(unsigned long long)screen.displayID
                                                              interfaceOrientation:UIInterfaceOrientationPortrait];
  [result addPointerEventPath:path];
  return result;
}

const FBW3CDigitizer *FBW3CDigitizerFunctions(void)
{
  static FBW3CDigitizer hid;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    hid.children = (__typeof__(hid.children))dlsym(RTLD_DEFAULT, "IOHIDEventGetChildren");
    hid.eventType = (__typeof__(hid.eventType))dlsym(RTLD_DEFAULT, "IOHIDEventGetType");
    hid.integer = (__typeof__(hid.integer))dlsym(RTLD_DEFAULT, "IOHIDEventGetIntegerValue");
    hid.setInteger = (__typeof__(hid.setInteger))dlsym(RTLD_DEFAULT, "IOHIDEventSetIntegerValue");
    hid.scalar = (__typeof__(hid.scalar))dlsym(RTLD_DEFAULT, "IOHIDEventGetFloatValue");
    hid.timestamp = (__typeof__(hid.timestamp))dlsym(RTLD_DEFAULT, "IOHIDEventGetTimeStamp");
    hid.removeEvent = (__typeof__(hid.removeEvent))dlsym(RTLD_DEFAULT, "IOHIDEventRemoveEvent");
    hid.appendEvent = (__typeof__(hid.appendEvent))dlsym(RTLD_DEFAULT, "IOHIDEventAppendEvent");
    hid.createStylus = (__typeof__(hid.createStylus))dlsym(RTLD_DEFAULT, "IOHIDEventCreateDigitizerStylusEventWithPolarOrientation");
  });
  return hid.children && hid.eventType && hid.integer ? &hid : NULL;
}

@protocol FBRecapEvent <NSObject>
- (CFTypeRef)hidEvent;
@end

// Only touch the local recording before serialization. Keep the ordinary
// XCTest paths if either framework reports an unfamiliar event layout.
static BOOL FBPreserveTouchIDs(id<FBTouchStream> stream, NSArray<FBTouchStep *> *steps)
{
  const FBW3CDigitizer *hid = FBW3CDigitizerFunctions();
  if (!hid || !hid->setInteger || ![stream respondsToSelector:@selector(events)]) {
    return NO;
  }
  NSArray *events = stream.events;
  if (events.count != steps.count) {
    return NO;
  }
  NSMutableArray<NSNumber *> *slots = [NSMutableArray array];
  NSMutableArray<NSNumber *> *active = [NSMutableArray array];
  for (NSUInteger i = 0; i < steps.count; i++) {
    FBTouchStep *step = steps[i];
    id<FBRecapEvent> event = events[i];
    CFTypeRef parent = [event respondsToSelector:@selector(hidEvent)] ? event.hidEvent : NULL;
    CFArrayRef points = parent && hid->eventType(parent) == FBDigitizer ? hid->children(parent) : NULL;
    NSUInteger count = active.count + (step.lift ? 0 : step.points.count);
    if (!points || (step.lift && step.liftIndexes.count != step.points.count)
        || CFArrayGetCount(points) != (CFIndex)count) {
      return NO;
    }
    for (NSUInteger j = 0; j < count; j++) {
      CFTypeRef point = CFArrayGetValueAtIndex(points, (CFIndex)j);
      if (hid->eventType(point) != FBDigitizer
          || hid->integer(point, FBDigitizerTouch) != ([step.liftIndexes containsIndex:j] ? 0 : 1)) {
        return NO;
      }
      CFIndex index = hid->integer(point, FBDigitizerIndex);
      if (index <= 0 || hid->integer(point, FBDigitizerIdentity) != index) {
        return NO;
      }
      if (j == slots.count) {
        // The fifth ID can wrap to 1. Learn each slot from its first press.
        if (step.lift || [slots containsObject:@(index)]) {
          return NO;
        }
        [slots addObject:@(index)];
        [active addObject:@(index)];
      } else if (slots[j].integerValue != index) {
        return NO;
      }
      CFIndex stable = active[j].integerValue;
      if (stable != index) {
        hid->setInteger(point, FBDigitizerIndex, stable);
        hid->setInteger(point, FBDigitizerIdentity, stable);
        if (hid->integer(point, FBDigitizerIndex) != stable || hid->integer(point, FBDigitizerIdentity) != stable) {
          return NO;
        }
      }
    }
    NSIndexSet *lifts = step.liftIndexes;
    if (lifts) {
      [active removeObjectsAtIndexes:lifts];
      if (active.count == 0) {
        // A new group can reuse slots only after the last finger lifts.
        [slots removeAllObjects];
      }
    }
  }
  return active.count == 0;
}

// Check the whole sequence before passing any points to Recap. Separate
// down ticks can share the same set of active fingers.
static BOOL FBValidTouchSteps(NSArray<FBTouchStep *> *steps)
{
  NSUInteger active = 0;
  BOOL indexed = steps.lastObject.liftIndexes != nil;
  NSTimeInterval lastOffset = 0;
  for (FBTouchStep *step in steps) {
    NSUInteger count = step.points.count;
    if (!count || !isfinite(step.offset) || step.offset < lastOffset
        || (step.lift ? count > active : count > FBMaxStreamFingers - active)) {
      return NO;
    }
    // Either all lifts use active indices or all use coordinates.
    if (indexed && step.lift) {
      if (step.liftIndexes.count != count || step.liftIndexes.lastIndex >= active) {
        return NO;
      }
    } else if (step.liftIndexes) {
      return NO;
    }
    active = step.lift ? active - count : active + count;
    lastOffset = step.offset;
  }
  return steps.count > 0 && active == 0;
}

@interface FBW3CTouchStream ()
@property (nonatomic) XCUIScreen *screen;
@property (nonatomic) id proxy;
@end

@implementation FBW3CTouchStream

+ (nullable instancetype)streamForContext:(FBGestureCoordinateContext *)context
{
  // The stream uses the main display's point dimensions. An iPad can
  // enumerate additional screens even with the app on its main screen.
  // Single-display commands already checked the display at validation.
  if (!FBTouchStreamClass() || (context.usesWindowCoordinates
      && context.screen.displayID != XCUIScreen.mainScreen.displayID)) {
    return nil;
  }
  id proxy = FBXCTestDaemonsProxy.eventSynthesisProxy;
  if (!proxy) {
    return nil;
  }
  FBW3CTouchStream *player = [self new];
  player.screen = context.screen;
  player.proxy = proxy;
  return player;
}

- (nullable XCSynthesizedEventRecord *)recordForHold:(NSArray<XCPointerEventPath *> *)paths
{
  if (paths.count < 2 || !FBSupportsSingleContact(FBTouchStreamClass())) {
    return nil;
  }
  return FBTouchStreamRecord(self.screen, ^(id<FBTouchStream> composer, CGAffineTransform transform) {
    XCPointerEvent *start = paths.firstObject.pointerEvents.firstObject;
    CGPoint held = CGPointApplyAffineTransform(start.coordinate, transform);
    [composer advanceTime:start.offset];
    [composer touchDown:held];
    NSTimeInterval previous = start.offset;
    for (NSUInteger i = 1; i < paths.count; i++) {
      XCPointerEvent *down = paths[i].pointerEvents.firstObject;
      CGPoint point = CGPointApplyAffineTransform(down.coordinate, transform);
      [composer advanceTime:down.offset - previous];
      [composer touchDown:point];
      [composer advanceTime:paths[i].maximumOffset - down.offset];
      [composer liftUp:point];
      previous = paths[i].maximumOffset;
    }
    [composer advanceTime:paths.firstObject.maximumOffset - previous];
    [composer liftUp:held];
  }, nil);
}

- (nullable XCSynthesizedEventRecord *)recordForPenSamples:(NSArray<FBW3CPenSample *> *)samples
                                             orientation:(UIInterfaceOrientation)orientation
{
  Class cls = FBTouchStreamClass();
  if (UIDevice.currentDevice.userInterfaceIdiom != UIUserInterfaceIdiomPad || !samples.count
      || !FBSupportsSingleContact(cls)
      || ![cls instancesRespondToSelector:@selector(moveToPoints:touchCount:duration:)]
      || ![cls instancesRespondToSelector:@selector(events)]) {
    return nil;
  }
  return FBTouchStreamRecord(self.screen, ^(id<FBTouchStream> composer, CGAffineTransform transform) {
    NSTimeInterval previous = 0;
    for (FBW3CPenSample *sample in samples) {
      CGPoint point = CGPointApplyAffineTransform(sample.point, transform);
      [composer advanceTime:sample.offset - previous];
      switch (sample.phase) {
        case FBPenDown:
          [composer touchDown:point];
          break;
        case FBPenMove:
          [composer moveToPoints:&point touchCount:1 duration:0];
          break;
        case FBPenUp:
          [composer liftUp:point];
          break;
        default:
          return;
      }
      previous = sample.offset;
    }
  }, ^BOOL(id<FBTouchStream> stream) {
    NSArray *events = stream.events;
    if (events.count != samples.count) {
      return NO;
    }
    for (NSUInteger i = 0; i < events.count; i++) {
      id<FBRecapEvent> event = events[i];
      CFTypeRef parent = [event respondsToSelector:@selector(hidEvent)] ? event.hidEvent : NULL;
      if (!parent || ![samples[i] applyToDigitizerEvent:parent orientation:orientation]) {
        return NO;
      }
    }
    return YES;
  });
}

- (nullable XCSynthesizedEventRecord *)recordForSteps:(NSArray<FBTouchStep *> *)steps
{
  Class cls = FBTouchStreamClass();
  if (!FBValidTouchSteps(steps) || ![cls instancesRespondToSelector:@selector(touchDownAtPoints:touchCount:)]
      || ![cls instancesRespondToSelector:@selector(liftUpAtPoints:touchCount:)]) {
    return nil;
  }
  BOOL (^prepare)(id<FBTouchStream>) = nil;
  if (steps.lastObject.liftIndexes) {
    if (![cls instancesRespondToSelector:@selector(liftUpActivePointsByIndex:)]) {
      return nil;
    }
    prepare = ^BOOL(id<FBTouchStream> stream) {
      return FBPreserveTouchIDs(stream, steps);
    };
  }
  return FBTouchStreamRecord(self.screen, ^(id<FBTouchStream> composer, CGAffineTransform transform) {
    NSTimeInterval previous = 0;
    FBTouchStep *last = nil;
    NSUInteger active = 0;
    for (FBTouchStep *step in steps) {
      NSUInteger count = step.points.count;
      CGPoint points[FBMaxStreamFingers];
      for (NSUInteger i = 0; i < count; i++) {
        points[i] = CGPointApplyAffineTransform(step.points[i].CGPointValue, transform);
      }
      NSTimeInterval delay = step.offset - previous;
      // A long silent interval can end a press early. Sample the same
      // positions just before lift, only for a fully synchronized hold.
      if (step.lift && !last.lift && active == count && delay > 0.25
          && [last.points isEqualToArray:step.points]
          && [composer respondsToSelector:@selector(moveToPoints:touchCount:duration:)]) {
        const NSTimeInterval sampleBeforeLift = 0.03;
        [composer advanceTime:delay - sampleBeforeLift];
        [composer moveToPoints:points touchCount:count duration:0];
        delay = sampleBeforeLift;
      }
      [composer advanceTime:delay];
      if (step.lift) {
        if (step.liftIndexes) {
          NSMutableArray *indexes = [NSMutableArray arrayWithCapacity:count];
          [step.liftIndexes enumerateIndexesUsingBlock:^(NSUInteger index, BOOL *stop) {
            [indexes addObject:@(index)];
          }];
          [composer liftUpActivePointsByIndex:indexes];
        } else {
          [composer liftUpAtPoints:points touchCount:count];
        }
        active -= count;
      } else {
        [composer touchDownAtPoints:points touchCount:count];
        active += count;
      }
      previous = step.offset;
      last = step;
    }
  }, prepare);
}

- (BOOL)dispatchRecord:(XCSynthesizedEventRecord *)stream error:(NSError **)error
{
  // The high-level synthesizer rejects a target frame. Send the
  // stream to XCTest directly and never replay on a dispatch error.
  return [FBXCTestDaemonsProxy synthesizeEventWithRecord:stream proxy:self.proxy confirmationInterval:1 error:error];
}

@end

#endif
