import Foundation

func mergeTextOnlySiblings(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.map { mergeTextOnlySiblingNode($0, inTextEntrySubtree: false, context: context) }
}

func mergeTextOnlySiblingNode(
    _ node: AXDisplayNode,
    inTextEntrySubtree: Bool,
    context: AXRenderContext
) -> AXDisplayNode {
    let nextInTextEntrySubtree = inTextEntrySubtree || isTextEntryRole(node.node.role)
    var next = node
    next.children = node.children.map {
        mergeTextOnlySiblingNode($0, inTextEntrySubtree: nextInTextEntrySubtree, context: context)
    }
    guard !nextInTextEntrySubtree, canMergeTextSiblings(next, context: context) else {
        return next
    }

    var children: [AXDisplayNode] = []
    var pendingText: [String] = []
    var pendingSourcePaths: [String] = []
    var pendingFocus = false

    func flushPendingText() {
        guard let text = cleanInline(pendingText.joined(separator: " ")) else {
            pendingText = []
            pendingSourcePaths = []
            pendingFocus = false
            return
        }
        children.append(syntheticTextNode(text, containsFocus: pendingFocus, sourcePaths: pendingSourcePaths))
        pendingText = []
        pendingSourcePaths = []
        pendingFocus = false
    }

    for child in next.children {
        if isInlineTextLeaf(child), let text = inlineText(child) {
            pendingText.append(text)
            pendingSourcePaths = dedupe(pendingSourcePaths + nodeSourcePaths(child))
            pendingFocus = pendingFocus || child.containsFocus
            continue
        }

        flushPendingText()
        children.append(child)
    }
    flushPendingText()

    next.children = children
    return next
}

func retrieveAttributedTextFromTextAreas(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.map { root in
        mapNode(root) { node in
            guard node.node.role == "AXTextArea" else { return node }
            return applyAttributedTextFallback(node, context: context)
        }
    }
}

func retrieveAttributedTextFromWebAreas(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.map { markWebAreaContext($0, inheritedWebArea: false, context: context) }
}

func markWebAreaContext(
    _ node: AXDisplayNode,
    inheritedWebArea: Bool,
    context: AXRenderContext
) -> AXDisplayNode {
    let isWebArea = node.node.role == "AXWebArea"
    let inWebArea = inheritedWebArea || isWebArea
    var next = node
    next.children = node.children.map {
        markWebAreaContext($0, inheritedWebArea: inWebArea, context: context)
    }
    if isWebArea {
        next = applyAttributedTextFallback(next, context: context, replaceChildren: true)
    }
    next.suppressSettableFlags = inWebArea && shouldSuppressWebSettableFlags(next)
    return next
}

func flattenMenuBarItems(_ node: AXDisplayNode) -> AXDisplayNode {
    var next = node
    next.children = node.children.map(flattenMenuBarItems)
    guard node.node.role == "AXMenuBar" else { return next }

    var seenMenuBarItems = Set<String>()
    next.children = next.children.compactMap { child in
        guard child.node.role == "AXMenu" || child.node.role == "AXMenuItem" || child.node.role == "AXMenuBarItem" else {
            return child
        }
        guard let label = menuBarItemLabel(child), normalized(label) != "apple" else {
            return nil
        }
        guard !isDuplicateMenuBarItem(child, seen: &seenMenuBarItems) else {
            return nil
        }
        var item = child
        item.sourcePaths = mergeSourcePaths([child] + child.children)
        item.roleOverride = ""
        item.primaryOverride = menuBarItemDisplayLabel(child, label: label)
        item.actionLabels = []
        item.children = []
        return item
    }
    return next
}

func isDuplicateMenuBarItem(_ node: AXDisplayNode, seen: inout Set<String>) -> Bool {
    guard let frame = node.node.frame else { return false }
    let key = [
        node.node.identifier ?? "",
        String(Int(frame.x.rounded())),
        String(Int(frame.y.rounded())),
        String(Int(frame.width.rounded())),
        String(Int(frame.height.rounded()))
    ].joined(separator: ":")
    if seen.contains(key) { return true }
    seen.insert(key)
    return false
}

func menuBarItemDisplayLabel(_ node: AXDisplayNode, label: String) -> String {
    if let identifier = node.node.identifier {
        return "\(label), ID: \(identifier)"
    }
    return label
}

func menuBarItemLabel(_ node: AXDisplayNode) -> String? {
    firstSpecificLabel(
        displayPrimary(node, role: displayRole(node)),
        node.node.title,
        node.node.description,
        node.node.label,
        node.node.valueDescription,
        firstDescendantSpecificLabel(node)
    )
}

func firstDescendantSpecificLabel(_ node: AXDisplayNode) -> String? {
    for child in node.children {
        let label = firstSpecificLabel(
            displayPrimary(child, role: displayRole(child)),
            child.node.title,
            child.node.description,
            child.node.label,
            child.node.valueDescription
        )
        if let label { return label }
        if let descendant = firstDescendantSpecificLabel(child) {
            return descendant
        }
    }
    return nil
}

func applyAttributedTextFallback(
    _ node: AXDisplayNode,
    context: AXRenderContext,
    replaceChildren: Bool = false
) -> AXDisplayNode {
    let structuredText = firstNonEmpty(node.node.attributedText?.markdown, node.node.attributedText?.text)
    let fallbackText = firstNonEmpty(
        node.node.attributes?["AXAttributedStringForRange"],
        node.node.attributes?["AXStringForRange"],
        node.node.attributes?["AXAttributedString"],
        node.node.attributes?["AXAttributedStringForTextMarkerRange"],
        node.node.attributes?["AXStringForTextMarkerRange"]
    )
    guard let attributedText = structuredText ?? fallbackText else { return node }
    if structuredText == nil,
       let value = node.node.value,
       !isInaccessiblePlaceholder(value) {
        return node
    }

    let shouldReplace = replaceChildren && shouldReplaceChildrenWithAttributedText(node, attributedText: attributedText, context: context)
    var next = node
    next.valueOverride = attributedText
    if shouldReplace {
        next.sourcePaths = mergeSourcePaths([node] + node.children)
        next.children = []
    }
    next.attributedTextUsed = node.node.role == "AXWebArea" ? shouldReplace : true
    return next
}

func curateIdentifiers(_ nodes: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    nodes.map { curateIdentifier($0, context: context) }
}

func curateIdentifier(_ node: AXDisplayNode, context: AXRenderContext) -> AXDisplayNode {
    var next = node
    next.children = node.children.map { curateIdentifier($0, context: context) }
    if shouldSuppressIdentifier(next, context: context) {
        next.suppressIdentifier = true
    }
    return refreshNode(next)
}

func shouldSuppressIdentifier(_ node: AXDisplayNode, context: AXRenderContext) -> Bool {
    guard let identifier = cleanInline(firstNonEmpty(node.identifierOverride, node.node.identifier)) else {
        return false
    }

    let frequency = context.identifierFrequencyTable[normalized(identifier)] ?? 1
    guard frequency > 1 else { return false }

    if node.node.focused == true || node.containsFocus || node.node.selected == true {
        return false
    }
    if isTextEntryRole(node.node.role) || node.node.isValueSettable == true {
        return false
    }
    if renderIsInteractiveRole(node.node.role) || !(node.actionLabels ?? []).isEmpty {
        return false
    }
    if isPreservedStructureRole(node.node.role) || hasCollectionContainerRole(node) {
        return false
    }

    let properties = subtreeProperties(for: node, context: context)
    return properties.interactiveCount == 0 && properties.descendantCount <= 2
}

