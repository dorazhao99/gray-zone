import AppKit
import ApplicationServices
import Foundation

func classifyKeyEvent(_ event: CGEvent) -> String {
    let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
    if keyCode == 36 || keyCode == 76 {
        return "keyboard.submit"
    }

    let flags = event.flags
    if flags.contains(.maskCommand) || flags.contains(.maskControl) || flags.contains(.maskAlternate) {
        return "keyboard.shortcut"
    }

    return "keyboard.text_input"
}

func modifierNames(_ flags: CGEventFlags) -> [String]? {
    var names: [String] = []
    if flags.contains(.maskCommand) { names.append("cmd") }
    if flags.contains(.maskControl) { names.append("ctrl") }
    if flags.contains(.maskAlternate) { names.append("alt") }
    if flags.contains(.maskShift) { names.append("shift") }
    return names.isEmpty ? nil : names
}

func inputPayload(type: CGEventType, event: CGEvent) -> InputEventPayload? {
    switch type {
    case .keyDown, .keyUp:
        return keyboardInputPayload(type: type, event: event)
    case .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .leftMouseDragged, .scrollWheel:
        return mouseInputPayload(type: type, event: event)
    default:
        return nil
    }
}

func keyboardInputPayload(type: CGEventType, event: CGEvent) -> InputEventPayload {
    let nsEvent = NSEvent(cgEvent: event)
    return InputEventPayload(
        kind: "keyboard",
        keyCode: Int(event.getIntegerValueField(.keyboardEventKeycode)),
        characters: nonEmpty(nsEvent?.characters),
        charactersIgnoringModifiers: nonEmpty(nsEvent?.charactersIgnoringModifiers),
        modifierFlags: event.flags.rawValue,
        isRepeat: event.getIntegerValueField(.keyboardEventAutorepeat) != 0,
        buttonNumber: nil,
        clickCount: nil,
        eventNumber: nil,
        pressure: nil,
        deltaX: nil,
        deltaY: nil,
        eventType: String(type.rawValue)
    )
}

func mouseInputPayload(type: CGEventType, event: CGEvent) -> InputEventPayload {
    let nsEvent = NSEvent(cgEvent: event)
    let isScrollEvent = type == .scrollWheel
    let isButtonEvent: Bool
    switch type {
    case .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .leftMouseDragged:
        isButtonEvent = true
    default:
        isButtonEvent = false
    }

    return InputEventPayload(
        kind: "mouse",
        keyCode: nil,
        characters: nil,
        charactersIgnoringModifiers: nil,
        modifierFlags: event.flags.rawValue,
        isRepeat: nil,
        buttonNumber: isButtonEvent ? nsEvent?.buttonNumber : nil,
        clickCount: isButtonEvent ? nsEvent?.clickCount : nil,
        eventNumber: isButtonEvent ? nsEvent?.eventNumber : nil,
        pressure: isButtonEvent ? nsEvent.map { Double($0.pressure) } : nil,
        deltaX: isScrollEvent ? nsEvent.map { Double($0.scrollingDeltaX) } : nil,
        deltaY: isScrollEvent ? nsEvent.map { Double($0.scrollingDeltaY) } : nil,
        eventType: String(type.rawValue)
    )
}
