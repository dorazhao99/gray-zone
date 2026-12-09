import Foundation

func shouldCollapseSingleItemGroup(_ node: AXDisplayNode, context: AXRenderContext) -> Bool {
    guard node.children.count == 1 else { return false }
    if isPreservedStructureRole(node.node.role) { return false }
    if !isWrapperRole(node) { return false }
    if hasSemanticContext(node, context: context) { return false }
    return !hasRenderContent(node)
}

func shouldFlattenRedundantNode(_ node: AXDisplayNode, context: AXRenderContext) -> Bool {
    guard node.children.count == 1 else { return false }
    if !isWrapperRole(node) { return false }
    if hasSemanticContext(node, context: context) { return false }
    return !hasRenderContent(node)
}

func shouldFlattenContentlessWrapper(_ node: AXDisplayNode, context: AXRenderContext) -> Bool {
    guard !node.children.isEmpty else { return false }
    if !isWrapperRole(node) { return false }
    if isPreservedStructureRole(node.node.role) { return false }
    if hasSemanticContext(node, context: context) { return false }
    return !hasRenderContent(node)
}

func shouldFlattenContentlessCollection(
    _ node: AXDisplayNode,
    parentIsContentlessWrapper: Bool,
    context: AXRenderContext
) -> Bool {
    if !parentIsContentlessWrapper { return false }
    if node.children.count <= 3 { return false }
    if !isContentlessWrapperNode(node) { return false }
    if !isFrequentRole(node, context: context) { return false }
    if hasSemanticContext(node, context: context) { return false }
    return node.children.allSatisfy(isRenderableCollectionChild)
}

func isRenderableCollectionChild(_ node: AXDisplayNode) -> Bool {
    if hasRenderContent(node) { return true }
    if !isWrapperRole(node) { return false }
    if node.children.isEmpty || node.children.count > 3 { return false }
    return node.children.allSatisfy(isRenderableCollectionChild)
}

func isContentlessWrapperNode(_ node: AXDisplayNode) -> Bool {
    isWrapperRole(node) && !hasRenderContent(node)
}

func collapseDuplicateSingleChild(_ node: AXDisplayNode) -> AXDisplayNode? {
    guard node.children.count == 1 else { return nil }
    let child = node.children[0]
    guard child.children.isEmpty else { return nil }
    guard isDuplicateCollapsibleWrapper(node),
          isDuplicateCollapsibleWrapper(child),
          !isPreservedStructureRole(node.node.role),
          !isPreservedStructureRole(child.node.role),
          !renderIsInteractiveRole(node.node.role),
          !renderIsInteractiveRole(child.node.role),
          node.node.focused != true,
          child.node.focused != true,
          !node.containsFocus,
          !child.containsFocus,
          node.node.selected != true,
          child.node.selected != true,
          node.node.isValueSettable != true,
          child.node.isValueSettable != true,
          node.node.selectedText == nil,
          child.node.selectedText == nil,
          node.node.url == nil,
          child.node.url == nil,
          node.node.webAreaURL == nil,
          child.node.webAreaURL == nil else {
        return nil
    }

    let parentContent = duplicateContentKey(node)
    let childContent = duplicateContentKey(child)
    guard !parentContent.isEmpty, parentContent == childContent else {
        return nil
    }

    var next = node
    next.sourcePaths = mergeSourcePaths([node, child])
    next.identifierOverride = firstNonEmpty(displayIdentifier(node), displayIdentifier(child))
    next.actionLabels = dedupe((node.actionLabels ?? []) + (child.actionLabels ?? []))
    next.children = []
    return next
}

func isDuplicateCollapsibleWrapper(_ node: AXDisplayNode) -> Bool {
    if isTextEntryRole(node.node.role) { return false }
    if node.node.role == "AXLink" { return false }
    if isMenuRole(node.node.role) { return false }
    return isWrapperRole(node) ||
        node.node.role == "AXGenericElement" ||
        node.node.role == "AXUnknown" ||
        node.node.roleName == "element"
}

func duplicateContentKey(_ node: AXDisplayNode) -> String {
    let values = [
        displayPrimary(node, role: displayRole(node)),
        descriptionText(node),
        node.node.valueDescription,
        node.node.placeholderValue,
        nodeValue(node),
        node.node.title,
        node.node.description,
        node.node.label
    ].compactMap(cleanInline)

    return dedupe(values).map(normalized).joined(separator: "\u{1f}")
}

func canMergeTextSiblings(_ node: AXDisplayNode, context: AXRenderContext) -> Bool {
    if renderIsInteractiveRole(node.node.role) || isMenuRole(node.node.role) { return false }
    if isSemanticCollectionContainer(node) { return false }
    if node.node.role != "AXGroup", node.node.role != "AXWebArea", node.node.role != "AXScrollArea" {
        return false
    }
    if node.node.role == "AXGroup", !isFrequentRole(node, context: context), hasSemanticContext(node, context: context) {
        return false
    }

    let textChildren = node.children.filter(isInlineTextLeaf)
    guard textChildren.count >= 2 else { return false }
    if isRecordLikeTextCollection(node, textChildren: textChildren) { return false }

    let nonTextChildren = node.children.filter { !isInlineTextLeaf($0) }
    return nonTextChildren.isEmpty || nonTextChildren.allSatisfy { $0.node.role == "AXListMarker" }
}

func isRecordLikeTextCollection(_ node: AXDisplayNode, textChildren: [AXDisplayNode]) -> Bool {
    if textChildren.contains(where: isActionLikeTextLeaf) {
        return true
    }
    if collectionLabelMentionsRecords(node), textChildrenHaveDistinctFrames(textChildren) {
        return true
    }
    if textChildrenHaveDistinctFrames(textChildren),
       textChildren.filter({ textLeafLooksSelfContained($0) }).count >= 2 {
        return true
    }
    return false
}

func isActionLikeTextLeaf(_ node: AXDisplayNode) -> Bool {
    if node.node.focused == true || node.node.selected == true || node.node.isValueSettable == true {
        return true
    }
    if !(node.actionLabels ?? []).isEmpty || !(node.node.actions ?? []).isEmpty {
        return true
    }

    switch normalized(node.node.roleDescription) {
    case "button", "link", "menu item", "checkbox", "radio button", "tab", "text field":
        return true
    default:
        return false
    }
}

func collectionLabelMentionsRecords(_ node: AXDisplayNode) -> Bool {
    let text = [
        displayPrimary(node, role: displayRole(node)),
        descriptionText(node),
        node.node.valueDescription,
        node.node.title,
        node.node.description,
        node.node.label
    ].compactMap(cleanInline).map(normalized).joined(separator: " ")

    guard !text.isEmpty else { return false }
    let recordWords = [
        "event", "events",
        "item", "items",
        "row", "rows",
        "result", "results",
        "notification", "notifications",
        "message", "messages"
    ]
    return recordWords.contains { word in
        text.range(of: "\\b\(NSRegularExpression.escapedPattern(for: word))\\b", options: .regularExpression) != nil
    }
}

func textLeafLooksSelfContained(_ node: AXDisplayNode) -> Bool {
    guard let text = inlineText(node).map(normalized), !text.isEmpty else { return false }
    if text.count >= 80 { return true }
    return text.range(of: "\\b\\d{1,2}:\\d{2}\\b|\\b(am|pm)\\b|\\bstarts?\\b|\\bends?\\b", options: .regularExpression) != nil
}

func textChildrenHaveDistinctFrames(_ children: [AXDisplayNode]) -> Bool {
    let frames = children.compactMap(\.node.frame)
    guard frames.count >= 2 else { return false }

    var distinct = Set<String>()
    for frame in frames {
        distinct.insert([
            String(Int(frame.x.rounded())),
            String(Int(frame.y.rounded())),
            String(Int(frame.width.rounded())),
            String(Int(frame.height.rounded()))
        ].joined(separator: ":"))
    }
    return distinct.count >= 2
}

func isSemanticCollectionContainer(_ node: AXDisplayNode) -> Bool {
    if cleanInline(displayIdentifier(node)) != nil {
        return true
    }
    return hasCollectionContainerRole(node)
}

func hasCollectionContainerRole(_ node: AXDisplayNode) -> Bool {
    switch node.node.role {
    case "AXList", "AXOutline", "AXTable", "AXTree", "AXGrid":
        return true
    default:
        break
    }

    switch normalized(node.node.roleDescription) {
    case "collection", "list", "table", "outline", "grid", "browser":
        return true
    default:
        return false
    }
}

func shouldSuppressWebSettableFlags(_ node: AXDisplayNode) -> Bool {
    if isTextEntryRole(node.node.role) { return false }
    if node.node.role == "AXCheckBox" { return false }
    if node.node.role == "AXSplitter" { return false }
    if node.node.role == "AXComboBox" { return false }
    if node.node.role == "AXTab" { return false }
    if node.node.role == "AXRadioButton", node.node.roleDescription == "tab" { return false }
    if node.node.role == "AXList", displayRole(node) == "list box" { return false }
    return true
}

func shouldReplaceChildrenWithAttributedText(
    _ node: AXDisplayNode,
    attributedText: String,
    context: AXRenderContext
) -> Bool {
    if node.children.isEmpty { return true }
    let quality = childSubtreeQuality(node.children, context: context)
    if quality.contentfulCount == 0 { return true }
    if quality.hasInaccessiblePlaceholder, attributedText.count > quality.textLength + 40 { return true }
    if quality.interactiveCount == 0,
       quality.contentfulCount <= 2,
       attributedText.count > quality.textLength + 80 {
        return true
    }
    return false
}

func childSubtreeQuality(
    _ children: [AXDisplayNode],
    context: AXRenderContext
) -> (contentfulCount: Int, interactiveCount: Int, textLength: Int, hasInaccessiblePlaceholder: Bool) {
    var contentfulCount = 0
    var interactiveCount = 0
    var textLength = 0
    var hasInaccessiblePlaceholder = false

    for child in children {
        let properties = subtreeProperties(for: child, context: context)
        contentfulCount += properties.contentfulCount
        interactiveCount += properties.interactiveCount
        textLength += properties.textLength
        hasInaccessiblePlaceholder = hasInaccessiblePlaceholder || properties.hasInaccessiblePlaceholder
    }

    return (contentfulCount, interactiveCount, textLength, hasInaccessiblePlaceholder)
}

func usesDescriptionForControl(_ node: AXNode) -> Bool {
    if node.role == "AXRadioButton", node.roleDescription == "tab" { return false }
    return node.role == "AXCheckBox" ||
        node.role == "AXRadioButton" ||
        node.role == "AXLink" ||
        node.role == "AXSplitter"
}

func isSelectableAncestor(_ node: AXDisplayNode) -> Bool {
    node.node.selected == true || node.node.isValueSettable == true || renderIsInteractiveRole(node.node.role)
}

func isInlineTextLeaf(_ node: AXDisplayNode) -> Bool {
    guard node.children.isEmpty else { return false }
    if node.node.role == "AXListMarker" { return false }
    return inlineText(node) != nil
}

func inlineText(_ node: AXDisplayNode) -> String? {
    if let inlineTextOverride = cleanInline(node.inlineTextOverride) {
        return inlineTextOverride
    }
    if node.node.role == "AXStaticText" || node.node.role == "AXListMarker" {
        return firstNonEmpty(nodeValue(node), node.node.title, node.node.description, node.node.label)
    }
    if node.node.role == "AXLink" {
        return nil
    }
    return nil
}

func syntheticTextNode(_ text: String, containsFocus: Bool, sourcePaths: [String] = []) -> AXDisplayNode {
    let node = AXNode(
        id: -1,
        stablePath: nil,
        role: "AXStaticText",
        roleName: "text",
        roleDescription: nil,
        subrole: nil,
        identifier: nil,
        title: nil,
        description: nil,
        help: nil,
        placeholderValue: nil,
        value: text,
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
        focused: containsFocus ? true : nil,
        enabled: nil,
        selected: nil,
        visible: nil,
        isInvisible: nil,
        isValueSettable: nil,
        childrenCount: nil,
        subtreeCount: nil,
        childSource: nil,
        attributeNames: nil,
        parameterizedAttributeNames: nil,
        attributes: nil,
        settable: nil,
        actions: nil,
        actionDescriptions: nil,
        children: nil
    )
    return AXDisplayNode(
        node: node,
        children: [],
        sourcePaths: sourcePaths,
        actionLabels: nil,
        primaryOverride: nil,
        roleOverride: nil,
        descriptionOverride: nil,
        inlineTextOverride: nil,
        valueOverride: nil,
        identifierOverride: nil,
        suppressIdentifier: false,
        suppressSettableFlags: false,
        attributedTextUsed: false,
        containsFocus: containsFocus
    )
}

func isFocusedRenderLine(_ node: AXDisplayNode) -> Bool {
    node.node.focused == true || (node.containsFocus && !node.children.contains(where: \.containsFocus))
}

func selectedText(in roots: [AXDisplayNode]) -> String? {
    var values: [String] = []

    func visit(_ node: AXDisplayNode) {
        if let text = cleanMultiline(node.node.selectedText), !values.contains(text) {
            values.append(text)
        }
        node.children.forEach(visit)
    }

    roots.forEach(visit)
    return values.isEmpty ? nil : values.joined(separator: "\n")
}

func isWrapperRole(_ node: AXDisplayNode) -> Bool {
    node.node.role == "AXGroup" || node.node.role == "AXSplitGroup" || node.node.roleName == "container"
}

func isPrunableContainer(_ node: AXDisplayNode) -> Bool {
    isWrapperRole(node) ||
        node.node.role == nil ||
        node.node.role == "AXUnknown" ||
        node.node.role == "AXGenericElement" ||
        node.node.role == "AXSplitter"
}

func isPreservedStructureRole(_ role: String?) -> Bool {
    role == "AXApplication" ||
        role == "AXWindow" ||
        role == "AXWebArea" ||
        role == "AXToolbar" ||
        role == "AXMenuBar" ||
        role == "AXMenu" ||
        role == "AXTabGroup" ||
        role == "AXList" ||
        role == "AXOutline" ||
        role == "AXTable"
}

func renderIsInteractiveRole(_ role: String?) -> Bool {
    isInteractiveRole(role) ||
        role == "AXTab" ||
        role == "AXSplitter"
}

func shouldPreferRoleDescription(roleName: String?, roleDescription: String?) -> Bool {
    let description = normalized(roleDescription)
    if description.isEmpty { return false }
    if description == normalized(roleName) { return false }
    return !genericRoleDescriptions.contains(description)
}

func isMenuRole(_ role: String?) -> Bool {
    role == "AXMenu" || role == "AXMenuBar" || role == "AXMenuBarItem" || role == "AXMenuItem"
}

func isEmptyDecorativeChildOfInteractive(_ node: AXDisplayNode, context: AXRenderContext) -> Bool {
    if !node.children.isEmpty { return false }
    if node.node.role != "AXImage" { return false }
    if hasSemanticContext(node, context: context) { return false }
    return !hasRenderContent(node)
}

func isDecorativeChildOfInteractive(
    _ node: AXDisplayNode,
    parent: AXDisplayNode,
    context: AXRenderContext
) -> Bool {
    if isEmptyDecorativeChildOfInteractive(node, context: context) {
        return true
    }
    guard renderIsInteractiveRole(parent.node.role), hasRenderContent(parent) else {
        return false
    }
    if hasActionableDescendant(node) || node.containsFocus || node.node.focused == true || node.node.selected == true {
        return false
    }
    return isHelpOnlySupplement(node)
}

func isHelpOnlySupplement(_ node: AXDisplayNode) -> Bool {
    if !node.children.isEmpty {
        return node.children.allSatisfy(isHelpOnlySupplement)
    }
    guard cleanInline(node.node.help) != nil else { return false }
    return firstNonEmpty(
        displayPrimary(node, role: displayRole(node)),
        descriptionText(node),
        node.node.valueDescription,
        node.node.placeholderValue,
        nodeValue(node),
        node.node.title,
        node.node.description,
        node.node.label,
        node.node.url,
        node.node.webAreaURL
    ) == nil
}

