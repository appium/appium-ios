#import <UIKit/UIKit.h>

/// Records UIKit touch events and control callbacks for W3C action tests.
@interface FBInputEventsViewController : UIViewController
/// Pass YES for Gesture Timing or NO for Touch Event Recorder.
- (instancetype)initWithTiming:(BOOL)timing;
@end
