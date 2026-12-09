import AppKit
import ApplicationServices
import Foundation

final class Bridge: @unchecked Sendable {
    private let output = Output()
    private var eventTap: CFMachPort?
    private var eventTapSource: CFRunLoopSource?
    private var axObserver: AXObserver?
    private var observedPid: pid_t?
    private var observedFocusedElement: AXUIElement?
    private var overlayPanel: OverlayPanelController?
    // AX snapshots run here instead of on the main thread: a deep tree walk can
    // block for hundreds of ms, and the overlay UI shares the main run loop, so
    // running snapshots on main froze the overlay (and dropped drag frames)
    // whenever a snapshot landed. Serial so two snapshots never overlap.
    private let snapshotQueue = DispatchQueue(label: "observer.snapshot", qos: .userInitiated)
    private let dateFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    func run() {
        let application = MainActor.assumeIsolated {
            let application = NSApplication.shared
            application.setActivationPolicy(.accessory)
            return application
        }

        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(frontmostApplicationChanged),
            name: NSWorkspace.didActivateApplicationNotification,
            object: nil
        )

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            while let line = readLine() {
                self?.handle(line: line)
            }
            exit(0)
        }

        MainActor.assumeIsolated {
            application.run()
        }
    }

    private func handle(line: String) {
        guard let data = line.data(using: .utf8) else { return }

        do {
            let command = try JSONDecoder().decode(NativeCommand.self, from: data)
            switch command.type {
            case "permissions":
                output.response(
                    id: command.id,
                    result: PermissionResult(
                        accessibility: isAccessibilityTrusted(),
                        screen: screenCapturePermissionStatus()
                    )
                )
            case "requestGuidedPermission":
                Task { @MainActor in
                    do {
                        let result = try await requestGuidedPermission(
                            kind: command.permissionKind,
                            targetPath: command.targetPath,
                            sourceRect: command.sourceRect
                        )
                        self.output.response(id: command.id, result: result)
                    } catch {
                        self.output.error(id: command.id, message: error.localizedDescription)
                    }
                }
            case "start":
                DispatchQueue.main.async {
                    self.start()
                    self.output.emptyResponse(id: command.id)
                }
            case "stop":
                DispatchQueue.main.async {
                    self.stop()
                    self.output.emptyResponse(id: command.id)
                }
            case "snapshot":
                // Off the main thread (see snapshotQueue): the AX walk must not
                // block the overlay's run loop. output.write is lock-guarded and
                // responses carry command.id, so ordering relative to other
                // commands is irrelevant to the Electron side.
                snapshotQueue.async {
                    do {
                        let snapshot = try self.snapshot(
                            maxDepth: command.maxDepth ?? 20,
                            maxNodes: command.maxNodes ?? 3000,
                            requestedTarget: command.target
                        )
                        self.output.response(id: command.id, result: snapshot)
                    } catch {
                        self.output.error(id: command.id, message: error.localizedDescription)
                    }
                }
            case "captureWindowPng":
                Task {
                    do {
                        let screenshot = try await captureWindowPng(target: command.target)
                        self.output.response(id: command.id, result: screenshot)
                    } catch {
                        self.output.error(id: command.id, message: error.localizedDescription)
                    }
                }
            case "windowInventory":
                let inventory = visibleWindowInventory()
                output.response(id: command.id, result: inventory)
            case "overlayUpdate":
                guard let overlay = command.overlay else {
                    output.error(id: command.id, message: "Missing overlay state")
                    return
                }
                Task { @MainActor in
                    self.overlayController().update(overlay)
                    self.output.emptyResponse(id: command.id)
                }
            case "overlayHide":
                Task { @MainActor in
                    self.overlayPanel?.hide()
                    self.output.emptyResponse(id: command.id)
                }
            default:
                output.error(id: command.id, message: "Unknown command: \(command.type)")
            }
        } catch {
            output.error(id: "unknown", message: String(describing: error))
        }
    }

    private func start() {
        installEventTap()
        refreshAXObserver()
        emit(type: "bridge.started", target: frontmostTarget())
    }

    private func stop() {
        if let source = eventTapSource {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes)
        }
        eventTapSource = nil
        eventTap = nil

        if let observer = axObserver {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        }
        axObserver = nil
        observedPid = nil
        observedFocusedElement = nil
        emit(type: "bridge.stopped", target: frontmostTarget())
    }

    private func snapshot(maxDepth: Int, maxNodes: Int, requestedTarget: SnapshotTarget?) throws -> SnapshotResult {
        let resolved = try resolveTarget(requestedTarget)
        let target = resolved.target
        var warnings: [String] = []

        if let bundleId = target.bundleId?.lowercased(),
           bundleId == "com.1password.1password" || bundleId == "com.1password.safari" {
            return SnapshotResult(
                target: target,
                axTree: nil,
                renderedTree: nil,
                focusedElementPath: nil,
                focusCandidatePaths: nil,
                warnings: ["Sensitive app suppressed"]
            )
        }

        if !isAccessibilityTrusted() {
            warnings.append("Accessibility permission missing")
        }

        guard let pid = target.pid else {
            return SnapshotResult(
                target: target,
                axTree: nil,
                renderedTree: nil,
                focusedElementPath: nil,
                focusCandidatePaths: nil,
                warnings: ["No target process"]
            )
        }

        let appElement = AXUIElementCreateApplication(pid)
        assertAXEnablementAttributes(appElement)
        let rootElement: AXUIElement
        if let requestedWindowId = requestedTarget?.windowId {
            guard let windowElement = resolved.windowElement else {
                throw TargetResolutionError.requestedWindowNotResolved(
                    windowId: requestedWindowId,
                    pid: pid
                )
            }
            rootElement = windowElement
        } else {
            rootElement = resolved.windowElement ?? focusedWindow(in: appElement) ?? appElement
        }
        // observedPid/observedFocusedElement are only ever written on the main
        // thread (AX-observer source runs on the main run loop; start/stop hop
        // to main). This snapshot runs on snapshotQueue, so read them with a
        // brief main hop to avoid a torn read — microseconds, not the walk.
        let (obsPid, obsFocused): (pid_t?, AXUIElement?) =
            try performOnMain { (self.observedPid, self.observedFocusedElement) }
        let focusedElement = obsPid == pid
            ? obsFocused ?? focusedUIElement(in: appElement)
            : focusedUIElement(in: appElement)
        var state = AXDumpState(maxDepth: maxDepth, maxNodes: maxNodes, focusedElement: focusedElement, bundleId: target.bundleId)
        var rootTrees: [AXNode] = []
        if let tree = dump(element: rootElement, depth: 0, state: &state, path: "0", visible: true, childSource: nil) {
            rootTrees.append(tree)
        }
        if let menuBarValue = axValue(appElement, kAXMenuBarAttribute),
           isAXElement(menuBarValue) {
            let menuBarElement = menuBarValue as! AXUIElement
            if !elementEquals(rootElement, appElement),
               !elementEquals(menuBarElement, rootElement),
               let menuTree = dump(
                element: menuBarElement,
                depth: 0,
                state: &state,
                path: "\(rootTrees.count)",
                visible: true,
                childSource: nil
               ) {
                rootTrees.append(menuTree)
            }
        }
        let tree = rootTrees.count > 1 ? syntheticRootsNode(rootTrees) : rootTrees.first

        if state.focusedElementPath == nil,
           state.focusCandidatePaths.isEmpty,
           let webAreaCandidatePath = state.webAreaCandidatePath {
            state.recordFocusCandidate(path: webAreaCandidatePath, exact: false)
        }

        if state.truncated {
            warnings.append("AX tree truncated")
        }
        if tree?.role == nil && tree?.children == nil {
            warnings.append("AX tree contained no readable attributes")
        }

        let renderedTree = tree.map {
            renderAXTree(
                $0,
                focusedElementPath: state.focusedElementPath,
                focusCandidatePaths: state.focusCandidatePaths.isEmpty ? nil : state.focusCandidatePaths
            )
        }

        state.timings.emitIfEnabled()

        return SnapshotResult(
            target: target,
            axTree: tree,
            renderedTree: renderedTree,
            focusedElementPath: state.focusedElementPath,
            focusCandidatePaths: state.focusCandidatePaths.isEmpty ? nil : state.focusCandidatePaths,
            warnings: warnings.isEmpty ? nil : warnings
        )
    }

    private func performOnMain<T>(_ work: @escaping @Sendable () throws -> T) throws -> T {
        if Thread.isMainThread {
            return try work()
        }

        nonisolated(unsafe) var result: Result<T, Error>?
        DispatchQueue.main.sync {
            do {
                result = .success(try work())
            } catch {
                result = .failure(error)
            }
        }
        return try result!.get()
    }

    @MainActor
    private func overlayController() -> OverlayPanelController {
        if let overlayPanel {
            return overlayPanel
        }
        let controller = OverlayPanelController()
        overlayPanel = controller
        return controller
    }

    @objc private func frontmostApplicationChanged(_ notification: Notification) {
        refreshAXObserver()
        emit(type: "window.changed", target: frontmostTarget())
    }

    private func refreshAXObserver() {
        guard let pid = frontmostTarget().pid, pid != observedPid else { return }

        if let observer = axObserver {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        }

        observedPid = pid
        let appElement = AXUIElementCreateApplication(pid)
        observedFocusedElement = focusedUIElement(in: appElement)
        var observer: AXObserver?
        let result = AXObserverCreate(pid, axObserverCallback, &observer)
        guard result == .success, let observer else {
            axObserver = nil
            return
        }

        let refcon = Unmanaged.passUnretained(self).toOpaque()
        let notifications = [
            kAXFocusedWindowChangedNotification,
            kAXFocusedUIElementChangedNotification,
            kAXWindowMiniaturizedNotification,
            kAXWindowDeminiaturizedNotification
        ]

        for notification in notifications {
            AXObserverAddNotification(observer, appElement, notification as CFString, refcon)
        }

        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        axObserver = observer
    }

    fileprivate func handleAXNotification(_ notification: String, element: AXUIElement) {
        if notification == String(kAXFocusedUIElementChangedNotification)
            || notification == String(kAXFocusedWindowChangedNotification) {
            observedFocusedElement = focusedUIElement(in: element) ?? element
        }

        let target = frontmostTarget()
        emit(type: "window.changed", target: target)
    }

    private func installEventTap() {
        if eventTap != nil { return }

        let rawMask =
            (1 << CGEventType.leftMouseDown.rawValue)
            | (1 << CGEventType.leftMouseUp.rawValue)
            | (1 << CGEventType.rightMouseDown.rawValue)
            | (1 << CGEventType.rightMouseUp.rawValue)
            | (1 << CGEventType.leftMouseDragged.rawValue)
            | (1 << CGEventType.keyDown.rawValue)
            | (1 << CGEventType.keyUp.rawValue)
            | (1 << CGEventType.scrollWheel.rawValue)

        let refcon = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .listenOnly,
            eventsOfInterest: CGEventMask(rawMask),
            callback: eventTapCallback,
            userInfo: refcon
        ) else {
            FileHandle.standardError.write(Data("Unable to create event tap\n".utf8))
            return
        }

        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        eventTap = tap
        eventTapSource = source
    }

    fileprivate func handleCGEvent(type: CGEventType, event: CGEvent) {
        let eventType: String
        switch type {
        case .leftMouseDown:
            eventType = "mouse.click"
        case .rightMouseDown:
            eventType = "mouse.context_menu"
        case .leftMouseUp, .rightMouseUp:
            eventType = "mouse.up"
        case .leftMouseDragged:
            eventType = "mouse.drag"
        case .scrollWheel:
            eventType = "mouse.scroll"
        case .keyDown:
            eventType = classifyKeyEvent(event)
        case .keyUp:
            eventType = "keyboard.key_up"
        default:
            return
        }

        if shouldIgnoreOverlayMouseEvent(type) {
            return
        }

        let location = event.location
        emit(
            type: eventType,
            target: frontmostTarget(),
            point: Point(x: location.x, y: location.y),
            modifiers: modifierNames(event.flags),
            input: inputPayload(type: type, event: event)
        )
    }

    private func emit(
        type: String,
        target: TargetInfo?,
        point: Point? = nil,
        modifiers: [String]? = nil,
        input: InputEventPayload? = nil
    ) {
        output.event(BridgeEvent(
            type: type,
            timestamp: dateFormatter.string(from: Date()),
            target: target,
            point: point,
            modifiers: modifiers,
            input: input
        ))
    }

    private func shouldIgnoreOverlayMouseEvent(_ type: CGEventType) -> Bool {
        guard isOverlayMouseEvent(type) else { return false }
        return MainActor.assumeIsolated {
            overlayPanel?.isHandlingMouseEvent() == true
        }
    }
}

private func isOverlayMouseEvent(_ type: CGEventType) -> Bool {
    switch type {
    case .leftMouseDown,
         .leftMouseUp,
         .rightMouseDown,
         .rightMouseUp,
         .leftMouseDragged,
         .scrollWheel:
        return true
    default:
        return false
    }
}

private func focusedUIElement(in element: AXUIElement) -> AXUIElement? {
    guard let value = axValue(element, kAXFocusedUIElementAttribute),
          isAXElement(value) else {
        return nil
    }
    return (value as! AXUIElement)
}


private func eventTapCallback(
    proxy: CGEventTapProxy,
    type: CGEventType,
    event: CGEvent,
    refcon: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    if let refcon {
        let bridge = Unmanaged<Bridge>.fromOpaque(refcon).takeUnretainedValue()
        bridge.handleCGEvent(type: type, event: event)
    }
    return Unmanaged.passUnretained(event)
}

private func axObserverCallback(
    observer: AXObserver,
    element: AXUIElement,
    notification: CFString,
    refcon: UnsafeMutableRawPointer?
) {
    if let refcon {
        let bridge = Unmanaged<Bridge>.fromOpaque(refcon).takeUnretainedValue()
        bridge.handleAXNotification(notification as String, element: element)
    }
}
