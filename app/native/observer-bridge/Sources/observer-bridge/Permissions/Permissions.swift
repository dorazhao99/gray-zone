import ApplicationServices
import CoreGraphics
import Foundation

func isAccessibilityTrusted() -> Bool {
    AXIsProcessTrusted()
}

func screenCapturePermissionStatus() -> String {
    CGPreflightScreenCaptureAccess() ? "granted" : "denied"
}
