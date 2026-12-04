import MasqKit
import SwiftUI

private let clearChoices: [(key: ClearCategory, label: String, hint: String)] = [
    (.history, "Browsing history", "Visited pages, typed addresses, shortcuts and site icons."),
    (.cookies, "Cookies and site data", "Signs you out of sites. Includes local storage, IndexedDB and service workers."),
    (.cache, "Cached images and files", "Frees disk space. Sites load a little slower the first time."),
    (.passwords, "Passwords and autofill", "Passwords, addresses and form entries saved in the browser."),
    (.session, "Saved tabs and preview", "The tabs that would reopen and the last screenshot."),
]

/// Chooses what browsing data to remove from some profiles, then asks once more before removing it.
struct ClearDataSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var profiles: [Profile]
    @State private var chosen: Set<ClearCategory> = [.history, .cache]
    @State private var everything = false
    @State private var confirming = false
    @State private var busy = false

    private var who: String { profiles.count == 1 ? "“\(profiles[0].name)”" : "\(profiles.count) profiles" }
    private var anyRunning: Bool { profiles.contains { model.isActive($0.id) } }

    private func clear() {
        busy = true
        let categories: [ClearCategory] = everything ? [.everything] : clearChoices.map(\.key).filter(chosen.contains)
        Task {
            do {
                let n = try await model.api.clearData(profiles.map(\.id), categories)
                model.notify("Cleared \(who): \(plural(n, "item")) removed")
                dismiss()
            } catch {
                model.notify(error.localizedDescription, error: true)
                busy = false
            }
        }
    }

    private func removal(_ text: String) -> some View {
        HStack(spacing: 8) { Image(systemName: "minus.circle.fill").foregroundStyle(Paint.bad); Text(text) }
    }

    var body: some View {
        SheetLayout(title: "Clear history and data", message: "From \(who)", width: 480) {
            if confirming {
                Text("This permanently removes:")
                VStack(alignment: .leading, spacing: 6) {
                    if everything { removal("All browser data. The fingerprint seed, proxy and settings stay.") }
                    else { ForEach(clearChoices.filter { chosen.contains($0.key) }, id: \.key) { removal($0.label) } }
                }
                if anyRunning { InlineNotice(.caution, "Open profiles close first.") }
                if !everything, chosen.contains(.history), profiles.contains(where: { $0.engine == .aliasFirefox }) {
                    InlineNotice(.caution, "Firefox keeps bookmarks with its history, so Firefox profiles lose their bookmarks too.")
                }
                Text("This can't be undone. To keep your logins, export cookies from the Data tab first.").font(.callout).foregroundStyle(Paint.text2)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ForEach(clearChoices, id: \.key) { c in
                    Toggle(isOn: Binding(get: { everything || chosen.contains(c.key) }, set: { if $0 { chosen.insert(c.key) } else { chosen.remove(c.key) } })) {
                        Text(c.label)
                        Text(c.hint)
                    }
                    .disabled(everything)
                }
                Paint.line.frame(height: 1)
                Toggle(isOn: $everything) {
                    Text("Reset everything")
                    Text("Deletes all browser data, as if the profile were new. The seed, proxy and settings stay.")
                }
            }
        } actions: {
            Spacer()
            if confirming {
                Button("Back") { confirming = false }.disabled(busy)
                Button(busy ? "Clearing…" : anyRunning ? "Close and Clear" : "Clear Data", role: .destructive, action: clear).buttonStyle(.primary).disabled(busy)
            } else {
                Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Review…") { confirming = true }.buttonStyle(.primary).keyboardShortcut(.defaultAction).disabled(!everything && chosen.isEmpty)
            }
        }
    }
}

/// Makes many profiles in one go, optionally one per pasted proxy.
/// Changes the proxy of the ticked profiles without opening each one.
struct ProxySheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var profiles: [Profile]
    @State private var text = ""
    @State private var started = ""
    @State private var error: String?
    @State private var busy = false
    @FocusState private var focused: Bool

    private var list: [String] { text.split(whereSeparator: \.isNewline).map { String($0).trimmed }.filter { !$0.isEmpty } }
    private var one: Bool { profiles.count == 1 }

    private func save() {
        busy = true
        error = nil
        let list = list
        // One address each, in the order the profiles are listed, going round again when there are fewer addresses.
        let proxies = profiles.enumerated().map { (id: $1.id, proxy: list.isEmpty ? "" : list[$0 % list.count]) }
        let done = list.isEmpty ? "Proxy removed from “\(profiles[0].name)”" : one ? "Proxy changed for “\(profiles[0].name)”" : "Proxy changed for \(profiles.count) profiles"
        Task {
            do {
                try await model.setProxies(proxies, done: done)
                dismiss()
            } catch {
                self.error = error.localizedDescription
                busy = false
            }
        }
    }

    var body: some View {
        let list = list
        // Emptying the field is only a choice for one profile, whose address was there to delete. For several, an
        // empty field is where the sheet starts, and Return must not send them all out without a proxy.
        let changed = text.trimmed != started && (one || !list.isEmpty)
        SheetLayout(title: one ? "Proxy for “\(profiles[0].name)”" : "Proxy for \(profiles.count) profiles",
                    message: one ? "All of this profile's traffic goes through it. Leave empty to connect directly." : "All of each profile's traffic goes through its proxy.",
                    width: 540) {
            if one {
                // One line, so Return saves it.
                StackedField(title: "Proxy address", hint: "socks5://user:pass@host:port or http://user:pass@host:port") {
                    InputBox(focus: $focused) {
                        TextField("Proxy address", text: $text, prompt: Text(verbatim: "socks5://user:pass@host:port")).labelsHidden().textFieldStyle(.plain)
                            .font(.body.monospaced()).autocorrectionDisabled().focused($focused)
                    }
                }
            } else {
                Panel(footer: list.isEmpty ? "One address per line: the first goes to the first profile, and so on. With fewer addresses than profiles they are shared in turn."
                    : list.count >= profiles.count ? "Each profile gets its own address, in the order they are listed\(list.count > profiles.count ? "; the last \(list.count - profiles.count) aren't used" : "")."
                    : list.count == 1 ? "All \(profiles.count) profiles get this address." : "\(list.count) addresses shared in turn by \(profiles.count) profiles.") {
                    TextEditor(text: $text).font(.body.monospaced()).frame(height: 110).autocorrectionDisabled().scrollContentBackground(.hidden).focused($focused)
                        .overlay(alignment: .topLeading) {
                            if text.isEmpty {
                                Text(verbatim: "socks5://user:pass@host:1080\nhttp://user:pass@host:8080").font(.body.monospaced()).foregroundStyle(Paint.text3)
                                    .padding(.leading, 5).allowsHitTesting(false)
                            }
                        }
                        .accessibilityLabel("Proxy addresses")
                }
                Text(profiles.map(\.name).joined(separator: ", ")).font(.callout).foregroundStyle(Paint.text2).lineLimit(2).truncationMode(.tail)
                    .fixedSize(horizontal: false, vertical: true).accessibilityLabel("Profiles, in order: \(profiles.map(\.name).joined(separator: ", "))")
            }
            if let error { InlineNotice(.error, error) }
        } actions: {
            Spacer()
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).disabled(busy)
            Button(busy ? "Saving…" : list.isEmpty && one && !started.isEmpty ? "Remove Proxy" : one ? "Change Proxy" : "Change \(profiles.count) Proxies", action: save)
                .buttonStyle(.primary).keyboardShortcut(.defaultAction).disabled(busy || !changed)
        }
        .onAppear {
            if one {
                text = profiles[0].proxy
                started = text.trimmed
            }
            DispatchQueue.main.async { focused = true }
        }
    }
}

struct BulkCreateSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var prefix = "Profile"
    @State private var count = 5
    @State private var proxies = ""
    @State private var groupId: String?
    @State private var useTemplate = false
    @State private var error: String?
    @State private var busy = false

    private var proxyList: [String] { proxies.split(whereSeparator: \.isNewline).map { String($0).trimmed }.filter { !$0.isEmpty } }

    private func create() {
        commitEditing()          // "How many" takes what was typed only once it lets go of the keyboard
        busy = true
        let spec = BulkSpec(count: count, namePrefix: prefix, proxies: proxyList, groupId: groupId, templateId: useTemplate ? model.template?.id : nil)
        Task {
            do {
                let made = try await model.api.bulkCreate(spec)
                model.profiles += made
                model.notify("Created \(plural(made.count, "profile"))")
                dismiss()
            } catch {
                self.error = error.localizedDescription
                busy = false
            }
        }
    }

    var body: some View {
        let name = prefix.trimmed.isEmpty ? "Profile" : prefix.trimmed
        SheetLayout(title: "Create several profiles", message: "Each one gets its own fingerprint seed.", width: 540) {
            Panel {
                LabeledContent {
                    TextField("Name", text: $prefix).labelsHidden().frame(width: 220)
                } label: {
                    Explained("Name", "Named \(name) 1, \(name) 2 and so on.")
                }
                LabeledContent("How many") {
                    TextField("How many", value: $count, format: .number).labelsHidden().frame(width: 80).onChange(of: count) { count = min(500, max(0, count)) }
                }
                LabeledContent("Group") {
                    Dropdown("Group", selection: $groupId, current: model.group(groupId)?.name ?? "Ungrouped", width: 220) {
                        Text("Ungrouped").tag(String?.none)
                        ForEach(model.groups) { g in Text(g.name).tag(String?.some(g.id)) }
                    }
                }
                if let template = model.template {
                    Toggle(isOn: $useTemplate) {
                        Explained("Copy settings from “\(template.name)”", "Hardware, behavior, compatibility, extensions and start pages. Seeds are always new.")
                    }
                }
            }
            Panel("Proxies (optional)", footer: proxyList.isEmpty ? "One per line. Paste a list and the count follows it."
                : "\(proxyList.count) prox\(proxyList.count == 1 ? "y" : "ies"). One per profile, in order, repeating if there are more profiles than proxies.") {
                TextEditor(text: $proxies).font(.body.monospaced()).frame(height: 96).autocorrectionDisabled().scrollContentBackground(.hidden)
                    .overlay(alignment: .topLeading) {
                        if proxies.isEmpty {
                            Text(verbatim: "socks5://user:pass@host:1080\nhttp://user:pass@host:8080").font(.body.monospaced()).foregroundStyle(Paint.text3)
                                .padding(.leading, 5).allowsHitTesting(false)
                        }
                    }
                    .accessibilityLabel("Proxies")
                    .onChange(of: proxies) { if !proxyList.isEmpty { count = min(500, proxyList.count) } }
            }
            if let error { InlineNotice(.error, error) }
        } actions: {
            Spacer()
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
            Button(busy ? "Creating…" : "Create \(plural(count, "Profile"))", action: create).buttonStyle(.primary).keyboardShortcut(.defaultAction).disabled(busy || count < 1)
        }
    }
}

/// Makes a group, or renames, recolours or deletes one.
struct GroupSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var group: ProfileGroup?
    @State private var name = ""
    @State private var color = tagColors[0]
    @State private var error: String?
    @State private var confirmingDelete = false

    private func save() {
        if name.trimmed.isEmpty { error = "Give the group a name."; return }
        Task {
            do {
                _ = try await model.api.saveGroup(id: group?.id, name: name, color: color)
                try await model.reload()
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }

    private func remove() {
        guard let group else { return }
        Task {
            do {
                try await model.api.deleteGroup(group.id)
                if model.sidebar == .group(group.id) { model.sidebar = .all }
                try await model.reload()
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }

    var body: some View {
        SheetLayout(title: group == nil ? "New Group" : "Edit Group", width: 400) {
            TextField("Name", text: $name, prompt: Text("Client, project or platform")).labelsHidden().onSubmit(save)
                .onChange(of: name) { error = nil }
            LabeledContent("Color") { Swatches(color: $color, size: 20) }
            if let error { InlineNotice(.error, error) }
        } actions: {
            if group != nil { Button("Delete Group…", role: .destructive) { confirmingDelete = true } }
            Spacer()
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
            Button(group == nil ? "Create Group" : "Save Group", action: save).buttonStyle(.primary).keyboardShortcut(.defaultAction)
        }
        .onAppear {
            name = group?.name ?? ""
            color = group?.color ?? tagColors[0]
        }
        .confirmationDialog("Delete “\(group?.name ?? "")”?", isPresented: $confirmingDelete) {
            Button("Delete Group", role: .destructive, action: remove)
            Button("Keep Group", role: .cancel) {}
        } message: {
            Text("Its profiles become ungrouped.")
        }
    }
}

// MARK: Sync

/// Chooses the main window for a new sync.
struct SyncSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var selected: [Profile]
    @State private var leader = ""
    @State private var busy = false

    /// Mirroring drives input over CDP, which Firefox doesn't have.
    private var profiles: [Profile] { selected.filter(\.engine.hasCDP) }

    private func start() {
        busy = true
        Task {
            do {
                let errors = try await model.api.syncStart(leader: leader, followers: profiles.map(\.id).filter { $0 != leader })
                let joined = profiles.count - 1 - errors.count
                let lines = ["Synchronizing \(plural(joined, "profile")) with \(model.name(leader))."] + errors.map { "\(model.name($0.id)): \($0.error)" }
                model.notify(lines.joined(separator: "\n"), error: !errors.isEmpty)
                dismiss()
            } catch {
                model.notify(error.localizedDescription, error: true)
                busy = false
            }
        }
    }

    var body: some View {
        let skipped = selected.filter { !$0.engine.hasCDP }
        let closed = profiles.filter { !model.isActive($0.id) }
        let cloakToOpen = closed.filter { $0.engine == .cloak }.count, clearcoteToOpen = closed.filter { $0.engine == .clearcote }.count
        SheetLayout(title: "Synchronize \(plural(profiles.count, "profile"))",
                    message: "Everything you do in the main window is repeated in the others: clicks, typing, scrolling, tabs and addresses.", width: 500) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Main window").foregroundStyle(Paint.text2).padding(.bottom, 2)
                ForEach(profiles) { p in
                    RadioRow(on: leader == p.id, title: p.name, detail: leader == p.id ? "You act here" : model.isActive(p.id) ? "Open, follows" : "Opens, follows") { leader = p.id }
                }
            }
            if !skipped.isEmpty {
                InlineNotice(.caution, "\(skipped.map(\.name).joined(separator: ", ")) \(skipped.count == 1 ? "uses" : "use") AliasMode Firefox, which sync can't control, so \(skipped.count == 1 ? "it stays" : "they stay") out.\(profiles.count < 2 ? " Choose at least two Chromium profiles." : "")")
            }
            if let cc = model.clearcoteKeys, clearcoteToOpen > cc.free {
                InlineNotice(.caution, "\(plural(clearcoteToOpen, "Clearcote profile")) need to open, but only \(cc.free) Clearcote seat\(cc.free == 1 ? " is" : "s are") free. The ones without one won't join.")
            }
            if let keys = model.keys, cloakToOpen > keys.free {
                InlineNotice(.caution, "\(plural(cloakToOpen, "CloakBrowser profile")) need to open, but only \(keys.free) license key\(keys.free == 1 ? " is" : "s are") free. The ones without a key won't join.")
            }
            Text("The other windows are resized to match the main one. Identical actions at the same moment on the same site can link these profiles to each other, so use sync for tasks where that doesn't matter.")
                .font(.callout).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true)
        } actions: {
            Spacer()
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
            Button(busy ? "Opening Profiles…" : "Start Sync", action: start).buttonStyle(.primary).keyboardShortcut(.defaultAction).disabled(busy || profiles.count < 2)
        }
        .onAppear { leader = profiles.first?.id ?? "" }
    }
}

/// Shown while a sync runs: who leads, who follows, and the controls.
struct SyncBar: View {
    @Environment(AppModel.self) private var model
    var state: SyncState
    @State private var busy = false

    private func act(_ done: String? = nil, _ work: @escaping () async throws -> [(id: String, error: String)]) {
        busy = true
        Task {
            do {
                let errors = try await work()
                if !errors.isEmpty { model.notify(errors.map { "\(model.name($0.id)): \($0.error)" }.joined(separator: "\n"), error: true) }
                else if let done { model.notify(done) }
            } catch { model.notify(error.localizedDescription, error: true) }
            busy = false
        }
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "dot.radiowaves.left.and.right").foregroundStyle(Paint.accentText).symbolEffect(.pulse)
            Text("Mirroring \(Text(model.profile(state.leader)?.name ?? "the main window").fontWeight(.semibold)) into \(state.followers.filter(\.active).count) of \(state.followers.count)")
                .lineLimit(1).layoutPriority(1)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(state.followers, id: \.id) { f in
                        Toggle(isOn: Binding(get: { f.active }, set: { on in act { try await model.api.syncSetFollower(f.id, active: on); return [] } })) {
                            Label(f.active ? model.name(f.id) : "\(model.name(f.id)), paused", systemImage: f.active ? "link" : "pause")
                        }
                        .toggleStyle(.chip)
                        .help(f.active ? "Pause mirroring into \(model.name(f.id))" : "Resume mirroring into \(model.name(f.id))")
                    }
                }
            }
            Button("Match Main Window", systemImage: "arrow.triangle.2.circlepath") { act("Followers now match the main window") { try await model.api.syncAlign() } }
                .help("Open the same tabs and pages as the main window")
            Button("Stop Sync", systemImage: "stop.fill") { act("Sync stopped. All profiles stay open.") { try await model.api.syncStop(); return [] } }
        }
        .controlSize(.small)
        .disabled(busy)
        .padding(.leading, 14).padding(.trailing, 8).frame(height: 42)
        .background(Paint.accentSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Paint.accent.opacity(0.35)) }
        .accessibilityElement(children: .contain).accessibilityLabel("Synchronization")
    }
}
