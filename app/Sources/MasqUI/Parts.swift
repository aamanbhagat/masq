import AppKit
import MasqKit
import SwiftUI
import UniformTypeIdentifiers

// Small pieces the screens share.

extension Color {
    /// `#7c6cf6`.
    init(hex: String) {
        let v = UInt32(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0x888888
        self.init(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
}

extension BrowserState {
    var color: Color {
        switch self {
        case .running: Paint.good
        case .starting, .stopping: Paint.warn
        case .error: Paint.bad
        case .stopped: Paint.text2
        }
    }
    var soft: Color {
        switch self {
        case .running: Paint.goodSoft
        case .starting, .stopping: Paint.warnSoft
        case .error: Paint.badSoft
        case .stopped: Paint.hover
        }
    }
    /// What the profile list calls it. A closed browser is ready to launch.
    var title: String { self == .stopped ? "Ready" : self == .error ? "Failed" : label }
}

/// A browser's state as a pill.
struct StatePill: View {
    var state: BrowserState?
    var body: some View {
        let s = state ?? .stopped
        Pill(text: s.title, color: s.color, fill: s.soft, dot: s != .stopped)
    }
}

struct TagChip: View {
    var tag: MasqKit.Tag
    var onRemove: (() -> Void)?
    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(Color(hex: tag.color)).frame(width: 6, height: 6)
            Text(tag.tag).lineLimit(1)
            if let onRemove {
                Button(action: onRemove) { Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).foregroundStyle(Paint.text3) }
                    .buttonStyle(.plain).accessibilityLabel("Remove tag \(tag.tag)")
            }
        }
        .font(.system(size: 11.5, weight: .medium)).foregroundStyle(Paint.text)
        .padding(.horizontal, 8).frame(height: 22)
        .background(Paint.raised, in: Capsule())
        .overlay { Capsule().strokeBorder(Paint.lineStrong) }
    }
}

/// The eight colours a tag or group can have.
/// What the tag colours are called, for VoiceOver and the pointer's tip.
private let colorNames = ["#7c6cf6": "Indigo", "#5fb85f": "Green", "#d9a63a": "Amber", "#d0624f": "Red", "#6aaed6": "Blue",
                          "#9b5de5": "Purple", "#e08a3c": "Orange", "#d3649b": "Pink"]

struct Swatches: View {
    @Binding var color: String
    var size: CGFloat = 18
    var body: some View {
        HStack(spacing: 6) {
            ForEach(tagColors, id: \.self) { c in
                Button { color = c } label: {
                    Circle().fill(Color(hex: c)).frame(width: size, height: size)
                        .overlay { if color == c { Image(systemName: "checkmark").font(.system(size: size * 0.5, weight: .bold)).foregroundStyle(.white) } }
                }
                .buttonStyle(.plain).accessibilityLabel(colorNames[c] ?? "Colour").accessibilityAddTraits(color == c ? .isSelected : [])
                .help(colorNames[c] ?? "Colour")
            }
        }
    }
}

/// A coloured strip with a message: a caution, a failure, a success.
struct InlineNotice<Actions: View>: View {
    enum Tone { case caution, error, success, info }
    var tone: Tone
    var text: String
    var title: String?
    @ViewBuilder var actions: Actions

    private var tint: Color {
        switch tone {
        case .caution: Paint.warn
        case .error: Paint.bad
        case .success: Paint.good
        case .info: Paint.accentText
        }
    }
    private var fill: Color {
        switch tone {
        case .caution: Paint.warnSoft
        case .error: Paint.badSoft
        case .success: Paint.goodSoft
        case .info: Paint.accentSoft
        }
    }
    private var symbol: String {
        switch tone {
        case .caution: "exclamationmark.triangle.fill"
        case .error: "xmark.octagon.fill"
        case .success: "checkmark.circle.fill"
        case .info: "info.circle.fill"
        }
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).foregroundStyle(tint)
            // No fixed height here: a notice in the window's header would then set how short the window may be.
            (Text(title.map { $0 + " " } ?? "").fontWeight(.semibold) + Text(text)).textSelection(.enabled)
            Spacer(minLength: 8)
            HStack(spacing: 6) { actions }.controlSize(.small)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(fill, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
    }
}

extension InlineNotice where Actions == EmptyView {
    init(_ tone: Tone, _ text: String, title: String? = nil) { self.init(tone: tone, text: text, title: title) { EmptyView() } }
}

/// The bar that appears while an editor has unsaved changes. Saving is always the user's choice.
struct SaveBar: View {
    var text: String
    var error: String?
    var saving: Bool
    var canSave: Bool = true
    var onRevert: () -> Void
    var onSave: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            if let error {
                Label("Couldn't save: \(error)", systemImage: "exclamationmark.triangle.fill").foregroundStyle(Paint.bad).lineLimit(2)
            } else {
                Circle().fill(canSave ? Paint.accent : Paint.text3).frame(width: 7, height: 7)
                Text(text).foregroundStyle(Paint.text2)
            }
            Spacer()
            Button("Revert", action: onRevert).disabled(saving || !canSave)
            Button(saving ? "Saving…" : "Save Changes", action: onSave).buttonStyle(.primary).disabled(saving || !canSave)
                .help("Save (⌘S)")
        }
        .padding(.horizontal, 24).frame(height: 54)
        .background(Paint.surface)
        .overlay(alignment: .top) { Paint.line.frame(height: 1) }
    }
}

/// A short message that shows for a few seconds at the bottom of the window.
struct NoticeView: View {
    var notice: Notice
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 9) {
            Image(systemName: notice.isError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(notice.isError ? Color(hex: "#FF8A84") : Color(hex: "#54D69C"))
            // As wide as its words, up to a limit; longer messages wrap.
            Text(notice.text).foregroundStyle(.white).textSelection(.enabled).frame(maxWidth: 480, alignment: .leading).fixedSize()
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(Paint.float, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.white.opacity(0.1)) }
        .shadow(color: .black.opacity(0.3), radius: 16, y: 6)
        .padding(.bottom, 70)   // clear of the Save bar
        .accessibilityAddTraits(.isStaticText)
    }
}

/// A list of short text values (start pages, launch arguments): edit, remove, add. Each is a row of the panel it is in.
struct StringListEditor: View {
    @Binding var values: [String]
    var placeholder: String
    var addLabel: String
    var mono = false
    @State private var adding = ""

    private func add() {
        let v = adding.trimmed
        if !v.isEmpty, !values.contains(v) { values.append(v) }
        adding = ""
    }

    var body: some View {
        ForEach(numbered(values), id: \.id) { row in
            let i = row.index
            HStack {
                TextField("\(placeholder) \(i + 1)", text: Binding(get: { i < values.count ? values[i] : "" }, set: { if i < values.count { values[i] = $0 } }))
                    .labelsHidden().textFieldStyle(.plain).font(mono ? .body.monospaced() : .body)
                Button { values.remove(at: i) } label: { Image(systemName: "minus.circle") }
                    .buttonStyle(.icon).accessibilityLabel("Remove \(values[i])").help("Remove \(values[i])")
            }
        }
        HStack {
            TextField("", text: $adding, prompt: Text(placeholder)).labelsHidden().textFieldStyle(.plain)
                .font(mono ? .body.monospaced() : .body).onSubmit(add)
            Button(addLabel, systemImage: "plus", action: add).controlSize(.small).disabled(adding.trimmed.isEmpty)
        }
    }
}

/// A sheet's layout: title, what it's about, the content, and the buttons along the bottom.
struct SheetLayout<Content: View, Actions: View>: View {
    var title: String
    var message: String?
    var width: CGFloat = 480
    @ViewBuilder var content: Content
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.system(size: 15, weight: .semibold))
                if let message { Text(message).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding([.horizontal, .top], 22).padding(.bottom, 16)
            VStack(alignment: .leading, spacing: 14) { content }.padding(.horizontal, 22)
            HStack(spacing: 8) { actions }.padding(.horizontal, 22).padding(.vertical, 18)
        }
        .frame(width: width)
        .background(Paint.surface)
        .masqChrome()
    }
}

/// A list's items with text ids, for rows that have no id of their own.
func numbered<C: Collection>(_ items: C) -> [(id: String, index: Int, value: C.Element)] {
    items.enumerated().map { ("row\($0.offset)", $0.offset, $0.element) }
}

/// A row's label with a line of explanation under it.
struct Explained: View {
    var title: String
    var hint: String?
    init(_ title: String, _ hint: String? = nil) { self.title = title; self.hint = hint }
    var body: some View {
        Text(title)
        if let hint { Text(hint) }
    }
}

/// A field that needs the row's full width, with its label above it and an explanation under it.
struct StackedField<Content: View>: View {
    var title: String
    var hint: String?
    var error: String?
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
            content
            if let error { Text(error).font(.callout).foregroundStyle(Paint.bad) }
            else if let hint { Text(hint).font(.callout).foregroundStyle(Paint.text2) }
        }
    }
}

/// The box of a tick box, or the dot of a one-of-several choice.
struct Tick: View {
    var on: Bool
    var mixed = false
    var round = false
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: round ? 8 : 4.5, style: .continuous)
        shape.fill(on || mixed ? Paint.accent : Paint.raised).frame(width: 16, height: 16)
            .overlay { shape.strokeBorder(on || mixed ? Paint.accent : Paint.lineStrong) }
            .overlay {
                if round { if on { Circle().fill(.white).frame(width: 6, height: 6) } }
                else if mixed { Capsule().fill(.white).frame(width: 8, height: 2) }
                else if on { Image(systemName: "checkmark").font(.system(size: 9.5, weight: .bold)).foregroundStyle(.white) }
            }
    }
}

/// One of several choices, each on its own line.
struct RadioRow: View {
    var on: Bool
    var title: String
    var detail: String?
    var action: () -> Void
    @Environment(\.isEnabled) private var enabled
    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Tick(on: on, round: true)
                Text(title)
                if let detail { Text(detail).foregroundStyle(Paint.text2) }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 3).opacity(enabled ? 1 : 0.45).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// A field to search with.
struct SearchField: View {
    @Binding var text: String
    var prompt: String
    /// Set to true to put the cursor here; the field sets it back.
    var focusNow: Binding<Bool>?
    @FocusState private var focused: Bool

    private func takeFocus() {
        guard focusNow?.wrappedValue == true else { return }
        focusNow?.wrappedValue = false
        DispatchQueue.main.async { focused = true }
    }

    var body: some View {
        InputBox(focus: $focused) {
            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass").font(.system(size: 12, weight: .medium)).foregroundStyle(Paint.text3)
                TextField("Search", text: $text, prompt: Text(prompt)).labelsHidden().textFieldStyle(.plain).focused($focused).autocorrectionDisabled()
                if !text.isEmpty {
                    Button { text = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Paint.text3) }.buttonStyle(.plain).accessibilityLabel("Clear the search").help("Clear the search")
                }
            }
        }
        .onAppear(perform: takeFocus)
        .onChange(of: focusNow?.wrappedValue) { takeFocus() }
    }
}

/// A checklist of profiles. `unavailable` says why a profile can't be chosen, when it can't.
struct ProfilePicker: View {
    @Environment(AppModel.self) private var model
    @Binding var chosen: [String]
    var single = false
    var unavailable: (Profile) -> String? = { _ in nil }
    @State private var query = ""

    private var shown: [Profile] {
        let q = query.trimmed.lowercased()
        return model.profiles.filter { p in q.isEmpty || p.name.lowercased().contains(q) || p.tags.contains { $0.tag.lowercased().contains(q) } }
    }

    private func toggle(_ id: String) {
        if single { chosen = [id] } else if chosen.contains(id) { chosen.removeAll { $0 == id } } else { chosen.append(id) }
    }

    var body: some View {
        let usable = shown.filter { unavailable($0) == nil }
        let all = !usable.isEmpty && usable.allSatisfy { chosen.contains($0.id) }
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                if model.profiles.count > 6 { SearchField(text: $query, prompt: "Name or tag").frame(width: 220) }
                else { Text(single ? "Profile" : "Profiles").foregroundStyle(Paint.text2) }
                Spacer()
                if !single, usable.count > 1 {
                    Button(all ? "Deselect All" : "Select All") {
                        // Only the profiles shown (a search may hide some): the ones chosen out of sight stay as they are.
                        let ids = usable.map(\.id)
                        if all { chosen.removeAll { ids.contains($0) } } else { chosen += ids.filter { !chosen.contains($0) } }
                    }.buttonStyle(.textLink)
                }
            }
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(shown) { p in
                        let why = unavailable(p), on = chosen.contains(p.id)
                        HStack(spacing: 9) {
                            Tick(on: on, round: single)
                            Text(p.name).lineLimit(1)
                            Spacer()
                            Text(why ?? (model.statuses[p.id]?.status == .running ? "Open: runs in a new tab" : p.engine.short)).foregroundStyle(Paint.text2).font(.callout)
                        }
                        .padding(.horizontal, 11).frame(height: 32)
                        .background(on ? Paint.accentSoft : .clear)
                        .contentShape(Rectangle())
                        .opacity(why == nil ? 1 : 0.5)
                        .onTapGesture { if why == nil { toggle(p.id) } }
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(on ? .isSelected : [])
                    }
                }
            }
            .frame(height: 200)
            .background(Paint.sunken, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Paint.line) }
            .overlay { if shown.isEmpty { Text("No profiles match.").foregroundStyle(Paint.text2) } }
        }
    }
}

/// Asks where to save a file. Nil when the user cancels.
@MainActor func askSavePath(name: String, types: [String] = []) -> String? {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = name
    panel.allowedContentTypes = types.compactMap { UTType(filenameExtension: $0) }
    return panel.runModal() == .OK ? panel.url?.path : nil
}

/// Asks for files or a folder. Empty when the user cancels.
@MainActor func askOpenPaths(folders: Bool = false, many: Bool = false, types: [String] = []) -> [String] {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = folders
    panel.canChooseFiles = !folders
    panel.allowsMultipleSelection = many
    panel.allowedContentTypes = types.compactMap { UTType(filenameExtension: $0) }
    return panel.runModal() == .OK ? panel.urls.map(\.path) : []
}

@MainActor func copyToClipboard(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
}

/// A text field is being typed in, so Copy, Paste, Undo and Delete belong to it.
@MainActor var textIsFocused: Bool { NSApp.keyWindow?.firstResponder is NSText }

/// A button that copies some text and shows for a moment that it did.
struct CopyButton: View {
    var text: String
    var what: String
    @State private var copied = false
    var body: some View {
        Button {
            copyToClipboard(text)
            copied = true
            Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
        } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc") }
            .buttonStyle(.icon).help(copied ? "Copied" : "Copy \(what)").accessibilityLabel("Copy \(what)")
    }
}
