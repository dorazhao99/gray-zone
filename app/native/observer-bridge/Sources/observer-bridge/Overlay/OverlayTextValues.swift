import AppKit
import QuartzCore

struct OverlayTextValues: Equatable {
    let windowTitle: String
    let transcript: String
    let meta: String

    init(state: OverlayState) {
        windowTitle = state.target?.windowTitle ?? state.target?.bundleId ?? ""

        if state.suppressed {
            transcript = "Activity hidden for this app"
        } else if let transcriptItem = state.transcript {
            transcript = transcriptItem.label
        } else {
            transcript = state.running ? "Listening for activity..." : "Idle"
        }

        let labels = state.inputBurstCount ?? 0
        let category = state.transcript?.category.uppercased() ?? "LIVE"
        meta = "\(category) | \(activityLabelCountText(labels))"
    }
}

func layoutSignature(for state: OverlayState) -> String {
    let values = OverlayTextValues(state: state)
    return [
        values.windowTitle,
        values.transcript,
        values.meta
    ].joined(separator: "\u{1F}")
}

func iconIdentity(for target: TargetInfo?) -> String {
    if let pid = target?.pid {
        return "pid:\(pid)"
    }
    if let bundleId = target?.bundleId {
        return "bundle:\(bundleId)"
    }
    return "fallback"
}

func framesApproximatelyEqual(_ left: NSRect, _ right: NSRect) -> Bool {
    abs(left.origin.x - right.origin.x) <= 0.5 &&
        abs(left.origin.y - right.origin.y) <= 0.5 &&
        sizesApproximatelyEqual(left.size, right.size)
}

func sizesApproximatelyEqual(_ left: NSSize, _ right: NSSize) -> Bool {
    abs(left.width - right.width) <= 0.5 &&
        abs(left.height - right.height) <= 0.5
}

func appIcon(for target: TargetInfo?) -> NSImage {
    let image: NSImage?
    if let pid = target?.pid,
       let app = NSRunningApplication(processIdentifier: pid_t(pid)) {
        image = app.icon
    } else if let bundleId = target?.bundleId {
        image = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first?.icon
    } else {
        image = nil
    }

    // Return the shared icon as-is: iconView has fixed 32×32 constraints and
    // proportional scaling, so it renders at the right size without us copying
    // every representation or mutating the app's shared NSImage (the .copy()
    // existed only to guard that mutation — both are pure cost on app switch).
    let fallback = NSWorkspace.shared.icon(for: .applicationBundle)
    return image ?? fallback
}
