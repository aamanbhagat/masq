import AppKit
import SwiftUI

// Masq's own look: its colours and the way its buttons, switches and fields are drawn.

/// The colours. Each has a light and a dark value and follows the window's appearance.
enum Paint {
    private static func pair(_ light: UInt32, _ dark: UInt32, _ lightAlpha: CGFloat = 1, _ darkAlpha: CGFloat = 1) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let v = isDark ? dark : light
            return NSColor(srgbRed: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: isDark ? darkAlpha : lightAlpha)
        })
    }

    /// Behind everything.
    static let canvas = pair(0xF4F5F7, 0x121317)
    /// Cards, tables, sheets.
    static let surface = pair(0xFFFFFF, 0x191B20)
    /// Fields and quiet buttons, a step above the surface.
    static let raised = pair(0xFFFFFF, 0x21242A)
    /// Table headings and blocks of code, a step below it.
    static let sunken = pair(0xF1F2F5, 0x15171B)
    static let hover = pair(0x101828, 0xFFFFFF, 0.05, 0.055)
    static let line = pair(0xE4E6EB, 0x272A31)
    static let lineStrong = pair(0xCDD1D9, 0x393D47)

    static let text = pair(0x15171C, 0xEFF0F3)
    static let text2 = pair(0x5B6271, 0xA1A7B3)
    static let text3 = pair(0x8C93A1, 0x6D7381)

    static let accent = pair(0x4F5BEA, 0x5B67F1)
    static let accentText = pair(0x3F4BD6, 0x9BA4FF)
    static let accentSoft = pair(0x4F5BEA, 0x7480FF, 0.10, 0.17)
    static let good = pair(0x12875A, 0x40CB8E)
    static let goodSoft = pair(0x16A36B, 0x40CB8E, 0.13, 0.14)
    static let warn = pair(0xAD650A, 0xE8AE4C)
    static let warnSoft = pair(0xE08A0B, 0xE8AE4C, 0.15, 0.14)
    static let bad = pair(0xC9372F, 0xF27069)
    static let badSoft = pair(0xE0453C, 0xF27069, 0.11, 0.15)

    /// The sidebar is dark in both appearances.
    static let sidebar = pair(0x17181C, 0x0C0D10)
    static let sidebarText = Color(white: 1, opacity: 0.88)
    static let sidebarMuted = Color(white: 1, opacity: 0.48)
    static let sidebarHover = Color(white: 1, opacity: 0.06)
    static let sidebarActive = Color(white: 1, opacity: 0.11)
    static let sidebarLine = Color(white: 1, opacity: 0.08)
    /// Things that float over the page: the bar for several selected profiles, short messages.
    static let float = pair(0x1D1F25, 0x2B2E36)

    /// Colours a profile's badge can have, picked by its seed.
    static let badges: [Color] = [0x5B67F1, 0x1FA97A, 0xD9822B, 0xD6557A, 0x2C9BD6, 0x8D5BE0, 0xC9A227, 0x3FA6A0].map { v in
        Color(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
}

let corner: CGFloat = 7

extension View {
    /// Everything inside is drawn Masq's way. Applied once at the top of each window and sheet.
    func masqChrome() -> some View {
        tint(Paint.accent).foregroundStyle(Paint.text)
            .buttonStyle(.secondary).toggleStyle(.switchRow).textFieldStyle(.input).labeledContentStyle(.row)
    }

    /// The box a multi-line text editor sits in.
    func editorBox() -> some View {
        scrollContentBackground(.hidden).padding(5)
            .background(Paint.raised, in: RoundedRectangle(cornerRadius: corner, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(Paint.lineStrong) }
    }
}

// MARK: Buttons

/// Masq's buttons. `primary` is the one thing to do next; `secondary` is everything else.
struct MasqButton: ButtonStyle {
    enum Kind { case primary, secondary, tinted, ghost }
    var kind: Kind

    func makeBody(configuration: Configuration) -> some View { Face(kind: kind, configuration: configuration) }

    private struct Face: View {
        var kind: Kind
        var configuration: Configuration
        @Environment(\.isEnabled) private var enabled
        @Environment(\.controlSize) private var size
        @State private var hover = false

        var body: some View {
            let small = size == .small || size == .mini
            let destructive = configuration.role == .destructive
            let shape = RoundedRectangle(cornerRadius: small ? 6 : corner, style: .continuous)
            configuration.label
                .font(.system(size: small ? 12 : 13, weight: .medium)).lineLimit(1)
                .foregroundStyle(foreground(destructive))
                .padding(.horizontal, small ? 9 : 12).frame(height: small ? 24 : 30)
                .background {
                    shape.fill(fill(destructive))
                    shape.fill(Paint.hover).opacity(hover && enabled && kind != .primary ? 1 : 0)
                    shape.fill(.white.opacity(kind == .primary && hover && enabled ? 0.1 : 0))
                }
                .overlay { if kind == .secondary { shape.strokeBorder(destructive ? Paint.bad.opacity(0.45) : Paint.lineStrong) } }
                .opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.45)
                .contentShape(Rectangle())
                .onHover { hover = $0 }
        }

        private func foreground(_ destructive: Bool) -> Color {
            switch kind {
            case .primary: .white
            case .secondary: destructive ? Paint.bad : Paint.text
            case .tinted: destructive ? Paint.bad : Paint.accentText
            case .ghost: destructive ? Paint.bad : hover ? Paint.text : Paint.text2
            }
        }

        private func fill(_ destructive: Bool) -> Color {
            switch kind {
            case .primary: destructive ? Paint.bad : Paint.accent
            case .secondary: Paint.raised
            case .tinted: destructive ? Paint.badSoft : Paint.accentSoft
            case .ghost: .clear
            }
        }
    }
}

extension ButtonStyle where Self == MasqButton {
    static var primary: MasqButton { MasqButton(kind: .primary) }
    static var secondary: MasqButton { MasqButton(kind: .secondary) }
    static var tinted: MasqButton { MasqButton(kind: .tinted) }
    static var ghost: MasqButton { MasqButton(kind: .ghost) }
}

/// A small quiet button: a picture, or a few words, that lights up under the pointer.
struct IconButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration) }

    private struct Face: View {
        var configuration: Configuration
        @Environment(\.isEnabled) private var enabled
        @State private var hover = false
        var body: some View {
            configuration.label
                .font(.system(size: 12, weight: .medium)).lineLimit(1)
                .foregroundStyle(configuration.role == .destructive ? Paint.bad : hover ? Paint.text : Paint.text2)
                .padding(.horizontal, 5).frame(minWidth: 24, minHeight: 24)
                .background(Paint.hover.opacity(hover && enabled ? 1 : 0), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
                .contentShape(Rectangle())
                .onHover { hover = $0 }
        }
    }
}

/// Words that act like a link.
struct LinkButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration) }

    private struct Face: View {
        var configuration: Configuration
        @Environment(\.isEnabled) private var enabled
        @State private var hover = false
        var body: some View {
            configuration.label.foregroundStyle(Paint.accentText).underline(hover && enabled)
                .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.45)
                .contentShape(Rectangle())
                .onHover { hover = $0 }
        }
    }
}

extension ButtonStyle where Self == IconButton { static var icon: IconButton { IconButton() } }
extension ButtonStyle where Self == LinkButton { static var textLink: LinkButton { LinkButton() } }

// MARK: Switches, checkboxes, chips

/// A row's label: its first line is the title, the lines after it explain it.
/// The lines keep their full height (a sheet would otherwise cut them short), so use this only where the width is
/// settled: in a sheet or inside something that scrolls.
struct RowLabel<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            SwiftUI.Group(subviews: content) { lines in
                ForEach(lines) { line in
                    if line.id == lines.first?.id { line } else { line.font(.callout).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true) }
                }
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The on/off knob.
private struct Knob: View {
    @Binding var isOn: Bool
    @Environment(\.isEnabled) private var enabled
    var body: some View {
        Capsule().fill(isOn ? Paint.accent : Paint.lineStrong).frame(width: 34, height: 20)
            .overlay(alignment: isOn ? .trailing : .leading) {
                Circle().fill(.white).shadow(color: .black.opacity(0.25), radius: 1, y: 0.5).padding(2)
            }
            .animation(.snappy(duration: 0.16), value: isOn)
            .opacity(enabled ? 1 : 0.45)
            .contentShape(Capsule())
            .onTapGesture { isOn.toggle() }
    }
}

/// A switch. As a row, its label is on the left and the knob at the right edge; `bare` is the knob alone.
struct SwitchStyle: ToggleStyle {
    var bare = false
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 16) {
            if !bare { RowLabel { configuration.label } }
            Knob(isOn: configuration.$isOn)
        }
        .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch) }
    }
}

/// A tick box with its label beside it.
struct CheckStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration) }

    private struct Face: View {
        var configuration: Configuration
        @Environment(\.isEnabled) private var enabled
        var body: some View {
            let on = configuration.isOn
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Tick(on: on).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
                RowLabel { configuration.label }.fixedSize(horizontal: true, vertical: false)
            }
            .opacity(enabled ? 1 : 0.45)
            .contentShape(Rectangle())
            .onTapGesture { configuration.isOn.toggle() }
            .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.checkbox) }
        }
    }
}

/// A pill that is either chosen or not: a profile in a run, a day of the week.
struct ChipStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration) }

    private struct Face: View {
        var configuration: Configuration
        @Environment(\.isEnabled) private var enabled
        @State private var hover = false
        var body: some View {
            let on = configuration.isOn
            configuration.label
                .font(.system(size: 12, weight: .medium)).lineLimit(1)
                .foregroundStyle(on ? Paint.accentText : Paint.text2)
                .padding(.horizontal, 9).frame(height: 24)
                .background {
                    Capsule().fill(on ? Paint.accentSoft : Paint.raised)
                    Capsule().fill(Paint.hover).opacity(hover && !on ? 1 : 0)
                }
                .overlay { Capsule().strokeBorder(on ? Paint.accent.opacity(0.55) : Paint.lineStrong) }
                .opacity(enabled ? 1 : 0.45)
                .contentShape(Capsule())
                .onHover { hover = $0 }
                .onTapGesture { configuration.isOn.toggle() }
                .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.button) }
        }
    }
}

extension ToggleStyle where Self == SwitchStyle {
    static var switchRow: SwitchStyle { SwitchStyle() }
    static var knob: SwitchStyle { SwitchStyle(bare: true) }
}
extension ToggleStyle where Self == CheckStyle { static var check: CheckStyle { CheckStyle() } }
extension ToggleStyle where Self == ChipStyle { static var chip: ChipStyle { ChipStyle() } }

// MARK: Fields

/// The box a field's text sits in. The border turns to the accent colour while it is being typed in.
/// A field that sets its own focus passes that in as `focus`; otherwise the box watches the field itself.
struct InputBox<Content: View>: View {
    var focus: FocusState<Bool>.Binding?
    @ViewBuilder var content: Content
    @FocusState private var own: Bool
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        let focused = focus?.wrappedValue ?? own
        SwiftUI.Group {
            if focus != nil { content } else { content.focused($own) }
        }
        .padding(.horizontal, 9).padding(.vertical, 6).frame(minHeight: 30)
        .background(Paint.raised, in: RoundedRectangle(cornerRadius: corner, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(focused ? Paint.accent : Paint.lineStrong, lineWidth: focused ? 1.5 : 1) }
        .opacity(enabled ? 1 : 0.5)
    }
}

struct InputStyle: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        InputBox { configuration.textFieldStyle(.plain) }
    }
}

extension TextFieldStyle where Self == InputStyle { static var input: InputStyle { InputStyle() } }

/// A label on the left, what it's about at the right edge.
struct RowContentStyle: LabeledContentStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 16) {
            RowLabel { configuration.label }
            HStack(spacing: 8) { configuration.content }
        }
    }
}

extension LabeledContentStyle where Self == RowContentStyle { static var row: RowContentStyle { RowContentStyle() } }
