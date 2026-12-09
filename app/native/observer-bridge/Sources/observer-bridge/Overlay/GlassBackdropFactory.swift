import AppKit
import QuartzCore

@MainActor
enum GlassBackdropFactory {
    static func make(frame: NSRect) -> NSView {
        if #available(macOS 26.0, *),
           let glassView = makeRuntimeGlassEffectView(frame: frame) {
            return glassView
        }

        let effectView = NSVisualEffectView(frame: frame)
        effectView.material = .hudWindow
        effectView.blendingMode = .behindWindow
        effectView.state = .active
        configureCommon(effectView)
        return effectView
    }

    private static func makeRuntimeGlassEffectView(frame: NSRect) -> NSView? {
        guard let viewType = NSClassFromString("NSGlassEffectView") as? NSView.Type else {
            return nil
        }
        let view = viewType.init(frame: frame)
        configureCommon(view)
        return view
    }

    private static func configureCommon(_ view: NSView) {
        view.wantsLayer = true
        view.layer?.cornerRadius = 26
        view.layer?.cornerCurve = .continuous
        view.layer?.masksToBounds = true
    }
}

func preferredOverlayBottomLeft() -> NSPoint {
    guard let screen = NSScreen.main ?? NSScreen.screens.first else {
        return NSPoint(x: 16, y: 24)
    }

    let edgeInset: CGFloat = 16
    let bottomInset: CGFloat = 24
    let visible = screen.visibleFrame

    return NSPoint(
        x: visible.minX + edgeInset,
        y: visible.minY + bottomInset
    )
}

func activityLabelCountText(_ count: Int) -> String {
    count == 1 ? "1 activity label" : "\(count) activity labels"
}

