import MasqKit
import SwiftUI

/// The Settings window (⌘,): license keys, browsers and the local API. Nothing is kept until Save is pressed. The edits
/// live in the app's model, so ⌘S and Revert reach them while this window is in front, and closing it or quitting asks.
public struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.appearsActive) private var active
    @State private var tab = "licenses"
    @AppStorage("masq.appearance") private var appearance = "system"

    public init() {}

    public var body: some View {
        @Bindable var model = model
        VStack(spacing: 0) {
            if let s = Binding($model.settingsDraft) {
                Segmented(selection: $tab, options: [("licenses", "Licenses"), ("browsers", "Browsers"), ("api", "Automation API")])
                    .frame(width: 400).padding(.top, 18).padding(.bottom, 2)
                FormPage {
                    switch tab {
                    case "browsers": BrowserSettings(settings: s)
                    case "api": APISettings(settings: s)
                    default: LicenseSettings(settings: s, saved: model.settingsSaved)
                    }
                }
                SaveBar(text: model.settingsDirty ? "Unsaved changes" : "No unsaved changes", error: model.settingsError, saving: model.savingSettings,
                        canSave: model.settingsDirty, onRevert: model.revertSettings, onSave: { Task { _ = await model.saveSettings() } })
            } else if let error = model.settingsError {
                InlineNotice(.error, error).padding(24)
                Spacer()
            } else {
                ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(width: 700, height: 620)
        .background(Paint.canvas)
        .masqChrome()
        .preferredColorScheme(appearance == "light" ? .light : appearance == "dark" ? .dark : nil)
        .background(CloseGuard(register: { model.settingsWindow = $0 }) { close in
            // With unsaved settings the window stays, and the question about them decides.
            guard model.settingsDirty else { return true }
            model.settingsPending = close
            return false
        })
        .alert("Save changes to Settings?", isPresented: Binding(get: { model.settingsPending != nil }, set: { if !$0 { model.settingsPending = nil } })) {
            Button("Save") {
                let next = model.settingsPending
                Task { if await model.saveSettings() { next?() } }
            }
            Button("Don’t Save", role: .destructive) {
                let next = model.settingsPending
                model.revertSettings()
                next?()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your edits haven't been saved. If you don't save, they're lost.")
        }
        .onChange(of: active, initial: true) { _, now in model.settingsInFront = now }
        .onDisappear { model.settingsInFront = false }
        .task { await model.loadSettings() }
    }
}

private struct LicenseSettings: View {
    @Environment(AppModel.self) private var model
    @Binding var settings: AppSettings
    var saved: AppSettings?

    var body: some View {
        let n = settings.licenseKeys.count, cc = settings.clearcoteKeys.count
        Panel("CloakBrowser keys", note: n > 0 ? "\(plural(n, "key")). Each open CloakBrowser profile uses one, so up to \(n) can run at the same time. AliasMode profiles need none."
                : "Add a CloakBrowser key to launch CloakBrowser profiles. Each open one uses one key. AliasMode profiles need none. Without a key here, Masq uses ~/.cloakbrowser/license.key or the CLOAKBROWSER_LICENSE_KEY variable.") {
            KeyList(keys: $settings.licenseKeys, savedKeys: saved?.licenseKeys ?? [], licenses: model.info?.licenses, prompt: "Paste a key, or several at once")
        }
        Panel("Clearcote keys", note: cc > 0 ? "\(plural(cc, "key")). Each open Clearcote profile takes a seat: one per free key, the plan's number on Pro. When a key is busy on another computer, the next one is used."
                : "Clearcote profiles need a key from clearcotelabs.com. A free key (sign in with GitHub) opens one Clearcote profile at a time; Pro opens up to 250.") {
            KeyList(keys: $settings.clearcoteKeys, savedKeys: saved?.clearcoteKeys ?? [], licenses: model.info?.clearcoteLicenses, prompt: "Paste a cc_lic_ key, or several at once")
        }
    }
}

/// A pool of license keys: each admits one browser at a time (or its plan's seats, for Clearcote).
private struct KeyList: View {
    @Environment(AppModel.self) private var model
    @Binding var keys: [String]
    var savedKeys: [String]
    var licenses: [KeyStatus]?
    var prompt: String
    @State private var adding = ""
    @State private var show = false

    /// The profiles holding each key right now, by the key as the core masks it.
    private var holders: [String: [String]] {
        var out: [String: [String]] = [:]
        for st in model.statuses.values where st.status.isActive {
            if let key = st.licenseKey { out[key, default: []].append(model.profile(st.id)?.name ?? "a profile") }
        }
        return out
    }

    /// Several keys pasted at once, separated by new lines, spaces or commas, are all added.
    private func add() {
        for key in adding.split(whereSeparator: { $0.isWhitespace || $0 == "," || $0 == ";" }).map(String.init) where !keys.contains(key) { keys.append(key) }
        adding = ""
    }

    var body: some View {
        let holders = holders
        ForEach(Array(keys.enumerated()), id: \.element) { i, key in
            let at = savedKeys.firstIndex(of: key)
            let lic = at.flatMap { licenses?.indices.contains($0) == true ? licenses?[$0] : nil }
            let holder = holders[maskKey(key)]?.joined(separator: ", ")
            HStack(spacing: 10) {
                Text("\(i + 1)").foregroundStyle(Paint.text3).monospacedDigit().frame(width: 16, alignment: .trailing)
                Text(show ? key : maskKey(key)).font(.body.monospaced()).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                Spacer(minLength: 4)
                if let valid = lic?.valid {
                    Pill(text: valid ? (lic?.plan ?? "Valid").capitalized : "Invalid", color: valid ? Paint.good : Paint.bad, fill: valid ? Paint.goodSoft : Paint.badSoft)
                } else {
                    Text(at != nil ? "Not checked" : "Checked when saved").font(.callout).foregroundStyle(Paint.text2).help(lic?.reason ?? "")
                }
                if let limit = lic?.limit, limit > 1 { Text("\(lic?.used ?? 0) of \(limit) seats").font(.callout).foregroundStyle(Paint.text2) }
                Text(holder.map { "In use by \($0)" } ?? (lic?.valid == false ? "Skipped" : lic?.limit.map { (lic?.used ?? 0) >= $0 } == true ? "In use elsewhere" : "Available"))
                    .font(.callout).foregroundStyle(holder == nil ? Paint.text2 : Paint.text).lineLimit(1).frame(width: 130, alignment: .trailing).help(holder ?? "")
                Button { keys.removeAll { $0 == key } } label: { Image(systemName: "minus.circle") }.buttonStyle(.icon).accessibilityLabel("Remove key \(i + 1)").help("Remove key \(i + 1)")
            }
        }
        HStack {
            SwiftUI.Group {
                if show { TextField("Add license keys", text: $adding, prompt: Text(keys.isEmpty ? prompt : "Paste another key")) }
                else { SecureField("Add license keys", text: $adding, prompt: Text(keys.isEmpty ? prompt : "Paste another key")) }
            }
            .labelsHidden().textFieldStyle(.plain).font(.body.monospaced()).autocorrectionDisabled().onSubmit(add)
            Button { show.toggle() } label: { Image(systemName: show ? "eye.slash" : "eye") }.buttonStyle(.icon)
                .help(show ? "Hide keys" : "Show keys").accessibilityLabel(show ? "Hide keys" : "Show keys")
            Button("Add", systemImage: "plus", action: add).controlSize(.small).disabled(adding.trimmed.isEmpty)
        }
    }
}

private struct BrowserSettings: View {
    @Environment(AppModel.self) private var model
    @Binding var settings: AppSettings

    var body: some View {
        Panel("Browser engines", note: "AliasMode engines are free and open source (github.com/aliasmode). Every browser, the CloakBrowser wrapper and the Clearcote SDK update themselves when Masq starts, and every download is checked against its published SHA-256.") {
            ForEach([Engine.aliasChromium, .aliasFirefox]) { engine in
                let info = model.engines[engine.rawValue]
                LabeledContent {
                    if info?.installed == true {
                        Pill(text: "Ready", color: Paint.good, fill: Paint.goodSoft, symbol: "checkmark")
                    } else {
                        Button(model.installing == engine ? "Downloading…" : "Download", systemImage: "arrow.down.circle") { model.install(engine) }
                            .disabled(info?.supported != true || model.installing != nil)
                    }
                } label: {
                    Text("\(engine.name)  \(Text(info?.version ?? "").foregroundStyle(Paint.text2))")
                    Text(info.map { !$0.supported ? "Needs a Mac with Apple silicon" : $0.installed ? "Installed" : "Not downloaded yet, \(Int(($0.size / 1e6).rounded())) MB" } ?? "Checking…")
                }
            }
        }
        Panel("CloakBrowser", footer: model.info?.binaryVersion.map { "CloakBrowser \($0), wrapper \(model.info?.wrapperVersion ?? "unknown")" }) {
            LabeledContent {
                Dropdown("Release channel", selection: $settings.releaseChannel, current: settings.releaseChannel == "preview" ? "Preview" : "Stable", width: 160) {
                    Text("Stable").tag("stable")
                    Text("Preview").tag("preview")
                }
            } label: {
                Explained("Release channel", "Preview gets new browser builds first.")
            }
            StackedField(title: "Python interpreter", hint: "Only used by development builds that run without the bundled runner.") {
                TextField("Python interpreter", text: $settings.pythonPath).labelsHidden().font(.body.monospaced()).autocorrectionDisabled()
            }
        }
    }
}

private struct APISettings: View {
    @Environment(AppModel.self) private var model
    @Binding var settings: AppSettings
    var body: some View {
        let base = "http://127.0.0.1:\(settings.apiPort)"
        Panel(footer: "Start and stop profiles and run flows from your own scripts, then drive the browsers with Playwright or Puppeteer.") {
            Toggle(isOn: $settings.apiEnabled) {
                Explained("Turn on the local API", "Listens on 127.0.0.1 only. Profiles started while it's on expose a CDP endpoint.")
            }
            LabeledContent("Port") {
                TextField("Port", value: $settings.apiPort, format: .number.grouping(.never)).labelsHidden().frame(width: 100)
            }
            .disabled(!settings.apiEnabled)
            LabeledContent("Access token") {
                Text(settings.apiToken).font(.callout.monospaced()).lineLimit(1).truncationMode(.middle).textSelection(.enabled).frame(maxWidth: 280, alignment: .trailing)
                CopyButton(text: settings.apiToken, what: "token")
                Button { model.run { settings.apiToken = try await model.api.regenerateToken() } } label: { Image(systemName: "arrow.clockwise") }
                    .buttonStyle(.icon).help("Make a new token").accessibilityLabel("Make a new token")
            }
            .disabled(!settings.apiEnabled)
        }
        if settings.apiEnabled {
            Panel("Example") {
                Text(verbatim: """
                curl -H "Authorization: Bearer $TOKEN" \(base)/v1/profiles
                curl -X POST -H "Authorization: Bearer $TOKEN" \(base)/v1/profiles/<id>/start
                # returns {"cdp_ws": "ws://127.0.0.1:…", ...}
                # Playwright: p.chromium.connect_over_cdp(cdp_ws)
                curl -X POST -H "Authorization: Bearer $TOKEN" \(base)/v1/profiles/<id>/stop
                """)
                .font(.callout.monospaced()).foregroundStyle(Paint.text2).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}
