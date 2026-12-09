import AppKit
import ApplicationServices
import Foundation

let selectedTextAttributeNames: [String] = [
    "AXSelectedText",
    "AXSelectedTextRange",
    "AXSelectedTextMarkerRange"
]

let textRangeParameterizedAttributeNames = (
    attributedString: "AXAttributedStringForRange",
    string: "AXStringForRange"
)

let webAreaMarkerAttributeNames = (
    chromeNodeId: "ChromeAXNodeId",
    startMarker: "AXStartTextMarker",
    endMarker: "AXEndTextMarker"
)

let webAreaMarkerParameterizedAttributeNames = (
    nextLineEndMarker: "AXNextLineEndTextMarkerForTextMarker",
    attributedString: "AXAttributedStringForTextMarkerRange",
    string: "AXStringForTextMarkerRange"
)

func shouldFetchParameterizedAttributeNames(role: String?) -> Bool {
    role == "AXTextArea" || role == "AXWebArea"
}

func shouldFetchSelectedText(role: String?, focused: Bool?) -> Bool {
    guard role != nil else { return focused == true }
    return focused == true || isTextEntryRole(role) || role == "AXWebArea"
}

func isTextEntryRole(_ role: String?) -> Bool {
    role == "AXTextArea" || role == "AXTextField" || role == "AXSearchField"
}

func enrichTextAreaAttributedText(
    into attrs: inout [String: AnyObject],
    element: AXUIElement,
    role: String?,
    parameterizedNames: [String],
    timings: inout AXTimingCollector
) -> AXAttributedText? {
    guard role == "AXTextArea" else { return nil }
    guard parameterizedNames.contains(textRangeParameterizedAttributeNames.attributedString) ||
          parameterizedNames.contains(textRangeParameterizedAttributeNames.string) else {
        return nil
    }

    let length = intValue(attrs["AXNumberOfCharacters"]) ?? stringValue(attrs[kAXValueAttribute]).map { Array($0).count } ?? 0
    guard length > 0,
          let rangeValue = axRangeValue(location: 0, length: length) else {
        return nil
    }

    if parameterizedNames.contains(textRangeParameterizedAttributeNames.attributedString),
       let attributed = parameterizedValue(
           element: element,
           attribute: textRangeParameterizedAttributeNames.attributedString,
           parameter: rangeValue,
           timings: &timings
       ),
       let attributedText = attributedTextSummary(
           attributed,
           source: textRangeParameterizedAttributeNames.attributedString
       ) {
        attrs[textRangeParameterizedAttributeNames.attributedString] = attributedText.text as NSString
        return attributedText
    }

    if parameterizedNames.contains(textRangeParameterizedAttributeNames.string),
       let textValue = parameterizedValue(
           element: element,
           attribute: textRangeParameterizedAttributeNames.string,
           parameter: rangeValue,
           timings: &timings
       ),
       let text = stringValue(textValue),
       !text.isEmpty {
        let cleanedText = cleanFetchedText(text)
        guard !cleanedText.isEmpty else { return nil }
        attrs[textRangeParameterizedAttributeNames.string] = cleanedText as NSString
        return AXAttributedText(
            text: cleanedText,
            markdown: nil,
            source: textRangeParameterizedAttributeNames.string,
            spans: nil
        )
    }

    return nil
}

func enrichWebAreaMarkerText(
    into attrs: inout [String: AnyObject],
    element: AXUIElement,
    role: String?,
    supportedAttributes: [String],
    parameterizedNames: [String],
    timings: inout AXTimingCollector
) -> AXAttributedText? {
    guard role == "AXWebArea" else { return nil }

    let supportedSet = Set(supportedAttributes)
    let hasSupportedAttributes = !supportedSet.isEmpty
    func supportsAttribute(_ name: String) -> Bool {
        !hasSupportedAttributes || supportedSet.contains(name)
    }

    guard supportsAttribute(webAreaMarkerAttributeNames.chromeNodeId),
          supportsAttribute(webAreaMarkerAttributeNames.startMarker),
          supportsAttribute(webAreaMarkerAttributeNames.endMarker),
          parameterizedNames.contains(webAreaMarkerParameterizedAttributeNames.attributedString) else {
        return nil
    }

    if attrs[webAreaMarkerAttributeNames.chromeNodeId] == nil,
       let chromeNodeId = axValue(element, webAreaMarkerAttributeNames.chromeNodeId, timings: &timings),
       !isAXErrorValue(chromeNodeId) {
        attrs[webAreaMarkerAttributeNames.chromeNodeId] = chromeNodeId
    }

    guard attrs[webAreaMarkerAttributeNames.chromeNodeId] != nil else { return nil }

    if attrs[webAreaMarkerAttributeNames.startMarker] == nil,
       let start = axValue(element, webAreaMarkerAttributeNames.startMarker, timings: &timings),
       !isAXErrorValue(start) {
        attrs[webAreaMarkerAttributeNames.startMarker] = start
    }

    if attrs[webAreaMarkerAttributeNames.endMarker] == nil,
       let end = axValue(element, webAreaMarkerAttributeNames.endMarker, timings: &timings),
       !isAXErrorValue(end) {
        attrs[webAreaMarkerAttributeNames.endMarker] = end
    }

    guard let startMarker = attrs[webAreaMarkerAttributeNames.startMarker],
          let originalEndMarker = attrs[webAreaMarkerAttributeNames.endMarker],
          isTextMarker(startMarker),
          isTextMarker(originalEndMarker) else {
        return nil
    }

    var endMarkers = [originalEndMarker]
    if parameterizedNames.contains(webAreaMarkerParameterizedAttributeNames.nextLineEndMarker),
       let nextLineEnd = parameterizedValue(
           element: element,
           attribute: webAreaMarkerParameterizedAttributeNames.nextLineEndMarker,
           parameter: originalEndMarker,
           timings: &timings
       ),
       isTextMarker(nextLineEnd) {
        if !CFEqual(nextLineEnd, originalEndMarker) {
            endMarkers.insert(nextLineEnd, at: 0)
        }
    }

    for endMarker in endMarkers {
        let markerRange = AXTextMarkerRangeCreate(
            nil,
            startMarker as! AXTextMarker,
            endMarker as! AXTextMarker
        )

        if let attributed = parameterizedValue(
            element: element,
            attribute: webAreaMarkerParameterizedAttributeNames.attributedString,
            parameter: markerRange,
            timings: &timings
        ), let attributedText = attributedTextSummary(
            attributed,
            source: webAreaMarkerParameterizedAttributeNames.attributedString
        ) {
            attrs[webAreaMarkerParameterizedAttributeNames.attributedString] = attributedText.text as NSString
            return attributedText
        }

        if parameterizedNames.contains(webAreaMarkerParameterizedAttributeNames.string),
           let textValue = parameterizedValue(
               element: element,
               attribute: webAreaMarkerParameterizedAttributeNames.string,
               parameter: markerRange,
               timings: &timings
           ),
           let text = stringValue(textValue),
           !text.isEmpty {
            let cleanedText = cleanFetchedText(text)
            guard !cleanedText.isEmpty else { continue }
            attrs[webAreaMarkerParameterizedAttributeNames.string] = cleanedText as NSString
            return AXAttributedText(
                text: cleanedText,
                markdown: nil,
                source: webAreaMarkerParameterizedAttributeNames.string,
                spans: nil
            )
        }
    }

    return nil
}

func selectedTextValue(
    element: AXUIElement,
    attrs: [String: AnyObject],
    role: String?,
    timings: inout AXTimingCollector
) -> String? {
    if let role, role.lowercased().contains("secure") || role.lowercased().contains("password") {
        return nil
    }

    var textAttrs = attrs
    for name in selectedTextAttributeNames where textAttrs[name] == nil {
        if let value = axValue(element, name, timings: &timings), !isAXErrorValue(value) {
            textAttrs[name] = value
        }
    }

    if let selected = stringValue(textAttrs["AXSelectedText"]), !selected.isEmpty {
        return truncate(selected)
    }

    if let markerRange = textAttrs["AXSelectedTextMarkerRange"],
       let markerText = parameterizedString(
        element: element,
        attribute: "AXStringForTextMarkerRange",
        parameter: markerRange,
        timings: &timings
       ),
       !markerText.isEmpty {
        return truncate(markerText)
    }

    if let range = rangeValue(textAttrs["AXSelectedTextRange"]),
       let value = stringValue(textAttrs[kAXValueAttribute]),
       range.location >= 0,
       range.length > 0 {
        let characters = Array(value)
        let start = min(range.location, characters.count)
        let end = min(start + range.length, characters.count)
        if start < end {
            return truncate(String(characters[start..<end]))
        }
    }

    return nil
}

func parameterizedString(
    element: AXUIElement,
    attribute: String,
    parameter: AnyObject,
    timings: inout AXTimingCollector
) -> String? {
    guard let value = parameterizedValue(
        element: element,
        attribute: attribute,
        parameter: parameter,
        timings: &timings
    ) else {
        return nil
    }

    if let string = value as? String {
        return string
    }
    if let attributed = value as? NSAttributedString {
        return attributed.string
    }
    return nil
}

func attributedTextSummary(_ value: AnyObject, source: String) -> AXAttributedText? {
    if let attributed = value as? NSAttributedString {
        return attributedTextSummary(attributed, source: source)
    }
    if let text = stringValue(value), !text.isEmpty {
        let cleanedText = cleanFetchedText(text)
        guard !cleanedText.isEmpty else { return nil }
        return AXAttributedText(text: cleanedText, markdown: nil, source: source, spans: nil)
    }
    return nil
}

func attributedTextSummary(_ attributed: NSAttributedString, source: String) -> AXAttributedText? {
    let text = cleanFetchedText(attributed.string)
    guard !text.isEmpty else { return nil }

    let nsText = text as NSString
    let limitedLength = min(attributed.length, nsText.length)
    guard limitedLength > 0 else {
        return AXAttributedText(text: text, markdown: nil, source: source, spans: nil)
    }

    var spans: [AXAttributedTextSpan] = []
    attributed.enumerateAttributes(
        in: NSRange(location: 0, length: limitedLength),
        options: []
    ) { attributes, range, _ in
        let end = min(range.location + range.length, limitedLength)
        guard end > range.location else { return }
        let safeRange = NSRange(location: range.location, length: end - range.location)
        let spanText = nsText.substring(with: safeRange)
        let styles = attributedSpanStyles(attributes)
        let url = attributedSpanURL(attributes)
        let headingLevel = attributedSpanHeadingLevel(attributes)
        spans.append(AXAttributedTextSpan(
            start: safeRange.location,
            length: safeRange.length,
            text: spanText,
            styles: styles.isEmpty ? nil : styles,
            url: url,
            headingLevel: headingLevel
        ))
    }

    let meaningfulSpans = spans.filter { span in
        (span.styles?.isEmpty == false) || span.url != nil || span.headingLevel != nil
    }
    return AXAttributedText(
        text: text,
        markdown: markdownText(from: spans, fallback: text),
        source: source,
        spans: meaningfulSpans.isEmpty ? nil : spans
    )
}

func cleanFetchedText(_ text: String) -> String {
    truncate(
        text
            .replacingOccurrences(of: "\u{fffc}", with: " ")
            .replacingOccurrences(of: "\u{fffd}", with: " ")
    )
}

func attributedSpanStyles(_ attributes: [NSAttributedString.Key: Any]) -> [String] {
    var styles = Set<String>()

    if let font = attributes[.font] as? NSFont {
        let traits = NSFontManager.shared.traits(of: font)
        if traits.contains(.boldFontMask) {
            styles.insert("bold")
        }
        if traits.contains(.italicFontMask) {
            styles.insert("italic")
        }
        if font.fontName.lowercased().contains("mono") {
            styles.insert("code")
        }
    }
    if let underline = intFromAttribute(attributes[.underlineStyle]), underline != 0 {
        styles.insert("underline")
    }
    if let strikethrough = intFromAttribute(attributes[.strikethroughStyle]), strikethrough != 0 {
        styles.insert("strikethrough")
    }
    if let superscript = intFromAttribute(attributes[.superscript]) {
        if superscript > 0 {
            styles.insert("superscript")
        } else if superscript < 0 {
            styles.insert("subscript")
        }
    }

    return styles.sorted()
}

func attributedSpanURL(_ attributes: [NSAttributedString.Key: Any]) -> String? {
    if let url = attributes[.link] as? URL {
        return url.absoluteString
    }
    if let url = attributes[.link] as? NSURL {
        return url.absoluteString
    }
    if let text = attributes[.link] as? String, !text.isEmpty {
        return text
    }

    for key in ["AXLink", "NSAccessibilityLinkTextAttribute"] {
        let value = attributes[NSAttributedString.Key(key)]
        if let url = value as? URL {
            return url.absoluteString
        }
        if let url = value as? NSURL {
            return url.absoluteString
        }
        if let text = value as? String, !text.isEmpty {
            return text
        }
    }

    return nil
}

func attributedSpanHeadingLevel(_ attributes: [NSAttributedString.Key: Any]) -> Int? {
    for key in ["AXHeadingLevel", "NSAccessibilityHeadingLevelTextAttribute"] {
        if let value = intFromAttribute(attributes[NSAttributedString.Key(key)]), value > 0 {
            return value
        }
    }
    return nil
}

func intFromAttribute(_ value: Any?) -> Int? {
    if let number = value as? NSNumber {
        return number.intValue
    }
    if let int = value as? Int {
        return int
    }
    if let string = value as? String {
        return Int(string)
    }
    return nil
}

func markdownText(from spans: [AXAttributedTextSpan], fallback: String) -> String? {
    var hasMarkdown = false
    let fragments = spans.map { span -> String in
        let (fragment, didApplyMarkdown) = markdownFragment(
            text: span.text,
            styles: span.styles ?? [],
            url: span.url
        )
        hasMarkdown = hasMarkdown || didApplyMarkdown
        return fragment
    }
    guard hasMarkdown else { return nil }
    let markdown = fragments.joined()
    return markdown.isEmpty ? fallback : markdown
}

func markdownFragment(text: String, styles: [String], url: String?) -> (String, Bool) {
    guard !text.isEmpty else { return ("", false) }
    var value = escapeMarkdownText(text)
    var didApplyMarkdown = false

    if styles.contains("code") {
        value = "`\(text.replacingOccurrences(of: "`", with: "\\`"))`"
        didApplyMarkdown = true
    } else {
        if styles.contains("bold") {
            value = "**\(value)**"
            didApplyMarkdown = true
        }
        if styles.contains("italic") {
            value = "*\(value)*"
            didApplyMarkdown = true
        }
        if styles.contains("strikethrough") {
            value = "~~\(value)~~"
            didApplyMarkdown = true
        }
    }

    if let url, !url.isEmpty {
        value = "[\(value)](\(escapeMarkdownURL(url)))"
        didApplyMarkdown = true
    }

    return (value, didApplyMarkdown)
}

func escapeMarkdownText(_ text: String) -> String {
    var value = text
    for character in ["\\", "[", "]", "(", ")", "*", "_", "~"] {
        value = value.replacingOccurrences(of: character, with: "\\\(character)")
    }
    return value
}

func escapeMarkdownURL(_ url: String) -> String {
    url.replacingOccurrences(of: ")", with: "%29")
}

func isTextMarker(_ value: AnyObject) -> Bool {
    CFGetTypeID(value) == AXTextMarkerGetTypeID()
}
