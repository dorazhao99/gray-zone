import ApplicationServices
import Foundation

struct ChildElement {
    let element: AXUIElement
    let visible: Bool?
    let source: String
}

let sourceChildAttributeNames: [String] = [
    kAXChildrenAttribute,
    "AXVisibleChildren"
]

let sourceSelectedDescendantAttributeNames: [String] = [
    "AXSelectedRows",
    "AXSelectedCells",
    "AXSelectedChildren"
]

let sourceArrayAttributeNames: [String] = sourceChildAttributeNames + sourceSelectedDescendantAttributeNames

let relationshipSummaryAttributeNames: [String] = [
    kAXTitleAttribute,
    kAXDescriptionAttribute,
    kAXValueAttribute,
    "AXValueDescription",
    kAXPlaceholderValueAttribute,
    kAXRoleDescriptionAttribute,
    kAXRoleAttribute
]

func mergeRelationshipAttributes(
    into attrs: inout [String: AnyObject],
    element: AXUIElement,
    supported: [String],
    role: String?,
    timings: inout AXTimingCollector
) {
    let names = relationshipAttributeNames(for: role, supported: supported)
    guard !names.isEmpty else { return }
    let values = attributeMap(element, names: names, timings: &timings, fallbackWhenBatchFails: false)
    for (key, value) in values {
        attrs[key] = value
    }
}

func relationshipAttributeNames(for role: String?, supported: [String]) -> [String] {
    let supportedSet = Set(supported)
    let hasSupportedAttributes = !supportedSet.isEmpty
    let candidates: [String]

    switch role {
    case "AXCell", "AXRow", "AXTableRow", "AXColumn", "AXStaticText", "AXTextField", "AXTextArea",
         "AXSearchField", "AXButton", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXMenuBarItem",
         "AXLink", "AXImage", "AXPopUpButton", "AXComboBox", "AXDisclosureTriangle":
        candidates = sourceRelationshipAttributeNames
    default:
        candidates = ["AXTitleUIElement", "AXLabelUIElements"]
    }

    return candidates.filter { !hasSupportedAttributes || supportedSet.contains($0) }
}

func mergeArrayAttributes(
    into attrs: inout [String: AnyObject],
    element: AXUIElement,
    supported: [String],
    role: String?,
    timings: inout AXTimingCollector
) {
    let supportedSet = Set(supported)
    let hasSupportedAttributes = !supportedSet.isEmpty

    func supports(_ name: String) -> Bool {
        !hasSupportedAttributes || supportedSet.contains(name)
    }

    for name in sourceChildAttributeNames where supports(name) {
        if let value = arrayAttributeValue(element, name, timings: &timings) {
            attrs[name] = value
        }
    }

    guard shouldFetchSelectedRelations(role: role) else { return }
    for name in sourceSelectedDescendantAttributeNames where supports(name) {
        if let value = arrayAttributeValue(element, name, timings: &timings) {
            attrs[name] = value
        }
    }
}

func shouldFetchSelectedRelations(role: String?) -> Bool {
    switch role {
    case "AXApplication", "AXWindow", "AXBrowser", "AXScrollArea", "AXTable", "AXOutline", "AXList",
         "AXTree", "AXGrid", "AXTabGroup", "AXGroup", "AXRow", "AXTableRow":
        return true
    default:
        return false
    }
}

func childElements(from attrs: [String: AnyObject]) -> [ChildElement] {
    let allChildren = elementArray(attrs[kAXChildrenAttribute])
    let visibleChildren = elementArray(attrs["AXVisibleChildren"])
    var merged: [ChildElement] = []

    func append(_ element: AXUIElement, visible: Bool?, source: String) {
        if let existingIndex = merged.firstIndex(where: { elementEquals($0.element, element) }) {
            let existing = merged[existingIndex]
            let nextVisible = existing.visible == true || visible == true ? true : existing.visible ?? visible
            let nextSource = existing.source == source ? source : "merged"
            merged[existingIndex] = ChildElement(element: existing.element, visible: nextVisible, source: nextSource)
            return
        }
        merged.append(ChildElement(element: element, visible: visible, source: source))
    }

    for child in allChildren {
        append(child, visible: nil, source: "children")
    }
    for child in visibleChildren {
        append(child, visible: true, source: "visibleChildren")
    }

    return merged
}

func associatedText(from attrs: [String: AnyObject], timings: inout AXTimingCollector) -> [String] {
    guard attrs.keys.contains(where: { sourceRelationshipAttributeNames.contains($0) }) else {
        return []
    }

    let start = DispatchTime.now().uptimeNanoseconds
    defer {
        timings.addElapsed(
            "relationship summaries",
            nanoseconds: DispatchTime.now().uptimeNanoseconds - start
        )
    }

    var labels: [String] = []

    func append(_ value: String?) {
        guard let value = nonEmpty(value), !labels.contains(value) else { return }
        labels.append(value)
    }

    for key in ["AXTitleUIElement", "AXLabelUIElements", "AXServesAsTitleForUIElements", "AXMenuItemPrimaryUIElement", "AXSharedTextUIElements"] {
        for element in elementArray(attrs[key]) {
            append(elementSummary(element, timings: &timings))
        }
    }

    return labels
}

func associatedText(from attrs: [String: AnyObject]) -> [String] {
    var timings = AXTimingCollector(enabled: false)
    return associatedText(from: attrs, timings: &timings)
}

func selectedItemSummaries(from attrs: [String: AnyObject], timings: inout AXTimingCollector) -> [String] {
    guard attrs.keys.contains(where: { sourceSelectedDescendantAttributeNames.contains($0) }) else {
        return []
    }

    let start = DispatchTime.now().uptimeNanoseconds
    defer {
        timings.addElapsed(
            "relationship summaries",
            nanoseconds: DispatchTime.now().uptimeNanoseconds - start
        )
    }

    var items: [String] = []
    for key in sourceSelectedDescendantAttributeNames {
        for element in elementArray(attrs[key]) {
            if let summary = elementSummary(element, timings: &timings), !items.contains(summary) {
                items.append(summary)
            }
        }
    }
    return items
}

func selectedItemSummaries(from attrs: [String: AnyObject]) -> [String] {
    var timings = AXTimingCollector(enabled: false)
    return selectedItemSummaries(from: attrs, timings: &timings)
}

func structuralSummary(
    attrs: [String: AnyObject],
    role: String?,
    associatedLabels: [String],
    children: [ChildElement],
    timings: inout AXTimingCollector
) -> String? {
    if let direct = firstNonEmpty(
        associatedLabels.first,
        stringValue(attrs[kAXTitleAttribute]),
        stringValue(attrs[kAXDescriptionAttribute]),
        stringValue(attrs["AXValueDescription"]),
        safeValueSummary(attrs[kAXValueAttribute], role: role),
        stringValue(attrs[kAXPlaceholderValueAttribute])
    ) {
        return direct
    }

    guard isStructuralSummaryRole(role) else { return nil }
    return shallowChildSummary(children: children, timings: &timings)
}

func shallowChildSummary(children: [ChildElement], timings: inout AXTimingCollector) -> String? {
    let start = DispatchTime.now().uptimeNanoseconds
    defer {
        timings.addElapsed(
            "relationship summaries",
            nanoseconds: DispatchTime.now().uptimeNanoseconds - start
        )
    }

    var values: [String] = []
    for child in children.prefix(8) {
        guard let summary = elementSummary(child.element, timings: &timings),
              !values.contains(summary) else {
            continue
        }
        values.append(summary)
    }
    return values.isEmpty ? nil : values.joined(separator: " ")
}

func shouldDescendIntoChildren(
    role: String?,
    focused: Bool?,
    selected: Bool?,
    isValueSettable: Bool?,
    actions: [String],
    structuralSummary: String?,
    childCount: Int,
    inWebArea: Bool
) -> Bool {
    guard childCount > 0 else { return false }

    if focused == true || selected == true || isValueSettable == true || !actions.isEmpty {
        return true
    }
    if isTextEntryRole(role) || role == "AXWebArea" {
        return true
    }
    if isInteractiveRole(role) {
        return true
    }

    guard structuralSummary != nil else { return true }

    switch role {
    case "AXCell", "AXColumn":
        return inWebArea
    case "AXStaticText", "AXTextField", "AXImage":
        return false
    case "AXRow", "AXTableRow":
        if inWebArea { return true }
        return childCount > 1
    default:
        return true
    }
}

func normalizedFocused(
    attrFocused: Bool?,
    matchesFocusedElement: Bool,
    role: String?,
    attrs: [String: AnyObject]
) -> Bool? {
    if matchesFocusedElement {
        return true
    }
    guard attrFocused == true else {
        return attrFocused
    }
    return shouldHonorAXFocused(role: role, attrs: attrs) ? true : false
}

func shouldHonorAXFocused(role: String?, attrs: [String: AnyObject]) -> Bool {
    if role == "AXWebArea",
       let url = urlValue(attrs["AXURL"])?.lowercased(),
       url.hasPrefix("file:"),
       stringValue(attrs[kAXTitleAttribute]) == nil {
        return false
    }

    return shouldHonorAXFocused(role: role)
}

func shouldHonorAXFocused(role: String?) -> Bool {
    if isTextEntryRole(role) || isInteractiveRole(role) || role == "AXWebArea" {
        return true
    }

    switch role {
    case "AXApplication", "AXWindow", "AXBrowser", "AXScrollArea", "AXTable", "AXOutline", "AXList",
         "AXTabGroup":
        return true
    default:
        return false
    }
}

func webAreaFocusCandidateScore(attrs: [String: AnyObject], childCount: Int) -> Int {
    var score = 0
    if childCount > 0 {
        score += 50
    }
    if let title = stringValue(attrs[kAXTitleAttribute]), !title.isEmpty {
        score += 10
    }
    if let url = urlValue(attrs["AXURL"]), !url.isEmpty {
        let lowercasedURL = url.lowercased()
        if lowercasedURL.hasPrefix("file:") {
            score -= 20
        } else {
            score += 40
        }
    }
    return score
}

func isStructuralSummaryRole(_ role: String?) -> Bool {
    switch role {
    case "AXCell", "AXRow", "AXTableRow", "AXColumn", "AXStaticText", "AXTextField", "AXImage":
        return true
    default:
        return false
    }
}

func shouldFetchActions(role: String?, focused: Bool?, selected: Bool?, isValueSettable: Bool?) -> Bool {
    focused == true || selected == true || isValueSettable == true || isInteractiveRole(role)
}

func shouldCheckValueSettable(role: String?, supported: [String]) -> Bool {
    let supportedSet = Set(supported)
    if !supportedSet.isEmpty && !supportedSet.contains(kAXValueAttribute) {
        return false
    }

    switch role {
    case "AXScrollBar", "AXSlider", "AXSplitter", "AXValueIndicator", "AXTextArea", "AXTextField",
         "AXSearchField", "AXComboBox", "AXPopUpButton":
        return true
    default:
        return supportedSet.isEmpty || supportedSet.contains(kAXValueAttribute)
    }
}

func isInteractiveRole(_ role: String?) -> Bool {
    switch role {
    case "AXButton", "AXCheckBox", "AXComboBox", "AXDisclosureTriangle", "AXLink", "AXMenuBarItem",
         "AXMenuItem", "AXPopUpButton", "AXRadioButton", "AXScrollBar", "AXSearchField", "AXSlider",
         "AXTextArea", "AXTextField", "AXValueIndicator":
        return true
    default:
        return false
    }
}

func elementSummary(_ element: AXUIElement, timings: inout AXTimingCollector) -> String? {
    let attrs = attributeMap(
        element,
        names: relationshipSummaryAttributeNames,
        timings: &timings,
        fallbackWhenBatchFails: true
    )
    let role = stringValue(attrs[kAXRoleAttribute])
    return firstNonEmpty(
        stringValue(attrs[kAXTitleAttribute]),
        stringValue(attrs[kAXDescriptionAttribute]),
        safeValueSummary(attrs[kAXValueAttribute], role: role),
        stringValue(attrs["AXValueDescription"]),
        stringValue(attrs[kAXPlaceholderValueAttribute]),
        nonGenericRoleDescription(stringValue(attrs[kAXRoleDescriptionAttribute]))
    )
}

func nonGenericRoleDescription(_ value: String?) -> String? {
    guard let value = nonEmpty(value) else { return nil }
    let normalized = value.lowercased()
    let generic = Set([
        "application",
        "browser",
        "button",
        "cell",
        "column",
        "container",
        "group",
        "image",
        "list",
        "outline",
        "outline row",
        "row",
        "scroll area",
        "splitter",
        "static text",
        "table",
        "text"
    ])
    return generic.contains(normalized) ? nil : value
}

func elementSummary(_ element: AXUIElement) -> String? {
    var timings = AXTimingCollector(enabled: false)
    return elementSummary(element, timings: &timings)
}

func elementArray(_ value: AnyObject?) -> [AXUIElement] {
    guard let value else { return [] }
    if isAXElement(value) {
        return [value as! AXUIElement]
    }
    guard let values = value as? [AnyObject] else { return [] }
    return values.compactMap { item in
        guard isAXElement(item) else { return nil }
        return (item as! AXUIElement)
    }
}

func isAXElement(_ value: AnyObject) -> Bool {
    CFGetTypeID(value) == AXUIElementGetTypeID()
}

func isNestedDisclosedRow(_ element: AXUIElement) -> Bool {
    guard let value = axValue(element, "AXDisclosedByRow") else {
        return false
    }
    return isAXElement(value)
}

func elementEquals(_ left: AXUIElement, _ right: AXUIElement?) -> Bool {
    guard let right else { return false }
    return CFEqual(left, right)
}
