import AppKit
import MasqKit
import SwiftUI

/// Sizes as a Mac browser reports them (scaled points, not physical Retina pixels): what a browser that takes any size is offered.
private let screens: [ScreenChoice] = [
    ScreenChoice(1366, 768, "HD"), ScreenChoice(1440, 900, "WXGA+"), ScreenChoice(1512, 982, "MacBook Pro 14″"), ScreenChoice(1536, 864, ""),
    ScreenChoice(1680, 1050, "WSXGA+"), ScreenChoice(1728, 1117, "MacBook Pro 16″"), ScreenChoice(1920, 1080, "Full HD"), ScreenChoice(1920, 1200, "WUXGA"),
    ScreenChoice(2560, 1440, "QHD"), ScreenChoice(2560, 1600, "WQXGA"),
]
/// Names for the other sizes a browser may report it can show.
private let moreScreenNames = [
    "1280x720": "HD", "1280x800": "WXGA", "1470x956": "MacBook Air 13″", "1710x1107": "MacBook Air 15″", "1710x1112": "MacBook Air 15″",
    "2240x1260": "iMac 24″", "3440x1440": "Ultrawide QHD", "3840x1600": "Ultrawide", "3840x2160": "4K",
]
/// One size in the screen menu. Two sizes can share a width, so a row is known by both numbers.
private struct ScreenChoice {
    var w: Int, h: Int, name: String
    init(_ w: Int, _ h: Int, _ name: String) { self.w = w; self.h = h; self.name = name }
    var key: String { "\(w)x\(h)" }
}
private let searchEngines = [("google", "Google"), ("bing", "Bing"), ("duckduckgo", "DuckDuckGo"), ("yahoo", "Yahoo")]

private func screenText(_ w: Int, _ h: Int) -> String {
    let name = screens.first { $0.w == w && $0.h == h }?.name ?? moreScreenNames["\(w)x\(h)"] ?? ""
    return "\(w) × \(h)\(name.isEmpty ? "" : "  \(name)")"
}

/// One profile's page: what it is along the top, its settings in tabs, a summary beside them, and Save when something changed.
struct ProfileEditor: View {
    @Environment(AppModel.self) private var model
    var profile: Profile
    @Binding var fields: ProfileFields

    var body: some View {
        @Bindable var model = model
        let changed = model.draft?.changed ?? []
        let marked = Set(changed.map(EditorTab.of))
        let status = model.statuses[profile.id]
        let state = status?.status ?? .stopped
        VStack(spacing: 0) {
            TopBar {
                BackButton(title: "Profiles") { model.closeProfile() }
                Avatar(name: fields.name, seed: fields.fingerprintSeed, size: 28)
                Text(fields.name.isEmpty ? "Untitled profile" : fields.name).font(.system(size: 17, weight: .semibold)).lineLimit(1)
                StatePill(state: state)
                if state == .starting, let progress = status?.progress { Text(progress).font(.callout).foregroundStyle(Paint.text2).lineLimit(1) }
            } trailing: {
                Menu {
                    Button("Clone", systemImage: "plus.square.on.square") { model.clone(profile.id) }
                    Button("Clear Data…", systemImage: "eraser") { model.sheet = .clear([profile.id]) }
                    Divider()
                    Button("Delete…", systemImage: "trash", role: .destructive) { model.deleting = [profile.id] }
                } label: {
                    Image(systemName: "ellipsis").font(.system(size: 13, weight: .semibold)).foregroundStyle(Paint.text2).frame(width: 30, height: 30)
                        .background(Paint.raised, in: RoundedRectangle(cornerRadius: corner, style: .continuous))
                        .overlay { RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(Paint.lineStrong) }
                        .contentShape(Rectangle())
                }
                .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().help("More").accessibilityLabel("More")
                if let draft = model.draft { LaunchButton(profile: profile, draft: draft) }
            }
            TabStrip(selection: $model.tab, items: EditorTab.allCases.map { .init(value: $0, label: $0.label, changed: marked.contains($0)) })
                .padding(.horizontal, 14).frame(maxWidth: .infinity, alignment: .leading)
                .overlay(alignment: .bottom) { Paint.line.frame(height: 1) }
            HStack(alignment: .top, spacing: 0) {
                FormPage {
                    notices(status, state)
                    switch model.tab {
                    case .identity: IdentityTab(profile: profile, fields: $fields)
                    case .network: NetworkTab(fields: $fields)
                    case .hardware: HardwareTab(fields: $fields)
                    case .behavior: BehaviorTab(fields: $fields)
                    case .compatibility: CompatibilityTab(fields: $fields)
                    case .extensions: ExtensionsTab(fields: $fields)
                    case .warmup: WarmupTab(profile: profile, warmup: model.warmups[profile.id])
                    case .data: DataTab(profile: profile, fields: fields, active: state.isActive)
                    }
                }
                Paint.line.frame(width: 1)
                ScrollView { ProfileSummary(profile: profile, fields: fields, status: status).padding(20) }.frame(width: 304)
            }
            if !changed.isEmpty || model.saveError != nil {
                SaveBar(text: changed.count == 1 ? "1 unsaved change" : "\(changed.count) unsaved changes", error: model.saveError, saving: model.saving,
                        canSave: !changed.isEmpty, onRevert: model.discard) { Task { await model.save() } }
            }
        }
    }

    /// What needs saying about this profile right now, above whichever tab is showing.
    @ViewBuilder private func notices(_ status: StatusInfo?, _ state: BrowserState) -> some View {
        if state == .error, let error = status?.error {
            InlineNotice(tone: .error, text: error, title: "The browser didn't start.") {
                if error.hasPrefix("The proxy didn't connect"), hasProxySession(fields.proxy), model.draft?.changed.contains("proxy") != true {
                    Button("New Proxy Session") { fields.proxy = withNewProxySession(fields.proxy) }
                }
                Button(model.draft?.isDirty == true ? "Save and Try Again" : "Try Again") { Task { await model.launchSelected() } }
            }
        }
        if let blocked = model.launchBlocked(fields.engine), !state.isActive { InlineNotice(.caution, blocked) }
        if state.isActive { InlineNotice(.caution, "This profile is open. Saved changes apply the next time it launches.") }
    }
}

// MARK: Summary

/// The profile at a glance, beside its settings: what sites will see, and where it stands.
private struct ProfileSummary: View {
    @Environment(AppModel.self) private var model
    var profile: Profile
    var fields: ProfileFields
    var status: StatusInfo?

    var body: some View {
        let state = status?.status ?? .stopped
        let warmup = model.warmups[profile.id]
        VStack(alignment: .leading, spacing: 18) {
            block("What sites see") {
                fact("Browser", fields.engine.name)
                fact("Network", proxyLabel(fields.proxy).map { "\($0.scheme) \($0.host)" } ?? "Direct connection")
                fact("Time zone", fields.geoip ? "Matches the exit IP" : fields.timezone.isEmpty ? "System" : fields.timezone)
                fact("Language", fields.geoip ? "Matches the exit IP" : fields.locale.isEmpty ? "System" : fields.locale)
                fact("Screen", fields.engine.screenFromSeed ? "Matched to seed" : screenText(fields.screenW, fields.screenH), bad: !model.screenFits(fields))
                fact("Graphics", fields.gpuMode == .auto ? "Matched to seed" : fields.gpuRenderer.isEmpty ? "Custom" : fields.gpuRenderer)
                fact("Seed", String(fields.fingerprintSeed), bad: !fields.seedValid)
            }
            block("Profile") {
                fact("Group", model.group(fields.groupId)?.name ?? "Ungrouped")
                fact("Last launched", timeAgo(profile.lastLaunchedAt) ?? "Never")
                if state.isActive, let key = status?.licenseKey { fact("License key", key) }
                if let w = warmup, w.isOpen {
                    HStack {
                        Text("Warm-up").foregroundStyle(Paint.text2)
                        Spacer()
                        Button(w.state == .paused ? "Paused" : "Day \(w.next?.day ?? w.days) of \(w.days)") { model.tab = .warmup }.buttonStyle(.textLink)
                    }
                    .font(.system(size: 12))
                }
            }
            if !fields.tags.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Tags").font(.system(size: 12, weight: .semibold))
                    FlowLayout(spacing: 5, lineSpacing: 5) { ForEach(fields.tags, id: \.tag) { TagChip(tag: $0) } }
                }
            }
            if let cdp = status?.cdpWs {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Automation endpoint").font(.system(size: 12, weight: .semibold))
                        Spacer()
                        CopyButton(text: cdp, what: "endpoint")
                    }
                    Text(cdp).font(.system(size: 11).monospaced()).foregroundStyle(Paint.text2).textSelection(.enabled)
                        .padding(9).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Paint.sunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay { RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Paint.line) }
                }
            }
        }
    }

    private func block(_ title: String, @ViewBuilder rows: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(title).font(.system(size: 12, weight: .semibold))
            VStack(alignment: .leading, spacing: 8) { rows() }
        }
    }

    private func fact(_ label: String, _ value: String, bad: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label).foregroundStyle(Paint.text2)
            Spacer(minLength: 0)
            Text(value).foregroundStyle(bad ? Paint.bad : Paint.text).lineLimit(1).truncationMode(.middle).help(value)
        }
        .font(.system(size: 12))
    }
}

// MARK: Tabs

private let engineSummary: [Engine: String] = [
    .cloak: "Chromium. Each open profile uses one of your license keys.",
    .aliasChromium: "Open-source Chromium 155. Needs no license key, so any number can run at once. Works with sync and the automation API.",
    .aliasFirefox: "Open-source Firefox built on Camoufox. Needs no license key. Shows sites a Mac with Firefox. Sync, Chrome extensions and the CDP endpoint aren't available.",
    .clearcote: "Clearcote's licensed Chromium 155, with its private stealth patches. Needs your Clearcote key: a free key opens one Clearcote profile at a time, Pro up to 250. Shows sites a Mac; the seed also sets the screen.",
]

private struct IdentityTab: View {
    @Environment(AppModel.self) private var model
    var profile: Profile
    @Binding var fields: ProfileFields
    @State private var tagText = ""
    @State private var tagColor = tagColors[0]
    @FocusState private var nameFocused: Bool

    private func note(_ engine: Engine) -> String? {
        switch engine {
        case .cloak: return "License key"
        case .clearcote: return model.clearcoteKeyCount > 0 ? "Key added" : "Needs a key"
        default:
            guard let info = model.engines[engine.rawValue] else { return nil }
            return !info.supported ? "Needs Apple silicon" : info.installed ? "Installed" : "\(Int((info.size / 1e6).rounded())) MB download"
        }
    }

    private func addTag() {
        let t = tagText.trimmed
        if !t.isEmpty, !fields.tags.contains(where: { $0.tag == t }) { fields.tags.append(Tag(tag: t, color: tagColor)) }
        tagText = ""
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Browser").font(.system(size: 13, weight: .semibold))
                Text("The engine this profile runs on. Each one is a different browser to sites.").font(.callout).foregroundStyle(Paint.text2)
            }
            .padding(.horizontal, 2)
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                ForEach(Engine.allCases) { e in
                    EngineTile(engine: e, note: note(e), on: fields.engine == e) { fields.engine = e }
                        .disabled(model.engines[e.rawValue]?.supported == false)
                }
            }
            Text(engineSummary[fields.engine] ?? "").font(.callout).foregroundStyle(Paint.text2).padding(.horizontal, 2)
            if profile.lastLaunchedAt != nil, fields.engine != profile.engine {
                InlineNotice(.caution, "This profile was used with \(profile.engine.name). With \(fields.engine.name) sites see a different browser, and its logins and history may not carry over. A new profile is the cleaner choice for a new identity.")
            }
        }

        Panel("Identity") {
            LabeledContent("Profile name") {
                InputBox(focus: $nameFocused) { TextField("Profile name", text: $fields.name).labelsHidden().textFieldStyle(.plain).focused($nameFocused) }.frame(width: 280)
            }
            LabeledContent {
                TextField("Fingerprint seed", value: $fields.fingerprintSeed, format: .number.grouping(.never)).labelsHidden().frame(width: 90)
                Button("New Seed", systemImage: "dice") { model.run { fields.fingerprintSeed = try await model.api.newSeed() } }
            } label: {
                Text("Fingerprint seed")
                if fields.seedValid { Text("Each seed produces one consistent fingerprint. A new seed makes this a different browser to every site.") }
                else { Text("Use a number from 10000 to 99999.").foregroundStyle(Paint.bad) }
            }
            LabeledContent("Group") {
                Dropdown("Group", selection: $fields.groupId, current: model.group(fields.groupId)?.name ?? "Ungrouped", width: 200) {
                    Text("Ungrouped").tag(String?.none)
                    ForEach(model.groups) { g in Text(g.name).tag(String?.some(g.id)) }
                }
            }
        }
        .onAppear { if model.focusName { model.focusName = false; nameFocused = true } }
        .onChange(of: model.focusName) { if model.focusName { model.focusName = false; nameFocused = true } }

        Panel("Tags", footer: "Short labels for finding profiles. Search matches them.") {
            if !fields.tags.isEmpty {
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    ForEach(fields.tags, id: \.tag) { t in TagChip(tag: t) { fields.tags.removeAll { $0.tag == t.tag } } }
                }
            }
            HStack(spacing: 10) {
                Swatches(color: $tagColor)
                TextField("New tag", text: $tagText, prompt: Text("New tag")).labelsHidden().onSubmit(addTag)
                Button("Add", action: addTag).disabled(tagText.trimmed.isEmpty)
            }
        }

        Panel("Notes") {
            TextField("Notes", text: $fields.notes, prompt: Text("Accounts, purpose, anything worth remembering about this profile"), axis: .vertical)
                .labelsHidden().textFieldStyle(.plain).lineLimit(4...12)
        }
    }
}

/// One browser engine to choose, as a tile.
private struct EngineTile: View {
    var engine: Engine
    var note: String?
    var on: Bool
    var action: () -> Void
    @Environment(\.isEnabled) private var enabled
    @State private var hover = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        Button(action: action) {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(engine.name).font(.system(size: 13, weight: .medium))
                    HStack(spacing: 8) {
                        Text(engine.family)
                        if let note { Text(note) }
                    }
                    .font(.callout).foregroundStyle(Paint.text2).lineLimit(1)
                }
                Spacer(minLength: 0)
                Tick(on: on, round: true)
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
            .background {
                shape.fill(on ? Paint.accentSoft : Paint.surface)
                shape.fill(Paint.hover).opacity(hover && !on && enabled ? 1 : 0)
            }
            .overlay { shape.strokeBorder(on ? Paint.accent : Paint.line, lineWidth: on ? 1.5 : 1) }
            .opacity(enabled ? 1 : 0.45)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct NetworkTab: View {
    @Environment(AppModel.self) private var model
    @Binding var fields: ProfileFields
    @State private var result: Result<ProxyResult, CoreError>?
    @State private var testing = false

    private func test() {
        testing = true
        result = nil
        let proxy = fields.proxy
        Task {
            let got: Result<ProxyResult, CoreError>
            do { got = .success(try await model.api.testProxy(proxy)) } catch { got = .failure(CoreError(error.localizedDescription)) }
            if fields.proxy == proxy { result = got }      // the address was changed meanwhile: this answer is about the old one
            testing = false
        }
    }

    var body: some View {
        Panel("Proxy", footer: "All of this profile's traffic goes through it. Leave empty to connect directly.") {
            VStack(alignment: .leading, spacing: 10) {
                StackedField(title: "Proxy address", hint: "socks5://user:pass@host:port or http://user:pass@host:port") {
                    HStack(spacing: 8) {
                        TextField("Proxy address", text: $fields.proxy, prompt: Text(verbatim: "socks5://user:pass@host:port")).labelsHidden()
                            .font(.body.monospaced()).autocorrectionDisabled()
                        if hasProxySession(fields.proxy) {
                            Button("New Session") { fields.proxy = withNewProxySession(fields.proxy) }
                                .help("Your provider keeps one exit IP per session ID. A new ID gets a new exit, for when the old one goes offline.")
                        }
                        Button(testing ? "Testing…" : fields.proxy.trimmed.isEmpty ? "Test Connection" : "Test Proxy", action: test).disabled(testing)
                    }
                }
                switch result {
                case .failure(let error): InlineNotice(.error, error.message, title: "Connection failed.")
                case .success(let r):
                    Grid(alignment: .leading, horizontalSpacing: 28, verticalSpacing: 3) {
                        GridRow { Text("Exit IP"); Text("Time zone"); Text("Language"); Text("Response") }.font(.callout).foregroundStyle(Paint.text2)
                        GridRow {
                            Text(r.ip).monospaced().textSelection(.enabled)
                            Text(r.timezone ?? "Unknown")
                            Text(r.locale ?? "Unknown")
                            Text("\(Int(r.latencyMs.rounded())) ms")
                        }
                    }
                    .padding(.horizontal, 12).padding(.vertical, 9).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Paint.goodSoft, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                case nil: EmptyView()
                }
            }
        }
        .onChange(of: fields.proxy) { result = nil }

        Panel("Time zone and language") {
            Toggle(isOn: $fields.geoip) {
                Explained("Match the exit IP", "Sets the time zone and language from where the proxy exits, or from your own IP without a proxy. Sites compare these with your IP.")
            }
            LabeledContent("Time zone") { TextField("Time zone", text: $fields.timezone, prompt: Text("America/New_York")).labelsHidden().frame(width: 240) }.disabled(fields.geoip)
            LabeledContent("Language") { TextField("Language", text: $fields.locale, prompt: Text("en-US")).labelsHidden().frame(width: 240) }.disabled(fields.geoip)
        }
    }
}

private struct HardwareTab: View {
    @Environment(AppModel.self) private var model
    @Binding var fields: ProfileFields
    @State private var custom = false

    var body: some View {
        // Each browser is offered only what it can show: Clearcote nothing (its seed decides), AliasMode Firefox the
        // sizes its real Macs have (its runner says which), the Chromium engines any size, a typed one included.
        let engine = fields.engine
        let only = model.screenSizes(engine)
        let offered = only?.map { ScreenChoice($0[0], $0[1], "") } ?? screens
        let anySize = only == nil && !engine.screenFromSeed
        let key = "\(fields.screenW)x\(fields.screenH)"
        let showCustom = anySize && (custom || !offered.contains { $0.key == key })
        Panel("Screen", footer: engine.screenFromSeed ? "Clearcote takes the screen from the seed, so this setting doesn't apply to it."
            : only != nil ? "\(engine.name) copies real Macs, so it offers only the screen sizes they have." : nil) {
            LabeledContent {
                if engine.screenFromSeed {
                    // Words, not a greyed-out dropdown: there is nothing to choose, and a dropdown that won't open reads as broken.
                    Text("Matched to seed").foregroundStyle(Paint.text2)
                } else {
                    Dropdown("Screen resolution", selection: Binding(get: { showCustom ? "custom" : key }, set: { v in
                        custom = v == "custom"
                        if let s = offered.first(where: { $0.key == v }) { fields.screenW = s.w; fields.screenH = s.h }
                    }), current: showCustom ? "Custom size" : screenText(fields.screenW, fields.screenH), width: 250) {
                        ForEach(offered, id: \.key) { s in Text(verbatim: screenText(s.w, s.h)).tag(s.key) }
                        if anySize {
                            Divider()
                            Text("Custom size").tag("custom")
                        }
                    }
                }
            } label: {
                Explained("Screen resolution", "What sites see as the monitor size. The window itself can be any size.")
            }
            if showCustom {
                LabeledContent("Width") { TextField("Width", value: $fields.screenW, format: .number.grouping(.never)).labelsHidden().frame(width: 100) }
                LabeledContent("Height") { TextField("Height", value: $fields.screenH, format: .number.grouping(.never)).labelsHidden().frame(width: 100) }
            }
        }
        if !model.screenFits(fields) {
            InlineNotice(.caution, "\(engine.name) can't show a \(fields.screenW) × \(fields.screenH) screen, because none of the Macs it copies has one. Sites see a screen it picks itself until you choose a size from the list.")
        }

        Panel("Graphics card") {
            LabeledContent {
                Dropdown("GPU", selection: $fields.gpuMode, current: fields.gpuMode == .auto ? "Match the seed" : "Custom", width: 180) {
                    Text("Match the seed").tag(GPUMode.auto)
                    Text("Custom").tag(GPUMode.custom)
                }
            } label: {
                Explained("GPU", fields.gpuMode == .auto
                    ? "The seed picks a graphics card that fits this Mac, so the rest of the hardware stays consistent."
                    : "A graphics card that doesn't match this Mac can be detected. Use only if you know you need it.")
            }
            if fields.gpuMode == .custom {
                let firefox = fields.engine == .aliasFirefox
                StackedField(title: "WebGL vendor") {
                    TextField("WebGL vendor", text: $fields.gpuVendor, prompt: Text(firefox ? "Apple" : "Google Inc. (Apple)")).labelsHidden()
                }
                StackedField(title: "WebGL renderer") {
                    TextField("WebGL renderer", text: $fields.gpuRenderer, prompt: Text(firefox ? "Apple M1, or similar" : "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)")).labelsHidden()
                }
            }
        }
    }
}

private struct BehaviorTab: View {
    @Binding var fields: ProfileFields

    var body: some View {
        Panel("Input") {
            Toggle(isOn: $fields.humanize) { Explained("Human-like input", "Automated mouse movement, typing and scrolling get natural timing and curves.") }
            LabeledContent("Pace") {
                Dropdown("Pace", selection: $fields.humanPreset, current: fields.humanPreset == .careful ? "Careful, slower" : "Normal", width: 180) {
                    Text("Normal").tag(HumanPreset.normal)
                    Text("Careful, slower").tag(HumanPreset.careful)
                }
            }
            .disabled(!fields.humanize)
        }
        Panel("Launch") {
            Toggle("Open when Masq starts", isOn: $fields.autoLaunch)
            Toggle(isOn: $fields.restoreTabs) { Explained("Restore tabs from last time", "Reopens the tabs that were open when this profile last closed.") }
            Toggle(isOn: $fields.capturePreview) { Explained("Keep a preview screenshot", "Captures the page every 30 seconds while open. The latest one shows on the Data tab.") }
        }
        Panel("Start pages", note: "Opened at launch when there are no tabs to restore.") {
            StringListEditor(values: $fields.startUrls, placeholder: "https://example.com", addLabel: "Add Page")
        }
    }
}

private struct CompatibilityTab: View {
    @Binding var fields: ProfileFields

    private func searchPicker(_ title: String, _ hint: String) -> some View {
        LabeledContent {
            Dropdown(title, selection: $fields.searchEngine, current: searchEngines.first { $0.0 == fields.searchEngine }?.1 ?? fields.searchEngine, width: 180) {
                ForEach(searchEngines, id: \.0) { Text($0.1).tag($0.0) }
            }
        } label: {
            Explained(title, hint)
        }
    }

    var body: some View {
        if fields.engine == .cloak {
            Panel("Sites and sign-ins") {
                Toggle(isOn: $fields.allow3pCookies) { Explained("Allow third-party cookies", "Needed by many sign-in, single sign-on and verification flows.") }
                Toggle(isOn: $fields.transparentProxy) {
                    Text("Transparent proxy connection")
                    if fields.transparentProxyValid { Text("A stronger connection mode that hides proxy traces. Needs an http:// proxy with a username and password.") }
                    else { Text("Set an http://user:pass@host:port proxy on the Network tab, or turn this off.").foregroundStyle(Paint.bad) }
                }
                Toggle(isOn: $fields.portableCookies) {
                    Explained("Portable cookies", "Lets logins move with this profile to another Mac. Only cookies saved while this is on are portable, so turn it on before signing in.")
                }
                searchPicker("Default search engine", "A choice made inside the browser's own settings takes priority.")
            }
        } else {
            Panel("Search", footer: "Third-party cookies, the transparent proxy connection and portable cookies are CloakBrowser features. \(fields.engine.name) uses its own defaults.") {
                searchPicker("Search engine for warm-ups", "Warm-up sessions search here first.")
            }
        }
    }
}

private struct ExtensionsTab: View {
    @Binding var fields: ProfileFields

    var body: some View {
        let firefox = fields.engine == .aliasFirefox
        Panel("Extensions", note: firefox ? nil : "Unpacked Chrome extension folders, loaded every launch.") {
            if firefox {
                Text("Chrome extensions don't run in Firefox. Use a Chromium engine to load them.").foregroundStyle(Paint.text2)
            } else {
                StringListEditor(values: $fields.extensionPaths, placeholder: "/path/to/extension", addLabel: "Add Path", mono: true)
                HStack {
                    Text("Or pick the extension's folder").foregroundStyle(Paint.text2)
                    Spacer()
                    Button("Choose Folder…", systemImage: "folder") {
                        for path in askOpenPaths(folders: true) where !fields.extensionPaths.contains(path) { fields.extensionPaths.append(path) }
                    }
                    .controlSize(.small)
                }
            }
        }
        Panel("Launch arguments", note: "Extra \(firefox ? "Firefox" : "Chromium") switches. For advanced use; a wrong switch can stop the browser from starting.") {
            StringListEditor(values: $fields.launchArgs, placeholder: "--disable-features=Translate", addLabel: "Add Argument", mono: true)
        }
    }
}

private struct DataTab: View {
    @Environment(AppModel.self) private var model
    var profile: Profile
    var fields: ProfileFields
    var active: Bool
    @State private var busy = false
    @State private var preview: NSImage?

    private func exportCookies() {
        let safe = fields.name.replacing(#/[^\w.-]+/#, with: "_")
        guard let path = askSavePath(name: "\(safe)-cookies.json", types: ["json", "txt"]) else { return }
        busy = true
        Task {
            if await model.attempt({ try await model.api.exportCookies(profile.id, format: path.hasSuffix(".txt") ? "netscape" : "json", path: path) }) { model.notify("Cookies exported") }
            busy = false
        }
    }

    private func importCookies() {
        guard let path = askOpenPaths(types: ["json", "txt"]).first else { return }
        busy = true
        Task {
            await model.attempt {
                let (n, session) = try await model.api.importCookies(profile.id, path: path)
                model.notify("Imported \(plural(n, "cookie"))."
                             + (session > 0 ? " \(session == n ? "They are" : "\(session) of them are") session cookies, which last only while the browser is open: open the profile and import them there to keep them." : ""))
            }
            busy = false
        }
    }

    var body: some View {
        Panel("Browsing data") {
            LabeledContent {
                Button("Clear…", systemImage: "eraser") { model.sheet = .clear([profile.id]) }
            } label: { Explained("Clear history and data", "Choose what to remove: history, cookies, cache, passwords or saved tabs.") }
            LabeledContent {
                Button("Import…", systemImage: "square.and.arrow.down", action: importCookies).disabled(busy)
                Button("Export…", systemImage: "square.and.arrow.up", action: exportCookies).disabled(busy)
            } label: { Explained("Cookies", "JSON (Playwright or EditThisCookie) or Netscape cookies.txt.") }
            HStack(spacing: 8) {
                StackedField(title: "Data folder") {
                    Text(profile.userDataDir).font(.callout.monospaced()).foregroundStyle(Paint.text2).lineLimit(1).truncationMode(.middle).textSelection(.enabled).help(profile.userDataDir)
                }
                Spacer(minLength: 0)
                CopyButton(text: profile.userDataDir, what: "folder path")
            }
        }
        if let preview, !active {
            Panel("Last preview") {
                Image(nsImage: preview).resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                    .accessibilityLabel("Last screenshot of \(fields.name)")
            }
        }
        Panel("Profile") {
            LabeledContent {
                Button("Clone", systemImage: "plus.square.on.square") { model.clone(profile.id) }
            } label: { Explained("Clone profile", "Copies the saved settings into a new profile with a new seed and empty browser data.") }
            LabeledContent {
                Button("Delete…", systemImage: "trash", role: .destructive) { model.deleting = [profile.id] }
            } label: { Explained("Delete profile", "Its browser data goes to the Trash, so you can still recover it.") }
        }
        .task(id: "\(profile.id)-\(active)-\(model.sheet == nil)") {       // again after Clear, which may have removed it
            preview = nil
            guard !active, let url = try? await model.api.preview(profile.id), let comma = url.firstIndex(of: ","),
                  let data = Data(base64Encoded: String(url[url.index(after: comma)...])) else { return }
            preview = NSImage(data: data)
        }
    }
}

/// Lays views out in a line, wrapping to the next when they don't fit.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 6

    private func place(_ subviews: Subviews, width: CGFloat) -> (size: CGSize, origins: [CGPoint]) {
        var origins: [CGPoint] = []
        var x: CGFloat = 0, y: CGFloat = 0, lineHeight: CGFloat = 0, widest: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > 0, x + s.width > width { x = 0; y += lineHeight + lineSpacing; lineHeight = 0 }
            origins.append(CGPoint(x: x, y: y))
            x += s.width + spacing
            lineHeight = max(lineHeight, s.height)
            widest = max(widest, x - spacing)
        }
        return (CGSize(width: widest, height: y + lineHeight), origins)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        place(subviews, width: proposal.width ?? .infinity).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let origins = place(subviews, width: bounds.width).origins
        for (v, o) in zip(subviews, origins) { v.place(at: CGPoint(x: bounds.minX + o.x, y: bounds.minY + o.y), proposal: .unspecified) }
    }
}
