#import "FBW3CPen.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

#import <dlfcn.h>

#import "FBMacros.h"
#import "FBW3CActionsHelpers.h"
#import "FBW3CPointerItems.h"

// Bound the expanded recording even when a client supplies a very large duration.
static const NSUInteger FBMaxPenSamples = 4096;

@interface FBW3CPenSample ()
@property (nonatomic) double altitude;
@property (nonatomic) double azimuth;
@property (nonatomic) double twist;
@property (nonatomic) double pressure;
@end

@implementation FBW3CPenSample

// https://www.w3.org/TR/pointerevents3/#converting-between-tiltx-tilty-and-altitudeangle-azimuthangle
- (void)setTiltX:(NSInteger)x tiltY:(NSInteger)y
{
  if (labs(x) == 90 || labs(y) == 90) {
    _altitude = 0;
    if (x == 0) {
      _azimuth = y > 0 ? M_PI_2 : 3 * M_PI_2;
    } else {
      _azimuth = y == 0 && x < 0 ? M_PI : 0;
    }
    return;
  }
  double tx = tan((double)x * M_PI / 180);
  double ty = tan((double)y * M_PI / 180);
  _altitude = atan2(1, hypot(tx, ty));
  _azimuth = atan2(ty, tx);
  if (_azimuth < 0) {
    _azimuth += 2 * M_PI;
  }
}

- (instancetype)initWithPhase:(FBPenPhase)phase point:(CGPoint)point offset:(NSTimeInterval)offset
                   attributes:(NSDictionary *)attributes previous:(nullable FBW3CPenSample *)previous
{
  self = [super init];
  if (self) {
    _phase = phase;
    _point = point;
    _offset = offset;
    _altitude = previous ? previous.altitude : M_PI_2;
    _azimuth = previous.azimuth;
    if (attributes[@"tiltX"] || attributes[@"tiltY"]) {
      [self setTiltX:[attributes[@"tiltX"] integerValue] tiltY:[attributes[@"tiltY"] integerValue]];
    }
    if (attributes[@"altitudeAngle"]) {
      _altitude = [attributes[@"altitudeAngle"] doubleValue];
    }
    if (attributes[@"azimuthAngle"]) {
      _azimuth = [attributes[@"azimuthAngle"] doubleValue];
    }
    _twist = attributes[@"twist"] ? [attributes[@"twist"] doubleValue] * M_PI / 180 : previous.twist;
    id pressure = attributes[@"pressure"];
    _pressure = [pressure isKindOfClass:NSNumber.class] ? [pressure doubleValue] : previous.pressure;
  }
  return self;
}

+ (nullable NSArray<FBW3CPenSample *> *)samplesForItems:(NSArray<FBW3CGestureItem *> *)items error:(NSError **)error
{
  NSMutableArray<FBW3CPenSample *> *samples = [NSMutableArray array];
  FBW3CPenSample *contact = nil;
  BOOL moved = NO;
  for (FBW3CGestureItem *item in items) {
    if ([item isKindOfClass:FBPointerPauseItem.class]) {
      continue;
    }
    BOOL move = [item isKindOfClass:FBPointerMoveItem.class];
    FBPenPhase phase = FBPenMove;
    if (move) {
      moved = YES;
      if (!contact) {
        // An in-air move only positions the next stroke. Recap cannot reproduce Pencil hover.
        continue;
      }
    } else {
      if ([item.actionItem[@"button"] integerValue] != 0) {
        FBUnsupportedAction(@"Only the pen tip (button 0) is supported", error);
        return nil;
      }
      phase = [item isKindOfClass:FBPointerDownItem.class] ? FBPenDown : FBPenUp;
      if ((phase == FBPenDown && contact) || (phase == FBPenUp && !contact)) {
        continue; // Repeated down or already released.
      }
    }

    // Request one Recap event per sample so the serialized contacts can be matched
    // to their properties without relying on Recap's internal sampling frequency.
    double count = move ? MAX(1, ceil(FBMillisToSeconds(item.duration) * 60)) : 1;
    if (count > (double)(FBMaxPenSamples - samples.count)) {
      FBInvalidActionArgument(@"Pen actions exceed the limit of 4096 contact samples", error);
      return nil;
    }
    CGPoint target = phase == FBPenUp ? contact.point : item.screenPoint;
    if (!isfinite(target.x) || !isfinite(target.y)) {
      FBInvalidActionArgument(@"Cannot resolve the on-screen position of the pen", error);
      return nil;
    }
    for (NSUInteger i = 1; i <= (NSUInteger)count; i++) {
      double fraction = (double)i / count;
      CGPoint point = target;
      double time = item.offset;
      if (move) {
        point.x = contact.point.x + (target.x - contact.point.x) * fraction;
        point.y = contact.point.y + (target.y - contact.point.y) * fraction;
        time += item.duration * fraction;
      }
      [samples addObject:[[self alloc] initWithPhase:phase point:point offset:FBMillisToSeconds(time)
                                         attributes:item.actionItem previous:contact]];
    }
    contact = phase == FBPenUp ? nil : samples.lastObject;
  }
  if (contact || (moved && !samples.count)) {
    FBUnsupportedAction(contact ? @"Release the pen within the same actions request" : @"Pen hover is not supported", error);
    return nil;
  }
  return samples;
}

// Recap produces finger children. A Pencil needs a stylus child with polar
// orientation. Keep Recap's parent, timing, normalized position and identity.
// See WebKit's Tools/WebKitTestRunner/ios/HIDEventGenerator.mm.
- (BOOL)applyToDigitizerEvent:(CFTypeRef)event
{
  enum {
    Digitizer = 11, Stylus = 0, Finger = 2, TouchOption = 0x20000,
    // IOHIDEventFieldBase(kIOHIDEventTypeDigitizer) plus the field offsets.
    X = Digitizer << 16, Y = X + 1, Type = X + 4, Index = X + 5, Identity = X + 6,
    Mask = X + 7, Range = X + 8, Touch = X + 9,
  };
  static CFArrayRef (*children)(CFTypeRef);
  static uint32_t (*eventType)(CFTypeRef);
  static CFIndex (*integer)(CFTypeRef, uint32_t);
  static double (*scalar)(CFTypeRef, uint32_t);
  static uint64_t (*timestamp)(CFTypeRef);
  static void (*removeEvent)(CFTypeRef, CFTypeRef, uint32_t);
  static void (*appendEvent)(CFTypeRef, CFTypeRef, uint32_t);
  static CFTypeRef (*createStylus)(CFAllocatorRef, uint64_t, uint32_t, uint32_t, uint32_t, uint32_t,
                                   double, double, double, double, double, double, double, double,
                                   boolean_t, boolean_t, uint32_t);
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    children = (__typeof__(children))dlsym(RTLD_DEFAULT, "IOHIDEventGetChildren");
    eventType = (__typeof__(eventType))dlsym(RTLD_DEFAULT, "IOHIDEventGetType");
    integer = (__typeof__(integer))dlsym(RTLD_DEFAULT, "IOHIDEventGetIntegerValue");
    scalar = (__typeof__(scalar))dlsym(RTLD_DEFAULT, "IOHIDEventGetFloatValue");
    timestamp = (__typeof__(timestamp))dlsym(RTLD_DEFAULT, "IOHIDEventGetTimeStamp");
    removeEvent = (__typeof__(removeEvent))dlsym(RTLD_DEFAULT, "IOHIDEventRemoveEvent");
    appendEvent = (__typeof__(appendEvent))dlsym(RTLD_DEFAULT, "IOHIDEventAppendEvent");
    createStylus = (__typeof__(createStylus))dlsym(RTLD_DEFAULT, "IOHIDEventCreateDigitizerStylusEventWithPolarOrientation");
  });
  if (!children || !eventType || !integer || !scalar || !timestamp || !removeEvent || !appendEvent
      || !createStylus || eventType(event) != Digitizer) {
    return NO;
  }
  CFArrayRef points = children(event);
  if (!points || CFArrayGetCount(points) != 1) {
    return NO;
  }
  CFTypeRef finger = CFArrayGetValueAtIndex(points, 0);
  BOOL touching = self.phase != FBPenUp;
  if (eventType(finger) != Digitizer || integer(finger, Type) != Finger || integer(finger, Touch) != touching) {
    return NO;
  }
  // WebKit scales normalized pressure to 500. UIKit may still report zero force.
  // HID measures altitude from the normal and reverses the azimuth direction.
  double force = touching ? self.pressure * 500 : 0;
  CFTypeRef pen = createStylus(NULL, timestamp(finger), (uint32_t)integer(finger, Index),
                               (uint32_t)integer(finger, Identity), (uint32_t)integer(finger, Mask), 0,
                               scalar(finger, X), scalar(finger, Y), 0, force, force, self.twist,
                               M_PI_2 - self.altitude, 2 * M_PI - self.azimuth,
                               integer(finger, Range) != 0, touching, touching ? TouchOption : 0);
  if (!pen) {
    return NO;
  }
  removeEvent(event, finger, 0);
  appendEvent(event, pen, 0);
  points = children(event);
  BOOL valid = points && CFArrayGetCount(points) == 1 && CFArrayGetValueAtIndex(points, 0) == pen
    && integer(pen, Type) == Stylus && integer(pen, Touch) == touching;
  CFRelease(pen);
  return valid;
}

@end

#endif
