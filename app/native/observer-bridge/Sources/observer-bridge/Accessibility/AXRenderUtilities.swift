import Foundation

func mapNode(_ node: AXDisplayNode, transform: (AXDisplayNode) -> AXDisplayNode) -> AXDisplayNode {
    var next = node
    next.children = node.children.map { mapNode($0, transform: transform) }
    return transform(next)
}

func refreshFocus(_ roots: [AXDisplayNode]) -> [AXDisplayNode] {
    roots.map(refreshNode)
}

func refreshNode(_ node: AXDisplayNode) -> AXDisplayNode {
    var next = node
    next.children = node.children.map(refreshNode)
    next.sourcePaths = nodeSourcePaths(next)
    next.containsFocus = next.node.focused == true || next.children.contains(where: \.containsFocus)
    return next
}

func appendIfDistinct(_ parts: inout [String], label: String, value: String?, primary: String?) {
    guard let cleaned = cleanInline(value), normalized(cleaned) != normalized(primary) else { return }
    parts.append("\(label): \(cleaned)")
}

func appendIdentifierIfDistinct(_ parts: inout [String], value: String?, primary: String?) {
    guard let cleaned = cleanInline(value) else { return }
    let normalizedIdentifier = normalized(cleaned)
    if normalizedIdentifier == normalized(primary) {
        return
    }
    if let primary, containsRenderedIdentifier(primary, identifier: cleaned) {
        return
    }
    if parts.contains(where: { containsRenderedIdentifier($0, identifier: cleaned) }) {
        return
    }
    parts.append("ID: \(cleaned)")
}

func nodeValue(_ node: AXDisplayNode) -> String? {
    firstNonEmpty(node.valueOverride, node.node.value)
}

func displayIdentifier(_ node: AXDisplayNode) -> String? {
    if node.suppressIdentifier { return nil }
    return firstNonEmpty(node.identifierOverride, node.node.identifier)
}

func containsRenderedIdentifier(_ text: String, identifier: String) -> Bool {
    let escaped = NSRegularExpression.escapedPattern(for: identifier)
    let pattern = "(^|,\\s*)ID:\\s*\(escaped)(,|$)"
    return text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
}

func valueKind(_ node: AXNode) -> String {
    let value = node.value ?? ""
    if isFloatValuedControl(node.role), Double(value) != nil {
        return "float"
    }
    if value == "true" || value == "false" {
        return "boolean"
    }
    if Int(value) != nil {
        return "integer"
    }
    if Double(value) != nil, value.contains(".") {
        return "float"
    }
    if value.range(
        of: #"^\d{4}-\d{2}-\d{2}"#,
        options: .regularExpression
    ) != nil {
        return "date"
    }
    return "string"
}

func isFloatValuedControl(_ role: String?) -> Bool {
    role == "AXSplitter" || role == "AXSlider" || role == "AXValueIndicator"
}

func shortenURL(_ url: String?) -> String? {
    guard let url, !url.isEmpty else { return nil }
    guard let parsed = URL(string: url), let scheme = parsed.scheme else {
        return truncateMiddle(url, limit: 96)
    }
    if scheme == "about" { return url }
    if scheme != "http", scheme != "https" {
        return truncateMiddle(url, limit: 96)
    }

    var text = parsed.host ?? ""
    text += parsed.path
    if let query = parsed.query, !query.isEmpty {
        text += "?\(query)"
    }
    if let fragment = parsed.fragment, !fragment.isEmpty {
        text += "#\(fragment)"
    }
    return truncateMiddle(text, limit: 96)
}

func truncateMiddle(_ value: String, limit: Int) -> String {
    guard value.count > limit else { return value }
    return String(value.prefix(max(0, limit - 3))) + "..."
}

func firstNonEmptyFrom(_ values: [String?]) -> String? {
    values.compactMap(cleanInline).first
}

func firstSpecificLabel(_ values: String?...) -> String? {
    values.compactMap(cleanInline).first { !isGenericMenuLabel($0) }
}

func isGenericMenuLabel(_ value: String) -> Bool {
    let label = normalized(value)
    return label == "menu" || label == "menu item"
}

func cleanInline(_ value: String?) -> String? {
    guard let value else { return nil }
    let cleaned = value
        .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    return cleaned.isEmpty ? nil : cleaned
}

func isOnlyZeroWidth(_ value: String?) -> Bool {
    guard let value, !value.isEmpty else { return false }
    return value.range(of: #"^[\u{200B}-\u{200D}\u{FEFF}]+$"#, options: .regularExpression) != nil
}

func cleanMultiline(_ value: String?) -> String? {
    guard let value else { return nil }
    let cleaned = value
        .replacingOccurrences(of: "\r\n", with: "\n")
        .replacingOccurrences(of: "\r", with: "\n")
        .trimmingCharacters(in: CharacterSet(charactersIn: "\n"))
    return cleaned.isEmpty ? nil : cleaned
}

func normalized(_ value: String?) -> String {
    cleanInline(value)?.lowercased() ?? ""
}

func isInaccessiblePlaceholder(_ value: String?) -> Bool {
    let normalizedValue = normalized(value)
    return normalizedValue == "the editor is not accessible at this time..." || normalizedValue == "not accessible"
}

func dedupe(_ values: [String]) -> [String] {
    var seen = Set<String>()
    var result: [String] = []
    for value in values where !seen.contains(value) {
        seen.insert(value)
        result.append(value)
    }
    return result
}

func joinNonEmpty(_ left: String?, _ right: String?, separator: String) -> String? {
    let values = [left, right].compactMap(cleanInline)
    return values.isEmpty ? nil : values.joined(separator: separator)
}

func renderIndent(_ depth: Int) -> String {
    String(repeating: "\t", count: depth)
}
