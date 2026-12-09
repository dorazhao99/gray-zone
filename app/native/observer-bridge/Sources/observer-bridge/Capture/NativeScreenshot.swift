import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit

enum NativeScreenshotCaptureError: LocalizedError {
    case screenRecordingPermissionDenied
    case missingWindowId
    case targetWindowNotFound(Int)
    case targetWindowOffscreen(Int)
    case invalidCaptureSize(width: Double, height: Double, scale: Float)
    case imageDestinationCreateFailed
    case imageEncodingFailed

    var errorDescription: String? {
        switch self {
        case .screenRecordingPermissionDenied:
            return "Screen Recording permission is not granted"
        case .missingWindowId:
            return "Cannot capture a native screenshot without a target window id"
        case .targetWindowNotFound(let windowId):
            return "No ScreenCaptureKit window matches target window id \(windowId)"
        case .targetWindowOffscreen(let windowId):
            return "Target window id \(windowId) is not on screen"
        case .invalidCaptureSize(let width, let height, let scale):
            return "Invalid native screenshot size width=\(width) height=\(height) scale=\(scale)"
        case .imageDestinationCreateFailed:
            return "Could not create PNG image destination"
        case .imageEncodingFailed:
            return "Could not encode native screenshot as PNG"
        }
    }
}

func captureWindowPng(target: SnapshotTarget?) async throws -> NativeScreenshotCapture {
    guard CGPreflightScreenCaptureAccess() else {
        throw NativeScreenshotCaptureError.screenRecordingPermissionDenied
    }
    guard let windowId = target?.windowId else {
        throw NativeScreenshotCaptureError.missingWindowId
    }

    let content = try await SCShareableContent.current
    guard let window = content.windows.first(where: { Int($0.windowID) == windowId }) else {
        throw NativeScreenshotCaptureError.targetWindowNotFound(windowId)
    }
    guard window.isOnScreen else {
        throw NativeScreenshotCaptureError.targetWindowOffscreen(windowId)
    }

    let filter = SCContentFilter(desktopIndependentWindow: window)
    let configuration = SCStreamConfiguration()
    let scale = filter.pointPixelScale
    let contentRect = filter.contentRect
    let width = Int((contentRect.width * CGFloat(scale)).rounded())
    let height = Int((contentRect.height * CGFloat(scale)).rounded())
    guard width > 0, height > 0 else {
        throw NativeScreenshotCaptureError.invalidCaptureSize(
            width: contentRect.width,
            height: contentRect.height,
            scale: scale
        )
    }

    configuration.width = width
    configuration.height = height
    configuration.showsCursor = true
    configuration.ignoreShadowsDisplay = true
    configuration.ignoreShadowsSingleWindow = true
    configuration.shouldBeOpaque = true

    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
    let png = try pngData(from: image)

    let windowTitle = nonEmptyScreenshotText(window.title)
    let appName = nonEmptyScreenshotText(window.owningApplication?.applicationName)
    let sourceName = [appName, windowTitle].compactMap { $0 }.joined(separator: " - ")

    return NativeScreenshotCapture(
        pngBase64: png.base64EncodedString(),
        format: "png",
        provider: "native-screencapturekit",
        captureMode: "desktop-independent-window",
        width: image.width,
        height: image.height,
        sourceId: "window:\(window.windowID)",
        sourceName: sourceName.isEmpty ? "Window \(window.windowID)" : sourceName,
        sourceWindowId: Int(window.windowID),
        sourceWindowTitle: windowTitle,
        capturedAt: ISO8601DateFormatter().string(from: Date())
    )
}

private func pngData(from image: CGImage) throws -> Data {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else {
        throw NativeScreenshotCaptureError.imageDestinationCreateFailed
    }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else {
        throw NativeScreenshotCaptureError.imageEncodingFailed
    }
    return data as Data
}

private func nonEmptyScreenshotText(_ value: String?) -> String? {
    guard let value, !value.isEmpty else { return nil }
    return value
}
