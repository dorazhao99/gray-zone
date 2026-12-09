import AppKit
import ApplicationServices
import Foundation

struct ResolvedSnapshotTarget {
    let target: TargetInfo
    let windowElement: AXUIElement?
}

enum TargetResolutionError: LocalizedError {
    case applicationNotFound(pid: Int32?, bundleId: String?)
    case requestedWindowNotResolved(windowId: Int, pid: pid_t)

    var errorDescription: String? {
        switch self {
        case .applicationNotFound(let pid, let bundleId):
            return "Target application not found for pid=\(pid.map(String.init) ?? "nil") bundleId=\(bundleId ?? "nil")"
        case .requestedWindowNotResolved(let windowId, let pid):
            return "Requested window id \(windowId) could not be resolved by Accessibility for pid \(pid)"
        }
    }
}

struct WindowServerInfo {
    let id: Int
    let title: String?
    let bounds: Rect?
}

func resolveTarget(_ request: SnapshotTarget?) throws -> ResolvedSnapshotTarget {
    let app: NSRunningApplication?
    if let pid = request?.pid {
        app = NSRunningApplication(processIdentifier: pid_t(pid))
    } else if let bundleId = request?.bundleId {
        app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
            .first { !$0.isTerminated }
    } else {
        app = NSWorkspace.shared.frontmostApplication
    }

    guard let app else {
        if request != nil {
            throw TargetResolutionError.applicationNotFound(pid: request?.pid, bundleId: request?.bundleId)
        }
        return ResolvedSnapshotTarget(target: TargetInfo(), windowElement: nil)
    }

    let appElement = AXUIElementCreateApplication(app.processIdentifier)
    let windowElement: AXUIElement?
    if let windowId = request?.windowId {
        guard let requested = requestedWindow(in: appElement, pid: app.processIdentifier, windowId: windowId) else {
            throw TargetResolutionError.requestedWindowNotResolved(windowId: windowId, pid: app.processIdentifier)
        }
        windowElement = requested
    } else {
        windowElement = focusedWindow(in: appElement)
    }

    return ResolvedSnapshotTarget(
        target: targetInfo(for: app, appElement: appElement, windowElement: windowElement, preferredWindowId: request?.windowId),
        windowElement: windowElement
    )
}

func frontmostTarget() -> TargetInfo {
    guard let app = NSWorkspace.shared.frontmostApplication else {
        return TargetInfo()
    }

    let appElement = AXUIElementCreateApplication(app.processIdentifier)
    let window = focusedWindow(in: appElement)
    return targetInfo(for: app, appElement: appElement, windowElement: window, preferredWindowId: nil)
}

func targetInfo(
    for app: NSRunningApplication,
    appElement: AXUIElement,
    windowElement: AXUIElement?,
    preferredWindowId: Int?
) -> TargetInfo {
    let title = windowElement.flatMap { stringAttribute($0, kAXTitleAttribute) }
    let pid = app.processIdentifier
    let axBounds = windowElement.flatMap(rectForElement)
    let serverInfo = preferredWindowId.flatMap { windowServerInfo(for: pid, windowId: $0) }
        ?? windowServerInfo(for: pid, title: title, bounds: axBounds)
    let bounds = axBounds ?? serverInfo?.bounds

    return TargetInfo(
        appName: app.localizedName,
        bundleId: app.bundleIdentifier,
        pid: pid,
        windowId: serverInfo?.id,
        windowTitle: title ?? serverInfo?.title,
        bounds: bounds
    )
}

func focusedWindow(in appElement: AXUIElement) -> AXUIElement? {
    if let window = axValue(appElement, kAXFocusedWindowAttribute) {
        return (window as! AXUIElement)
    }
    return nil
}

func requestedWindow(in appElement: AXUIElement, pid: pid_t, windowId: Int?) -> AXUIElement? {
    guard let windowId,
          let info = windowServerInfo(for: pid, windowId: windowId) else {
        return nil
    }

    for window in elementArray(axValue(appElement, kAXWindowsAttribute)) {
        if let title = info.title,
           !title.isEmpty,
           stringAttribute(window, kAXTitleAttribute) == title {
            return window
        }

        if let serverBounds = info.bounds,
           let axBounds = rectForElement(window),
           rectsApproximatelyEqual(serverBounds, axBounds) {
            return window
        }
    }

    return nil
}

func windowServerInfo(for pid: pid_t, title: String?, bounds: Rect?) -> WindowServerInfo? {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let windows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }

    let candidates = windows.compactMap { window -> WindowServerInfo? in
        guard let ownerPid = window[kCGWindowOwnerPID as String] as? NSNumber,
              ownerPid.int32Value == pid,
              let layer = window[kCGWindowLayer as String] as? NSNumber,
              layer.intValue == 0 else {
            return nil
        }

        return parseWindowServerInfo(window)
    }

    if let title, !title.isEmpty,
       let match = candidates.first(where: { $0.title == title }) {
        return match
    }

    if let bounds,
       let match = candidates.first(where: { candidate in
        guard let candidateBounds = candidate.bounds else { return false }
        return rectsApproximatelyEqual(bounds, candidateBounds)
       }) {
        return match
    }

    return title?.isEmpty == false ? nil : candidates.first
}

func windowServerInfo(for pid: pid_t, windowId: Int) -> WindowServerInfo? {
    let options: CGWindowListOption = [.optionIncludingWindow, .excludeDesktopElements]
    guard let windows = CGWindowListCopyWindowInfo(options, CGWindowID(windowId)) as? [[String: Any]] else {
        return nil
    }

    return windows.first { window in
        guard let ownerPid = window[kCGWindowOwnerPID as String] as? NSNumber else {
            return false
        }
        return ownerPid.int32Value == pid
    }.flatMap(parseWindowServerInfo)
}

func visibleWindowInventory() -> WindowInventoryResult {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]

    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let windows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        return WindowInventoryResult(
            capturedAt: formatter.string(from: Date()),
            provider: "cg-window-list",
            windows: [],
            totalWindowCount: 0
        )
    }

    var visibleWindows: [VisibleWindowInfo] = []
    for window in windows {
        guard let ownerPid = window[kCGWindowOwnerPID as String] as? NSNumber,
              let layer = window[kCGWindowLayer as String] as? NSNumber,
              layer.intValue == 0,
              let serverInfo = parseWindowServerInfo(window),
              let bounds = serverInfo.bounds,
              bounds.width > 0,
              bounds.height > 0 else {
            continue
        }

        let ownerName = window[kCGWindowOwnerName as String] as? String
        if ownerName == "Window Server" {
            continue
        }

        let pid = ownerPid.int32Value
        let app = NSRunningApplication(processIdentifier: pid_t(pid))
        visibleWindows.append(VisibleWindowInfo(
            zOrder: visibleWindows.count,
            appName: app?.localizedName ?? ownerName,
            bundleId: app?.bundleIdentifier,
            pid: pid,
            windowId: serverInfo.id,
            windowTitle: serverInfo.title,
            bounds: bounds
        ))
    }

    return WindowInventoryResult(
        capturedAt: formatter.string(from: Date()),
        provider: "cg-window-list",
        windows: visibleWindows,
        totalWindowCount: visibleWindows.count
    )
}

func parseWindowServerInfo(_ window: [String: Any]) -> WindowServerInfo? {
    guard let windowNumber = window[kCGWindowNumber as String] as? NSNumber else {
        return nil
    }

    let bounds: Rect?
    if let boundsDictionary = window[kCGWindowBounds as String] as? [String: Any],
       let x = boundsDictionary["X"] as? NSNumber,
       let y = boundsDictionary["Y"] as? NSNumber,
       let width = boundsDictionary["Width"] as? NSNumber,
       let height = boundsDictionary["Height"] as? NSNumber {
        bounds = Rect(x: x.doubleValue, y: y.doubleValue, width: width.doubleValue, height: height.doubleValue)
    } else {
        bounds = nil
    }

    return WindowServerInfo(
        id: windowNumber.intValue,
        title: window[kCGWindowName as String] as? String,
        bounds: bounds
    )
}

func rectsApproximatelyEqual(_ left: Rect, _ right: Rect) -> Bool {
    abs(left.x - right.x) <= 2
        && abs(left.y - right.y) <= 2
        && abs(left.width - right.width) <= 2
        && abs(left.height - right.height) <= 2
}
