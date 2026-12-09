import AppKit
import QuartzCore
import UniformTypeIdentifiers

@MainActor
final class OverlayPanelController {
    private enum GeometryCompletionAction: Sendable {
        case expanded
        case collapsed
    }

    private static let collapsedSize = NSSize(width: 52, height: 52)
    private static let expandedWidth: CGFloat = 400
    private static let expandAnimationDuration = 0.16
    private static let collapseAnimationDuration = 0.09
    private static let contentFlushInterval: TimeInterval = 0.08
    private static let layoutFlushInterval: TimeInterval = 0.20
    private let panel: OverlayPanel
    private let content: OverlayContentView
    private var cachedExpandedSize: NSSize
    private var expanded = false
    private var isExpanding = false
    private var isAnimatingGeometry = false
    private var bubbleOrigin: NSPoint?
    private var mouseEventMonitors: [Any] = []
    private var wiggleDetector = WiggleDetector()
    private var dragStartFrame: NSRect?
    private var dragStartMouse: NSPoint?
    private var dragStartCollapsedOrigin: NSPoint?
    private var hoverSuppressedUntil: UInt64 = 0
    private var latestState: OverlayState?
    private var contentFlushTimer: Timer?
    private var layoutFlushTimer: Timer?
    private var contentFlushScheduledAt: UInt64?
    private var layoutFlushScheduledAt: UInt64?
    private var contentFlushScheduledInterval: TimeInterval = 0
    private var layoutFlushScheduledInterval: TimeInterval = 0
    private var heartbeatTimer: Timer?
    private var lastHeartbeatAt: UInt64 = 0
    private static let heartbeatInterval: TimeInterval = 0.05
    private var geometryCompletionTimer: Timer?
    private var geometryCompletionGeneration = 0
    private var lastMeasuredLayoutSignature: String?
    private var streamTimer: Timer?
    private var streamWordCount = 0
    private static let streamInterval: TimeInterval = 0.09
    private static let streamWordLimit = 90
    // Reveal / follow state machine -----------------------------------------
    //   armed:    recording is active → mouse monitors run so a shake can
    //             summon the bubble (the panel itself stays hidden).
    //   revealed: the bubble is on-screen, grayed, and trailing the cursor.
    //   focused:  the cursor is resting on the bubble → full color (+ expand).
    private var armed = false
    private var revealed = false
    private var focused = false
    private var followDisplayLink: CADisplayLink?
    private var idleHideTimer: Timer?
    private var expandDwellTimer: Timer?
    private var fadingOut = false
    private var lastRevealCenter: NSPoint?
    private static let idleHideDelay: TimeInterval = 3.5
    private static let grayedAlpha: CGFloat = 0.8
    private static let alphaFadeDuration: TimeInterval = 0.18
    // How long the cursor must rest on the bubble (already in color) before it
    // expands, so a passing hover doesn't pop it open.
    private static let expandDwellDelay: TimeInterval = 0.35
    // Distance-based fade: within `fadeNearDistance` of the bubble the cursor
    // keeps it at full gray; past `fadeFarDistance` it's gone. Between, alpha
    // ramps down linearly — so it melts away as you move off and vanishes once
    // you've clearly left it behind. A display link samples this each frame.
    private static let fadeNearDistance: CGFloat = 70
    private static let fadeFarDistance: CGFloat = 190
    // Distance from the cursor to the collapsed bubble's center when summoned,
    // and the fallback direction (below-right) for the first-ever summon.
    private static let revealOffsetRadius: CGFloat = 54
    private static let defaultRevealDirection = NSPoint(x: 0.7071, y: -0.7071)
    private static let loremText = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur. Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum."
    private static let loremWords: [String] = loremText.split(separator: " ").map(String.init)
    private var isDragging: Bool { dragStartFrame != nil && dragStartMouse != nil }
    private var shouldDeferLayout: Bool { isDragging || isAnimatingGeometry }

    init() {
        content = OverlayContentView(frame: NSRect(origin: .zero, size: Self.collapsedSize))
        panel = OverlayPanel(
            contentRect: NSRect(origin: .zero, size: Self.collapsedSize),
            styleMask: [.nonactivatingPanel, .borderless, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        cachedExpandedSize = content.expandedFittingSize(
            width: Self.expandedWidth,
            minimumHeight: Self.collapsedSize.height
        )

        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.ignoresMouseEvents = false
        panel.acceptsMouseMovedEvents = true
        panel.contentView = content
        panel.minSize = Self.collapsedSize
        panel.setFrame(frame(for: Self.collapsedSize), display: false)
        content.onDragStarted = { [weak self] in
            self?.beginDrag()
        }
        content.onDragMoved = { [weak self] in
            self?.continueDrag()
        }
        content.onDragEnded = { [weak self] in
            self?.endDrag()
        }
        content.finishCollapsed()
        startStallMonitor()
    }

    // A self-calibrating heartbeat that fires every `heartbeatInterval` on the
    // .common run-loop mode (so it keeps ticking during drags/hover tracking).
    // Any gap beyond the interval means the main thread was blocked for that
    // long by *something* — instrumented or not — so this surfaces lag sources
    // the explicit `record(...)` wrappers miss.
    private func startStallMonitor() {
        guard OverlayProfiler.shared.isEnabled else { return }
        lastHeartbeatAt = DispatchTime.now().uptimeNanoseconds
        let timer = Timer(timeInterval: Self.heartbeatInterval, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.recordHeartbeat() }
        }
        heartbeatTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func recordHeartbeat() {
        let now = DispatchTime.now().uptimeNanoseconds
        let gap = now - lastHeartbeatAt
        lastHeartbeatAt = now
        let expected = UInt64(Self.heartbeatInterval * 1_000_000_000)
        let overrun = gap > expected ? gap - expected : 0
        // 16ms ≈ one dropped 60Hz frame: log any stall at least that large.
        OverlayProfiler.shared.addElapsed("mainloop.stall", nanoseconds: overrun, slowMs: 16)
    }

    func update(_ state: OverlayState) {
        OverlayProfiler.shared.increment("controller.update")
        latestState = state
        applyVisibility(state)
        guard state.visible, revealed else { return }

        scheduleContentFlush()
        scheduleLayoutFlush()
    }

    func isHandlingMouseEvent() -> Bool {
        isDragging || (panel.isVisible && panel.frame.insetBy(dx: -6, dy: -6).contains(NSEvent.mouseLocation))
    }

    private func applyVisibility(_ state: OverlayState) {
        if state.visible {
            arm()
        } else {
            disarm()
        }
    }

    /// Recording is active. Run the mouse monitors so a deliberate shake can
    /// summon the bubble — but keep the panel itself hidden until then.
    private func arm() {
        guard !armed else { return }
        armed = true
        startMouseTracking()
    }

    /// Recording stopped (or suppressed). Tear the bubble down and stop
    /// listening for shakes.
    private func disarm() {
        guard armed else { return }
        armed = false
        stopMouseTracking()
        hideReveal()
    }

    func hide() {
        latestState = nil
        disarm()
    }

    /// Summon the grayed, trailing bubble near the cursor. Called on a shake;
    /// if already revealed it just refreshes the follow target and idle timer.
    private func reveal(near cursor: NSPoint) {
        // A shake always cancels an in-flight fade-out.
        fadingOut = false
        resetIdleHideTimer()
        guard !revealed else {
            // Already up: a re-shake re-summons it under the cursor (unless the
            // user is currently engaging with it).
            if !focused && !expanded && !isAnimatingGeometry {
                bubbleOrigin = clampedBubbleOrigin(revealAnchorOrigin(for: cursor))
                rememberRevealCenter()
                panel.setFrameOrigin(frame(for: Self.collapsedSize).origin)
                animatePanelAlpha(to: Self.grayedAlpha)
            }
            return
        }
        OverlayProfiler.shared.increment("panel.show")

        revealed = true
        focused = false
        expanded = false
        isExpanding = false
        isAnimatingGeometry = false
        content.finishCollapsed()

        bubbleOrigin = clampedBubbleOrigin(revealAnchorOrigin(for: cursor))
        rememberRevealCenter()
        content.frame = NSRect(origin: .zero, size: Self.collapsedSize)
        panel.alphaValue = Self.grayedAlpha
        movePanel(to: frame(for: Self.collapsedSize), animate: false)
        panel.orderFrontRegardless()
        startFollowTimer()
        scheduleContentFlush()
        scheduleLayoutFlush()
    }

    /// Order the panel out but stay armed, so a fresh shake can bring it back.
    private func hideReveal() {
        guard revealed || panel.isVisible else { return }
        OverlayProfiler.shared.increment("panel.hide")
        stopFollowTimer()
        stopIdleHideTimer()
        cancelExpandDwell()
        fadingOut = false
        cancelGeometryCompletion()
        invalidateFlushTimers()
        stopStream()
        content.setStreamText("")
        revealed = false
        focused = false
        expanded = false
        isExpanding = false
        isAnimatingGeometry = false
        lastMeasuredLayoutSignature = nil
        content.finishCollapsed()
        content.frame = NSRect(origin: .zero, size: Self.collapsedSize)
        panel.alphaValue = Self.grayedAlpha
        movePanel(to: frame(for: Self.collapsedSize), animate: false)
        panel.orderOut(nil)
    }

    private func setExpanded(_ nextExpanded: Bool, animate requestedAnimation: Bool? = nil) {
        guard expanded != nextExpanded else { return }
        let canAnimate = (requestedAnimation ?? panel.isVisible) &&
            panel.isVisible &&
            !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion

        OverlayProfiler.shared.increment(nextExpanded ? "expand.request" : "collapse.request")
        expanded = nextExpanded
        if !nextExpanded { stopStream() }
        isAnimatingGeometry = canAnimate
        if nextExpanded {
            isExpanding = canAnimate
            OverlayProfiler.shared.record("content.showExpanded", slowMs: 4) {
                content.showExpanded(animated: canAnimate)
            }
            // Reset the stream to empty (shrinking cachedExpandedSize back to
            // its base) *before* measuring, so we expand from the small size and
            // grow as words arrive rather than snapping open at full height.
            beginStream()
            let size = expandedSize()
            content.frame = NSRect(origin: .zero, size: size)
            movePanel(
                to: frame(for: size),
                animate: canAnimate,
                duration: Self.expandAnimationDuration
            )
            scheduleGeometryCompletion(after: Self.expandAnimationDuration, action: .expanded)
            // Streaming starts in finishExpansion(), once the open animation has
            // settled — starting mid-animation causes a catch-up jump.
        } else if canAnimate {
            isExpanding = false
            OverlayProfiler.shared.record("content.beginCollapse", slowMs: 4) {
                content.beginCollapse(animated: true)
            }
            movePanel(
                to: frame(for: Self.collapsedSize),
                animate: true,
                duration: Self.collapseAnimationDuration
            )
            scheduleGeometryCompletion(after: Self.collapseAnimationDuration, action: .collapsed)
        } else {
            cancelGeometryCompletion()
            isExpanding = false
            isAnimatingGeometry = false
            OverlayProfiler.shared.record("content.finishCollapsed", slowMs: 4) {
                content.finishCollapsed()
            }
            content.frame = NSRect(origin: .zero, size: Self.collapsedSize)
            movePanel(to: frame(for: Self.collapsedSize), animate: false)
        }
    }

    private func movePanel(
        to frame: NSRect,
        animate: Bool,
        duration: TimeInterval = 0
    ) {
        guard !framesApproximatelyEqual(panel.frame, frame) else {
            return
        }

        guard animate else {
            OverlayProfiler.shared.record("panel.setFrame", slowMs: 4) {
                panel.setFrame(frame, display: true)
            }
            return
        }

        let animationStartedAt = DispatchTime.now().uptimeNanoseconds
        NSAnimationContext.runAnimationGroup { context in
            context.duration = duration
            context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            OverlayProfiler.shared.record("panel.animateFrame.commit", slowMs: 4) {
                panel.animator().setFrame(frame, display: true)
            }
        } completionHandler: {
            MainActor.assumeIsolated {
                OverlayProfiler.shared.addElapsed(
                    "panel.animateFrame.appKitCompletion",
                    nanoseconds: DispatchTime.now().uptimeNanoseconds - animationStartedAt,
                    slowMs: (duration * 1_000) + 40
                )
            }
        }
    }

    private func scheduleGeometryCompletion(after duration: TimeInterval, action: GeometryCompletionAction) {
        geometryCompletionGeneration += 1
        let generation = geometryCompletionGeneration
        geometryCompletionTimer?.invalidate()

        let delay = max(duration + 0.06, 0.08)
        let timer = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
            Task { @MainActor in
                self?.completeGeometryAnimation(generation: generation, action: action)
            }
        }
        geometryCompletionTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func cancelGeometryCompletion() {
        geometryCompletionGeneration += 1
        geometryCompletionTimer?.invalidate()
        geometryCompletionTimer = nil
    }

    private func completeGeometryAnimation(generation: Int, action: GeometryCompletionAction) {
        guard generation == geometryCompletionGeneration else { return }
        geometryCompletionTimer?.invalidate()
        geometryCompletionTimer = nil
        OverlayProfiler.shared.increment("panel.animateFrame.controllerCompletion")

        switch action {
        case .expanded:
            finishExpansion()
        case .collapsed:
            if !expanded {
                content.frame = NSRect(origin: .zero, size: Self.collapsedSize)
                content.finishCollapsed()
            }
            finishGeometryAnimation()
        }
    }

    private func scheduleContentFlush(after delay: TimeInterval? = nil) {
        guard contentFlushTimer == nil else {
            OverlayProfiler.shared.increment("content.flush.coalesced")
            return
        }

        let interval = delay ?? Self.contentFlushInterval
        contentFlushScheduledInterval = interval
        contentFlushScheduledAt = DispatchTime.now().uptimeNanoseconds
        let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
            Task { @MainActor in
                self?.contentFlushTimer = nil
                self?.flushContent()
            }
        }
        contentFlushTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func scheduleLayoutFlush(after delay: TimeInterval? = nil) {
        guard layoutFlushTimer == nil else {
            OverlayProfiler.shared.increment("layout.flush.coalesced")
            return
        }

        let interval = delay ?? Self.layoutFlushInterval
        layoutFlushScheduledInterval = interval
        layoutFlushScheduledAt = DispatchTime.now().uptimeNanoseconds
        let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
            Task { @MainActor in
                self?.layoutFlushTimer = nil
                self?.flushLayout()
            }
        }
        layoutFlushTimer = timer
        // Use .common, not .default: during mouse interaction (drag/hover) the
        // main run loop runs in event-tracking mode, which excludes .default but
        // is part of .common. A .default-mode timer is starved until interaction
        // ends, then fires its full relayout in one clump — the drag hitch. The
        // content-flush and geometry-completion timers already use .common.
        RunLoop.main.add(timer, forMode: .common)
    }

    private func invalidateFlushTimers() {
        contentFlushTimer?.invalidate()
        contentFlushTimer = nil
        contentFlushScheduledAt = nil
        layoutFlushTimer?.invalidate()
        layoutFlushTimer = nil
        layoutFlushScheduledAt = nil
    }

    private func flushContent() {
        OverlayProfiler.shared.record("content.flush", slowMs: 8) {
            if let scheduledAt = contentFlushScheduledAt {
                OverlayProfiler.shared.recordQueueWait(
                    "content.flush.queue",
                    waitedNanoseconds: DispatchTime.now().uptimeNanoseconds - scheduledAt,
                    scheduledInterval: contentFlushScheduledInterval
                )
                contentFlushScheduledAt = nil
            }

            guard let state = latestState else { return }
            applyVisibility(state)
            guard state.visible, panel.isVisible else { return }

            if content.updateText(state) {
                scheduleLayoutFlush()
            }
        }
    }

    private func flushLayout() {
        OverlayProfiler.shared.record("layout.flush", slowMs: 12) {
            if let scheduledAt = layoutFlushScheduledAt {
                OverlayProfiler.shared.recordQueueWait(
                    "layout.flush.queue",
                    waitedNanoseconds: DispatchTime.now().uptimeNanoseconds - scheduledAt,
                    scheduledInterval: layoutFlushScheduledInterval
                )
                layoutFlushScheduledAt = nil
            }

            guard let state = latestState else { return }
            applyVisibility(state)
            guard state.visible, panel.isVisible else { return }

            guard !shouldDeferLayout else {
                OverlayProfiler.shared.increment("layout.flush.deferred")
                scheduleLayoutFlush()
                return
            }

            _ = content.updateText(state)
            OverlayProfiler.shared.record("layout.updateIcon", slowMs: 4) {
                content.updateIconIfNeeded(for: state.target)
            }
            updateCachedExpandedSizeIfNeeded(for: state)
            OverlayProfiler.shared.record("layout.resizeExpanded", slowMs: 4) {
                resizeExpandedPanelIfNeeded()
            }
        }
    }

    private func updateCachedExpandedSizeIfNeeded(for state: OverlayState) {
        let signature = layoutSignature(for: state)
        guard signature != lastMeasuredLayoutSignature else { return }
        lastMeasuredLayoutSignature = signature

        let nextSize = OverlayProfiler.shared.record("content.measureExpandedSize", slowMs: 4) {
            content.expandedFittingSize(
                width: Self.expandedWidth,
                minimumHeight: Self.collapsedSize.height
            )
        }
        guard !sizesApproximatelyEqual(cachedExpandedSize, nextSize) else { return }
        cachedExpandedSize = nextSize
    }

    private func resizeExpandedPanelIfNeeded() {
        guard expanded, panel.isVisible, !shouldDeferLayout else { return }

        let size = expandedSize()
        let current = panel.frame.size
        guard abs(current.width - size.width) > 0.5 || abs(current.height - size.height) > 0.5 else { return }

        content.frame = NSRect(origin: .zero, size: size)
        movePanel(to: frame(for: size), animate: false)
    }

    private func frame(for size: NSSize) -> NSRect {
        let collapsedOrigin = normalizedBubbleOrigin()
        guard !sizesApproximatelyEqual(size, Self.collapsedSize) else {
            return NSRect(origin: collapsedOrigin, size: size)
        }

        // Expanding: pin whichever bubble corner is nearest its screen corner
        // and grow inward toward screen center, so the panel opens into open
        // space instead of off the edge. Bottom-left quadrant grows up+right
        // (the classic behavior); top-left grows down+right; and so on.
        let anchor = expansionAnchor(forCollapsedOrigin: collapsedOrigin)
        var origin = collapsedOrigin
        if anchor.growsLeft {
            origin.x = collapsedOrigin.x + Self.collapsedSize.width - size.width
        }
        if anchor.growsDown {
            origin.y = collapsedOrigin.y + Self.collapsedSize.height - size.height
        }
        return NSRect(origin: clampedOverlayOrigin(origin, size: size), size: size)
    }

    private func expansionAnchor(forCollapsedOrigin origin: NSPoint) -> (growsLeft: Bool, growsDown: Bool) {
        let center = NSPoint(
            x: origin.x + Self.collapsedSize.width / 2,
            y: origin.y + Self.collapsedSize.height / 2
        )
        guard let visible = (screen(containing: center) ?? NSScreen.main ?? NSScreen.screens.first)?.visibleFrame else {
            return (growsLeft: false, growsDown: false)
        }
        // Cocoa coords are y-up: right half → grow left, top half → grow down.
        return (growsLeft: center.x > visible.midX, growsDown: center.y > visible.midY)
    }

    private func normalizedBubbleOrigin() -> NSPoint {
        clampedBubbleOrigin(bubbleOrigin ?? preferredOverlayBottomLeft())
    }

    private func startMouseTracking() {
        guard mouseEventMonitors.isEmpty else { return }
        let eventMask: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged]

        // The mask includes .leftMouseDragged so hover tracking survives a
        // button-held drag — but that also fires during the bubble's own drag,
        // where hover is suppressed anyway. Skip scheduling the hop in that case.
        if let localMonitor = NSEvent.addLocalMonitorForEvents(matching: eventMask, handler: { [weak self] event in
            // Read location/timestamp synchronously: the Task hop below can
            // reorder relative to AppKit, but the sample must reflect this event.
            let location = NSEvent.mouseLocation
            let timestamp = event.timestamp
            Task { @MainActor in
                guard let self, !self.isDragging else { return }
                self.handleMouseSample(at: location, timestamp: timestamp)
            }
            return event
        }) {
            mouseEventMonitors.append(localMonitor)
        }

        if let globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: eventMask, handler: { [weak self] event in
            let location = NSEvent.mouseLocation
            let timestamp = event.timestamp
            Task { @MainActor in
                guard let self, !self.isDragging else { return }
                self.handleMouseSample(at: location, timestamp: timestamp)
            }
        }) {
            mouseEventMonitors.append(globalMonitor)
        }
    }

    private func stopMouseTracking() {
        mouseEventMonitors.forEach(NSEvent.removeMonitor)
        mouseEventMonitors.removeAll()
    }

    private func updateHoverFromMouseLocation() {
        OverlayProfiler.shared.record("hover.update", slowMs: 4) {
            guard revealed,
                  panel.isVisible,
                  !isDragging,
                  !isAnimatingGeometry,
                  DispatchTime.now().uptimeNanoseconds >= hoverSuppressedUntil else { return }

            let inside = mouseIsInsideFrame(for: expanded ? expandedSize() : Self.collapsedSize)
            if inside {
                // Cursor is on the bubble: bring it into full color immediately,
                // and only expand once it has dwelled there briefly.
                enterFocus()
                if !expanded && !isExpanding {
                    scheduleExpandDwell()
                }
            } else {
                // Cursor left: cancel any pending expand, collapse, fade back to
                // gray, and resume trailing.
                cancelExpandDwell()
                if expanded {
                    setExpanded(false)
                }
                exitFocus()
            }
        }
    }

    private func handleMouseSample(at location: NSPoint, timestamp: TimeInterval) {
        if wiggleDetector.feed(point: location, at: timestamp) {
            reveal(near: location)
        }
        guard revealed else { return }
        updateHoverFromMouseLocation()
    }

    /// The collapsed bubble's origin when summoned. It sits one fixed radius
    /// from the cursor, in the direction of *where it last sat* — so it
    /// reappears on the same side it was before. Once you've moved away from
    /// it, that direction is the one opposite your movement (your bottom-left →
    /// top-right example). Falls back to below-right on the first-ever summon.
    private func revealAnchorOrigin(for cursor: NSPoint) -> NSPoint {
        var dir = Self.defaultRevealDirection
        if let last = lastRevealCenter {
            let v = NSPoint(x: last.x - cursor.x, y: last.y - cursor.y)
            let mag = hypot(v.x, v.y)
            if mag > 1 {
                dir = NSPoint(x: v.x / mag, y: v.y / mag)
            }
        }
        let center = NSPoint(
            x: cursor.x + dir.x * Self.revealOffsetRadius,
            y: cursor.y + dir.y * Self.revealOffsetRadius
        )
        return NSPoint(
            x: center.x - Self.collapsedSize.width / 2,
            y: center.y - Self.collapsedSize.height / 2
        )
    }

    /// Records where the bubble currently sits (collapsed center) so the next
    /// summon can reappear on the same side.
    private func rememberRevealCenter() {
        let origin = normalizedBubbleOrigin()
        lastRevealCenter = NSPoint(
            x: origin.x + Self.collapsedSize.width / 2,
            y: origin.y + Self.collapsedSize.height / 2
        )
    }

    private func startFollowTimer() {
        guard followDisplayLink == nil else { return }
        // A display link ties the fade sampling to the screen's actual refresh
        // (vsync), so alpha updates land one frame apart — no timer drift, no
        // stutter. Bound to the content view so it tracks whichever display the
        // panel currently lives on.
        let link = content.displayLink(target: self, selector: #selector(handleFollowDisplayTick(_:)))
        // .common so it keeps ticking during hover/drag event-tracking loops.
        link.add(to: .main, forMode: .common)
        followDisplayLink = link
    }

    private func stopFollowTimer() {
        followDisplayLink?.invalidate()
        followDisplayLink = nil
    }

    @objc private func handleFollowDisplayTick(_ link: CADisplayLink) {
        followTick()
    }

    /// Fade the stationary bubble by how far the cursor has drifted from it:
    /// full gray up close, transparent once you've moved off, gone past
    /// `fadeFarDistance`. Sampled on the display link so the fade is smooth and
    /// vsync-synced. Paused while the user is engaging with it (focused/
    /// expanded/dragging), which keep it at full color.
    private func followTick() {
        guard revealed, panel.isVisible, !isDragging, !focused, !isAnimatingGeometry, !fadingOut,
              DispatchTime.now().uptimeNanoseconds >= hoverSuppressedUntil else { return }

        let f = frame(for: Self.collapsedSize)
        let mouse = NSEvent.mouseLocation
        let distance = hypot(mouse.x - f.midX, mouse.y - f.midY)

        if distance >= Self.fadeFarDistance {
            // Animate the rest of the way out rather than snapping — a fast
            // cursor can cross the threshold while still partly visible.
            beginFadeOut()
            return
        }

        let alpha: CGFloat
        if distance <= Self.fadeNearDistance {
            alpha = Self.grayedAlpha
        } else {
            let t = (distance - Self.fadeNearDistance) / (Self.fadeFarDistance - Self.fadeNearDistance)
            alpha = Self.grayedAlpha * (1 - t)
        }
        // Set directly (not via the alpha animator): this already runs every
        // frame, so animating each step would just fight itself.
        if abs(panel.alphaValue - alpha) > 0.001 {
            panel.alphaValue = alpha
        }
    }

    /// Cursor landed on the bubble: bring it to full color and stop the idle
    /// timer so it won't vanish while the user is engaging with it.
    private func enterFocus() {
        guard !focused else { return }
        focused = true
        // Grabbing the bubble mid-fade cancels the fade and brings it back.
        fadingOut = false
        stopIdleHideTimer()
        animatePanelAlpha(to: 1.0)
    }

    /// Cursor left the bubble: fade back to gray (the display link then takes
    /// over the distance fade) and restart the idle countdown.
    private func exitFocus() {
        guard focused else { return }
        focused = false
        cancelExpandDwell()
        animatePanelAlpha(to: Self.grayedAlpha)
        resetIdleHideTimer()
    }

    /// Arm the "rested on the bubble" timer. If the cursor is still inside when
    /// it fires, the bubble expands; leaving beforehand cancels it.
    private func scheduleExpandDwell() {
        guard expandDwellTimer == nil else { return }
        let timer = Timer(timeInterval: Self.expandDwellDelay, repeats: false) { [weak self] _ in
            Task { @MainActor in self?.expandAfterDwell() }
        }
        expandDwellTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func cancelExpandDwell() {
        expandDwellTimer?.invalidate()
        expandDwellTimer = nil
    }

    private func expandAfterDwell() {
        expandDwellTimer = nil
        guard revealed, focused, !expanded, !isExpanding, !isDragging,
              mouseIsInsideFrame(for: Self.collapsedSize) else { return }
        setExpanded(true)
    }

    private func animatePanelAlpha(to value: CGFloat) {
        guard abs(panel.alphaValue - value) > 0.01 else { return }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = Self.alphaFadeDuration
            context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            panel.animator().alphaValue = value
        }
    }

    private func resetIdleHideTimer() {
        stopIdleHideTimer()
        guard !focused else { return }
        let timer = Timer(timeInterval: Self.idleHideDelay, repeats: false) { [weak self] _ in
            Task { @MainActor in self?.idleHideFired() }
        }
        idleHideTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func stopIdleHideTimer() {
        idleHideTimer?.invalidate()
        idleHideTimer = nil
    }

    private func idleHideFired() {
        guard revealed, !focused, !isDragging else { return }
        beginFadeOut()
    }

    /// Smoothly fade the bubble to transparent, then order it out. Both the
    /// move-away (distance) and idle-timeout exits funnel through here so it
    /// always melts away instead of snapping. Guarded by `fadingOut` so the
    /// per-frame tick stops fighting the animation, and cancelable via focus.
    private func beginFadeOut() {
        guard revealed, !fadingOut else { return }
        fadingOut = true
        stopIdleHideTimer()
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = 0.3
            context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            panel.animator().alphaValue = 0
        }, completionHandler: {
            MainActor.assumeIsolated { [weak self] in
                guard let self, self.fadingOut else { return }
                self.fadingOut = false
                self.hideReveal()
            }
        })
    }

    /// Clears the stream and recomputes the base expanded size so the next
    /// expansion opens small and grows as words stream in.
    private func beginStream() {
        stopStream()
        streamWordCount = 0
        content.setStreamText("")
        cachedExpandedSize = content.expandedFittingSize(
            width: Self.expandedWidth,
            minimumHeight: Self.collapsedSize.height
        )
    }

    private func startStreamTimer() {
        stopStream()
        let timer = Timer(timeInterval: Self.streamInterval, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.streamTick() }
        }
        streamTimer = timer
        // .common so it keeps ticking during hover/drag event-tracking loops.
        RunLoop.main.add(timer, forMode: .common)
    }

    private func stopStream() {
        streamTimer?.invalidate()
        streamTimer = nil
    }

    private func streamTick() {
        guard expanded, panel.isVisible else { stopStream(); return }
        guard streamWordCount < min(Self.streamWordLimit, Self.loremWords.count) else {
            stopStream()
            return
        }

        streamWordCount += 1
        let text = Self.loremWords.prefix(streamWordCount).joined(separator: " ")
        guard content.setStreamText(text) else { return }

        let nextSize = content.expandedFittingSize(
            width: Self.expandedWidth,
            minimumHeight: Self.collapsedSize.height
        )
        guard !sizesApproximatelyEqual(cachedExpandedSize, nextSize) else { return }
        cachedExpandedSize = nextSize

        // Grow the panel to fit the new line. Skip while a geometry animation or
        // drag is in flight; the post-animation layout flush catches up.
        // Resize without animation: animating each line fights the window-frame
        // compositing (the per-line hiccup), and one-line steps at this cadence
        // already read as smooth streaming.
        guard !shouldDeferLayout else { return }
        content.frame = NSRect(origin: .zero, size: nextSize)
        movePanel(to: frame(for: nextSize), animate: false)
    }

    private func finishExpansion() {
        isExpanding = false
        finishGeometryAnimation()
        guard panel.isVisible, expanded, !isDragging else { return }
        if !mouseIsInsideFrame(for: expandedSize()) {
            setExpanded(false)
            exitFocus()
            return
        }
        // Open animation has settled at the base size; begin streaming now.
        startStreamTimer()
    }

    private func finishGeometryAnimation() {
        isAnimatingGeometry = false
        scheduleLayoutFlush(after: 0)
    }

    private func mouseIsInsideFrame(for size: NSSize) -> Bool {
        return frame(for: size).insetBy(dx: -6, dy: -6).contains(NSEvent.mouseLocation)
    }

    private func beginDrag() {
        OverlayProfiler.shared.increment("drag.begin")
        isExpanding = false
        isAnimatingGeometry = false
        cancelGeometryCompletion()
        OverlayProfiler.shared.record("drag.stopAnimation", slowMs: 4) {
            stopPanelFrameAnimationForInteraction()
        }

        dragStartFrame = panel.frame
        dragStartMouse = NSEvent.mouseLocation
        dragStartCollapsedOrigin = normalizedBubbleOrigin()
        OverlayProfiler.shared.record("drag.freezeFrame", slowMs: 4) {
            panel.setFrame(panel.frame, display: true)
        }
    }

    private func continueDrag() {
        guard let dragStartFrame, let dragStartMouse, let dragStartCollapsedOrigin else { return }
        let mouse = NSEvent.mouseLocation
        let dx = mouse.x - dragStartMouse.x
        let dy = mouse.y - dragStartMouse.y

        // Track the collapsed bubble's anchor by the same translation, separate
        // from the (possibly expanded) visible frame, so expansion direction is
        // resolved correctly from where the bubble actually sits.
        bubbleOrigin = clampedBubbleOrigin(NSPoint(
            x: dragStartCollapsedOrigin.x + dx,
            y: dragStartCollapsedOrigin.y + dy
        ))

        var origin = dragStartFrame.origin
        origin.x += dx
        origin.y += dy
        origin = clampedOverlayOrigin(origin, size: dragStartFrame.size)

        OverlayProfiler.shared.record("drag.setFrame", slowMs: 4) {
            // Move only — the panel size is frozen during a drag, so this is a
            // pure translation the window server can recomposite without a
            // redraw. Crucially we do NOT force display here: that would make
            // each move pay synchronously for any pending text relayout from a
            // mid-drag content update, stuttering the drag. Content changes
            // still mark the view needsDisplay and redraw on the next pass.
            panel.setFrameOrigin(origin)
        }
    }

    private func endDrag() {
        OverlayProfiler.shared.increment("drag.end")
        // bubbleOrigin was kept in sync throughout the drag; just finalize it.
        bubbleOrigin = clampedBubbleOrigin(bubbleOrigin ?? normalizedBubbleOrigin())
        rememberRevealCenter()
        hoverSuppressedUntil = DispatchTime.now().uptimeNanoseconds + 180_000_000
        dragStartFrame = nil
        dragStartMouse = nil
        dragStartCollapsedOrigin = nil

        OverlayProfiler.shared.record("drag.finalSetFrame", slowMs: 4) {
            panel.setFrame(frame(for: expanded ? expandedSize() : Self.collapsedSize), display: true)
        }

        scheduleLayoutFlush(after: 0)
    }

    private func stopPanelFrameAnimationForInteraction() {
        let animations = panel.animations
        panel.animations = [:]
        panel.setFrame(panel.frame, display: true)
        panel.animations = animations
    }

    private func clampedBubbleOrigin(_ origin: NSPoint) -> NSPoint {
        // Clamp to the collapsed footprint so the bubble can sit in any corner;
        // frame(for:) re-clamps the expanded rect when it opens.
        clampedOverlayOrigin(origin, size: Self.collapsedSize)
    }

    private func expandedSize() -> NSSize {
        cachedExpandedSize
    }

    private func clampedOverlayOrigin(_ origin: NSPoint, size: NSSize) -> NSPoint {
        guard let screen = screen(containing: origin) ?? NSScreen.main ?? NSScreen.screens.first else {
            return origin
        }

        let visible = screen.visibleFrame
        let inset: CGFloat = 8
        let minX = visible.minX + inset
        let maxX = max(minX, visible.maxX - size.width - inset)
        let minY = visible.minY + inset
        let maxY = max(minY, visible.maxY - size.height - inset)

        return NSPoint(
            x: min(max(origin.x, minX), maxX),
            y: min(max(origin.y, minY), maxY)
        )
    }

    private func screen(containing point: NSPoint) -> NSScreen? {
        NSScreen.screens.first { screen in
            screen.frame.contains(point)
        }
    }

    /// Detects a deliberate "shake" of the cursor in any direction, in a way
    /// that is independent of the user's mouse sensitivity / pointer
    /// acceleration / display DPI.
    ///
    /// We only ever see post-acceleration cursor positions in pixels, never the
    /// physical hand motion, so absolute pixel thresholds are unreliable across
    /// machines. Instead, over a short sliding window we compare two pixel
    /// quantities whose unknown sensitivity factor cancels in their ratio:
    ///
    ///   • pathLength    — total distance the cursor traveled (sum of segments)
    ///   • displacement  — straight-line distance from window start to end
    ///
    /// A shake doubles back on itself: long path, tiny net displacement, so
    /// `pathLength / displacement` is large. Deliberately moving the cursor
    /// somewhere travels just as far but *ends up* far away, so that ratio stays
    /// near 1 and won't trigger — at any sensitivity. We also count direction
    /// reversals (dot product of consecutive segments < 0) to require genuine
    /// back-and-forth, and keep one tiny absolute gate (`minTravel`) purely to
    /// ignore a dead-still cursor's sub-pixel jitter. A cooldown stops it from
    /// re-firing continuously.
    private struct WiggleDetector {
        private static let windowSeconds: TimeInterval = 0.6
        private static let requiredReversals = 4
        private static let cooldownSeconds: TimeInterval = 1.0
        // Tiny absolute gate: any real shake clears this at any sensitivity;
        // a stationary, jittering cursor never travels this far in the window.
        private static let minTravel: CGFloat = 16              // px, total path
        // Sub-pixel noise shouldn't define a movement direction.
        private static let minDirectionSegment: CGFloat = 1.5   // px
        // Scale-invariant shake test: path must substantially exceed net
        // displacement (the cursor doubled back rather than going somewhere).
        private static let minPathToDisplacement: CGFloat = 2.5

        private var samples: [(point: NSPoint, time: TimeInterval)] = []
        private var lastFiredAt: TimeInterval = -.greatestFiniteMagnitude

        /// Feeds a sample. Returns `true` exactly once when a wiggle is detected.
        mutating func feed(point: NSPoint, at time: TimeInterval) -> Bool {
            samples.append((point, time))
            while let first = samples.first, time - first.time > Self.windowSeconds {
                samples.removeFirst()
            }
            guard samples.count >= 3 else { return false }

            var pathLength: CGFloat = 0
            var reversals = 0
            var lastDirection: NSPoint?
            for i in 1..<samples.count {
                let v = NSPoint(
                    x: samples[i].point.x - samples[i - 1].point.x,
                    y: samples[i].point.y - samples[i - 1].point.y
                )
                pathLength += hypot(v.x, v.y)
                guard hypot(v.x, v.y) >= Self.minDirectionSegment else { continue }
                if let prev = lastDirection, (v.x * prev.x + v.y * prev.y) < 0 {
                    reversals += 1
                }
                lastDirection = v
            }

            let start = samples.first!.point
            let end = samples.last!.point
            let displacement = max(hypot(end.x - start.x, end.y - start.y), 1.0)

            let isShake = pathLength >= Self.minTravel
                && reversals >= Self.requiredReversals
                && pathLength >= Self.minPathToDisplacement * displacement

            if isShake, time - lastFiredAt >= Self.cooldownSeconds {
                lastFiredAt = time
                samples.removeAll()
                return true
            }
            return false
        }
    }
}
