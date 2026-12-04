import AppKit
import MasqKit
import SwiftUI

/// Which columns fit, and how wide the fixed ones are. The name takes what is left.
private struct Columns {
    static let tick: CGFloat = 46, status: CGFloat = 138, proxy: CGFloat = 220, tags: CGFloat = 170, launched: CGFloat = 120, actions: CGFloat = 148
    var showTags: Bool
    var showLaunched: Bool
    init(width: CGFloat) {
        showLaunched = width >= 880
        showTags = width >= 1050
    }
}

/// The profiles of the sidebar's choice, as a table: one row each, with its state and a button to launch it.
struct ProfilesPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        let shown = model.visible
        VStack(spacing: 0) {
            TopBar {
                Text(model.listTitle).font(.system(size: 19, weight: .semibold)).lineLimit(1)
                Text(shown.count == model.profiles.count ? "\(shown.count)" : "\(shown.count) of \(model.profiles.count)")
                    .font(.system(size: 12, weight: .medium)).monospacedDigit().foregroundStyle(Paint.text2)
                    .padding(.horizontal, 8).frame(height: 21).background(Paint.hover, in: Capsule())
                    .accessibilityLabel(plural(shown.count, "profile"))
            } trailing: {
                SearchField(text: $model.search, prompt: "Search name, proxy, tag or note", focusNow: $model.searching).frame(width: 270)
                if !model.runningIds.isEmpty {
                    Button { model.stopAll() } label: { Label("Stop All (\(model.runningIds.count))", systemImage: "power") }.help("Close every open profile")
                }
                NewProfileButton()
            }
            if let sync = model.sync { SyncBar(state: sync).padding(.horizontal, 24).padding(.bottom, 12) }
            if !model.loaded {
                ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if shown.isEmpty {
                empty
            } else {
                GeometryReader { geo in table(shown, Columns(width: geo.size.width - 48)) }
            }
        }
        .overlay(alignment: .bottom) {
            if !model.ticked.isEmpty {
                BulkBar(ids: model.ticked).padding(.horizontal, 16).padding(.bottom, 22)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.snappy(duration: 0.18), value: model.ticked.isEmpty)
    }

    @ViewBuilder private var empty: some View {
        if !model.search.trimmed.isEmpty {
            EmptyState(symbol: "magnifyingglass", title: "No profiles match “\(model.search.trimmed)”", text: "Search looks at names, proxies, tags and notes.") {
                Button("Clear Search") { model.search = "" }
            }
        } else if model.profiles.isEmpty {
            EmptyState(symbol: "person.crop.rectangle.stack", title: "Make your first profile",
                       text: "Each profile is a separate browser with its own fingerprint, proxy, cookies and history. Sites see every one as a different person.") {
                Button("New Profile", systemImage: "plus") { model.createProfile() }.buttonStyle(.primary)
                Button("Create Several…") { model.sheet = .bulkCreate }
            }
        } else {
            switch model.sidebar {
            case .running: EmptyState("play.circle", "No profile is open", "Profiles you launch show up here while their browsers are open.")
            case .warming: EmptyState("flame", "No warm-ups in progress", "Start one from a profile's Warm-up tab, or select several profiles and choose Warm Up.")
            default: EmptyState("tray", "No profiles here yet", "Move profiles here from their menu, or make a new one.")
            }
        }
    }

    private func table(_ shown: [Profile], _ cols: Columns) -> some View {
        ScrollView {
            LazyVStack(spacing: 0, pinnedViews: [.sectionHeaders]) {
                Section {
                    ForEach(shown) { p in ProfileRow(profile: p, cols: cols, last: p.id == shown.last?.id) }
                } header: {
                    header(shown, cols)
                }
            }
            .background(Paint.surface)
            .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Paint.line) }
            .padding(.horizontal, 24).padding(.bottom, model.selection.isEmpty ? 24 : 86)
        }
    }

    private func header(_ shown: [Profile], _ cols: Columns) -> some View {
        let ticked = shown.filter { model.selection.contains($0.id) }.count
        return HStack(spacing: 0) {
            Button {
                if ticked == shown.count { model.selection.subtract(shown.map(\.id)) } else { model.selection.formUnion(shown.map(\.id)) }
            } label: {
                Tick(on: ticked == shown.count, mixed: ticked > 0 && ticked < shown.count).frame(width: Columns.tick, height: 36).contentShape(Rectangle())
            }
            .buttonStyle(.plain).help(ticked == shown.count ? "Deselect all" : "Select all").accessibilityLabel(ticked == shown.count ? "Deselect all" : "Select all")
            sortable("Name", .name).frame(maxWidth: .infinity, alignment: .leading)
            Text("Status").frame(width: Columns.status, alignment: .leading)
            Text("Proxy").frame(width: Columns.proxy, alignment: .leading)
            if cols.showTags { Text("Tags").frame(width: Columns.tags, alignment: .leading) }
            if cols.showLaunched { sortable("Last launched", .launched).frame(width: Columns.launched, alignment: .leading) }
            Color.clear.frame(width: Columns.actions, height: 1)
        }
        .font(.system(size: 11.5, weight: .medium)).foregroundStyle(Paint.text2)
        .frame(height: 36)
        .background(Paint.sunken)
        .overlay(alignment: .bottom) { Paint.line.frame(height: 1) }
    }

    private func sortable(_ title: String, _ key: ProfileSort.Key) -> some View {
        Button { model.sort(by: key) } label: {
            HStack(spacing: 4) {
                Text(title)
                if model.sort?.key == key { Image(systemName: model.sort?.ascending == true ? "chevron.up" : "chevron.down").font(.system(size: 8, weight: .bold)) }
            }
            .foregroundStyle(model.sort?.key == key ? Paint.text : Paint.text2).contentShape(Rectangle())
        }
        .buttonStyle(.plain).help("Sort by \(title.lowercased())")
    }
}

/// "New Profile", with the other things that can be made behind the arrow.
struct NewProfileButton: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        HStack(spacing: 0) {
            Button { model.createProfile() } label: {
                Label("New Profile", systemImage: "plus").font(.system(size: 13, weight: .medium)).padding(.leading, 11).padding(.trailing, 10).frame(height: 30).contentShape(Rectangle())
            }
            .buttonStyle(.plain).help("New Profile (⌘N)")
            Color.white.opacity(0.28).frame(width: 1, height: 16)
            Menu {
                Button("Create Several…") { model.sheet = .bulkCreate }
                Button("New Group…") { model.sheet = .group(nil) }
            } label: {
                Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold)).frame(width: 28, height: 30).contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().help("More to make").accessibilityLabel("More to make")
        }
        .foregroundStyle(.white)
        .background(Paint.accent, in: RoundedRectangle(cornerRadius: corner, style: .continuous))
    }
}

/// One profile in the table. A click opens its settings; the tick box, or a Command-click, selects it.
private struct ProfileRow: View {
    @Environment(AppModel.self) private var model
    var profile: Profile
    var cols: Columns
    var last: Bool
    @State private var hover = false

    var body: some View {
        let status = model.statuses[profile.id]
        let state = status?.status ?? .stopped
        let ticked = model.selection.contains(profile.id)
        HStack(spacing: 0) {
            Button { model.tick(profile.id, range: NSEvent.modifierFlags.contains(.shift)) } label: {
                Tick(on: ticked).frame(width: Columns.tick, height: 56).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel(ticked ? "Deselect \(profile.name)" : "Select \(profile.name)")

            HStack(spacing: 11) {
                Avatar(name: profile.name, seed: profile.fingerprintSeed)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(profile.name).font(.system(size: 13, weight: .medium)).lineLimit(1)
                        syncMark
                    }
                    HStack(spacing: 8) {
                        Text(profile.engine.name).lineLimit(1)
                        if let g = model.group(profile.groupId) {
                            HStack(spacing: 4) { Circle().fill(Color(hex: g.color)).frame(width: 6, height: 6); Text(g.name).lineLimit(1) }
                        }
                    }
                    .font(.system(size: 11.5)).foregroundStyle(Paint.text2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.trailing, 12)
            .help(profile.notes)

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    StatePill(state: state).help(status?.error ?? state.label)
                    if model.warmingIds.contains(profile.id) {
                        Image(systemName: "flame.fill").font(.system(size: 11)).foregroundStyle(Paint.warn).help("Warming up").accessibilityLabel("Warming up")
                    }
                }
                if state == .starting, let progress = status?.progress {
                    Text(progress).font(.system(size: 11)).foregroundStyle(Paint.text2).lineLimit(1)
                }
            }
            .frame(width: Columns.status, alignment: .leading)

            SwiftUI.Group {
                if let proxy = proxyLabel(profile.proxy) {
                    HStack(spacing: 7) {
                        Text(proxy.scheme).font(.system(size: 10, weight: .semibold)).foregroundStyle(Paint.text2)
                            .padding(.horizontal, 5).frame(height: 17).background(Paint.hover, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                        Text(proxy.host).font(.system(size: 12)).lineLimit(1).truncationMode(.middle).help(proxy.host)
                    }
                } else {
                    Text("Direct connection").font(.system(size: 12)).foregroundStyle(Paint.text3)
                }
            }
            .frame(width: Columns.proxy - 12, alignment: .leading).padding(.trailing, 12)

            if cols.showTags {
                HStack(spacing: 4) {
                    ForEach(profile.tags.prefix(2), id: \.tag) { TagChip(tag: $0) }
                    if profile.tags.count > 2 {
                        Text("+\(profile.tags.count - 2)").font(.system(size: 11.5, weight: .medium)).foregroundStyle(Paint.text2)
                            .help(profile.tags.dropFirst(2).map(\.tag).joined(separator: ", "))
                    }
                }
                .frame(width: Columns.tags - 8, alignment: .leading).clipped().padding(.trailing, 8)
            }
            if cols.showLaunched {
                Text(timeAgo(profile.lastLaunchedAt) ?? "Never").font(.system(size: 12)).foregroundStyle(Paint.text2).lineLimit(1)
                    .frame(width: Columns.launched, alignment: .leading)
            }

            HStack(spacing: 6) {
                RowLaunchButton(profile: profile, state: state)
                Menu {
                    Button("Open Settings", systemImage: "slider.horizontal.3") { model.openProfile(profile.id) }
                    Divider()
                    ProfileActions(ids: [profile.id], inMenu: true)
                } label: {
                    Image(systemName: "ellipsis").font(.system(size: 13, weight: .semibold)).foregroundStyle(Paint.text2).frame(width: 26, height: 26).contentShape(Rectangle())
                }
                .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().help("More").accessibilityLabel("More for \(profile.name)")
            }
            .frame(width: Columns.actions - 14, alignment: .trailing).padding(.trailing, 14)
        }
        .frame(height: 56)
        .background(ticked ? Paint.accentSoft : hover ? Paint.hover : .clear)
        .overlay(alignment: .bottom) { if !last { Paint.line.frame(height: 1).padding(.leading, Columns.tick) } }
        .contentShape(Rectangle())
        .onTapGesture {
            if NSEvent.modifierFlags.contains(.command) { model.tick(profile.id) } else { model.openProfile(profile.id) }
        }
        .onHover { hover = $0 }
        .contextMenu {
            Button("Open Settings", systemImage: "slider.horizontal.3") { model.openProfile(profile.id) }
            Divider()
            ProfileActions(ids: ticked && model.selection.count > 1 ? model.profiles.map(\.id).filter(model.selection.contains) : [profile.id], inMenu: true)
        }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var syncMark: some View {
        if let sync = model.sync {
            if sync.leader == profile.id {
                Image(systemName: "dot.radiowaves.left.and.right").font(.system(size: 11)).foregroundStyle(Paint.accentText).help("Main window of the sync")
            } else if let f = sync.followers.first(where: { $0.id == profile.id }) {
                Image(systemName: f.active ? "link" : "pause.circle").font(.system(size: 11)).foregroundStyle(f.active ? Paint.accentText : Paint.text3)
                    .help(f.active ? "Following the sync" : "Sync paused")
            }
        }
    }
}

/// Launch or Stop, in a profile's row.
private struct RowLaunchButton: View {
    @Environment(AppModel.self) private var model
    var profile: Profile
    var state: BrowserState

    var body: some View {
        SwiftUI.Group {
            if state == .running {
                Button("Stop", systemImage: "stop.fill") { model.stop([profile.id]) }
            } else if state.isActive {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small).scaleEffect(0.75)
                    Text(state == .starting ? "Starting" : "Stopping").font(.system(size: 12, weight: .medium)).foregroundStyle(Paint.text2)
                }
                .frame(height: 24)
            } else {
                let blocked = model.launchBlocked(profile.engine)
                Button(state == .error ? "Retry" : "Launch", systemImage: state == .error ? "arrow.clockwise" : "play.fill") { Task { await model.launch([profile.id]) } }
                    .buttonStyle(.tinted).disabled(blocked != nil).help(blocked ?? "Open this profile's browser")
            }
        }
        .controlSize(.small)
    }
}

/// What can be done with one or more profiles, as menu items: in a row's menu and its right-click menu.
struct ProfileActions: View {
    @Environment(AppModel.self) private var model
    var ids: [String]
    var inMenu = false

    var body: some View {
        Button("Launch", systemImage: "play.fill") { Task { await model.launch(ids.filter { !model.isActive($0) }) } }
        Button("Stop", systemImage: "stop.fill") { model.stop(ids) }
        if inMenu { Divider() }
        Button("Warm Up…", systemImage: "flame") { model.sheet = .warmup(ids) }
        Button("Synchronize…", systemImage: "link") { model.startSync(ids) }
        Button("Change Proxy…", systemImage: "network") { model.sheet = .proxy(ids) }
        Button("Change Session ID", systemImage: "arrow.triangle.2.circlepath") { model.newProxySessions(ids) }.disabled(model.withProxySession(ids).isEmpty)
        Button("Change Seed…", systemImage: "dice") { model.reseeding = ids }
        Button("Clear Data…", systemImage: "eraser") { model.sheet = .clear(ids) }
        Menu("Move to Group", systemImage: "folder") {
            Button("Ungrouped") { model.move(ids, toGroup: nil) }
            if !model.groups.isEmpty { Divider() }
            ForEach(model.groups) { g in Button(g.name) { model.move(ids, toGroup: g.id) } }
        }
        if inMenu {
            if ids.count == 1 { Button("Clone", systemImage: "plus.square.on.square") { model.clone(ids[0]) } }
            Divider()
        }
        Button(ids.count == 1 ? "Delete…" : "Delete \(ids.count) Profiles…", systemImage: "trash", role: .destructive) { model.deleting = ids }
    }
}

/// The bar that floats over the table while rows are ticked: what to do with all of them.
private struct BulkBar: View {
    @Environment(AppModel.self) private var model
    var ids: [String]

    var body: some View {
        // Everything by name where the window has room. With less, the actions used less often go into a More menu.
        // In the narrowest window, the pictures alone, named by their tooltips.
        ViewThatFits(in: .horizontal) {
            bar(folded: false).labelStyle(.titleAndIcon)
            bar(folded: true).labelStyle(.titleAndIcon)
            bar(folded: false).labelStyle(.iconOnly)
        }
        .accessibilityElement(children: .contain).accessibilityLabel("Selected profiles")
    }

    private func bar(folded: Bool) -> some View {
        HStack(spacing: 2) {
            Text("\(ids.count) selected").font(.system(size: 13, weight: .semibold)).monospacedDigit().padding(.leading, 10).padding(.trailing, 8)
            rule
            Button("Launch", systemImage: "play.fill") { Task { await model.launch(ids.filter { !model.isActive($0) }) } }.help("Launch")
            Button("Stop", systemImage: "stop.fill") { model.stop(ids) }.help("Stop")
            if !folded { occasional }
            Button("Proxy", systemImage: "network") { model.sheet = .proxy(ids) }.help("Change the proxy")
            Button("Change Session", systemImage: "arrow.triangle.2.circlepath") { model.newProxySessions(ids) }.disabled(model.withProxySession(ids).isEmpty)
                .help(model.withProxySession(ids).isEmpty ? "Change session: no session ID in \(ids.count == 1 ? "this profile's proxy" : "these profiles' proxies")"
                    : "Change session: a new session ID in the proxy, so the provider gives a new exit IP")
            Button("Change Seed", systemImage: "dice") { model.reseeding = ids }.help("Change seed: a new fingerprint for \(ids.count == 1 ? "this profile" : "each one")")
            if folded {
                Menu { occasional } label: { menuLabel("More", "ellipsis") }
                    .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().help("Warm up, synchronize, clear data, move")
            }
            Button("Delete", systemImage: "trash", role: .destructive) { model.deleting = ids }.help("Delete")
            rule
            Button { model.selection = [] } label: { Image(systemName: "xmark") }.help("Clear the selection").accessibilityLabel("Clear the selection")
        }
        .buttonStyle(BarButton())
        .foregroundStyle(.white)
        .fixedSize()
        .padding(5)
        .background(Paint.float, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(.white.opacity(0.1)) }
        .shadow(color: .black.opacity(0.32), radius: 18, y: 8)
    }

    /// The actions used less often: in the bar itself, or as the items of its More menu.
    @ViewBuilder private var occasional: some View {
        Button("Warm Up", systemImage: "flame") { model.sheet = .warmup(ids) }.help("Warm up")
        Button("Synchronize", systemImage: "link") { model.startSync(ids) }.help("Synchronize")
        Button("Clear Data", systemImage: "eraser") { model.sheet = .clear(ids) }.help("Clear data")
        Menu {
            Button("Ungrouped") { model.move(ids, toGroup: nil) }
            if !model.groups.isEmpty { Divider() }
            ForEach(model.groups) { g in Button(g.name) { model.move(ids, toGroup: g.id) } }
        } label: { menuLabel("Move", "folder") }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().help("Move to a group")
    }

    private func menuLabel(_ title: String, _ symbol: String) -> some View {
        Label(title, systemImage: symbol).font(.system(size: 12.5, weight: .medium)).padding(.horizontal, 9).frame(height: 30).contentShape(Rectangle())
    }

    private var rule: some View { Color.white.opacity(0.14).frame(width: 1, height: 18).padding(.horizontal, 4) }

    private struct BarButton: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration) }
        struct Face: View {
            var configuration: Configuration
            @Environment(\.isEnabled) private var enabled
            @State private var hover = false
            var body: some View {
                configuration.label
                    .font(.system(size: 12.5, weight: .medium)).lineLimit(1)
                    .foregroundStyle(configuration.role == .destructive ? Color(hex: "#FF8A84") : .white)
                    .padding(.horizontal, 9).frame(height: 30)
                    .background(.white.opacity(hover && enabled ? 0.1 : 0), in: RoundedRectangle(cornerRadius: corner, style: .continuous))
                    .opacity(!enabled ? 0.4 : configuration.isPressed ? 0.7 : 1)
                    .contentShape(Rectangle())
                    .onHover { hover = $0 }
            }
        }
    }
}

/// Launch, Save and Launch, or Stop, for the profile whose settings are open.
struct LaunchButton: View {
    @Environment(AppModel.self) private var model
    var profile: Profile
    var draft: ProfileDraft

    var body: some View {
        let state = model.statuses[profile.id]?.status ?? .stopped
        if state.isActive {
            Button { model.stop([profile.id]) } label: {
                Label(state == .starting ? "Starting…" : state == .stopping ? "Stopping…" : "Stop", systemImage: "stop.fill")
            }
            .disabled(state != .running)
        } else {
            let blocked = model.launchBlocked(draft.fields.engine)
            Button { Task { await model.launchSelected() } } label: {
                Label(blocked != nil ? (model.launchBlockedLabel(draft.fields.engine) ?? "Can't Launch") : draft.isDirty ? "Save and Launch" : "Launch", systemImage: "play.fill")
            }
            .buttonStyle(.primary)
            .disabled(model.saving || blocked != nil).help(blocked ?? "Open this profile's browser")
        }
    }
}
