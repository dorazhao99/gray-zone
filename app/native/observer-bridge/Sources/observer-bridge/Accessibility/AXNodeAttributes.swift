import Foundation

func sourceKey(for node: AXNode) -> String {
    node.stablePath ?? "id:\(node.id)"
}

func roleKey(for node: AXNode) -> String {
    firstNonEmpty(node.role, node.roleName, node.roleDescription) ?? "unknown"
}

func presentAttributeNames(for node: AXNode) -> Set<String> {
    var names = Set(node.attributeNames ?? [])

    func addIfPresent(_ name: String, _ value: Any?) {
        if value != nil {
            names.insert(name)
        }
    }

    addIfPresent("AXRole", node.role)
    addIfPresent("AXSubrole", node.subrole)
    addIfPresent("AXRoleDescription", node.roleDescription)
    addIfPresent("AXTitle", node.title)
    addIfPresent("AXDescription", node.description)
    addIfPresent("AXValue", node.value)
    addIfPresent("AXValueDescription", node.valueDescription)
    addIfPresent("AXPlaceholderValue", node.placeholderValue)
    addIfPresent("AXNumberOfCharacters", node.numberOfCharacters)
    addIfPresent("AXHelp", node.help)
    addIfPresent("AXIdentifier", node.identifier)
    addIfPresent("AXSelected", node.selected)
    addIfPresent("AXFocused", node.focused)
    addIfPresent("AXEnabled", node.enabled)
    addIfPresent("AXURL", node.url ?? node.webAreaURL)
    addIfPresent("AXSelectedText", node.selectedText)
    addIfPresent("AXSelectedTextRange", node.selectedRange)
    addIfPresent("AXVisibleCharacterRange", node.visibleCharacterRange)
    if let children = node.children, !children.isEmpty {
        names.insert("AXChildren")
    }
    if node.childSource == "visibleChildren" || node.childSource == "merged" {
        names.insert("AXVisibleChildren")
    }
    if !(node.associatedLabels ?? []).isEmpty {
        names.insert("AXServesAsTitleForUIElements")
    }
    if !(node.selectedItems ?? []).isEmpty {
        names.insert("AXSelectedChildren")
    }
    if let attributedText = node.attributedText {
        names.insert(attributedText.source)
    }
    if let attributes = node.attributes {
        for attribute in attributes.keys {
            names.insert(attribute)
        }
    }
    return names
}

func rawText(for node: AXNode) -> String? {
    firstNonEmpty(
        node.attributedText?.markdown,
        node.attributedText?.text,
        node.title,
        node.label,
        node.description,
        node.valueDescription,
        node.value,
        node.placeholderValue,
        node.selectedText
    )
}

func rawTextContentLength(_ node: AXNode) -> Int {
    rawText(for: node)?.count ?? 0
}

func hasRawRenderContent(_ node: AXNode, textLength: Int? = nil) -> Bool {
    let length = textLength ?? rawTextContentLength(node)
    return length > 0 ||
        node.url != nil ||
        node.webAreaURL != nil ||
        node.help != nil ||
        !(node.selectedItems ?? []).isEmpty ||
        !(node.associatedLabels ?? []).isEmpty
}

func isRawTextLeaf(_ node: AXNode) -> Bool {
    node.role == "AXStaticText" ||
        node.role == "AXListMarker" ||
        node.role == "AXHeading" ||
        node.roleName == "text"
}

func hasSemanticAttributes(_ node: AXNode) -> Bool {
    if node.focused == true || node.selected == true { return true }
    if node.enabled == false && (renderIsInteractiveRole(node.role) || hasRawRenderContent(node)) { return true }
    if node.isValueSettable == true,
       (renderIsInteractiveRole(node.role) || isTextEntryRole(node.role) || rawTextContentLength(node) > 0) {
        return true
    }
    if node.url != nil || node.webAreaURL != nil || !(node.selectedItems ?? []).isEmpty || node.selectedText != nil {
        return true
    }
    if !(node.associatedLabels ?? []).isEmpty || node.help != nil {
        return true
    }

    for (attribute, value) in node.attributes ?? [:] {
        guard valuedSemanticAttributeNames.contains(attribute) else { continue }
        if hasSemanticAttributeValue(attribute: attribute, value: value) {
            return true
        }
    }
    return false
}

func hasSemanticAttributeValue(attribute: String, value: String?) -> Bool {
    guard let cleaned = cleanInline(value) else { return false }

    switch attribute {
    case "AXFocused", "AXSelected", "AXDisclosing":
        let normalizedValue = normalized(cleaned)
        return cleaned == "1" || normalizedValue == "true" || normalizedValue == "yes"
    case "AXSelectedTextRange", "AXSelectedTextMarkerRange":
        return cleaned != "{0, 0}" && cleaned != "0, 0"
    default:
        return true
    }
}

func hasSemanticContext(_ node: AXDisplayNode, context: AXRenderContext) -> Bool {
    if node.node.focused == true ||
        node.node.selected == true ||
        !(node.actionLabels ?? []).isEmpty {
        return true
    }
    if node.node.enabled == false && (renderIsInteractiveRole(node.node.role) || hasRenderContent(node)) {
        return true
    }
    if node.node.isValueSettable == true,
       (renderIsInteractiveRole(node.node.role) ||
        isTextEntryRole(node.node.role) ||
        firstNonEmpty(node.node.value, node.node.valueDescription) != nil) {
        return true
    }

    return sourceKeys(for: node).contains { context.attributeTable[$0]?.hasSemanticAttributes == true }
}

func isFrequentRole(_ node: AXDisplayNode, context: AXRenderContext) -> Bool {
    (context.roleFrequencyTable[roleKey(for: node.node)] ?? 0) >= 3
}

func subtreeProperties(for node: AXDisplayNode, context: AXRenderContext) -> AXSubtreeProperties {
    if let direct = context.descendantProperties[sourceKey(for: node.node)] {
        return direct
    }

    let sourceProperties = sourceKeys(for: node).compactMap { context.descendantProperties[$0] }
    if sourceProperties.isEmpty {
        return computedSubtreeProperties(node)
    }
    if sourceProperties.count == 1 {
        return sourceProperties[0]
    }
    return mergeSubtreeProperties(sourceProperties)
}

func computedSubtreeProperties(_ node: AXDisplayNode) -> AXSubtreeProperties {
    let childProperties = node.children.map(computedSubtreeProperties)
    let text = firstNonEmpty(
        displayPrimary(node, role: displayRole(node)),
        descriptionText(node),
        node.node.valueDescription,
        node.node.placeholderValue,
        nodeValue(node),
        node.node.title,
        node.node.description,
        node.node.label
    )
    let textLength = text?.count ?? 0
    let hasContent = hasRenderContent(node)
    let isInteractive = renderIsInteractiveRole(node.node.role) || !(node.actionLabels ?? []).isEmpty

    return AXSubtreeProperties(
        descendantCount: childProperties.reduce(0) { $0 + 1 + $1.descendantCount },
        leafCount: node.children.isEmpty ? 1 : childProperties.reduce(0) { $0 + $1.leafCount },
        contentfulCount: (hasContent ? 1 : 0) + childProperties.reduce(0) { $0 + $1.contentfulCount },
        interactiveCount: (isInteractive ? 1 : 0) + childProperties.reduce(0) { $0 + $1.interactiveCount },
        textLength: textLength + childProperties.reduce(0) { $0 + $1.textLength },
        hasFocus: node.node.focused == true || childProperties.contains(where: \.hasFocus),
        hasInaccessiblePlaceholder: isInaccessiblePlaceholder(text) ||
            childProperties.contains(where: \.hasInaccessiblePlaceholder),
        hasOnlyTextLeaves: node.children.isEmpty
            ? isInlineTextLeaf(node)
            : !isInteractive && childProperties.allSatisfy(\.hasOnlyTextLeaves)
    )
}

func mergeSubtreeProperties(_ properties: [AXSubtreeProperties]) -> AXSubtreeProperties {
    properties.reduce(AXSubtreeProperties(
        descendantCount: 0,
        leafCount: 0,
        contentfulCount: 0,
        interactiveCount: 0,
        textLength: 0,
        hasFocus: false,
        hasInaccessiblePlaceholder: false,
        hasOnlyTextLeaves: true
    )) { merged, property in
        AXSubtreeProperties(
            descendantCount: merged.descendantCount + property.descendantCount,
            leafCount: merged.leafCount + property.leafCount,
            contentfulCount: merged.contentfulCount + property.contentfulCount,
            interactiveCount: merged.interactiveCount + property.interactiveCount,
            textLength: merged.textLength + property.textLength,
            hasFocus: merged.hasFocus || property.hasFocus,
            hasInaccessiblePlaceholder: merged.hasInaccessiblePlaceholder || property.hasInaccessiblePlaceholder,
            hasOnlyTextLeaves: merged.hasOnlyTextLeaves && property.hasOnlyTextLeaves
        )
    }
}

func sourceKeys(for node: AXDisplayNode) -> [String] {
    let paths = nodeSourcePaths(node)
    return paths.isEmpty ? [sourceKey(for: node.node)] : paths
}

func nodeSourcePaths(_ node: AXDisplayNode) -> [String] {
    dedupe(node.sourcePaths + (node.node.stablePath.map { [$0] } ?? []))
}

func canonicalDisplayKey(_ node: AXDisplayNode) -> String {
    nodeSourcePaths(node).first ?? sourceKey(for: node.node)
}

func mergeSourcePaths(_ nodes: [AXDisplayNode]) -> [String] {
    dedupe(nodes.flatMap(nodeSourcePaths))
}

func withAdditionalSourcePaths(_ node: AXDisplayNode, sourcePaths: [String]) -> AXDisplayNode {
    var next = node
    next.sourcePaths = dedupe(nodeSourcePaths(node) + sourcePaths)
    return next
}

func transferSourcePathsToSurvivors(source: AXDisplayNode, survivors: [AXDisplayNode]) -> [AXDisplayNode] {
    guard !survivors.isEmpty else { return survivors }
    let sourcePaths = nodeSourcePaths(source)
    guard !sourcePaths.isEmpty else { return survivors }

    let focusedIndex = survivors.firstIndex { $0.containsFocus }
    let targetIndex = focusedIndex ?? 0
    return survivors.enumerated().map { index, survivor in
        index == targetIndex ? withAdditionalSourcePaths(survivor, sourcePaths: sourcePaths) : survivor
    }
}

