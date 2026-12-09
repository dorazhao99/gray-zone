import Foundation

func renderNode(_ displayNode: AXDisplayNode, id: Int) -> String {
    let role = displayRole(displayNode)
    let flags = renderFlags(displayNode.node, suppressSettableFlags: displayNode.suppressSettableFlags)
    let primary = displayPrimary(displayNode, role: role)
    let details = renderDetails(displayNode, primary: primary)
    let labelText = joinNonEmpty(primary, details, separator: ", ")
    let actionText = renderSecondaryActions(displayNode)
    let contentText = joinNonEmpty(labelText, actionText, separator: ", ")
    let text = [String(id), role, flags, contentText]
        .compactMap(cleanInline)
        .joined(separator: " ")
        .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        .trimmingCharacters(in: .whitespacesAndNewlines)

    return text.isEmpty ? "\(id) element" : text
}

func displayRole(_ displayNode: AXDisplayNode) -> String {
    let node = displayNode.node
    if let roleOverride = displayNode.roleOverride {
        return roleOverride
    }
    let friendly = friendlyRoleName(role: node.role, subrole: node.subrole, roleDescription: node.roleDescription) ?? "element"
    if node.roleName == "button", friendly != "button" {
        return friendly
    }
    if shouldPreferRoleDescription(roleName: node.roleName, roleDescription: node.roleDescription) {
        return node.roleDescription!
    }
    if node.role == "AXRow" {
        return friendly
    }
    return node.roleName ?? friendly
}

func displayPrimary(_ displayNode: AXDisplayNode, role: String) -> String? {
    let node = displayNode.node
    if let primaryOverride = cleanInline(displayNode.primaryOverride) {
        return primaryOverride
    }

    if node.role == "AXStaticText" || role == "text" || node.role == "AXListMarker" {
        return firstNonEmpty(nodeValue(displayNode), node.title, node.description, node.label)
    }

    if node.role == "AXHeading" {
        return firstNonEmpty(node.title, node.label, node.description, nodeValue(displayNode))
    }

    if node.role == "AXLink" {
        return nil
    }

    if usesDescriptionForControl(node) {
        return nil
    }

    if isTextEntryRole(node.role) {
        let title = isOnlyZeroWidth(node.title) ? nil : firstNonEmpty(node.title)
        if let title { return title }
        if role == "editor" {
            return firstNonEmpty(node.description, node.label)
        }
        return nil
    }

    if node.role == "AXWebArea" {
        return firstNonEmpty(node.title, node.label, node.description, shortenURL(node.webAreaURL ?? node.url))
    }

    if node.role == "AXCell", !displayNode.children.isEmpty {
        return nil
    }

    return firstNonEmpty(node.label, node.title, node.description, node.valueDescription)
}

func renderFlags(_ node: AXNode, suppressSettableFlags: Bool = false) -> String {
    if node.role == "AXStaticText" ||
        node.role == "AXHeading" ||
        node.role == "AXImage" ||
        node.role == "AXListMarker" ||
        node.role == "AXWindow" ||
        node.role == "AXWebArea" ||
        node.role == "AXLink" ||
        isMenuRole(node.role) {
        return ""
    }

    var flags: [String] = []
    if node.enabled == false { flags.append("disabled") }
    if node.selected == true { flags.append("selected") }
    if !suppressSettableFlags, node.isValueSettable == true {
        flags.append("settable")
        if node.value != nil {
            flags.append(valueKind(node))
        }
    }
    return flags.isEmpty ? "" : "(\(flags.joined(separator: ", ")))"
}

func renderDetails(_ displayNode: AXDisplayNode, primary: String?) -> String {
    let node = displayNode.node
    let role = displayRole(displayNode)
    var details: [String] = []

    appendIfDistinct(&details, label: "Description", value: descriptionText(displayNode), primary: primary)
    appendIfDistinct(&details, label: "Help", value: node.help, primary: primary)
    appendIfDistinct(&details, label: "Value description", value: node.valueDescription, primary: primary)
    let rendersPlaceholderBeforeValue = isTextEntryRole(node.role)
    if rendersPlaceholderBeforeValue {
        appendIfDistinct(&details, label: "Placeholder", value: node.placeholderValue, primary: primary)
    }

    if node.role == "AXLink" {
        appendIfDistinct(&details, label: "Value", value: firstNonEmpty(nodeValue(displayNode), shortenURL(node.url)), primary: primary)
    } else if node.role == "AXWebArea" {
        if displayNode.attributedTextUsed {
            appendIfDistinct(&details, label: "Value", value: nodeValue(displayNode), primary: primary)
        }
        appendIfDistinct(&details, label: "URL", value: shortenURL(node.webAreaURL ?? node.url), primary: primary)
    } else if node.role == "AXHeading" || node.role == "AXImage" {
        return details.joined(separator: ", ")
    } else if role != "text" {
        appendIfDistinct(&details, label: "Value", value: nodeValue(displayNode), primary: primary)
        appendIfDistinct(&details, label: "URL", value: shortenURL(node.url ?? node.webAreaURL), primary: primary)
    }

    if !rendersPlaceholderBeforeValue {
        appendIfDistinct(&details, label: "Placeholder", value: node.placeholderValue, primary: primary)
    }
    appendIdentifierIfDistinct(&details, value: displayIdentifier(displayNode), primary: primary)
    return details.joined(separator: ", ")
}

func descriptionText(_ displayNode: AXDisplayNode) -> String? {
    let node = displayNode.node
    if isTextEntryRole(node.role) {
        return firstNonEmpty(displayNode.descriptionOverride, node.description, node.label)
    }
    if node.role == "AXLink" || node.role == "AXImage" {
        return firstNonEmpty(displayNode.descriptionOverride, node.description)
    }
    if usesDescriptionForControl(node) {
        return firstNonEmpty(displayNode.descriptionOverride, node.description, node.label, node.title)
    }
    return displayNode.descriptionOverride
}

func renderSecondaryActions(_ node: AXDisplayNode) -> String {
    guard let actionLabels = node.actionLabels, !actionLabels.isEmpty else { return "" }
    return "Secondary Actions: \(actionLabels.joined(separator: ", "))"
}

func actionLabel(_ action: String, description: String?) -> String? {
    switch action {
    case "AXPress":
        return "Press"
    case "AXRaise":
        return "Raise"
    case "AXZoomWindow":
        return description ?? "zoom the window"
    case "AXConfirm":
        return "Confirm"
    case "AXCancel":
        return "Cancel"
    case "AXPick":
        return "Pick"
    case "AXIncrement":
        return "Increment"
    case "AXDecrement":
        return "Decrement"
    case "AXShowDefaultUI":
        return "Show Default UI"
    case "AXShowMenu":
        return "Show Menu"
    case "AXShowAlternateUI":
        return "Show Alternate UI"
    case "AXScrollToVisible":
        return "Scroll to Visible"
    case "AXScrollLeftByPage":
        return "Scroll Left"
    case "AXScrollRightByPage":
        return "Scroll Right"
    case "AXScrollUpByPage":
        return "Scroll Up"
    case "AXScrollDownByPage":
        return "Scroll Down"
    case "SAIExpand":
        return "Expand"
    case "SAICollapse":
        return "Collapse"
    default:
        guard let description, !isIgnoredActionDescription(description) else { return nil }
        return description
    }
}

func shouldExposeAction(_ action: String, label: String, displayNode: AXDisplayNode) -> Bool {
    if isIgnoredActionDescription(label) { return false }

    switch action {
    case "AXPress", "AXShowMenu", "AXScrollToVisible", "AXShowDefaultUI", "AXShowAlternateUI":
        return false
    case "AXRaise":
        return displayNode.node.role == "AXWindow"
    case "AXCancel", "AXPick":
        return !isMenuRole(displayNode.node.role)
    case "AXScrollLeftByPage", "AXScrollRightByPage", "AXScrollUpByPage", "AXScrollDownByPage":
        return displayNode.node.role == "AXScrollBar"
    default:
        return true
    }
}

func isIgnoredActionDescription(_ description: String) -> Bool {
    let value = normalized(description)
    return value == "press" || value == "show menu" || value == "scroll to visible"
}

func hasRenderContent(_ node: AXDisplayNode) -> Bool {
    let role = displayRole(node)
    return displayPrimary(node, role: role) != nil ||
        !renderDetails(node, primary: nil).isEmpty ||
        !(node.actionLabels ?? []).isEmpty ||
        node.node.selected == true ||
        !(node.node.selectedItems ?? []).isEmpty
}

