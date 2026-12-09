import Foundation

func renderAXTree(
    _ root: AXNode,
    focusedElementPath: String? = nil,
    focusCandidatePaths: [String]? = nil,
    maxLines: Int = 2400
) -> RenderedAXTreeSnapshot {
    let context = computeUIElementTransformationContext(root)
    let renderTree = transformTree(initialRenderTree(root), context: context)
    let focusedDisplayKey = selectFocusedDisplayKey(
        roots: renderTree.roots,
        focusedElementPath: focusedElementPath,
        focusCandidatePaths: focusCandidatePaths
    )

    var lines: [String] = []
    var focusedLine: String?
    var truncated = false
    var displayId = 0

    func visit(_ displayNode: AXDisplayNode, depth: Int) {
        guard lines.count < maxLines else {
            truncated = true
            return
        }

        let line = "\(renderIndent(depth))\(renderNode(displayNode, id: displayId))"
        displayId += 1
        lines.append(line)

        let key = canonicalDisplayKey(displayNode)
        if focusedDisplayKey == key && focusedLine == nil {
            focusedLine = line.trimmingCharacters(in: .whitespacesAndNewlines)
        } else if focusedDisplayKey == nil && isFocusedRenderLine(displayNode) && focusedLine == nil {
            focusedLine = line.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        for child in displayNode.children {
            visit(child, depth: depth + 1)
            if truncated { return }
        }
    }

    for root in renderTree.roots {
        visit(root, depth: 0)
        if truncated { break }
    }

    return RenderedAXTreeSnapshot(
        lines: lines,
        focusedLine: focusedLine,
        selectedText: selectedText(in: renderTree.roots),
        truncated: truncated
    )
}

func initialRenderTree(_ root: AXNode) -> UIElementRenderTree {
    if root.role == "AXGroup", root.roleName == "roots", let children = root.children, !children.isEmpty {
        return UIElementRenderTree(roots: children.map(toDisplayNode))
    }
    return UIElementRenderTree(roots: [toDisplayNode(root)])
}

func transformTree(_ tree: UIElementRenderTree, context: AXRenderContext) -> UIElementRenderTree {
    var roots = refreshFocus(tree.roots)
    roots = refreshFocus(filterActions(roots, context: context))
    roots = refreshFocus(associateTitleUIElements(roots, context: context))
    roots = refreshFocus(flattenIntoSelectableAncestor(roots, context: context))
    roots = refreshFocus(pruneNonDescriptiveSubtrees(roots, context: context))
    roots = refreshFocus(pruneEmptyDisabledElements(roots, context: context))
    roots = refreshFocus(mergeSingleItemGroups(roots, context: context))
    roots = refreshFocus(flattenRedundantHierarchy(roots, context: context))
    roots = refreshFocus(flattenRepetitiveStaticText(roots, context: context))
    roots = refreshFocus(pruneSubsumedChildren(roots, context: context))
    roots = refreshFocus(pruneDuplicateTableAxes(roots, context: context))
    roots = refreshFocus(flattenLinksIntoMarkdownText(roots, context: context))
    roots = refreshFocus(mergeTextOnlySiblings(roots, context: context))
    roots = refreshFocus(retrieveAttributedTextFromTextAreas(roots, context: context))
    roots = refreshFocus(retrieveAttributedTextFromWebAreas(roots, context: context))
    roots = refreshFocus(curateIdentifiers(roots, context: context))
    return UIElementRenderTree(roots: roots)
}

func toDisplayNode(_ node: AXNode) -> AXDisplayNode {
    let children = (node.children ?? []).map(toDisplayNode)
    return refreshNode(AXDisplayNode(
        node: node,
        children: children,
        sourcePaths: node.stablePath.map { [$0] } ?? [],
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
        containsFocus: false
    ))
}

func computeUIElementTransformationContext(_ root: AXNode) -> AXRenderContext {
    var context = AXRenderContext()

    @discardableResult
    func visit(_ node: AXNode) -> AXSubtreeProperties {
        let key = sourceKey(for: node)
        let children = node.children ?? []
        let childProperties = children.map(visit)
        let roleKey = roleKey(for: node)
        let presentAttributes = presentAttributeNames(for: node)
        let requestedAttributes = Set(presentAttributes.filter { renderRelevantAttributeNames.contains($0) })
        let textLength = rawTextContentLength(node)
        let hasContent = hasRawRenderContent(node, textLength: textLength)
        let isInteractive = renderIsInteractiveRole(node.role) || !(node.actions ?? []).isEmpty
        let hasOnlyTextLeaves = children.isEmpty
            ? isRawTextLeaf(node)
            : !isInteractive && !childProperties.isEmpty && childProperties.allSatisfy(\.hasOnlyTextLeaves)

        if let stablePath = node.stablePath {
        context.elementTable[stablePath] = node
    }

    context.roleFrequencyTable[roleKey, default: 0] += 1
    if let identifier = cleanInline(node.identifier) {
        context.identifierFrequencyTable[normalized(identifier), default: 0] += 1
    }
    context.requestedAttributes.formUnion(requestedAttributes)
    context.attributeTable[key] = AXAttributeTableEntry(
            roleKey: roleKey,
            requestedAttributes: requestedAttributes,
            presentAttributes: presentAttributes,
            parameterizedAttributes: Set(node.parameterizedAttributeNames ?? []),
            textContentLength: textLength,
            hasSemanticAttributes: hasSemanticAttributes(node)
        )

        let properties = AXSubtreeProperties(
            descendantCount: childProperties.reduce(0) { $0 + 1 + $1.descendantCount },
            leafCount: children.isEmpty ? 1 : childProperties.reduce(0) { $0 + $1.leafCount },
            contentfulCount: (hasContent ? 1 : 0) + childProperties.reduce(0) { $0 + $1.contentfulCount },
            interactiveCount: (isInteractive ? 1 : 0) + childProperties.reduce(0) { $0 + $1.interactiveCount },
            textLength: textLength + childProperties.reduce(0) { $0 + $1.textLength },
            hasFocus: node.focused == true || childProperties.contains(where: \.hasFocus),
            hasInaccessiblePlaceholder: isInaccessiblePlaceholder(rawText(for: node)) ||
                childProperties.contains(where: \.hasInaccessiblePlaceholder),
            hasOnlyTextLeaves: hasOnlyTextLeaves
        )

        context.descendantProperties[key] = properties
        if children.isEmpty {
            context.leafProperties[key] = AXLeafProperties(
                hasContent: hasContent,
                isInteractive: isInteractive,
                textLength: textLength
            )
        }

        return properties
    }

    visit(root)
    return context
}

func selectFocusedDisplayKey(
    roots: [AXDisplayNode],
    focusedElementPath: String?,
    focusCandidatePaths: [String]?
) -> String? {
    let entries = displayEntries(roots)
    var byPath: [String: AXDisplayEntry] = [:]
    for entry in entries {
        for path in nodeSourcePaths(entry.node) {
            byPath[path] = entry
        }
    }

    let pathCandidates = dedupe(
        ([focusedElementPath] + (focusCandidatePaths ?? [])).compactMap { cleanInline($0) }
    )
    var candidates: [AXFocusCandidate] = []
    for (index, path) in pathCandidates.enumerated() {
        if let candidate = focusCandidate(fromPath: path, byPath: byPath, order: index, exact: path == focusedElementPath) {
            candidates.append(candidate)
        }
    }

    for (index, entry) in entries.filter({ $0.node.node.focused == true }).enumerated() {
        candidates.append(focusCandidate(fromEntry: entry, order: pathCandidates.count + index))
    }

    candidates.sort {
        if $0.score != $1.score { return $0.score > $1.score }
        return $0.order < $1.order
    }
    return candidates.first.map { canonicalDisplayKey($0.entry.node) }
}

func focusCandidate(
    fromPath path: String,
    byPath: [String: AXDisplayEntry],
    order: Int,
    exact: Bool
) -> AXFocusCandidate? {
    guard let entry = nearestEntry(forPath: path, byPath: byPath) else { return nil }
    var candidate = focusCandidate(fromEntry: entry, order: order)
    if exact {
        candidate = AXFocusCandidate(entry: candidate.entry, order: candidate.order, score: candidate.score + 1000)
    }
    return candidate
}

func focusCandidate(fromEntry entry: AXDisplayEntry, order: Int) -> AXFocusCandidate {
    AXFocusCandidate(
        entry: entry,
        order: order,
        score: entry.depth * 10 + focusContextScore(entry)
    )
}

func nearestEntry(forPath path: String, byPath: [String: AXDisplayEntry]) -> AXDisplayEntry? {
    var current = path
    while !current.isEmpty {
        if let entry = byPath[current] {
            return entry
        }
        guard let lastDot = current.lastIndex(of: ".") else {
            break
        }
        current = String(current[..<lastDot])
    }
    return nil
}

func focusContextScore(_ entry: AXDisplayEntry) -> Int {
    var score = 0
    if entry.node.node.focused == true { score += 100 }
    if entry.node.containsFocus { score += 50 }
    if firstNonEmpty(entry.node.node.title, entry.node.node.label, entry.node.node.description) != nil {
        score += 10
    }
    return score
}

func displayEntries(_ roots: [AXDisplayNode]) -> [AXDisplayEntry] {
    var entries: [AXDisplayEntry] = []

    func visit(_ node: AXDisplayNode, depth: Int) {
        entries.append(AXDisplayEntry(node: node, depth: depth))
        for child in node.children {
            visit(child, depth: depth + 1)
        }
    }

    for root in roots {
        visit(root, depth: 0)
    }
    return entries
}

