import AppKit
import CoreGraphics
import Foundation

private enum GuidedPermissionKind: String {
    case accessibility
    case screen
    case disk

    init?(wireValue: String) {
        switch wireValue {
        case "accessibility":
            self = .accessibility
        case "screen", "screenRecording":
            self = .screen
        case "disk", "fullDisk", "fullDiskAccess":
            self = .disk
        default:
            return nil
        }
    }

    var displayName: String {
        switch self {
        case .accessibility: return "Accessibility"
        case .screen: return "Screen Recording"
        case .disk: return "Full Disk Access"
        }
    }

    var settingsAnchor: String {
        switch self {
        case .accessibility: return "Privacy_Accessibility"
        case .screen: return "Privacy_ScreenCapture"
        case .disk: return "Privacy_AllFiles"
        }
    }

    var isGranted: Bool {
        switch self {
        case .accessibility: return isAccessibilityTrusted()
        case .screen: return screenCapturePermissionStatus() == "granted"
        case .disk: return false
        }
    }
}

@MainActor
func requestGuidedPermission(
    kind wireKind: String?,
    targetPath: String?,
    sourceRect: Rect?
) async throws -> GuidedPermissionResult {
    guard let wireKind, let kind = GuidedPermissionKind(wireValue: wireKind) else {
        throw GuidedPermissionError.unsupportedPermission(wireKind ?? "missing")
    }

    let targetBundle = try resolvePermissionTargetBundle(targetPath: targetPath)
    let wasAlreadyGranted = kind.canPreflightBeforeGuide ? kind.isGranted : false
    guidedPermissionLog(
        "request kind=\(kind.rawValue) alreadyGranted=\(wasAlreadyGranted) targetBundle=\(targetBundle.path)"
    )

    NSApp.setActivationPolicy(.accessory)
    openPrivacyPane(for: kind)
    let settingsFrame = await waitForSystemSettingsFrame(timeout: .seconds(4))

    let panel = GuidedPermissionPanelController(
        kind: kind,
        targetBundle: targetBundle,
        sourceRect: sourceRect?.cgRect,
        settingsFrame: settingsFrame
    )
    guidedPermissionLog("showing panel kind=\(kind.rawValue)")
    let outcome = await panel.run()

    let shouldProbeGrant = kind.canProbeAfterOutcome(outcome)
    let granted = shouldProbeGrant
        ? await waitForPermission(kind, timeout: outcome == "dropped" ? .seconds(12) : .seconds(2))
        : false
    guidedPermissionLog("completed kind=\(kind.rawValue) outcome=\(outcome) granted=\(granted)")
    return guidedPermissionResult(
        outcome: granted ? (wasAlreadyGranted ? "already-authorized" : "authorized") : outcome,
        targetPath: targetPath,
        targetBundle: targetBundle,
        kind: kind,
        accessibilityGranted: shouldProbeGrant && kind == .accessibility ? granted : nil
    )
}

private func guidedPermissionResult(
    outcome: String,
    targetPath: String?,
    targetBundle: URL,
    kind: GuidedPermissionKind,
    accessibilityGranted: Bool?
) -> GuidedPermissionResult {
    GuidedPermissionResult(
        accessibility: accessibilityGranted,
        screen: kind == .screen ? screenCapturePermissionStatus() : nil,
        disk: nil,
        outcome: outcome,
        targetPath: targetPath,
        targetBundlePath: targetBundle.path
    )
}

private extension GuidedPermissionKind {
    var canPreflightBeforeGuide: Bool {
        switch self {
        case .accessibility, .disk: return false
        case .screen: return true
        }
    }

    func canProbeAfterOutcome(_ outcome: String) -> Bool {
        switch self {
        case .accessibility:
            return outcome == "dropped"
        case .screen:
            return true
        case .disk:
            return false
        }
    }
}

private func guidedPermissionLog(_ message: String) {
    FileHandle.standardError.write(Data("[guided-permissions] \(message)\n".utf8))
}

private enum GuidedPermissionError: LocalizedError {
    case unsupportedPermission(String)
    case targetBundleNotFound(String?)

    var errorDescription: String? {
        switch self {
        case .unsupportedPermission(let kind):
            return "Unsupported guided permission kind: \(kind)"
        case .targetBundleNotFound(let path):
            return "Could not find a .app bundle to drag for \(path ?? "the current process")."
        }
    }
}

private func resolvePermissionTargetBundle(targetPath: String?) throws -> URL {
    let fileManager = FileManager.default
    let candidates = [
        targetPath,
        Bundle.main.executableURL?.path,
        Bundle.main.bundleURL.path,
        CommandLine.arguments.first
    ].compactMap { $0 }

    for candidate in candidates {
        var isDirectory: ObjCBool = false
        guard fileManager.fileExists(atPath: candidate, isDirectory: &isDirectory) else { continue }
        let url = URL(fileURLWithPath: candidate).standardizedFileURL
        if url.pathExtension == "app" && isDirectory.boolValue {
            return url
        }
        if let bundle = nearestAppBundle(from: url) {
            return bundle
        }
    }

    throw GuidedPermissionError.targetBundleNotFound(targetPath)
}

func nearestAppBundle(from url: URL) -> URL? {
    var current = url.standardizedFileURL
    if !current.hasDirectoryPath {
        current.deleteLastPathComponent()
    }

    while current.path != "/" {
        if current.pathExtension == "app" {
            return current
        }
        current.deleteLastPathComponent()
    }
    return nil
}

private func openPrivacyPane(for kind: GuidedPermissionKind) {
    let urls = [
        URL(string: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?\(kind.settingsAnchor)"),
        URL(string: "x-apple.systempreferences:com.apple.preference.security?\(kind.settingsAnchor)")
    ].compactMap { $0 }

    for url in urls {
        if NSWorkspace.shared.open(url) {
            return
        }
    }
}

private func waitForPermission(_ kind: GuidedPermissionKind, timeout: Duration) async -> Bool {
    let clock = ContinuousClock()
    let deadline = clock.now + timeout

    while clock.now < deadline {
        if kind.isGranted {
            return true
        }
        try? await Task.sleep(for: .milliseconds(250))
    }
    return kind.isGranted
}

private func waitForSystemSettingsFrame(timeout: Duration) async -> CGRect? {
    let clock = ContinuousClock()
    let deadline = clock.now + timeout
    let stabilisationBudget: Duration = .milliseconds(1_200)
    var firstSeenAt: ContinuousClock.Instant?
    var lastFrame: CGRect?

    while clock.now < deadline {
        if let frame = currentSystemSettingsFrame() {
            if frame.integral == lastFrame?.integral {
                return frame
            }
            if firstSeenAt == nil {
                firstSeenAt = clock.now
            } else if let firstSeenAt, clock.now - firstSeenAt >= stabilisationBudget {
                return frame
            }
            lastFrame = frame
        } else {
            firstSeenAt = nil
            lastFrame = nil
        }
        try? await Task.sleep(for: .milliseconds(120))
    }

    return lastFrame
}

private func currentSystemSettingsFrame() -> CGRect? {
    guard let windows = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements],
        kCGNullWindowID
    ) as? [[CFString: Any]] else {
        return nil
    }

    var best: CGRect?
    for window in windows {
        guard let owner = window[kCGWindowOwnerName] as? String,
              owner == "System Settings" || owner == "System Preferences",
              let layer = window[kCGWindowLayer] as? Int,
              layer == 0,
              let bounds = window[kCGWindowBounds] as? [String: CGFloat],
              let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary),
              frame.width >= 300,
              frame.height >= 200
        else {
            continue
        }

        if best == nil || frame.width * frame.height > best!.width * best!.height {
            best = frame
        }
    }
    return best
}

@MainActor
private func activateSystemSettings() {
    let bundleIds = ["com.apple.systempreferences", "com.apple.SystemSettings"]
    for bundleId in bundleIds {
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
        guard let settings = apps.first else { continue }
        if #available(macOS 14.0, *) {
            settings.activate(from: .current, options: [])
        } else {
            settings.activate(options: [])
        }
        return
    }
}

@MainActor
private final class GuidedPermissionPanelController: NSObject, NSWindowDelegate {
    private let window: NSPanel
    private var trackingTask: Task<Void, Never>?
    private var continuation: CheckedContinuation<String, Never>?
    private var didFinish = false

    init(
        kind: GuidedPermissionKind,
        targetBundle: URL,
        sourceRect: CGRect?,
        settingsFrame: CGRect?
    ) {
        let appName = displayName(for: targetBundle)
        let content = GuidedPermissionContentView(kind: kind, targetBundle: targetBundle, appName: appName)
        let panelSize = NSSize(width: 360, height: 244)

        window = GuidedPermissionPanel(
            contentRect: NSRect(origin: .zero, size: panelSize),
            styleMask: [.nonactivatingPanel, .borderless, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        super.init()

        content.onDragEnded = { [weak self] operation in
            self?.handleDragEnded(operation)
        }
        content.onCancel = { [weak self] in self?.finish("cancelled") }

        window.delegate = self
        window.isFloatingPanel = true
        window.isMovableByWindowBackground = false
        window.hidesOnDeactivate = false
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.level = .floating
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.contentView = content
        window.setFrame(preferredPanelFrame(size: panelSize, sourceRect: sourceRect, settingsFrame: settingsFrame), display: false)
        startSettingsTracking(panelSize: panelSize, sourceRect: sourceRect)
    }

    func run() async -> String {
        window.orderFrontRegardless()
        activateSystemSettings()
        return await withCheckedContinuation { continuation in
            self.continuation = continuation
        }
    }

    func windowWillClose(_ notification: Notification) {
        finish("cancelled")
    }

    private func startSettingsTracking(panelSize: NSSize, sourceRect: CGRect?) {
        trackingTask = Task {
            var lastFrame: CGRect?
            while !Task.isCancelled {
                if let settingsFrame = await MainActor.run(body: { currentSystemSettingsFrame() }) {
                    if settingsFrame.integral != lastFrame?.integral {
                        lastFrame = settingsFrame
                        let nextFrame = preferredPanelFrame(
                            size: panelSize,
                            sourceRect: sourceRect,
                            settingsFrame: settingsFrame
                        )
                        await MainActor.run {
                            self.window.setFrame(nextFrame, display: true, animate: false)
                        }
                    }
                } else if lastFrame != nil {
                    await MainActor.run {
                        guidedPermissionLog("System Settings window disappeared; closing guide")
                        self.finish("settings-closed")
                    }
                    return
                }
                try? await Task.sleep(for: .milliseconds(8))
            }
        }
    }

    private func handleDragEnded(_ operation: NSDragOperation) {
        if operation == [] {
            guidedPermissionLog("drag ended without an accepted drop; keeping panel open")
            window.orderFrontRegardless()
            return
        }

        finish("dropped")
    }

    private func finish(_ outcome: String) {
        guard !didFinish else { return }
        didFinish = true
        trackingTask?.cancel()
        trackingTask = nil
        window.orderOut(nil)
        continuation?.resume(returning: outcome)
        continuation = nil
    }
}

@MainActor
private final class GuidedPermissionPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

@MainActor
private final class GuidedPermissionContentView: NSView {
    var onDragEnded: ((NSDragOperation) -> Void)?
    var onCancel: (() -> Void)?

    init(kind: GuidedPermissionKind, targetBundle: URL, appName: String) {
        super.init(frame: NSRect(x: 0, y: 0, width: 360, height: 244))
        wantsLayer = true
        layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        layer?.cornerRadius = 16

        let title = NSTextField(labelWithString: "Drag \(appName) into \(kind.displayName)")
        title.font = .systemFont(ofSize: 17, weight: .semibold)
        title.lineBreakMode = .byTruncatingTail
        title.translatesAutoresizingMaskIntoConstraints = false

        let message = NSTextField(wrappingLabelWithString: "Drop the app into the list in System Settings, then approve the macOS prompt if one appears.")
        message.font = .systemFont(ofSize: 13)
        message.textColor = .secondaryLabelColor
        message.translatesAutoresizingMaskIntoConstraints = false

        let dragView = DraggableBundleRowView(bundleURL: targetBundle, appName: appName)
        dragView.translatesAutoresizingMaskIntoConstraints = false
        dragView.onDragEnded = { [weak self] operation in self?.onDragEnded?(operation) }

        let cancelButton = NSButton(title: "Cancel", target: nil, action: nil)
        cancelButton.bezelStyle = .rounded
        cancelButton.target = self
        cancelButton.action = #selector(cancel)
        cancelButton.translatesAutoresizingMaskIntoConstraints = false

        addSubview(title)
        addSubview(message)
        addSubview(dragView)
        addSubview(cancelButton)

        NSLayoutConstraint.activate([
            title.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 22),
            title.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -22),
            title.topAnchor.constraint(equalTo: topAnchor, constant: 28),

            message.leadingAnchor.constraint(equalTo: title.leadingAnchor),
            message.trailingAnchor.constraint(equalTo: title.trailingAnchor),
            message.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 10),

            dragView.leadingAnchor.constraint(equalTo: title.leadingAnchor),
            dragView.trailingAnchor.constraint(equalTo: title.trailingAnchor),
            dragView.topAnchor.constraint(equalTo: message.bottomAnchor, constant: 24),
            dragView.heightAnchor.constraint(equalToConstant: 52),

            cancelButton.trailingAnchor.constraint(equalTo: title.trailingAnchor),
            cancelButton.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -18)
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    @objc private func cancel() {
        onCancel?()
    }
}

@MainActor
private final class DraggableBundleRowView: NSView, NSDraggingSource {
    var onDragEnded: ((NSDragOperation) -> Void)?

    private let bundleURL: URL
    private let iconView: NSImageView
    private let nameLabel: NSTextField
    private var mouseDownEvent: NSEvent?
    private var startedDrag = false

    init(bundleURL: URL, appName: String) {
        self.bundleURL = bundleURL

        let icon = NSWorkspace.shared.icon(forFile: bundleURL.path)
        icon.size = NSSize(width: 32, height: 32)
        iconView = NSImageView(image: icon)
        nameLabel = NSTextField(labelWithString: appName)

        super.init(frame: NSRect(x: 0, y: 0, width: 316, height: 52))
        wantsLayer = true
        layer?.backgroundColor = NSColor.controlBackgroundColor.cgColor
        layer?.borderColor = NSColor.separatorColor.cgColor
        layer?.borderWidth = 1
        layer?.cornerRadius = 9

        iconView.imageScaling = .scaleProportionallyUpOrDown
        iconView.translatesAutoresizingMaskIntoConstraints = false

        nameLabel.font = .systemFont(ofSize: 13, weight: .semibold)
        nameLabel.lineBreakMode = .byTruncatingTail
        nameLabel.translatesAutoresizingMaskIntoConstraints = false

        addSubview(iconView)
        addSubview(nameLabel)

        NSLayoutConstraint.activate([
            iconView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
            iconView.centerYAnchor.constraint(equalTo: centerYAnchor),
            iconView.widthAnchor.constraint(equalToConstant: 32),
            iconView.heightAnchor.constraint(equalToConstant: 32),

            nameLabel.leadingAnchor.constraint(equalTo: iconView.trailingAnchor, constant: 10),
            nameLabel.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -12),
            nameLabel.centerYAnchor.constraint(equalTo: centerYAnchor)
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .openHand)
    }

    override func mouseDown(with event: NSEvent) {
        mouseDownEvent = event
        startedDrag = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let mouseDownEvent, !startedDrag else { return }
        let distance = hypot(
            event.locationInWindow.x - mouseDownEvent.locationInWindow.x,
            event.locationInWindow.y - mouseDownEvent.locationInWindow.y
        )
        guard distance >= 3 else { return }
        startedDrag = true
        startDrag(with: mouseDownEvent)
    }

    override func mouseUp(with event: NSEvent) {
        mouseDownEvent = nil
        startedDrag = false
        super.mouseUp(with: event)
    }

    func draggingSession(
        _ session: NSDraggingSession,
        sourceOperationMaskFor context: NSDraggingContext
    ) -> NSDragOperation {
        .copy
    }

    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        onDragEnded?(operation)
        mouseDownEvent = nil
        startedDrag = false
    }

    private func startDrag(with event: NSEvent) {
        let item = NSDraggingItem(pasteboardWriter: bundleURL as NSURL)
        item.setDraggingFrame(bounds, contents: dragPreview())
        let session = beginDraggingSession(with: [item], event: event, source: self)
        session.animatesToStartingPositionsOnCancelOrFail = true
        session.draggingFormation = .none
    }

    private func dragPreview() -> NSImage {
        guard bounds.width > 1,
              bounds.height > 1,
              let rep = bitmapImageRepForCachingDisplay(in: bounds)
        else {
            return NSWorkspace.shared.icon(forFile: bundleURL.path)
        }
        cacheDisplay(in: bounds, to: rep)
        let image = NSImage(size: bounds.size)
        image.addRepresentation(rep)
        return image
    }
}

private func displayName(for bundleURL: URL) -> String {
    if let bundle = Bundle(url: bundleURL),
       let displayName = bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String {
        return displayName
    }
    if let bundle = Bundle(url: bundleURL),
       let name = bundle.object(forInfoDictionaryKey: "CFBundleName") as? String {
        return name
    }
    return bundleURL.deletingPathExtension().lastPathComponent
}

private func preferredPanelFrame(size: NSSize, sourceRect: CGRect?, settingsFrame: CGRect?) -> NSRect {
    if let settingsFrame {
        return dockedPanelFrame(size: size, settingsFrame: settingsFrame)
    }

    if let sourceRect {
        return constrainToVisibleScreen(NSRect(
            x: sourceRect.midX - size.width / 2,
            y: sourceRect.minY - size.height - 14,
            width: size.width,
            height: size.height
        ))
    }

    guard let screen = NSScreen.main else {
        return NSRect(x: 80, y: 80, width: size.width, height: size.height)
    }
    return NSRect(
        x: screen.visibleFrame.midX - size.width / 2,
        y: screen.visibleFrame.midY - size.height / 2,
        width: size.width,
        height: size.height
    )
}

private func dockedPanelFrame(size: NSSize, settingsFrame: CGRect) -> NSRect {
    let appKitSettings = convertCGWindowFrameToAppKit(settingsFrame)
    let screen = NSScreen.screens.first { $0.frame.intersects(appKitSettings) } ?? NSScreen.main
    let visible = screen?.visibleFrame ?? appKitSettings
    let inset: CGFloat = 16
    let preferredX = appKitSettings.maxX - size.width - inset
    let preferredY = appKitSettings.minY + inset

    return NSRect(
        x: min(max(preferredX, visible.minX + 8), visible.maxX - size.width - 8),
        y: min(max(preferredY, visible.minY + 8), visible.maxY - size.height - 8),
        width: size.width,
        height: size.height
    )
}

private func convertCGWindowFrameToAppKit(_ cgRect: CGRect) -> NSRect {
    guard let primary = NSScreen.screens.first else { return cgRect }
    let primaryHeight = primary.frame.height
    return NSRect(
        x: cgRect.origin.x,
        y: primaryHeight - cgRect.origin.y - cgRect.height,
        width: cgRect.width,
        height: cgRect.height
    )
}

private func constrainToVisibleScreen(_ frame: NSRect) -> NSRect {
    guard let screen = NSScreen.screens.first(where: { $0.visibleFrame.intersects(frame) }) ?? NSScreen.main else {
        return frame
    }

    let visible = screen.visibleFrame.insetBy(dx: 8, dy: 8)
    return NSRect(
        x: min(max(frame.minX, visible.minX), visible.maxX - frame.width),
        y: min(max(frame.minY, visible.minY), visible.maxY - frame.height),
        width: frame.width,
        height: frame.height
    )
}

private extension Rect {
    var cgRect: CGRect {
        CGRect(x: x, y: y, width: width, height: height)
    }
}
