import AppKit
import ApplicationServices
import Foundation

struct AXTimingMetric {
    var count = 0
    var totalNanoseconds: UInt64 = 0
}

struct AXTimingCollector {
    var enabled: Bool
    private var metrics: [String: AXTimingMetric] = [:]

    init(enabled: Bool = ProcessInfo.processInfo.environment["OBSERVER_AX_TIMINGS"] == "1") {
        self.enabled = enabled
    }

    mutating func record<T>(_ name: String, _ body: () -> T) -> T {
        guard enabled else {
            return body()
        }

        let start = DispatchTime.now().uptimeNanoseconds
        let result = body()
        let elapsed = DispatchTime.now().uptimeNanoseconds - start
        var metric = metrics[name] ?? AXTimingMetric()
        metric.count += 1
        metric.totalNanoseconds += elapsed
        metrics[name] = metric
        return result
    }

    mutating func increment(_ name: String) {
        guard enabled else { return }
        var metric = metrics[name] ?? AXTimingMetric()
        metric.count += 1
        metrics[name] = metric
    }

    mutating func addElapsed(_ name: String, nanoseconds: UInt64) {
        guard enabled else { return }
        var metric = metrics[name] ?? AXTimingMetric()
        metric.count += 1
        metric.totalNanoseconds += nanoseconds
        metrics[name] = metric
    }

    func emitIfEnabled() {
        guard enabled, !metrics.isEmpty else { return }

        let lines = metrics.keys.sorted().map { key -> String in
            let metric = metrics[key] ?? AXTimingMetric()
            let totalMs = Double(metric.totalNanoseconds) / 1_000_000
            let averageMs = metric.count > 0 ? totalMs / Double(metric.count) : 0
            return String(
                format: "[observer ax timings] %@ count=%d total_ms=%.2f avg_ms=%.3f",
                key,
                metric.count,
                totalMs,
                averageMs
            )
        }
        FileHandle.standardError.write(Data((lines.joined(separator: "\n") + "\n").utf8))
    }
}

func axAttributeNames(_ element: AXUIElement, timings: inout AXTimingCollector) -> [String]? {
    timings.record("attribute-name fetches") {
        var value: CFArray?
        guard AXUIElementCopyAttributeNames(element, &value) == .success else {
            return nil
        }
        return value as? [String]
    }
}

func axAttributeNames(_ element: AXUIElement) -> [String]? {
    var timings = AXTimingCollector(enabled: false)
    return axAttributeNames(element, timings: &timings)
}

func attributeMap(
    _ element: AXUIElement,
    names: [String],
    timings: inout AXTimingCollector,
    fallbackWhenBatchFails: Bool = true
) -> [String: AnyObject] {
    guard !names.isEmpty else { return [:] }

    let fetch = timings.record("batched scalar fetches") { () -> (AXError, CFArray?) in
        var values: CFArray?
        let result = AXUIElementCopyMultipleAttributeValues(
            element,
            names as CFArray,
            AXCopyMultipleAttributeOptions(rawValue: 0),
            &values
        )
        return (result, values)
    }

    var attributes: [String: AnyObject] = [:]
    if fetch.0 == .success, let values = fetch.1 as? [AnyObject] {
        for (index, value) in values.enumerated() where index < names.count {
            if !isAXErrorValue(value) {
                attributes[names[index]] = value
            }
        }
    } else if fallbackWhenBatchFails {
        for name in names {
            if let value = axValue(element, name, timings: &timings), !isAXErrorValue(value) {
                attributes[name] = value
            }
        }
    }

    return attributes
}

func attributeMap(_ element: AXUIElement, names: [String]) -> [String: AnyObject] {
    var timings = AXTimingCollector(enabled: false)
    return attributeMap(element, names: names, timings: &timings)
}

func arrayAttributeValue(_ element: AXUIElement, _ attribute: String, timings: inout AXTimingCollector) -> AnyObject? {
    timings.record("array fetches") {
        var count: CFIndex = 0
        let countResult = AXUIElementGetAttributeValueCount(element, attribute as CFString, &count)
        let requestedCount = countResult == .success && count > 0 ? min(count, maxArrayAttributeValues) : maxArrayAttributeValues

        if requestedCount > 0 {
            var values: CFArray?
            if AXUIElementCopyAttributeValues(element, attribute as CFString, 0, requestedCount, &values) == .success,
               let values {
                return values
            }
        }

        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
            return nil
        }
        return value as AnyObject?
    }
}

func arrayAttributeValue(_ element: AXUIElement, _ attribute: String) -> AnyObject? {
    var timings = AXTimingCollector(enabled: false)
    return arrayAttributeValue(element, attribute, timings: &timings)
}

func parameterizedAttributeNames(_ element: AXUIElement, timings: inout AXTimingCollector) -> [String] {
    timings.record("parameterized-name fetches") {
        var value: CFArray?
        guard AXUIElementCopyParameterizedAttributeNames(element, &value) == .success,
              let names = value as? [String] else {
            return []
        }
        return names.sorted()
    }
}

func parameterizedAttributeNames(_ element: AXUIElement) -> [String] {
    var timings = AXTimingCollector(enabled: false)
    return parameterizedAttributeNames(element, timings: &timings)
}

func parameterizedValue(
    element: AXUIElement,
    attribute: String,
    parameter: AnyObject,
    timings: inout AXTimingCollector
) -> AnyObject? {
    timings.record("parameterized-value fetches") {
        var value: CFTypeRef?
        let result = AXUIElementCopyParameterizedAttributeValue(
            element,
            attribute as CFString,
            parameter,
            &value
        )
        guard result == .success, let value else {
            return nil
        }

        return value as AnyObject
    }
}

func parameterizedValue(element: AXUIElement, attribute: String, parameter: AnyObject) -> AnyObject? {
    var timings = AXTimingCollector(enabled: false)
    return parameterizedValue(element: element, attribute: attribute, parameter: parameter, timings: &timings)
}

func isAttributeSettable(_ element: AXUIElement, _ attribute: String, timings: inout AXTimingCollector) -> Bool? {
    timings.record("settable checks") {
        var settable = DarwinBoolean(false)
        let result = AXUIElementIsAttributeSettable(element, attribute as CFString, &settable)
        guard result == .success else {
            return nil
        }
        return settable.boolValue
    }
}

func isAttributeSettable(_ element: AXUIElement, _ attribute: String) -> Bool? {
    var timings = AXTimingCollector(enabled: false)
    return isAttributeSettable(element, attribute, timings: &timings)
}

func actionNames(_ element: AXUIElement, timings: inout AXTimingCollector) -> [String] {
    timings.record("action fetches") {
        var value: CFArray?
        guard AXUIElementCopyActionNames(element, &value) == .success,
              let actions = value as? [String] else {
            return []
        }
        return actions
    }
}

func actionNames(_ element: AXUIElement) -> [String] {
    var timings = AXTimingCollector(enabled: false)
    return actionNames(element, timings: &timings)
}

func axValue(_ element: AXUIElement, _ attribute: String, timings: inout AXTimingCollector) -> AnyObject? {
    timings.record("single attribute fetches") {
        var value: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        guard result == .success else { return nil }
        return value as AnyObject?
    }
}

func axValue(_ element: AXUIElement, _ attribute: String) -> AnyObject? {
    var value: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
    guard result == .success else { return nil }
    return value as AnyObject?
}

func stringAttribute(_ element: AXUIElement, _ attribute: String) -> String? {
    axValue(element, attribute) as? String
}

func boolAttribute(_ element: AXUIElement, _ attribute: String) -> Bool? {
    axValue(element, attribute) as? Bool
}

func intAttribute(_ element: AXUIElement, _ attribute: String) -> Int? {
    if let number = axValue(element, attribute) as? NSNumber {
        return number.intValue
    }
    return axValue(element, attribute) as? Int
}

func urlAttribute(_ element: AXUIElement, _ attribute: String) -> String? {
    guard let value = axValue(element, attribute) else { return nil }
    if let url = value as? URL {
        return url.absoluteString
    }
    if let url = value as? NSURL {
        return url.absoluteString
    }
    if let string = value as? String {
        return string
    }
    return nil
}

func rectForElement(_ element: AXUIElement) -> Rect? {
    var origin = CGPoint.zero
    var size = CGSize.zero

    guard let position = axValue(element, kAXPositionAttribute),
          let elementSize = axValue(element, kAXSizeAttribute),
          CFGetTypeID(position) == AXValueGetTypeID(),
          CFGetTypeID(elementSize) == AXValueGetTypeID() else {
        return nil
    }

    AXValueGetValue(position as! AXValue, .cgPoint, &origin)
    AXValueGetValue(elementSize as! AXValue, .cgSize, &size)

    return Rect(x: origin.x, y: origin.y, width: size.width, height: size.height)
}
