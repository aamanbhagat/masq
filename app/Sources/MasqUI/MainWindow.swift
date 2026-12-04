import MasqKit
import SwiftUI

/// The app's one window: where to go on the left, the page for it on the right.
public struct MainWindow: View {
    @Environment(AppModel.self) private var model
    @AppStorage("masq.appearance") private var appearance = "system"

    public init() {}

    public var body: some View {
        @Bindable var model = model
        HStack(spacing: 0) {
            Sidebar().frame(width: 232)
            page.frame(maxWidth: .infinity, maxHeight: .infinity).background(Paint.canvas)
        }
        .ignoresSafeArea()
        .overlay { if let setup = model.firstSetup { SetupScreen(setup: setup) } }
        .overlay(alignment: .bottom) {
            if let notice = model.notice { NoticeView(notice: notice).transition(.move(edge: .bottom).combined(with: .opacity)) }
        }
        .animation(.snappy(duration: 0.2), value: model.notice)
        .masqChrome()
        .preferredColorScheme(appearance == "light" ? .light : appearance == "dark" ? .dark : nil)
        .sheet(item: $model.sheet) { sheet in
            switch sheet {
            case .clear(let ids): ClearDataSheet(profiles: model.profiles(ids))
            case .bulkCreate: BulkCreateSheet()
            case .group(let group): GroupSheet(group: group)
            case .warmup(let ids): BulkWarmupSheet(profiles: model.profiles(ids))
            case .sync(let ids): SyncSheet(selected: model.profiles(ids))
            case .proxy(let ids): ProxySheet(profiles: model.profiles(ids))
            }
        }
        .alert(deleteTitle, isPresented: Binding(get: { model.deleting != nil }, set: { if !$0 { model.deleting = nil } }), presenting: model.deleting) { ids in
            Button(ids.count == 1 ? "Delete Profile" : "Delete \(ids.count) Profiles", role: .destructive) { model.delete(ids) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Open profiles close first. Their browser data moves to the Trash, so you can still recover it from there.")
        }
        .alert(reseedTitle, isPresented: Binding(get: { model.reseeding != nil }, set: { if !$0 { model.reseeding = nil } }), presenting: model.reseeding) { ids in
            Button(ids.count == 1 ? "Change Seed" : "Change \(ids.count) Seeds") { model.reseed(ids) }
            Button("Cancel", role: .cancel) {}
        } message: { ids in
            Text("Sites will see \(ids.count == 1 ? "it" : "each one") as a different browser from its next launch. Cookies and other browser data stay, so a site you are signed in to may ask you to confirm it's you. The \(ids.count == 1 ? "seed it has now" : "seeds they have now") can't be brought back.")
        }
        .alert("Save changes to “\(model.dirtyName)”?", isPresented: Binding(get: { model.pending != nil }, set: { if !$0 { model.pending = nil } })) {
            Button("Save") {
                let next = model.pending
                Task { if await model.saveCurrent() { next?() } }
            }
            Button("Don’t Save", role: .destructive) {
                let next = model.pending
                model.discardCurrent()
                next?()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your edits haven't been saved. If you don't save, they're lost.")
        }
        // Not dismissed by its button: the flag says the core is gone for good, which Quit reads.
        .alert("Masq's background service stopped", isPresented: Binding(get: { model.coreStopped }, set: { _ in })) {
            Button("Quit Masq") { NSApp.terminate(nil) }
        } message: {
            Text("Open browsers were closed. Open Masq again to carry on.")
        }
    }

    @ViewBuilder private var page: some View {
        if model.inAutomations {
            FlowsArea()
        } else if let profile = model.selected, let fields = model.fields {
            ProfileEditor(profile: profile, fields: fields).id(profile.id)
        } else {
            ProfilesPage()
        }
    }

    private var reseedTitle: String {
        guard let ids = model.reseeding else { return "" }
        return ids.count == 1 ? "Give “\(model.name(ids[0]))” a new fingerprint seed?" : "Give \(ids.count) profiles new fingerprint seeds?"
    }

    private var deleteTitle: String {
        guard let ids = model.deleting else { return "" }
        return ids.count == 1 ? "Delete “\(model.name(ids[0]))”?" : "Delete \(ids.count) profiles?"
    }
}

/// The bar along the top of a page: where you are on the left, what you can do on the right.
/// It stands in for the window's title bar, so the window can be dragged by it.
struct TopBar<Leading: View, Trailing: View>: View {
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing
    var body: some View {
        HStack(spacing: 10) {
            leading
            Spacer(minLength: 12)
            trailing
        }
        .padding(.horizontal, 24).frame(height: 60)
        .background { WindowDrag() }
    }
}

/// The way back from a page to the list it came from.
struct BackButton: View {
    var title: String
    var action: () -> Void
    var body: some View {
        Button(action: action) { Label(title, systemImage: "chevron.left") }.buttonStyle(.ghost).padding(.leading, -10)
            .help("Back to \(title)")
    }
}

// MARK: Sidebar

/// Masq's mark: the mask on the app's icon.
struct MaskShape: Shape {
    func path(in rect: CGRect) -> Path {
        // Drawn on the icon's grid, 660 across around the centre, with y going up.
        let s = rect.width / 660
        func pt(_ side: CGFloat, _ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: rect.midX + side * x * s, y: rect.midY - y * s) }
        var p = Path()
        for side: CGFloat in [1, -1] {
            p.move(to: pt(side, 0, 58))
            p.addCurve(to: pt(side, 176, 128), control1: pt(side, 50, 60), control2: pt(side, 104, 128))
            p.addCurve(to: pt(side, 312, 92), control1: pt(side, 236, 128), control2: pt(side, 288, 124))
            p.addCurve(to: pt(side, 236, -84), control1: pt(side, 330, 40), control2: pt(side, 300, -42))
            p.addCurve(to: pt(side, 92, -128), control1: pt(side, 196, -110), control2: pt(side, 136, -132))
            p.addCurve(to: pt(side, 0, -34), control1: pt(side, 50, -124), control2: pt(side, 30, -62))
            p.closeSubpath()
            p.move(to: pt(side, 58, -4))
            p.addCurve(to: pt(side, 228, 34), control1: pt(side, 104, 62), control2: pt(side, 186, 74))
            p.addCurve(to: pt(side, 58, -4), control1: pt(side, 196, -44), control2: pt(side, 104, -58))
            p.closeSubpath()
        }
        return p
    }
}

struct BrandMark: View {
    var size: CGFloat = 26
    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.28, style: .continuous).fill(Paint.accent).frame(width: size, height: size)
            .overlay { MaskShape().fill(.white, style: FillStyle(eoFill: true)).frame(width: size * 0.72, height: size * 0.36) }
            .accessibilityHidden(true)
    }
}

private struct SidebarRow<Icon: View>: View {
    var title: String
    var count: Int?
    var active: Bool
    var onEdit: (() -> Void)?
    var action: () -> Void
    @ViewBuilder var icon: Icon
    @State private var hover = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                icon.frame(width: 18)
                Text(title).lineLimit(1)
                Spacer(minLength: 4)
                if let onEdit, hover {
                    Button(action: onEdit) { Image(systemName: "ellipsis").frame(width: 20, height: 20).contentShape(Rectangle()) }
                        .buttonStyle(.plain).foregroundStyle(Paint.sidebarMuted).help("Edit \(title)").accessibilityLabel("Edit \(title)")
                } else if let count, count > 0 {
                    Text("\(count)").font(.system(size: 11.5, weight: .medium)).monospacedDigit().foregroundStyle(Paint.sidebarMuted)
                }
            }
            .font(.system(size: 13, weight: active ? .medium : .regular))
            .foregroundStyle(active ? Color.white : Paint.sidebarText)
            .padding(.horizontal, 9).frame(height: 30)
            .background(active ? Paint.sidebarActive : hover ? Paint.sidebarHover : .clear, in: RoundedRectangle(cornerRadius: corner, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .accessibilityAddTraits(active ? .isSelected : [])
    }
}

struct Sidebar: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openSettings) private var openSettings
    @AppStorage("masq.appearance") private var appearance = "system"

    private static let live = Color(hex: "#40CB8E"), warm = Color(hex: "#E8AE4C")

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // The window's close, minimise and zoom buttons sit over this strip.
            Color.clear.frame(height: 44).background { WindowDrag() }
            HStack(spacing: 10) {
                BrandMark()
                Text("Masq").font(.system(size: 17, weight: .semibold)).foregroundStyle(.white)
            }
            .padding(.horizontal, 18).padding(.bottom, 18)

            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    heading("Profiles")
                    row(.all, "All profiles", "square.grid.2x2")
                    row(.running, "Running", "play.circle", tint: model.runningIds.isEmpty ? nil : Self.live)
                    row(.warming, "Warming up", "flame", tint: model.warmingIds.isEmpty ? nil : Self.warm)
                    row(.ungrouped, "Ungrouped", "tray")

                    HStack {
                        heading("Groups")
                        Spacer()
                        Button { model.sheet = .group(nil) } label: { Image(systemName: "plus").font(.system(size: 11, weight: .semibold)).frame(width: 22, height: 22).contentShape(Rectangle()) }
                            .buttonStyle(.plain).foregroundStyle(Paint.sidebarMuted).padding(.top, 14).padding(.trailing, 4).help("New Group").accessibilityLabel("New Group")
                    }
                    ForEach(model.groups) { g in
                        SidebarRow(title: g.name, count: model.count(.group(g.id)), active: model.sidebar == .group(g.id), onEdit: { model.sheet = .group(g) }) {
                            model.show(.group(g.id))
                        } icon: {
                            Circle().fill(Color(hex: g.color)).frame(width: 8, height: 8)
                        }
                        .contextMenu { Button("Edit Group…") { model.sheet = .group(g) } }
                    }
                    if model.groups.isEmpty {
                        Text("Group profiles by client, project or platform.").font(.callout).foregroundStyle(Paint.sidebarMuted)
                            .padding(.horizontal, 9).padding(.vertical, 4)
                    }

                    heading("Automations")
                    row(.flows, "Flows", "arrow.triangle.branch")
                    row(.scrapers, "Scrapers", "tablecells")
                }
                .padding(.horizontal, 10)
            }

            LicenseStatus().padding(.horizontal, 10).padding(.top, 8)
            HStack(spacing: 2) {
                SidebarRow(title: "Settings", active: false) { openSettings() } icon: { Image(systemName: "gearshape") }
                Button {
                    appearance = appearance == "system" ? "light" : appearance == "light" ? "dark" : "system"
                } label: {
                    Image(systemName: appearance == "light" ? "sun.max" : appearance == "dark" ? "moon" : "circle.lefthalf.filled")
                        .frame(width: 30, height: 30).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(Paint.sidebarMuted)
                .help(appearance == "light" ? "Light appearance. Click for dark." : appearance == "dark" ? "Dark appearance. Click to follow the Mac." : "Follows the Mac's appearance. Click for light.")
                .accessibilityLabel("Appearance")
            }
            .padding(10)
        }
        .frame(maxHeight: .infinity)
        .background(Paint.sidebar)
        .overlay(alignment: .trailing) { Paint.sidebarLine.frame(width: 1) }
    }

    private func heading(_ title: String) -> some View {
        Text(title).font(.system(size: 11.5, weight: .medium)).foregroundStyle(Paint.sidebarMuted).padding(.horizontal, 9).padding(.top, 18).padding(.bottom, 5)
    }

    private func row(_ item: SidebarItem, _ title: String, _ symbol: String, tint: Color? = nil) -> some View {
        let active = model.sidebar == item
        return SidebarRow(title: title, count: model.count(item), active: active) { model.show(item) } icon: {
            Image(systemName: symbol).foregroundStyle(tint ?? (active ? Color.white : Paint.sidebarMuted))
        }
    }
}

/// The state of the license keys, at the foot of the sidebar. A click opens Settings.
struct LicenseStatus: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openSettings) private var openSettings

    private var headline: String {
        guard model.infoLoaded else { return "Checking browser…" }
        if model.infoError != nil { return "Couldn't check the keys" }
        if let k = model.keys { return k.valid == 0 ? "No valid license keys" : "\(k.free) of \(plural(k.valid, "key")) free" }
        if model.info?.licenseValid == true, let plan = model.info?.licensePlan { return "\(plan.capitalized) key" }
        return "Add a license key"
    }
    private var ok: Bool? {
        guard model.infoLoaded else { return nil }
        if model.infoError != nil { return false }
        if let k = model.keys { return k.free > 0 }
        return model.info?.licenseValid == true
    }

    var body: some View {
        Button { openSettings() } label: {
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 7) {
                    Circle().fill(ok == nil ? Paint.sidebarMuted : ok == true ? Color(hex: "#40CB8E") : Color(hex: "#E8AE4C")).frame(width: 7, height: 7)
                    Text(headline).font(.system(size: 12.5, weight: .medium)).foregroundStyle(.white).lineLimit(1)
                    Spacer(minLength: 0)
                }
                if let k = model.keys, k.valid > 0 {
                    GeometryReader { geo in
                        Capsule().fill(.white.opacity(0.12))
                        Capsule().fill(Color(hex: "#7F8AFF")).frame(width: max(4, geo.size.width * CGFloat(k.valid - k.free) / CGFloat(k.valid)))
                            .opacity(k.free == k.valid ? 0 : 1)
                    }
                    .frame(height: 4)
                    .accessibilityLabel("\(k.valid - k.free) of \(k.valid) keys in use")
                }
                VStack(alignment: .leading, spacing: 2) {
                    if let v = model.info?.binaryVersion { Text("CloakBrowser \(v)") } else if model.infoLoaded, model.infoError == nil { Text("Browser not downloaded yet") }
                    if let cc = model.clearcoteKeys, cc.total > 0 {
                        Text("Clearcote: \(cc.valid == 0 ? "no valid keys" : cc.capacity >= 1000 ? "no seat limit" : "\(cc.free) free")")
                    }
                }
                .font(.system(size: 11)).foregroundStyle(Paint.sidebarMuted).lineLimit(1)
            }
            .padding(11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.white.opacity(0.07)) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(model.infoError.map { "Open Settings. The check failed: \($0)" } ?? "Open Settings")
    }
}
