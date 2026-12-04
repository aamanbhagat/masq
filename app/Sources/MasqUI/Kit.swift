import AppKit
import MasqKit
import SwiftUI

// The building blocks the screens are made of: cards of rows, menus, tabs, pills.

/// A titled card of rows, with hairlines between them.
struct Panel<Content: View>: View {
    var title: String?
    var note: String?
    var footer: String?
    @ViewBuilder var content: Content

    init(_ title: String? = nil, note: String? = nil, footer: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.note = note
        self.footer = footer
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if title != nil || note != nil {
                VStack(alignment: .leading, spacing: 2) {
                    if let title { Text(title).font(.system(size: 13, weight: .semibold)) }
                    if let note { Text(note).font(.callout).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true) }
                }
                .padding(.horizontal, 2)
            }
            SwiftUI.Group(subviews: content) { rows in
                if !rows.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(rows) { row in
                            if row.id != rows.first?.id { Paint.line.frame(height: 1).padding(.leading, 14) }
                            row.padding(.horizontal, 14).padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        }
                    }
                    .background(Paint.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Paint.line) }
                }
            }
            if let footer, !footer.isEmpty { Text(footer).font(.callout).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 2) }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A scrolling column of panels.
struct FormPage<Content: View>: View {
    var width: CGFloat = 760
    @ViewBuilder var content: Content
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) { content }
                .frame(maxWidth: width, alignment: .leading)
                .padding(24)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// A menu to choose one value from. `current` is the chosen value's name; the options are tagged the way a Picker's are.
struct Dropdown<Value: Hashable, Options: View>: View {
    var title: String
    @Binding var selection: Value
    var current: String
    var width: CGFloat?
    @ViewBuilder var options: Options
    @Environment(\.isEnabled) private var enabled
    @Environment(\.controlSize) private var size

    init(_ title: String, selection: Binding<Value>, current: String, width: CGFloat? = nil, @ViewBuilder options: () -> Options) {
        self.title = title
        _selection = selection
        self.current = current
        self.width = width
        self.options = options()
    }

    var body: some View {
        let small = size == .small || size == .mini
        Menu {
            // A menu draws each option as a toggle. With the app's own toggle style (`masqChrome`) still in force here,
            // an option is a switch the menu can't show, and it comes out as greyed text that can't be chosen.
            Picker(title, selection: $selection) { options }.pickerStyle(.inline).labelsHidden().toggleStyle(.automatic)
        } label: {
            HStack(spacing: 6) {
                Text(current).lineLimit(1).truncationMode(.tail)
                if width != nil { Spacer(minLength: 0) }
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(Paint.text3)
            }
            .font(.system(size: small ? 12 : 13)).foregroundStyle(Paint.text)
            .padding(.horizontal, 9).frame(width: width, height: small ? 24 : 30)
            .background(Paint.raised, in: RoundedRectangle(cornerRadius: corner, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(Paint.lineStrong) }
            .contentShape(Rectangle())
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        .opacity(enabled ? 1 : 0.5)
        .accessibilityLabel(title)
        .accessibilityValue(current)      // VoiceOver reads what is chosen, not only what the dropdown is for
    }
}

/// A dropdown whose choices are plain text values.
struct ChoiceDropdown: View {
    var title: String
    @Binding var selection: String
    var choices: [Choice]
    var width: CGFloat?
    init(_ title: String, selection: Binding<String>, choices: [Choice], width: CGFloat? = nil) {
        self.title = title
        _selection = selection
        self.choices = choices
        self.width = width
    }
    var body: some View {
        Dropdown(title, selection: $selection, current: choices.first { $0.value == selection }?.label ?? selection, width: width) {
            ForEach(choices, id: \.value) { Text($0.label).tag($0.value) }
        }
    }
}

/// Tabs along the top of a page, with a line under the chosen one. A dot marks a tab with unsaved changes.
struct TabStrip<Value: Hashable>: View {
    struct Item { var value: Value; var label: String; var changed = false }
    @Binding var selection: Value
    var items: [Item]

    var body: some View {
        HStack(spacing: 2) {
            ForEach(items, id: \.value) { item in
                let on = item.value == selection
                Button { selection = item.value } label: {
                    HStack(spacing: 5) {
                        Text(item.label).font(.system(size: 13, weight: on ? .semibold : .regular)).foregroundStyle(on ? Paint.text : Paint.text2)
                        if item.changed { Circle().fill(Paint.accent).frame(width: 5, height: 5).accessibilityLabel("has unsaved changes") }
                    }
                    .padding(.horizontal, 10).frame(height: 38)
                    .overlay(alignment: .bottom) { Paint.accent.frame(height: 2).opacity(on ? 1 : 0) }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }
}

/// A row of choices in one box, one of them chosen.
struct Segmented<Value: Hashable>: View {
    @Binding var selection: Value
    var options: [(value: Value, label: String)]

    var body: some View {
        HStack(spacing: 2) {
            ForEach(options, id: \.value) { o in
                let on = o.value == selection
                Button { selection = o.value } label: {
                    Text(o.label).font(.system(size: 12, weight: .medium)).foregroundStyle(on ? Paint.text : Paint.text2)
                        .padding(.horizontal, 12).frame(maxWidth: .infinity).frame(height: 24)
                        .background {
                            if on {
                                RoundedRectangle(cornerRadius: 5, style: .continuous).fill(Paint.raised).shadow(color: .black.opacity(0.14), radius: 1, y: 0.5)
                                RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(Paint.lineStrong.opacity(0.7))
                            }
                        }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(2)
        .background(Paint.sunken, in: RoundedRectangle(cornerRadius: corner, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(Paint.line) }
    }
}

/// A short coloured label: a state, a kind, a count.
struct Pill: View {
    var text: String
    var color: Color = Paint.text2
    var fill: Color = Paint.hover
    var dot = false
    var symbol: String?
    var body: some View {
        HStack(spacing: 5) {
            if dot { Circle().fill(color).frame(width: 6, height: 6) }
            if let symbol { Image(systemName: symbol).font(.system(size: 9.5, weight: .semibold)) }
            Text(text).lineLimit(1)
        }
        .font(.system(size: 11.5, weight: .medium)).foregroundStyle(color)
        .padding(.horizontal, 8).frame(height: 22)
        .background(fill, in: Capsule())
    }
}

/// A profile's badge: its initials on its own colour.
struct Avatar: View {
    var name: String
    var seed: Int
    var size: CGFloat = 30

    private var initials: String {
        let words = name.split(whereSeparator: { !$0.isLetter && !$0.isNumber })
        let letters = words.count > 1 ? [words[0].first, words[1].first] : [words.first?.first, words.first?.dropFirst().first]
        return String(letters.compactMap { $0 }).uppercased()
    }

    var body: some View {
        let color = Paint.badges[abs(seed) % Paint.badges.count]
        RoundedRectangle(cornerRadius: size * 0.27, style: .continuous).fill(color.opacity(0.2)).frame(width: size, height: size)
            .overlay { Text(initials.isEmpty ? "?" : initials).font(.system(size: size * 0.38, weight: .semibold)).foregroundStyle(color).brightness(0.08) }
            .accessibilityHidden(true)
    }
}

/// What a page shows when it has nothing to list.
struct EmptyState<Actions: View>: View {
    var symbol: String
    var title: String
    var text: String?
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: symbol).font(.system(size: 20, weight: .medium)).foregroundStyle(Paint.text2)
                .frame(width: 48, height: 48).background(Paint.hover, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            VStack(spacing: 4) {
                Text(title).font(.system(size: 15, weight: .semibold))
                if let text { Text(text).foregroundStyle(Paint.text2).multilineTextAlignment(.center).frame(maxWidth: 420) }
            }
            HStack(spacing: 8) { actions }.padding(.top, 2)
        }
        .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

extension EmptyState where Actions == EmptyView {
    init(_ symbol: String, _ title: String, _ text: String? = nil) { self.init(symbol: symbol, title: title, text: text) { EmptyView() } }
}

/// Lets the window be moved by dragging this part of it, and zoomed by a double click, as a title bar would.
struct WindowDrag: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView { Handle() }
    func updateNSView(_ view: NSView, context: Context) {}

    final class Handle: NSView {
        override func mouseDown(with event: NSEvent) {
            if event.clickCount == 2 { window?.performZoom(nil) } else { window?.performDrag(with: event) }
        }
    }
}
