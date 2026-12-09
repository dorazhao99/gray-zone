import Foundation

struct Rect: Codable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double

    init?(x: Double, y: Double, width: Double, height: Double) {
        guard x.isFinite, y.isFinite, width.isFinite, height.isFinite else {
            return nil
        }

        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

struct TargetInfo: Codable {
    var appName: String?
    var bundleId: String?
    var pid: Int32?
    var windowId: Int?
    var windowTitle: String?
    var bounds: Rect?
}

struct SnapshotTarget: Codable {
    let bundleId: String?
    let pid: Int32?
    let windowId: Int?
}

struct TextRange: Codable {
    let location: Int
    let length: Int
}

struct BridgeEvent: Codable {
    let type: String
    let timestamp: String
    let target: TargetInfo?
    let point: Point?
    let modifiers: [String]?
    let input: InputEventPayload?
}

struct Point: Codable {
    let x: Double
    let y: Double
}

struct InputEventPayload: Codable {
    let kind: String
    let keyCode: Int?
    let characters: String?
    let charactersIgnoringModifiers: String?
    let modifierFlags: UInt64?
    let isRepeat: Bool?
    let buttonNumber: Int?
    let clickCount: Int?
    let eventNumber: Int?
    let pressure: Double?
    let deltaX: Double?
    let deltaY: Double?
    let eventType: String
}

struct AXAttributedTextSpan: Codable {
    let start: Int
    let length: Int
    let text: String
    let styles: [String]?
    let url: String?
    let headingLevel: Int?
}

struct AXAttributedText: Codable {
    let text: String
    let markdown: String?
    let source: String
    let spans: [AXAttributedTextSpan]?
}

struct AXNode: Codable {
    let id: Int
    let stablePath: String?
    let role: String?
    let roleName: String?
    let roleDescription: String?
    let subrole: String?
    let identifier: String?
    let title: String?
    let description: String?
    let help: String?
    let placeholderValue: String?
    let value: String?
    let attributedText: AXAttributedText?
    let valueDescription: String?
    let label: String?
    let associatedLabels: [String]?
    let url: String?
    let webAreaURL: String?
    let selectedText: String?
    let selectedRange: TextRange?
    let visibleCharacterRange: TextRange?
    let selectedItems: [String]?
    let numberOfCharacters: Int?
    let frame: Rect?
    let visibleFrame: Rect?
    let focused: Bool?
    let enabled: Bool?
    let selected: Bool?
    let visible: Bool?
    let isInvisible: Bool?
    let isValueSettable: Bool?
    let childrenCount: Int?
    let subtreeCount: Int?
    let childSource: String?
    let attributeNames: [String]?
    let parameterizedAttributeNames: [String]?
    let attributes: [String: String]?
    let settable: [String]?
    let actions: [String]?
    let actionDescriptions: [String: String]?
    let children: [AXNode]?
}

struct RenderedAXTreeSnapshot: Codable {
    let lines: [String]
    let focusedLine: String?
    let selectedText: String?
    let truncated: Bool
}

struct SnapshotResult: Codable {
    let target: TargetInfo
    let axTree: AXNode?
    let renderedTree: RenderedAXTreeSnapshot?
    let focusedElementPath: String?
    let focusCandidatePaths: [String]?
    let warnings: [String]?
}

struct NativeScreenshotCapture: Codable {
    let pngBase64: String
    let format: String
    let provider: String
    let captureMode: String
    let width: Int
    let height: Int
    let sourceId: String
    let sourceName: String
    let sourceWindowId: Int?
    let sourceWindowTitle: String?
    let capturedAt: String
}

struct VisibleWindowInfo: Codable {
    let zOrder: Int
    let appName: String?
    let bundleId: String?
    let pid: Int32
    let windowId: Int
    let windowTitle: String?
    let bounds: Rect?
}

struct WindowInventoryResult: Codable {
    let capturedAt: String
    let provider: String
    let windows: [VisibleWindowInfo]
    let totalWindowCount: Int
}

struct OverlayTranscriptItem: Codable {
    let id: String
    let category: String
    let label: String
    let timestamp: String
    let target: TargetInfo?
}

struct OverlayState: Codable {
    let visible: Bool
    let running: Bool
    let observerFocused: Bool
    let suppressed: Bool
    let updatedAt: String
    let target: TargetInfo?
    let transcript: OverlayTranscriptItem?
    let captureCount: Int?
    let inputBurstCount: Int?
}

struct NativeCommand: Decodable {
    let id: String
    let type: String
    let maxDepth: Int?
    let maxNodes: Int?
    let target: SnapshotTarget?
    let permissionKind: String?
    let targetPath: String?
    let sourceRect: Rect?
    let overlay: OverlayState?
}

struct BridgeResponse<T: Encodable>: Encodable {
    let id: String
    let kind = "response"
    let ok = true
    let result: T
}

struct EmptyBridgeResponse: Encodable {
    let id: String
    let kind = "response"
    let ok = true
}

struct BridgeErrorResponse: Encodable {
    let id: String
    let kind = "response"
    let ok = false
    let error: String
}

struct BridgeEventEnvelope: Encodable {
    let kind = "event"
    let event: BridgeEvent
}

struct PermissionResult: Encodable {
    let accessibility: Bool
    let screen: String
}

struct GuidedPermissionResult: Encodable {
    let accessibility: Bool?
    let screen: String?
    let disk: String?
    let outcome: String
    let targetPath: String?
    let targetBundlePath: String?
}
