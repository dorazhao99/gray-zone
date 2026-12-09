import AppKit
import QuartzCore

@MainActor
final class OverlayPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class OverlayContentView: NSView {
    private static let expandedTextColumnWidth: CGFloat = 330

    var onDragStarted: (() -> Void)?
    var onDragMoved: (() -> Void)?
    var onDragEnded: (() -> Void)?

    private let backdrop: NSView
    private let iconView = NSImageView()
    private let windowLabel = NSTextField(labelWithString: "")
    private let transcriptLabel = NSTextField(wrappingLabelWithString: "Listening for activity...")
    private let metaLabel = NSTextField(labelWithString: "")
    private let streamLabel = NSTextField(wrappingLabelWithString: "")
    private let shimmerLayer = CAGradientLayer()
    private let borderLayer = CAShapeLayer()
    private let detailStack = NSStackView()
    private var iconConstraints: [NSLayoutConstraint] = []
    private var detailConstraints: [NSLayoutConstraint] = []
    private var currentCornerRadius: CGFloat = 26
    private var isExpanded = false
    private var isDragging = false
    private var currentTextValues: OverlayTextValues?
    private var currentIconIdentity: String?
    private var iconCache: [String: NSImage] = [:]

    override init(frame frameRect: NSRect) {
        backdrop = GlassBackdropFactory.make(frame: frameRect)
        super.init(frame: frameRect)

        wantsLayer = true
        layer?.cornerRadius = currentCornerRadius
        layer?.cornerCurve = .continuous
        layer?.masksToBounds = false

        setupBackdrop()
        setupChromeLayers()
        setupLabels()
        setupLayout()
        startShimmerIfNeeded()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    override func layout() {
        super.layout()
        shimmerLayer.frame = bounds
        borderLayer.frame = bounds
        borderLayer.path = CGPath(
            roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5),
            cornerWidth: currentCornerRadius,
            cornerHeight: currentCornerRadius,
            transform: nil
        )
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        true
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        bounds.contains(point) ? self : nil
    }

    override func resetCursorRects() {
        super.resetCursorRects()
        addCursorRect(bounds, cursor: .openHand)
    }

    override func mouseDown(with event: NSEvent) {
        guard dragHandleRect().contains(convert(event.locationInWindow, from: nil)) else { return }
        isDragging = true
        onDragStarted?()
        NSCursor.closedHand.push()
    }

    override func mouseDragged(with event: NSEvent) {
        guard isDragging else { return }
        onDragMoved?()
    }

    override func mouseUp(with event: NSEvent) {
        guard isDragging else { return }
        isDragging = false
        NSCursor.pop()
        onDragEnded?()
    }

    @discardableResult
    func updateText(_ state: OverlayState) -> Bool {
        OverlayProfiler.shared.record("content.updateText", slowMs: 4) {
            let nextValues = OverlayTextValues(state: state)
            guard nextValues != currentTextValues else { return false }

            if windowLabel.stringValue != nextValues.windowTitle {
                windowLabel.stringValue = nextValues.windowTitle
            }
            if transcriptLabel.stringValue != nextValues.transcript {
                transcriptLabel.stringValue = nextValues.transcript
            }
            if metaLabel.stringValue != nextValues.meta {
                metaLabel.stringValue = nextValues.meta
            }
            currentTextValues = nextValues
            return true
        }
    }

    /// Sets the streaming body text (hidden when empty). Returns whether it
    /// changed, so the controller knows when to re-measure the panel.
    @discardableResult
    func setStreamText(_ text: String) -> Bool {
        guard streamLabel.stringValue != text else { return false }
        streamLabel.stringValue = text
        streamLabel.isHidden = text.isEmpty
        streamLabel.preferredMaxLayoutWidth = Self.expandedTextColumnWidth
        streamLabel.invalidateIntrinsicContentSize()
        return true
    }

    func updateIconIfNeeded(for target: TargetInfo?) {
        let identity = iconIdentity(for: target)
        guard identity != currentIconIdentity else { return }

        currentIconIdentity = identity
        if let cachedIcon = iconCache[identity] {
            OverlayProfiler.shared.increment("icon.cacheHit")
            iconView.image = cachedIcon
            return
        }

        let icon = OverlayProfiler.shared.record("icon.load", slowMs: 4) {
            appIcon(for: target)
        }
        iconCache[identity] = icon
        iconView.image = icon
    }

    func expandedFittingSize(width: CGFloat, minimumHeight: CGFloat) -> NSSize {
        let arrangedSubviews = detailStack.arrangedSubviews.filter { !$0.isHidden }
        let textHeight = arrangedSubviews.reduce(CGFloat(0)) { total, view in
            total + ceil(view.intrinsicContentSize.height)
        }
        let spacing = detailStack.spacing * CGFloat(max(0, arrangedSubviews.count - 1))
        let verticalPadding: CGFloat = 24

        return NSSize(
            width: width,
            height: max(minimumHeight, ceil(textHeight + spacing + verticalPadding))
        )
    }

    func showExpanded(animated: Bool) {
        isExpanded = true
        applyCornerRadius(22)
        detailStack.isHidden = false
        detailStack.alphaValue = animated ? 0 : 1

        NSLayoutConstraint.activate(detailConstraints)
        needsLayout = true

        guard animated else { return }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.12
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            detailStack.animator().alphaValue = 1
        }
    }

    func beginCollapse(animated: Bool) {
        isExpanded = false
        applyCornerRadius(26)
        NSLayoutConstraint.deactivate(detailConstraints)

        guard animated else {
            finishCollapsed()
            return
        }

        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.06
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            detailStack.animator().alphaValue = 0
        }
        needsLayout = true
    }

    func finishCollapsed() {
        isExpanded = false
        applyCornerRadius(26)
        detailStack.isHidden = true
        detailStack.alphaValue = 1
        NSLayoutConstraint.deactivate(detailConstraints)
        needsLayout = true
    }

    private func applyCornerRadius(_ radius: CGFloat) {
        currentCornerRadius = radius
        layer?.cornerRadius = currentCornerRadius
        backdrop.layer?.cornerRadius = currentCornerRadius
        shimmerLayer.cornerRadius = currentCornerRadius
    }

    private func dragHandleRect() -> NSRect {
        bounds
    }

    private func setupBackdrop() {
        backdrop.translatesAutoresizingMaskIntoConstraints = false
        addSubview(backdrop)
        NSLayoutConstraint.activate([
            backdrop.leadingAnchor.constraint(equalTo: leadingAnchor),
            backdrop.trailingAnchor.constraint(equalTo: trailingAnchor),
            backdrop.topAnchor.constraint(equalTo: topAnchor),
            backdrop.bottomAnchor.constraint(equalTo: bottomAnchor)
        ])
    }

    private func setupChromeLayers() {
        shimmerLayer.colors = [
            NSColor.clear.cgColor,
            NSColor.white.withAlphaComponent(0.22).cgColor,
            NSColor.clear.cgColor
        ]
        shimmerLayer.locations = [0.0, 0.12, 0.24]
        shimmerLayer.startPoint = CGPoint(x: 0, y: 0)
        shimmerLayer.endPoint = CGPoint(x: 1, y: 1)
        shimmerLayer.cornerRadius = currentCornerRadius
        shimmerLayer.cornerCurve = .continuous
        shimmerLayer.masksToBounds = true
        layer?.addSublayer(shimmerLayer)

        borderLayer.strokeColor = NSColor.white.withAlphaComponent(0.32).cgColor
        borderLayer.fillColor = NSColor.clear.cgColor
        borderLayer.lineWidth = 1
        layer?.addSublayer(borderLayer)
    }

    private func setupLabels() {
        iconView.image = appIcon(for: nil)
        iconView.imageAlignment = .alignCenter
        iconView.imageScaling = .scaleProportionallyUpOrDown
        iconView.translatesAutoresizingMaskIntoConstraints = false

        [windowLabel, transcriptLabel, metaLabel].forEach { label in
            label.backgroundColor = .clear
            label.isBezeled = false
            label.isEditable = false
            label.isSelectable = false
            label.drawsBackground = false
            label.usesSingleLineMode = true
            label.lineBreakMode = .byTruncatingTail
            label.cell?.lineBreakMode = .byTruncatingTail
            label.cell?.usesSingleLineMode = true
            label.cell?.truncatesLastVisibleLine = true
            label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            label.setContentHuggingPriority(.defaultLow, for: .horizontal)
            label.translatesAutoresizingMaskIntoConstraints = false
        }

        windowLabel.font = .systemFont(ofSize: 11, weight: .medium)
        windowLabel.textColor = .secondaryLabelColor
        windowLabel.maximumNumberOfLines = 1

        transcriptLabel.font = .systemFont(ofSize: 13, weight: .semibold)
        transcriptLabel.textColor = .labelColor
        transcriptLabel.maximumNumberOfLines = 1

        metaLabel.font = .monospacedDigitSystemFont(ofSize: 10, weight: .medium)
        metaLabel.textColor = .tertiaryLabelColor

        // Multi-line streaming text that wraps and drives the panel's height.
        streamLabel.backgroundColor = .clear
        streamLabel.isBezeled = false
        streamLabel.isEditable = false
        streamLabel.isSelectable = false
        streamLabel.drawsBackground = false
        streamLabel.font = .systemFont(ofSize: 12, weight: .regular)
        streamLabel.textColor = .secondaryLabelColor
        streamLabel.maximumNumberOfLines = 0
        streamLabel.lineBreakMode = .byWordWrapping
        streamLabel.cell?.wraps = true
        streamLabel.cell?.isScrollable = false
        streamLabel.preferredMaxLayoutWidth = Self.expandedTextColumnWidth
        streamLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        streamLabel.translatesAutoresizingMaskIntoConstraints = false
        streamLabel.isHidden = true
    }

    private func setupLayout() {
        detailStack.orientation = .vertical
        detailStack.alignment = .leading
        detailStack.spacing = 5
        detailStack.isHidden = true
        detailStack.wantsLayer = true
        detailStack.layer?.masksToBounds = true
        detailStack.translatesAutoresizingMaskIntoConstraints = false
        detailStack.addArrangedSubview(transcriptLabel)
        detailStack.addArrangedSubview(windowLabel)
        detailStack.addArrangedSubview(metaLabel)
        detailStack.addArrangedSubview(streamLabel)

        addSubview(iconView)
        addSubview(detailStack)

        iconConstraints = [
            iconView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            iconView.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -10)
        ]

        detailConstraints = [
            detailStack.leadingAnchor.constraint(equalTo: iconView.trailingAnchor, constant: 12),
            detailStack.widthAnchor.constraint(equalToConstant: Self.expandedTextColumnWidth),
            detailStack.topAnchor.constraint(equalTo: topAnchor, constant: 12),
            detailStack.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor, constant: -12),

            windowLabel.widthAnchor.constraint(equalTo: detailStack.widthAnchor),
            transcriptLabel.widthAnchor.constraint(equalTo: detailStack.widthAnchor),
            metaLabel.widthAnchor.constraint(equalTo: detailStack.widthAnchor),
            streamLabel.widthAnchor.constraint(equalTo: detailStack.widthAnchor)
        ]

        NSLayoutConstraint.activate([
            iconView.widthAnchor.constraint(equalToConstant: 32),
            iconView.heightAnchor.constraint(equalToConstant: 32)
        ])
        NSLayoutConstraint.activate(iconConstraints)
    }

    private func startShimmerIfNeeded() {
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else {
            shimmerLayer.removeAllAnimations()
            return
        }
        guard shimmerLayer.animation(forKey: "shimmer") == nil else { return }

        let animation = CABasicAnimation(keyPath: "locations")
        animation.fromValue = [0.0, 0.12, 0.24]
        animation.toValue = [0.76, 0.88, 1.0]
        animation.duration = 3.6
        animation.repeatCount = .infinity
        animation.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        shimmerLayer.add(animation, forKey: "shimmer")
    }

}

