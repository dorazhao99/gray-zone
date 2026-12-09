import AppKit
import ApplicationServices
import Foundation

func syntheticRootsNode(_ children: [AXNode]) -> AXNode {
    AXNode(
        id: 0,
        stablePath: "roots",
        role: "AXGroup",
        roleName: "roots",
        roleDescription: nil,
        subrole: nil,
        identifier: "roots",
        title: nil,
        description: nil,
        help: nil,
        placeholderValue: nil,
        value: nil,
        attributedText: nil,
        valueDescription: nil,
        label: nil,
        associatedLabels: nil,
        url: nil,
        webAreaURL: nil,
        selectedText: nil,
        selectedRange: nil,
        visibleCharacterRange: nil,
        selectedItems: nil,
        numberOfCharacters: nil,
        frame: nil,
        visibleFrame: nil,
        focused: nil,
        enabled: nil,
        selected: nil,
        visible: true,
        isInvisible: nil,
        isValueSettable: nil,
        childrenCount: children.count,
        subtreeCount: 1 + children.reduce(0) { total, child in total + (child.subtreeCount ?? 1) },
        childSource: nil,
        attributeNames: nil,
        parameterizedAttributeNames: nil,
        attributes: nil,
        settable: nil,
        actions: nil,
        actionDescriptions: nil,
        children: children
    )
}

struct AXDumpState {
    let maxDepth: Int
    let maxNodes: Int
    let focusedElement: AXUIElement?
    let bundleId: String?
    var nextId = 0
    var truncated = false
    var focusedElementPath: String?
    var focusCandidatePaths: [String] = []
    var webAreaCandidatePath: String?
    var webAreaCandidateScore = Int.min
    var timings = AXTimingCollector()

    mutating func recordFocusCandidate(path: String, exact: Bool) {
        if !focusCandidatePaths.contains(path) {
            focusCandidatePaths.append(path)
        }
        if exact && focusedElementPath == nil {
            focusedElementPath = path
        }
    }

    mutating func recordWebAreaCandidate(path: String, score: Int) {
        if webAreaCandidatePath == nil || score > webAreaCandidateScore {
            webAreaCandidatePath = path
            webAreaCandidateScore = score
        }
    }
}

let sourceCoreAttributeNames: [String] = [
    kAXRoleAttribute,
    kAXSubroleAttribute,
    kAXRoleDescriptionAttribute,
    kAXTitleAttribute,
    kAXDescriptionAttribute,
    kAXValueAttribute,
    "AXValueDescription",
    kAXPlaceholderValueAttribute,
    "AXNumberOfCharacters",
    kAXHelpAttribute,
    kAXIdentifierAttribute,
    kAXSelectedAttribute,
    kAXFocusedAttribute,
    kAXEnabledAttribute,
    "AXDisclosing",
    "AXURL",
    "AXTraits",
    "AXServesAsTitleForUIElements"
]

let sourceGeometryAttributeNames: [String] = [
    kAXPositionAttribute,
    kAXSizeAttribute
]

let sourceRelationshipAttributeNames: [String] = [
    "AXTitleUIElement",
    "AXLabelUIElements",
    "AXMenuItemPrimaryUIElement",
    "AXSharedTextUIElements"
]

let axEnablementAttributeNames: [String] = [
    "AXManualAccessibility",
    "AXEnhancedUserInterface"
]

let domClassListBundleIds: Set<String> = [
    "org.alacritty",
    "co.zeit.hyper",
    "org.tabby",
    "com.openai.chat",
    "com.openai.chat.alpha",
    "com.openai.chat.beta",
    "com.openai.chat.nightly",
    "com.openai.chat.mac-debug",
    "com.openai.codex",
    "com.openai.codex.alpha",
    "com.openai.codex.beta",
    "com.openai.codex.dev",
    "com.openai.codex.nightly",
    "com.openai.atlas",
    "com.openai.atlas.alpha",
    "com.openai.atlas.beta"
]

let maxArrayAttributeValues: CFIndex = 100

func requestedAttributeNames(supported: [String], bundleId: String?) -> [String] {
    let supportedSet = Set(supported)
    let hasSupportedAttributes = !supportedSet.isEmpty
    var requested: [String] = []

    func appendIfAvailable(_ name: String) {
        guard !hasSupportedAttributes || supportedSet.contains(name) else { return }
        if !requested.contains(name) {
            requested.append(name)
        }
    }

    for name in sourceCoreAttributeNames {
        appendIfAvailable(name)
    }

    for name in sourceGeometryAttributeNames {
        appendIfAvailable(name)
    }

    if shouldRequestDOMClassList(bundleId: bundleId) {
        appendIfAvailable("AXDOMClassList")
    }

    return requested
}

func shouldRequestDOMClassList(bundleId: String?) -> Bool {
    guard let bundleId else { return false }
    return domClassListBundleIds.contains(bundleId.lowercased())
}

func assertAXEnablementAttributes(_ element: AXUIElement) {
    let supported = Set(axAttributeNames(element) ?? [])
    guard !supported.isEmpty else { return }

    for name in axEnablementAttributeNames where supported.contains(name) {
        AXUIElementSetAttributeValue(element, name as CFString, kCFBooleanTrue)
    }
}

func duplicateTextEntryRecursionSignature(
    role: String?,
    attrs: [String: AnyObject],
    frame: Rect?
) -> String? {
    guard isTextEntryRole(role) else { return nil }

    let frameParts: [String]
    if let frame {
        frameParts = [
            String(Int(frame.x.rounded())),
            String(Int(frame.y.rounded())),
            String(Int(frame.width.rounded())),
            String(Int(frame.height.rounded()))
        ]
    } else {
        frameParts = ["", "", "", ""]
    }

    var parts: [String] = []
    parts.append(role ?? "")
    parts.append(stringValue(attrs[kAXSubroleAttribute]) ?? "")
    parts.append(stringValue(attrs[kAXRoleDescriptionAttribute]) ?? "")
    parts.append(stringValue(attrs[kAXIdentifierAttribute]) ?? "")
    parts.append(stringValue(attrs[kAXTitleAttribute]) ?? "")
    parts.append(stringValue(attrs[kAXDescriptionAttribute]) ?? "")
    parts.append(stringValue(attrs[kAXPlaceholderValueAttribute]) ?? "")
    parts.append(safeValueSummary(attrs[kAXValueAttribute], role: role) ?? "")
    parts.append(contentsOf: frameParts)
    return parts.joined(separator: "\u{1f}")
}

func dump(
    element: AXUIElement,
    depth: Int,
    state: inout AXDumpState,
    path: String,
    visible: Bool?,
    childSource: String?,
    inWebArea: Bool = false,
    ancestors: [AXUIElement] = [],
    ancestorRecursionSignatures: Set<String> = []
) -> AXNode? {
    guard depth <= state.maxDepth, state.nextId < state.maxNodes else {
        state.truncated = true
        return nil
    }

    state.nextId += 1
    let id = state.nextId
    let attributeNames = axAttributeNames(element, timings: &state.timings) ?? []
    var attrs = attributeMap(
        element,
        names: requestedAttributeNames(supported: attributeNames, bundleId: state.bundleId),
        timings: &state.timings,
        fallbackWhenBatchFails: true
    )
    let role = stringValue(attrs[kAXRoleAttribute])
    mergeRelationshipAttributes(
        into: &attrs,
        element: element,
        supported: attributeNames,
        role: role,
        timings: &state.timings
    )
    mergeArrayAttributes(
        into: &attrs,
        element: element,
        supported: attributeNames,
        role: role,
        timings: &state.timings
    )
    let parameterizedNames = shouldFetchParameterizedAttributeNames(role: role)
        ? parameterizedAttributeNames(element, timings: &state.timings)
        : []
    let textAreaAttributedText = enrichTextAreaAttributedText(
        into: &attrs,
        element: element,
        role: role,
        parameterizedNames: parameterizedNames,
        timings: &state.timings
    )
    let webAreaAttributedText = enrichWebAreaMarkerText(
        into: &attrs,
        element: element,
        role: role,
        supportedAttributes: attributeNames,
        parameterizedNames: parameterizedNames,
        timings: &state.timings
    )
    let attributedText = webAreaAttributedText ?? textAreaAttributedText
    let subrole = stringValue(attrs[kAXSubroleAttribute])
    let roleName = friendlyRoleName(role: role, subrole: subrole, roleDescription: stringValue(attrs[kAXRoleDescriptionAttribute]))
    let frame = rectFromAttributes(attrs) ?? rectForElement(element)
    let repeatsAncestorElement = ancestors.contains { elementEquals($0, element) }
    let recursionSignature = duplicateTextEntryRecursionSignature(role: role, attrs: attrs, frame: frame)
    let repeatsAncestorSignature = recursionSignature.map { ancestorRecursionSignatures.contains($0) } ?? false
    if repeatsAncestorElement || repeatsAncestorSignature {
        return nil
    }
    let attrFocused = boolValue(attrs[kAXFocusedAttribute])
    let matchesFocusedElement = elementEquals(element, state.focusedElement)
    let focused = normalizedFocused(
        attrFocused: attrFocused,
        matchesFocusedElement: matchesFocusedElement,
        role: role,
        attrs: attrs
    )
    if attrFocused == true && shouldHonorAXFocused(role: role, attrs: attrs) {
        state.recordFocusCandidate(path: path, exact: false)
    }
    if matchesFocusedElement {
        state.recordFocusCandidate(path: path, exact: true)
    }
    let isValueSettable = shouldCheckValueSettable(role: role, supported: attributeNames)
        ? isAttributeSettable(element, kAXValueAttribute, timings: &state.timings)
        : nil
    let selected = boolValue(attrs[kAXSelectedAttribute])
    let actions = shouldFetchActions(
        role: role,
        focused: focused,
        selected: selected,
        isValueSettable: isValueSettable
    ) ? actionNames(element, timings: &state.timings) : []
    let childrenToDump = childElements(from: attrs)
    let nextInWebArea = inWebArea || role == "AXWebArea"
    if role == "AXWebArea" {
        state.recordWebAreaCandidate(
            path: path,
            score: webAreaFocusCandidateScore(attrs: attrs, childCount: childrenToDump.count)
        )
    }
    let associatedLabels = associatedText(from: attrs, timings: &state.timings)
    let structuralLabel = structuralSummary(
        attrs: attrs,
        role: role,
        associatedLabels: associatedLabels,
        children: childrenToDump,
        timings: &state.timings
    )
    let shouldDescend = depth < state.maxDepth && shouldDescendIntoChildren(
        role: role,
        focused: focused,
        selected: selected,
        isValueSettable: isValueSettable,
        actions: actions,
        structuralSummary: structuralLabel,
        childCount: childrenToDump.count,
        inWebArea: inWebArea
    )
    var children: [AXNode] = []
    if shouldDescend {
        let childAncestors = ancestors + [element]
        var childAncestorSignatures = ancestorRecursionSignatures
        if let recursionSignature {
            childAncestorSignatures.insert(recursionSignature)
        }
        for (index, child) in childrenToDump.enumerated() {
            let childPath = "\(path).\(index)"
            let recursionStart = DispatchTime.now().uptimeNanoseconds
            let node = dump(
                element: child.element,
                depth: depth + 1,
                state: &state,
                path: childPath,
                visible: child.visible,
                childSource: child.source,
                inWebArea: nextInWebArea,
                ancestors: childAncestors,
                ancestorRecursionSignatures: childAncestorSignatures
            )
            state.timings.addElapsed(
                "recursion",
                nanoseconds: DispatchTime.now().uptimeNanoseconds - recursionStart
            )
            if let node {
                children.append(node)
            }
            if state.nextId >= state.maxNodes {
                state.truncated = true
                break
            }
        }
    }

    let value = safeValueSummary(attrs[kAXValueAttribute], role: role)
    let shouldFetchTextSelection = shouldFetchSelectedText(role: role, focused: focused)
    let selectedText = shouldFetchTextSelection
        ? selectedTextValue(element: element, attrs: attrs, role: role, timings: &state.timings)
        : nil
    let selectedRange = shouldFetchTextSelection
        ? rangeValue(attrs["AXSelectedTextRange"] ?? axValue(element, "AXSelectedTextRange", timings: &state.timings))
        : nil
    let visibleCharacterRange = shouldFetchTextSelection
        ? rangeValue(attrs["AXVisibleCharacterRange"] ?? axValue(element, "AXVisibleCharacterRange", timings: &state.timings))
        : nil
    let selectedItems = selectedItemSummaries(from: attrs, timings: &state.timings)
    let subtreeCount = 1 + children.reduce(0) { total, child in
        total + (child.subtreeCount ?? 1)
    }
    let copiedAttributes = renderableAttributes(from: attrs, parameterizedNames: parameterizedNames)
    let hasZeroFrame = frame.map { $0.width <= 0 || $0.height <= 0 } ?? false
    let isInvisible = visible == false || hasZeroFrame
    let label = firstNonEmpty(
        structuralLabel,
        associatedLabels.first,
        stringValue(attrs[kAXTitleAttribute]),
        stringValue(attrs[kAXDescriptionAttribute]),
        stringValue(attrs["AXValueDescription"])
    )

    return AXNode(
        id: id,
        stablePath: path,
        role: role,
        roleName: roleName,
        roleDescription: stringValue(attrs[kAXRoleDescriptionAttribute]),
        subrole: subrole,
        identifier: stringValue(attrs[kAXIdentifierAttribute]),
        title: stringValue(attrs[kAXTitleAttribute]),
        description: stringValue(attrs[kAXDescriptionAttribute]),
        help: stringValue(attrs[kAXHelpAttribute]),
        placeholderValue: stringValue(attrs[kAXPlaceholderValueAttribute]),
        value: value,
        attributedText: attributedText,
        valueDescription: stringValue(attrs["AXValueDescription"]),
        label: label,
        associatedLabels: associatedLabels.isEmpty ? nil : associatedLabels,
        url: urlValue(attrs["AXURL"]),
        webAreaURL: role == "AXWebArea" ? urlValue(attrs["AXURL"]) : nil,
        selectedText: selectedText,
        selectedRange: selectedRange,
        visibleCharacterRange: visibleCharacterRange,
        selectedItems: selectedItems.isEmpty ? nil : selectedItems,
        numberOfCharacters: intValue(attrs["AXNumberOfCharacters"]),
        frame: frame,
        visibleFrame: frame,
        focused: focused,
        enabled: boolValue(attrs[kAXEnabledAttribute]),
        selected: selected,
        visible: visible,
        isInvisible: isInvisible == true ? true : nil,
        isValueSettable: isValueSettable,
        childrenCount: childrenToDump.count,
        subtreeCount: subtreeCount,
        childSource: childSource,
        attributeNames: attributeNames.isEmpty ? nil : attributeNames,
        parameterizedAttributeNames: parameterizedNames.isEmpty ? nil : parameterizedNames,
        attributes: copiedAttributes.isEmpty ? nil : copiedAttributes,
        settable: nil,
        actions: actions.isEmpty ? nil : actions,
        actionDescriptions: nil,
        children: children.isEmpty ? nil : children
    )
}

func renderableAttributes(from attrs: [String: AnyObject], parameterizedNames: [String]) -> [String: String] {
    let skipped = Set([
        kAXChildrenAttribute,
        "AXVisibleChildren",
        kAXPositionAttribute,
        kAXSizeAttribute,
        "AXSelectedChildren",
        "AXSelectedRows",
        "AXSelectedColumns",
        "AXSelectedCells"
    ])
    var rendered: [String: String] = [:]

    for (name, value) in attrs where !skipped.contains(name) {
        if let summary = stringifyAXValue(value) {
            rendered[name] = summary
        }
    }

    if !parameterizedNames.isEmpty {
        rendered["AXParameterizedAttributeNames"] = parameterizedNames.joined(separator: ", ")
    }

    return rendered
}

func isAXErrorValue(_ value: AnyObject) -> Bool {
    guard CFGetTypeID(value) == AXValueGetTypeID() else {
        return false
    }
    let axValue = value as! AXValue
    return AXValueGetType(axValue) == .axError
}

func stringValue(_ value: AnyObject?) -> String? {
    guard let value else { return nil }
    if let string = value as? String {
        return nonEmpty(truncate(string))
    }
    if let attributed = value as? NSAttributedString {
        return nonEmpty(truncate(attributed.string))
    }
    if let number = value as? NSNumber {
        return number.stringValue
    }
    return nil
}

func boolValue(_ value: AnyObject?) -> Bool? {
    value as? Bool
}

func intValue(_ value: AnyObject?) -> Int? {
    if let number = value as? NSNumber {
        return number.intValue
    }
    return value as? Int
}

func urlValue(_ value: AnyObject?) -> String? {
    guard let value else { return nil }
    if let url = value as? URL {
        return url.absoluteString
    }
    if let url = value as? NSURL {
        return url.absoluteString
    }
    return stringValue(value)
}

func rectFromAttributes(_ attrs: [String: AnyObject]) -> Rect? {
    guard let position = attrs[kAXPositionAttribute],
          let size = attrs[kAXSizeAttribute] else {
        return nil
    }

    var origin = CGPoint.zero
    var elementSize = CGSize.zero
    guard CFGetTypeID(position) == AXValueGetTypeID(),
          CFGetTypeID(size) == AXValueGetTypeID(),
          AXValueGetValue(position as! AXValue, .cgPoint, &origin),
          AXValueGetValue(size as! AXValue, .cgSize, &elementSize) else {
        return nil
    }

    return Rect(x: origin.x, y: origin.y, width: elementSize.width, height: elementSize.height)
}

func rangeValue(_ value: AnyObject?) -> TextRange? {
    guard let value,
          CFGetTypeID(value) == AXValueGetTypeID() else {
        return nil
    }
    let axValue = value as! AXValue
    guard AXValueGetType(axValue) == .cfRange else {
        return nil
    }

    var range = CFRange()
    guard AXValueGetValue(axValue, .cfRange, &range) else {
        return nil
    }
    return TextRange(location: range.location, length: range.length)
}

func axRangeValue(location: Int, length: Int) -> AXValue? {
    var range = CFRange(location: location, length: length)
    return AXValueCreate(.cfRange, &range)
}

func safeValueSummary(_ value: AnyObject?, role: String?) -> String? {
    if let role, role.lowercased().contains("secure") || role.lowercased().contains("password") {
        return nil
    }

    guard let value else { return nil }
    if let string = stringValue(value) {
        return string
    }
    return stringifyAXValue(value)
}

func stringifyAXValue(_ value: AnyObject?) -> String? {
    guard let value else { return nil }

    if isAXElement(value) {
        return elementSummary(value as! AXUIElement)
    }

    if let string = value as? String {
        return truncate(string)
    }
    if let attributed = value as? NSAttributedString {
        return truncate(attributed.string)
    }
    if let url = value as? URL {
        return url.absoluteString
    }
    if let url = value as? NSURL {
        return url.absoluteString
    }
    if let number = value as? NSNumber {
        return number.stringValue
    }
    if let values = value as? [AnyObject] {
        if values.allSatisfy(isAXElement) {
            let summaries = values.compactMap { elementSummary($0 as! AXUIElement) }
            return summaries.isEmpty ? "\(values.count) elements" : summaries.joined(separator: ", ")
        }
        return "\(values.count) values"
    }
    if CFGetTypeID(value) == AXValueGetTypeID() {
        let axValue = value as! AXValue
        switch AXValueGetType(axValue) {
        case .cgPoint:
            var point = CGPoint.zero
            if AXValueGetValue(axValue, .cgPoint, &point) {
                return "\(Int(point.x)), \(Int(point.y))"
            }
        case .cgSize:
            var size = CGSize.zero
            if AXValueGetValue(axValue, .cgSize, &size) {
                return "\(Int(size.width)) x \(Int(size.height))"
            }
        case .cgRect:
            var rect = CGRect.zero
            if AXValueGetValue(axValue, .cgRect, &rect) {
                return "\(Int(rect.origin.x)), \(Int(rect.origin.y)), \(Int(rect.width)) x \(Int(rect.height))"
            }
        case .cfRange:
            var range = CFRange()
            if AXValueGetValue(axValue, .cfRange, &range) {
                return "\(range.location):\(range.length)"
            }
        default:
            return String(describing: value)
        }
    }

    return String(describing: value)
}

func friendlyRoleName(role: String?, subrole: String?, roleDescription: String?) -> String? {
    if let subrole {
        switch subrole {
        case "AXStandardWindow": return "standard window"
        case "AXDialog": return "dialog"
        case "AXSystemDialog": return "system dialog"
        case "AXFloatingWindow": return "floating window"
        case "AXSecureTextField": return "secure text field"
        case "AXCloseButton": return "close button"
        case "AXFullScreenButton": return "full screen button"
        case "AXMinimizeButton": return "minimize button"
        case "AXZoomButton": return "zoom button"
        default: break
        }
    }

    guard let role else {
        return roleDescription?.lowercased()
    }

    switch role {
    case "AXApplication": return "application"
    case "AXBrowser": return "browser"
    case "AXButton": return roleDescription == "button" || roleDescription == nil ? "button" : roleDescription
    case "AXCell": return "cell"
    case "AXCheckBox": return "checkbox"
    case "AXComboBox": return "combo box"
    case "AXDisclosureTriangle": return "disclosure triangle"
    case "AXGroup": return "container"
    case "AXHeading": return "heading"
    case "AXImage": return "image"
    case "AXLink": return "link"
    case "AXList": return "content list"
    case "AXMenu": return "menu"
    case "AXMenuBar": return "menu bar"
    case "AXMenuBarItem": return "menu bar item"
    case "AXMenuItem": return "menu item"
    case "AXOutline": return "outline"
    case "AXPopUpButton": return "pop up button"
    case "AXRadioButton": return "radio button"
    case "AXScrollArea": return "scroll area"
    case "AXScrollBar": return "scroll bar"
    case "AXSearchField": return "search field"
    case "AXSheet": return "sheet"
    case "AXSlider": return "slider"
    case "AXSplitGroup": return "split group"
    case "AXStaticText": return "text"
    case "AXTabGroup": return "tab group"
    case "AXTextArea": return "text entry area"
    case "AXTextField": return "text field"
    case "AXToolbar": return "toolbar"
    case "AXValueIndicator": return "value indicator"
    case "AXWebArea": return "HTML content"
    case "AXWindow": return "window"
    default:
        if let roleDescription, !roleDescription.isEmpty {
            return roleDescription
        }
        return role.replacingOccurrences(of: "AX", with: "").lowercased()
    }
}

func firstNonEmpty(_ values: String?...) -> String? {
    values.compactMap(nonEmpty).first
}

func safeValueSummary(_ element: AXUIElement, role: String?) -> String? {
    if let role, role.lowercased().contains("secure") || role.lowercased().contains("password") {
        return nil
    }

    guard let value = axValue(element, kAXValueAttribute) else { return nil }

    if let string = value as? String {
        return truncate(string)
    }

    if CFGetTypeID(value) == AXValueGetTypeID() {
        return String(describing: value)
    }

    return String(describing: value)
}

func safeStringAttribute(_ element: AXUIElement, _ attribute: String, role: String?) -> String? {
    if let role, role.lowercased().contains("secure") || role.lowercased().contains("password") {
        return nil
    }

    guard let value = stringAttribute(element, attribute) else { return nil }
    return truncate(value)
}

func truncate(_ value: String) -> String {
    if value.count > 500 {
        return String(value.prefix(500)) + "..."
    }
    return value
}
