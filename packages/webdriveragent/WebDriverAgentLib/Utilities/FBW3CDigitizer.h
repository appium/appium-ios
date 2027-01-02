#import <UIKit/UIKit.h>

#if !TARGET_OS_TV && !TARGET_OS_WATCH

// Only the fields used in Recap digitizer events.
// See WebKit's IOKitSPIIOS.h and Tools/WebKitTestRunner/ios/HIDEventGenerator.mm.
enum {
  FBDigitizer = 11,
  FBStylus = 0,
  FBFinger = 2,
  FBTransducerTouch = 0x20000,
  FBDigitizerX = FBDigitizer << 16,
  FBDigitizerY = FBDigitizerX + 1,
  FBDigitizerType = FBDigitizerX + 4,
  FBDigitizerIndex = FBDigitizerX + 5,
  FBDigitizerIdentity = FBDigitizerX + 6,
  FBDigitizerMask = FBDigitizerX + 7,
  FBDigitizerRange = FBDigitizerX + 8,
  FBDigitizerTouch = FBDigitizerX + 9,
};

typedef struct {
  CFArrayRef (*children)(CFTypeRef);
  uint32_t (*eventType)(CFTypeRef);
  CFIndex (*integer)(CFTypeRef, uint32_t);
  void (*setInteger)(CFTypeRef, uint32_t, CFIndex);
  double (*scalar)(CFTypeRef, uint32_t);
  uint64_t (*timestamp)(CFTypeRef);
  void (*removeEvent)(CFTypeRef, CFTypeRef, uint32_t);
  void (*appendEvent)(CFTypeRef, CFTypeRef, uint32_t);
  CFTypeRef (*createStylus)(CFAllocatorRef, uint64_t timestamp, uint32_t index, uint32_t identity,
                            uint32_t mask, uint32_t buttons, double x, double y, double z,
                            double pressure, double barrelPressure, double twist, double altitude,
                            double azimuth, boolean_t inRange, boolean_t touching, uint32_t options);
} FBW3CDigitizer;

/**
 * Resolve Recap's HID accessors once. Returns NULL if events cannot be read.
 * Each consumer checks its own optional write operations before editing a recording.
 */
const FBW3CDigitizer *FBW3CDigitizerFunctions(void);

#endif
