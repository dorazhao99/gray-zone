import Foundation

func filterActions(_ roots: [AXDisplayNode], context _: AXRenderContext) -> [AXDisplayNode] {
    roots.map { root in
        mapNode(root) { node in
            var next = node
            next.actionLabels = dedupe((node.node.actions ?? []).compactMap { action in
                guard let label = actionLabel(action, description: node.node.actionDescriptions?[action]),
                      shouldExposeAction(action, label: label, displayNode: node) else {
                    return nil
                }
                return label
            })
            return next
        }
    }
}

func associateTitleUIElements(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.map { root in
        mapNode(root) { node in
            guard let associatedLabel = firstNonEmptyFrom(node.node.associatedLabels ?? []) else {
                return node
            }

            var next = node
            let role = displayRole(node)
            if isTextEntryRole(node.node.role) || node.node.role == "AXLink" {
                next.descriptionOverride = firstNonEmpty(
                    node.descriptionOverride,
                    node.node.description,
                    associatedLabel
                )
            } else if displayPrimary(node, role: role) == nil {
                next.primaryOverride = associatedLabel
            }

            let inheritedText = normalized(firstNonEmpty(next.primaryOverride, next.descriptionOverride))
            guard !inheritedText.isEmpty else {
                return next
            }

            let removedChildren = next.children.filter {
                normalized(inlineText($0)) == inheritedText && !hasSemanticContext($0, context: context)
            }
            next.children = next.children.filter {
                normalized(inlineText($0)) != inheritedText || hasSemanticContext($0, context: context)
            }
            if !removedChildren.isEmpty {
                next.sourcePaths = mergeSourcePaths([next] + removedChildren)
            }
            return next
        }
    }
}

func flattenIntoSelectableAncestor(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.map { root in
        mapNode(root) { node in
            if let promoted = promoteSingleCellRow(node) {
                return promoted
            }

            guard isSelectableAncestor(node) else { return node }

            let childrenWithoutDecorations = node.children.filter {
                !isDecorativeChildOfInteractive($0, parent: node, context: context)
            }
            let removedDecorations = node.children.filter {
                isDecorativeChildOfInteractive($0, parent: node, context: context)
            }
            let textChildren = childrenWithoutDecorations.filter(isInlineTextLeaf)
            if textChildren.isEmpty {
                guard childrenWithoutDecorations.count != node.children.count else { return node }
                var next = node
                next.sourcePaths = mergeSourcePaths([node] + removedDecorations)
                next.children = childrenWithoutDecorations
                return next
            }

            let role = displayRole(node)
            let existingPrimary = displayPrimary(node, role: role)
            let absorbedText = cleanInline(textChildren.compactMap(inlineText).joined(separator: " "))
            let usesDescription = usesDescriptionForControl(node.node)
            let primaryOverride = usesDescription ? node.primaryOverride : existingPrimary ?? absorbedText
            let descriptionOverride = usesDescription
                ? firstNonEmpty(node.descriptionOverride, node.node.description, node.node.label, absorbedText)
                : node.descriptionOverride
            let primaryKey = normalized(firstNonEmpty(primaryOverride, descriptionOverride))

            let children = childrenWithoutDecorations.filter { child in
                guard isInlineTextLeaf(child) else { return true }
                return normalized(inlineText(child)) != primaryKey
            }
            let removedChildren = removedDecorations + childrenWithoutDecorations.filter { child in
                !children.contains { canonicalDisplayKey($0) == canonicalDisplayKey(child) }
            }

            var next = node
            next.sourcePaths = removedChildren.isEmpty ? node.sourcePaths : mergeSourcePaths([node] + removedChildren)
            next.primaryOverride = primaryOverride
            next.descriptionOverride = descriptionOverride
            next.children = children
            return next
        }
    }
}

func promoteSingleCellRow(_ node: AXDisplayNode) -> AXDisplayNode? {
    guard node.node.role == "AXRow", node.children.count == 1 else { return nil }
    let cell = node.children[0]
    guard cell.node.role == "AXCell" else { return nil }
    if hasActionableDescendant(cell) { return nil }

    let label = firstNonEmpty(
        displayPrimary(cell, role: displayRole(cell)),
        firstNonEmptyFrom(rowCellDescendantTexts(cell))
    )
    guard let label else { return nil }

    let description = firstNonEmptyFrom(rowCellImageDescriptions(cell))
    let removed = [cell] + descendantDisplayNodes(cell)
    var next = node
    next.sourcePaths = mergeSourcePaths([node] + removed)
    if let description {
        next.valueOverride = firstNonEmpty(node.valueOverride, node.node.value, label)
        next.descriptionOverride = firstNonEmpty(node.descriptionOverride, node.node.description, description)
    } else {
        next.primaryOverride = firstNonEmpty(node.primaryOverride, label)
    }
    next.children = []
    return next
}

func hasActionableDescendant(_ node: AXDisplayNode) -> Bool {
    for child in node.children {
        if renderIsInteractiveRole(child.node.role) ||
            isTextEntryRole(child.node.role) ||
            child.node.url != nil ||
            child.node.webAreaURL != nil ||
            !(child.actionLabels ?? []).isEmpty ||
            child.node.isValueSettable == true {
            return true
        }
        if hasActionableDescendant(child) {
            return true
        }
    }
    return false
}

func rowCellDescendantTexts(_ node: AXDisplayNode) -> [String] {
    var values: [String] = []

    func visit(_ current: AXDisplayNode) {
        if current.node.role == "AXImage" { return }
        if let text = firstNonEmpty(
            inlineText(current),
            displayPrimary(current, role: displayRole(current)),
            nodeValue(current)
        ), !values.contains(text) {
            values.append(text)
        }
        current.children.forEach(visit)
    }

    node.children.forEach(visit)
    return values
}

func rowCellImageDescriptions(_ node: AXDisplayNode) -> [String] {
    var values: [String] = []

    func visit(_ current: AXDisplayNode) {
        if current.node.role == "AXImage" {
            if let text = firstNonEmpty(current.node.description, current.node.label, current.node.title, nodeValue(current)),
               !values.contains(text) {
                values.append(text)
            }
            return
        }
        current.children.forEach(visit)
    }

    node.children.forEach(visit)
    return values
}

func descendantDisplayNodes(_ node: AXDisplayNode) -> [AXDisplayNode] {
    node.children.flatMap { [$0] + descendantDisplayNodes($0) }
}

func pruneNonDescriptiveSubtrees(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.flatMap { pruneNonDescriptiveSubtree($0, keepNode: true, context: context) }
}

func pruneNonDescriptiveSubtree(
    _ node: AXDisplayNode,
    keepNode: Bool,
    context: AXRenderContext
) -> [AXDisplayNode] {
    var next = node
    next.children = node.children.flatMap { pruneNonDescriptiveSubtree($0, keepNode: false, context: context) }
    if !keepNode,
       next.children.isEmpty,
       next.node.role == "AXStaticText",
       inlineText(next) == nil,
       !hasSemanticContext(next, context: context) {
        return []
    }
    if !keepNode,
       next.children.isEmpty,
       isPrunableContainer(next),
       !hasRenderContent(next),
       !hasSemanticContext(next, context: context) {
        return []
    }
    return [next]
}

func pruneEmptyDisabledElements(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.flatMap { pruneEmptyDisabledElement($0, keepNode: true, context: context) }
}

func pruneEmptyDisabledElement(
    _ node: AXDisplayNode,
    keepNode: Bool,
    context: AXRenderContext
) -> [AXDisplayNode] {
    var next = node
    next.children = node.children.flatMap { pruneEmptyDisabledElement($0, keepNode: false, context: context) }
    if !keepNode,
       next.node.enabled == false,
       next.children.isEmpty,
       isPrunableContainer(next),
       !hasRenderContent(next),
       !hasSemanticContext(next, context: context) {
        return []
    }
    return [next]
}

func mergeSingleItemGroups(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.flatMap { collapseSingleItemGroup($0, keepNode: true, context: context) }
}

func collapseSingleItemGroup(
    _ node: AXDisplayNode,
    keepNode: Bool,
    context: AXRenderContext
) -> [AXDisplayNode] {
    var next = node
    next.children = node.children.flatMap { collapseSingleItemGroup($0, keepNode: false, context: context) }
    if !keepNode, shouldCollapseSingleItemGroup(next, context: context) {
        return transferSourcePathsToSurvivors(source: next, survivors: next.children)
    }
    return [next]
}

func flattenRedundantHierarchy(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots
        .flatMap { flattenRedundantNode($0, keepNode: true, context: context) }
        .map(flattenMenuBarItems)
}

func flattenRedundantNode(
    _ node: AXDisplayNode,
    keepNode: Bool,
    context: AXRenderContext,
    parentIsContentlessWrapper: Bool = false
) -> [AXDisplayNode] {
    let nodeIsContentlessWrapper = isContentlessWrapperNode(node)
    var next = node
    next.children = node.children.flatMap {
        flattenRedundantNode(
            $0,
            keepNode: false,
            context: context,
            parentIsContentlessWrapper: nodeIsContentlessWrapper
        )
    }
    if let collapsed = collapseDuplicateSingleChild(next) {
        next = collapsed
    }
    if !keepNode, shouldFlattenRedundantNode(next, context: context) {
        return transferSourcePathsToSurvivors(source: next, survivors: next.children)
    }
    if !keepNode, shouldFlattenContentlessWrapper(next, context: context) {
        return transferSourcePathsToSurvivors(source: next, survivors: next.children)
    }
    if !keepNode, shouldFlattenContentlessCollection(
        next,
        parentIsContentlessWrapper: parentIsContentlessWrapper,
        context: context
    ) {
        return transferSourcePathsToSurvivors(source: next, survivors: next.children)
    }
    return [next]
}

func flattenRepetitiveStaticText(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.map { root in
        mapNode(root) { node in
            let parentText = normalized(displayPrimary(node, role: displayRole(node)))
            var seen = Set<String>()
            var children: [AXDisplayNode] = []
            var removedChildren: [AXDisplayNode] = []

            for child in node.children {
                guard isInlineTextLeaf(child) else {
                    children.append(child)
                    continue
                }

                let text = normalized(inlineText(child))
                if (text.isEmpty || text == parentText || seen.contains(text)) && !hasSemanticContext(child, context: context) {
                    removedChildren.append(child)
                    continue
                }
                seen.insert(text)
                children.append(child)
            }

            var next = node
            next.sourcePaths = removedChildren.isEmpty ? node.sourcePaths : mergeSourcePaths([node] + removedChildren)
            next.children = children
            return next
        }
    }
}

func pruneSubsumedChildren(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.map { pruneSubsumedChildrenNode($0, context: context) }
}

func pruneSubsumedChildrenNode(_ node: AXDisplayNode, context: AXRenderContext) -> AXDisplayNode {
    var next = node
    next.children = node.children.map { pruneSubsumedChildrenNode($0, context: context) }

    guard !next.children.isEmpty else { return next }

    var children: [AXDisplayNode] = []
    var removedChildren: [AXDisplayNode] = []
    let parentSummary = canUseParentSummaryForPruning(next) ? normalized(renderSummaryText(next)) : ""

    for child in next.children {
        if shouldPruneEmptyRenderedChild(child, context: context) ||
            shouldPruneChildSubsumedByParent(child, parentSummary: parentSummary, context: context) {
            removedChildren.append(child)
            continue
        }
        children.append(child)
    }

    guard !removedChildren.isEmpty else { return next }

    let removedSubtree = removedChildren.flatMap { [$0] + descendantDisplayNodes($0) }
    next.children = children
    next.sourcePaths = mergeSourcePaths([next] + removedSubtree)
    next.actionLabels = dedupe((next.actionLabels ?? []) + removedChildren.flatMap { $0.actionLabels ?? [] })
    return next
}

func shouldPruneEmptyRenderedChild(_ child: AXDisplayNode, context: AXRenderContext) -> Bool {
    if !canPruneRenderedChild(child, context: context) { return false }
    if !child.children.isEmpty { return false }
    if hasRenderContent(child) { return false }
    return isPrunableRenderLeaf(child)
}

func canUseParentSummaryForPruning(_ node: AXDisplayNode) -> Bool {
    if !hasRenderContent(node) { return false }
    if isPreservedStructureRole(node.node.role) { return false }
    return true
}

func shouldPruneChildSubsumedByParent(
    _ child: AXDisplayNode,
    parentSummary: String,
    context: AXRenderContext
) -> Bool {
    if parentSummary.isEmpty { return false }
    if !canPruneRenderedChild(child, context: context) { return false }

    let childSummaries = renderedLeafSummaries(in: child)
    guard !childSummaries.isEmpty else { return false }

    return childSummaries.allSatisfy { summary in
        summary.isEmpty || parentSummary.contains(summary)
    }
}

func canPruneRenderedChild(_ child: AXDisplayNode, context: AXRenderContext) -> Bool {
    if child.containsFocus || child.node.focused == true || child.node.selected == true {
        return false
    }
    if renderIsInteractiveRole(child.node.role) || isTextEntryRole(child.node.role) || isMenuRole(child.node.role) {
        return false
    }
    if isPreservedStructureRole(child.node.role) {
        return false
    }
    if child.node.isValueSettable == true || child.node.selectedText != nil || !(child.node.selectedItems ?? []).isEmpty {
        return false
    }
    if child.node.url != nil || child.node.webAreaURL != nil {
        return false
    }
    if !(child.actionLabels ?? []).isEmpty {
        return false
    }
    if hasActionableDescendant(child) {
        return false
    }
    if hasSemanticContext(child, context: context) && !isPureRenderScaffolding(child) {
        return false
    }
    return true
}

func isPrunableRenderLeaf(_ node: AXDisplayNode) -> Bool {
    node.node.role == "AXCell" ||
        node.node.role == "AXColumn" ||
        node.node.role == "AXRow" ||
        node.node.role == "AXGroup" ||
        node.node.role == "AXGenericElement" ||
        node.node.role == "AXUnknown" ||
        node.node.roleName == "container"
}

func isPureRenderScaffolding(_ node: AXDisplayNode) -> Bool {
    if isInlineTextLeaf(node) || node.node.role == "AXImage" {
        return true
    }
    if node.node.role == "AXCell" || isWrapperRole(node) || node.node.role == "AXGenericElement" {
        return true
    }
    return false
}

func renderedLeafSummaries(in node: AXDisplayNode) -> [String] {
    if node.children.isEmpty {
        return [normalized(renderSummaryText(node))].filter { !$0.isEmpty }
    }

    let ownSummary = normalized(renderSummaryText(node))
    let childSummaries = node.children.flatMap(renderedLeafSummaries)
    if !ownSummary.isEmpty, childSummaries.isEmpty {
        return [ownSummary]
    }
    return childSummaries
}

func renderSummaryText(_ node: AXDisplayNode) -> String {
    let primary = displayPrimary(node, role: displayRole(node))
    let values = [
        primary,
        descriptionText(node),
        node.node.valueDescription,
        node.node.placeholderValue,
        nodeValue(node),
        node.node.title,
        node.node.description,
        node.node.label
    ].compactMap(cleanInline)

    return dedupe(values).joined(separator: " ")
}

func pruneDuplicateTableAxes(_ roots: [AXDisplayNode], context: AXRenderContext) -> [AXDisplayNode] {
    roots.map { pruneDuplicateTableAxesNode($0, context: context) }
}

func pruneDuplicateTableAxesNode(_ node: AXDisplayNode, context: AXRenderContext) -> AXDisplayNode {
    var next = node
    next.children = node.children.map { pruneDuplicateTableAxesNode($0, context: context) }

    guard isTableLikeRole(next.node.role) else { return next }

    let rowFingerprints = Set(
        next.children
            .filter { $0.node.role == "AXRow" }
            .flatMap(axisLeafFingerprints)
    )
    guard !rowFingerprints.isEmpty else { return next }

    var children: [AXDisplayNode] = []
    var removedAxes: [AXDisplayNode] = []

    for child in next.children {
        if child.node.role == "AXColumn",
           canPruneDuplicateAxis(child, coveredBy: rowFingerprints, context: context) {
            removedAxes.append(child)
            continue
        }
        children.append(child)
    }

    guard !removedAxes.isEmpty else { return next }

    let removedSubtree = removedAxes.flatMap { [$0] + descendantDisplayNodes($0) }
    next.children = children
    next.sourcePaths = mergeSourcePaths([next] + removedSubtree)
    return next
}

func canPruneDuplicateAxis(
    _ axis: AXDisplayNode,
    coveredBy rowFingerprints: Set<String>,
    context: AXRenderContext
) -> Bool {
    if axis.containsFocus || axis.node.focused == true || axis.node.selected == true {
        return false
    }

    var foundFingerprint = false

    func visit(_ node: AXDisplayNode) -> Bool {
        if node.containsFocus || node.node.focused == true || node.node.selected == true {
            return false
        }
        if let fingerprint = axisLeafFingerprint(node) {
            foundFingerprint = true
            return rowFingerprints.contains(fingerprint)
        }
        if hasRenderContent(node), !isAxisScaffoldingNode(node, context: context) {
            return false
        }
        return node.children.allSatisfy(visit)
    }

    return visit(axis) && foundFingerprint
}

func axisLeafFingerprints(in node: AXDisplayNode) -> [String] {
    var values: [String] = []

    func visit(_ current: AXDisplayNode) {
        if let fingerprint = axisLeafFingerprint(current) {
            values.append(fingerprint)
        }
        current.children.forEach(visit)
    }

    visit(node)
    return dedupe(values)
}

func axisLeafFingerprint(_ node: AXDisplayNode) -> String? {
    if node.containsFocus || node.node.focused == true || node.node.selected == true {
        return nil
    }
    if isAxisScaffoldingRole(node.node.role) || isWrapperRole(node) {
        return nil
    }

    let summary = normalized(renderSummaryText(node))
    guard !summary.isEmpty else { return nil }

    return [
        displayRole(node),
        normalized(node.node.role),
        normalized(node.node.roleDescription),
        summary
    ].joined(separator: "\u{1f}")
}

func isAxisScaffoldingNode(_ node: AXDisplayNode, context: AXRenderContext) -> Bool {
    if isAxisScaffoldingRole(node.node.role) || isWrapperRole(node) {
        return true
    }
    return !hasSemanticContext(node, context: context) && !hasRenderContent(node)
}

func isAxisScaffoldingRole(_ role: String?) -> Bool {
    role == "AXTable" ||
        role == "AXGrid" ||
        role == "AXRow" ||
        role == "AXColumn" ||
        role == "AXCell"
}

func isTableLikeRole(_ role: String?) -> Bool {
    role == "AXTable" || role == "AXGrid"
}

func flattenLinksIntoMarkdownText(_ roots: [AXDisplayNode], context _: AXRenderContext) -> [AXDisplayNode] {
    roots.map { root in
        mapNode(root) { node in
            guard node.node.role == "AXLink" else { return node }
            guard let label = firstNonEmpty(node.node.title, firstNonEmptyFrom(node.children.compactMap(inlineText))),
                  let url = firstNonEmpty(node.node.url, nodeValue(node)),
                  normalized(label) != normalized(url) else {
                return node
            }

            var next = node
            next.inlineTextOverride = "[\(label)](\(shortenURL(url) ?? url))"
            return next
        }
    }
}

