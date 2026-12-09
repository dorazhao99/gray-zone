import Foundation

struct UIElementRenderTree {
    var roots: [AXDisplayNode]
}

struct AXRenderContext {
    var elementTable: [String: AXNode] = [:]
    var roleFrequencyTable: [String: Int] = [:]
    var identifierFrequencyTable: [String: Int] = [:]
    var attributeTable: [String: AXAttributeTableEntry] = [:]
    var requestedAttributes: Set<String> = []
    var descendantProperties: [String: AXSubtreeProperties] = [:]
    var leafProperties: [String: AXLeafProperties] = [:]
}

struct AXAttributeTableEntry {
    let roleKey: String
    let requestedAttributes: Set<String>
    let presentAttributes: Set<String>
    let parameterizedAttributes: Set<String>
    let textContentLength: Int
    let hasSemanticAttributes: Bool
}

struct AXSubtreeProperties {
    let descendantCount: Int
    let leafCount: Int
    let contentfulCount: Int
    let interactiveCount: Int
    let textLength: Int
    let hasFocus: Bool
    let hasInaccessiblePlaceholder: Bool
    let hasOnlyTextLeaves: Bool
}

struct AXLeafProperties {
    let hasContent: Bool
    let isInteractive: Bool
    let textLength: Int
}

struct AXDisplayNode {
    var node: AXNode
    var children: [AXDisplayNode]
    var sourcePaths: [String]
    var actionLabels: [String]?
    var primaryOverride: String?
    var roleOverride: String?
    var descriptionOverride: String?
    var inlineTextOverride: String?
    var valueOverride: String?
    var identifierOverride: String?
    var suppressIdentifier: Bool
    var suppressSettableFlags: Bool
    var attributedTextUsed: Bool
    var containsFocus: Bool
}

struct AXDisplayEntry {
    let node: AXDisplayNode
    let depth: Int
}

struct AXFocusCandidate {
    let entry: AXDisplayEntry
    let order: Int
    let score: Int
}

let genericRoleDescriptions: Set<String> = [
    "application",
    "browser",
    "button",
    "cell",
    "checkbox",
    "column",
    "combo box",
    "complementary",
    "container",
    "disclosure triangle",
    "group",
    "heading",
    "html content",
    "image",
    "link",
    "list",
    "menu",
    "menu bar",
    "menu bar item",
    "menu item",
    "outline",
    "pop up button",
    "radio button",
    "region",
    "row",
    "scroll area",
    "scroll bar",
    "search field",
    "sheet",
    "slider",
    "split group",
    "static text",
    "tab group",
    "table",
    "text",
    "text area",
    "text entry area",
    "text field",
    "toolbar",
    "value indicator",
    "window"
]

let renderRelevantAttributeNames: Set<String> = [
    "AXRole",
    "AXSubrole",
    "AXRoleDescription",
    "AXTitle",
    "AXDescription",
    "AXValue",
    "AXValueDescription",
    "AXPlaceholderValue",
    "AXNumberOfCharacters",
    "AXHelp",
    "AXIdentifier",
    "AXSelected",
    "AXFocused",
    "AXEnabled",
    "AXDisclosing",
    "AXURL",
    "AXTraits",
    "AXTitleUIElement",
    "AXLabelUIElements",
    "AXServesAsTitleForUIElements",
    "AXMenuItemPrimaryUIElement",
    "AXSharedTextUIElements",
    "AXChildren",
    "AXVisibleChildren",
    "AXSelectedRows",
    "AXSelectedCells",
    "AXSelectedChildren",
    "AXSelectedText",
    "AXSelectedTextRange",
    "AXSelectedTextMarkerRange",
    "AXAttributedString",
    "AXAttributedStringForRange",
    "AXStringForRange",
    "AXAttributedStringForTextMarkerRange",
    "AXStringForTextMarkerRange",
    "AXStartTextMarker",
    "AXEndTextMarker",
    "ChromeAXNodeId"
]

let selectedDescendantRelationAttributeNames = [
    "AXSelectedRows",
    "AXSelectedCells",
    "AXSelectedChildren"
]

let valuedSemanticAttributeNames: Set<String> = [
    "AXValue",
    "AXValueDescription",
    "AXPlaceholderValue",
    "AXHelp",
    "AXSelected",
    "AXFocused",
    "AXDisclosing",
    "AXURL",
    "AXTitleUIElement",
    "AXLabelUIElements",
    "AXServesAsTitleForUIElements",
    "AXMenuItemPrimaryUIElement",
    "AXSharedTextUIElements",
    "AXSelectedRows",
    "AXSelectedCells",
    "AXSelectedChildren",
    "AXSelectedText",
    "AXSelectedTextRange",
    "AXSelectedTextMarkerRange"
]

