import AppKit
import MasqKit
import Observation
import SwiftUI

/// Ends typing in the window in front, so a number field's value counts before it is saved or left: such a field
/// takes what was typed only on Return or when it loses the keyboard, and pressing a button doesn't take it.
@MainActor func commitEditing() {
    if let w = NSApp.keyWindow, w.firstResponder is NSTextView { w.makeFirstResponder(nil) }
}

/// A group of profiles. (SwiftUI has a `Group` of its own.)
typealias ProfileGroup = MasqKit.Group

/// What the sidebar can show.
public enum SidebarItem: Hashable {
    case all, running, warming, ungrouped
    case group(String)
    case flows, scrapers
}

public enum EditorTab: String, CaseIterable, Identifiable {
    case identity, network, hardware, behavior, compatibility, extensions, warmup, data
    public var id: String { rawValue }
    var label: String { self == .warmup ? "Warm-up" : rawValue.capitalized }

    /// The tab a profile setting is on, by its name on the wire.
    static func of(_ key: String) -> EditorTab {
        switch key {
        case "proxy", "timezone", "locale", "geoip": .network
        case "screen_w", "screen_h", "gpu_mode", "gpu_vendor", "gpu_renderer": .hardware
        case "humanize", "human_preset", "auto_launch", "capture_preview", "restore_tabs", "start_urls": .behavior
        case "allow_3p_cookies", "transparent_proxy", "portable_cookies", "search_engine": .compatibility
        case "extension_paths", "launch_args": .extensions
        default: .identity
        }
    }
}

enum Sheet: Identifiable {
    case clear([String]), bulkCreate, group(ProfileGroup?), warmup([String]), sync([String]), proxy([String])
    var id: String {
        switch self {
        case .clear: "clear"
        case .bulkCreate: "bulk"
        case .group(let g): "group-\(g?.id ?? "new")"
        case .warmup: "warmup"
        case .sync: "sync"
        case .proxy: "proxy"
        }
    }
}

/// Browsers this Mac can have but doesn't yet, downloading: on a new Mac's first start the AliasMode engines, and
/// CloakBrowser or Clearcote once its license key is in. `done` of `total` bytes.
struct FirstSetup: Equatable {
    var done: Double
    var total: Double
    /// A server gave no size ahead, so `total` is partly a guess.
    var estimated = false
    var labels: [String] = []
    /// Why the download stopped, once it has.
    var error: String?
}

/// The order the profile list is in, when it isn't the order they were made in.
struct ProfileSort: Equatable {
    enum Key { case name, launched }
    var key: Key
    var ascending: Bool
}

struct Notice: Identifiable, Equatable {
    let id = UUID()
    var text: String
    var isError = false
}

/// The editable copy of the selected profile. `base` is what's saved.
struct ProfileDraft: Equatable {
    var id: String
    var base: ProfileFields
    var fields: ProfileFields

    var isDirty: Bool { fields != base }

    private static func object(_ f: ProfileFields) -> JSONObject { (try? JSONValue(encoding: f))?.object ?? [:] }

    /// The settings that differ from what's saved, by their names on the wire.
    var changed: [String] {
        if !isDirty { return [] }
        let a = Self.object(fields), b = Self.object(base)
        return Set(a.keys).union(b.keys).filter { a[$0] != b[$0] }.sorted()
    }

    /// Takes on a newer saved profile. Settings the user hasn't touched follow it (a bulk "move to group",
    /// a tag a warm-up added); edited ones keep the user's value.
    mutating func follow(_ saved: ProfileFields) {
        if saved == base { return }
        let was = Self.object(base), now = Self.object(saved)
        var mine = Self.object(fields)
        for key in Set(was.keys).union(now.keys) where mine[key] == was[key] { mine[key] = now[key] }
        base = saved
        fields = (try? JSONValue.object(mine).decode(ProfileFields.self)) ?? saved
    }
}

@MainActor @Observable
public final class AppModel {
    public let api: API
    public let flows: FlowModel

    // What the core holds.
    var profiles: [Profile] = []
    var groups: [ProfileGroup] = []
    var statuses: [String: StatusInfo] = [:]
    var warmups: [String: Warmup] = [:]
    var sync: SyncState?
    var info: RuntimeInfo?
    var infoLoaded = false
    /// Why the browser and key check couldn't be done, if it couldn't.
    var infoError: String?
    var enginesError: String?
    var clearcoteKeyCount = 0
    var engines: [String: EngineInfo] = [:]
    var installing: Engine?
    var loaded = false
    var coreStopped = false
    /// Set while a new Mac's first start downloads the browsers; the window shows the wait instead of the app.
    var firstSetup: FirstSetup?
    /// The core is downloading for `firstSetup`, so its progress counts. A report that arrives after the answer doesn't.
    @ObservationIgnored private var settingUp = false
    /// Settings gained a key while a download ran, so look again once it's done.
    @ObservationIgnored private var setupAgain = false

    // What the window shows.
    var sidebar: SidebarItem = .all
    /// The profile whose settings are open.
    var open: String?
    /// The rows ticked in the list.
    var selection: Set<String> = []
    var search = ""
    /// Set to put the cursor in the search field; the field clears it once it has.
    var searching = false
    var sort: ProfileSort?
    var tab: EditorTab = .identity
    var sheet: Sheet?
    var deleting: [String]?
    /// The profiles the user is being asked about giving new fingerprint seeds.
    var reseeding: [String]?
    var notice: Notice?
    /// What to do once the user has decided about unsaved changes.
    var pending: (() -> Void)?
    /// Set to put the cursor in the name field of a profile, flow or scraper just made; its page clears it once it has.
    var focusName = false

    // The Settings window's edits, kept here so Save, Revert and the questions about unsaved changes reach them.
    var settingsDraft: AppSettings?
    var settingsSaved: AppSettings?
    var settingsError: String?
    var savingSettings = false
    /// The Settings window is the one in front: Save and Revert mean its edits.
    var settingsInFront = false
    /// What to do once the user has decided about unsaved settings (closing that window, quitting).
    var settingsPending: (() -> Void)?
    var settingsDirty: Bool { settingsDraft != nil && settingsDraft != settingsSaved }
    /// The two windows, so Quit can bring forward the one with a question to ask.
    @ObservationIgnored weak var mainWindow: NSWindow?
    @ObservationIgnored weak var settingsWindow: NSWindow?

    private var lastTicked: String?
    var draft: ProfileDraft?
    var saving = false
    var saveError: String?
    private var shownUpdate = false

    public init(backend: Backend) {
        api = API(backend)
        flows = FlowModel(api: api)
        flows.app = self
    }

    // MARK: Start

    /// Loads everything and starts listening to the core. Returns when the first load is done.
    public func start() async {
        Task { for await event in api.backend.events { handle(event) } }
        Task { await prepare() }
        await attempt { try await self.reload() }
        loaded = true
        Task { await loadInfo() }
        Task { await loadEngines() }
        await attempt {
            self.statuses = Dictionary(try await self.api.statuses().map { ($0.id, $0) }, uniquingKeysWith: { $1 })
            try await self.loadWarmups()
            self.sync = try await self.api.syncState()
        }
        await flows.load()
        if let updates = try? await api.browserUpdates() { showUpdate(updates) }
    }

    private func handle(_ event: CoreEvent) {
        switch event.name {
        case "profile-status":
            guard let s = try? event.payload.decode(StatusInfo.self) else { return }
            statuses[s.id] = s
            if s.status == .error, let error = s.error { notify(error, error: true) }
            if s.status == .running { Task { await attempt { try await self.reload() } } }   // its "last launched" changed
        case "warmup-changed": Task { await attempt { try await self.loadWarmups() } }
        case "profiles-changed": Task { await attempt { try await self.reload() } }     // the core changed one itself (a warm-up's tag)
        case "sync-changed": sync = try? event.payload.decode(SyncState?.self)
        case "browsers-updated": showUpdate(event.payload)
        case "setup-progress":
            let p = event.payload
            if settingUp, let total = p["total"]?.number, total > 0 {
                firstSetup = FirstSetup(done: p["done"]?.number ?? 0, total: total, estimated: p["estimated"]?.bool ?? false,
                                        labels: p["labels"]?.array?.compactMap(\.string) ?? [])
            }
        case "core-exit": coreStopped = true
        default: flows.handle(event)
        }
    }

    /// Downloads the browsers this Mac is missing, showing the wait while it does: at every start (a new Mac's first,
    /// or one after a download stopped), after a license key is saved, and for Try Again. When nothing is missing the
    /// core answers at once and nothing shows.
    func prepare() async {
        if settingUp {
            setupAgain = true
            return
        }
        settingUp = true
        defer {
            if setupAgain, firstSetup?.error == nil {
                setupAgain = false
                Task { await prepare() }
            }
        }
        firstSetup?.error = nil
        do {
            _ = try await api.setup()
            settingUp = false
            if firstSetup != nil {
                firstSetup = nil
                notify("The browsers are ready")
                await loadEngines()
            }
        } catch {
            settingUp = false
            if firstSetup != nil {
                firstSetup?.error = error.localizedDescription
            } else {
                notify("Couldn't download the browsers: \(error.localizedDescription)", error: true)
            }
        }
    }

    /// Browsers update themselves at every start; say what changed, once.
    private func showUpdate(_ updates: JSONValue) {
        if shownUpdate || updates.isNull { return }
        shownUpdate = true
        if let n = updateNotice(updates) { notify(n.text, error: n.isError) }
        Task { await loadInfo(); await loadEngines() }
    }

    // MARK: Notices and errors

    func notify(_ text: String, error: Bool = false) {
        let n = Notice(text: text, isError: error)
        notice = n
        Task {
            try? await Task.sleep(for: .seconds(error ? 8 : 3))
            if notice?.id == n.id { notice = nil }
        }
    }

    /// Runs a request and shows what went wrong, if anything did.
    @discardableResult
    func attempt(_ work: @escaping () async throws -> Void) async -> Bool {
        do { try await work(); return true } catch { notify(error.localizedDescription, error: true); return false }
    }

    func run(_ work: @escaping () async throws -> Void) { Task { await attempt(work) } }

    // MARK: Loading

    func reload() async throws {
        async let ps = api.listProfiles(), gs = api.listGroups()
        (profiles, groups) = try await (ps, gs)
        let known = Set(profiles.map(\.id))
        selection = selection.intersection(known)
        if let id = open, !known.contains(id) { open = nil }
        syncDraft()
    }

    func loadInfo() async {
        do {
            info = try await api.runtimeInfo()
            infoError = nil
        } catch {
            info = nil
            infoError = error.localizedDescription
        }
        infoLoaded = true
        if let s = try? await api.getSettings() { clearcoteKeyCount = s.clearcoteKeys.count }
    }

    func loadWarmups() async throws {
        warmups = Dictionary(try await api.listWarmups().map { ($0.profileId, $0) }, uniquingKeysWith: { $1 })
    }

    func loadEngines() async {
        do {
            engines = try await api.listEngines()
            enginesError = nil
        } catch { enginesError = error.localizedDescription }
    }

    /// The only screen sizes a browser can show to sites, or nil when it takes any. AliasMode Firefox copies real Macs,
    /// so its runner reports the sizes those have; the list changes when that data is updated.
    func screenSizes(_ engine: Engine) -> [[Int]]? { engines[engine.rawValue]?.screens }
    /// Whether the profile's browser can show its screen size. Where it can't, sites see a screen the browser picked itself.
    func screenFits(_ f: ProfileFields) -> Bool { f.engine.screenFromSeed || screenSizes(f.engine)?.contains([f.screenW, f.screenH]) != false }

    func install(_ engine: Engine) {
        installing = engine
        Task {
            if await attempt({ try await self.api.installEngine(engine) }) { notify("\(engine.name) is ready") }
            installing = nil
            await loadEngines()
        }
    }

    // MARK: What's selected

    /// The profile being edited.
    var selected: Profile? { open.flatMap(profile) }
    /// The profiles a menu command acts on: the open one, or the ticked rows the list shows.
    var targets: [String] { open.map { [$0] } ?? ticked }
    /// The ticked rows the list shows now: one ticked and then hidden (it stopped, a search left it out) isn't acted on.
    var ticked: [String] { visible.map(\.id).filter(selection.contains) }
    /// The profile whose settings "Create Several" can copy: the open one, or the only ticked row.
    var template: Profile? { selected ?? (selection.count == 1 ? profile(selection.first!) : nil) }
    func profile(_ id: String) -> Profile? { profiles.first { $0.id == id } }
    func profiles(_ ids: [String]) -> [Profile] { profiles.filter { ids.contains($0.id) } }
    func name(_ id: String) -> String { profile(id)?.name ?? id }
    func group(_ id: String?) -> ProfileGroup? { groups.first { $0.id == id } }

    var runningIds: Set<String> { Set(statuses.values.filter { $0.status.isActive }.map(\.id)) }
    var warmingIds: Set<String> { Set(warmups.values.filter(\.isOpen).map(\.profileId)) }
    func isActive(_ id: String) -> Bool { statuses[id]?.status.isActive == true }

    func count(_ item: SidebarItem) -> Int {
        switch item {
        case .all: profiles.count
        case .running: runningIds.count
        case .warming: warmingIds.count
        case .ungrouped: profiles.filter { $0.groupId == nil }.count
        case .group(let id): profiles.filter { $0.groupId == id }.count
        case .flows: flows.plainFlows.count
        case .scrapers: flows.scrapers.count
        }
    }

    var listTitle: String {
        switch sidebar {
        case .all: "All profiles"
        case .running: "Running"
        case .warming: "Warming up"
        case .ungrouped: "Ungrouped"
        case .group(let id): group(id)?.name ?? "Group"
        case .flows: "Flows"
        case .scrapers: "Scrapers"
        }
    }

    /// The profiles the list shows: the sidebar's choice, narrowed by the search, in the chosen order.
    var visible: [Profile] {
        let q = search.trimmed.lowercased()
        let running = runningIds, warming = warmingIds
        let shown = profiles.filter { p in
            switch sidebar {
            case .running where !running.contains(p.id): return false
            case .warming where !warming.contains(p.id): return false
            case .ungrouped where p.groupId != nil: return false
            case .group(let id) where p.groupId != id: return false
            default: break
            }
            if q.isEmpty { return true }
            return p.name.lowercased().contains(q) || p.proxy.lowercased().contains(q) || p.notes.lowercased().contains(q)
                || p.tags.contains { $0.tag.lowercased().contains(q) }
        }
        guard let sort else { return shown }
        let sorted: [Profile]
        switch sort.key {
        case .name: sorted = shown.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        case .launched: sorted = shown.sorted { ($0.lastLaunchedAt ?? "") < ($1.lastLaunchedAt ?? "") }
        }
        return sort.ascending ? sorted : sorted.reversed()
    }

    /// A click on a column's heading: sort by it, then the other way, then back to the order profiles were made in.
    func sort(by key: ProfileSort.Key) {
        if sort?.key != key { sort = ProfileSort(key: key, ascending: key == .name) }
        else if sort?.ascending == (key == .name) { sort?.ascending.toggle() }
        else { sort = nil }
    }

    /// Keeps the draft in step with the selected profile as saved.
    private func syncDraft() {
        guard let p = selected else { draft = nil; return }
        if draft?.id == p.id { draft?.follow(p.fields) } else { draft = ProfileDraft(id: p.id, base: p.fields, fields: p.fields) }
    }

    // MARK: Unsaved changes

    /// Whichever editor is showing has edits that aren't saved.
    /// The Automations side of the window is showing (flows or scrapers), not profiles.
    var inAutomations: Bool { sidebar == .flows || sidebar == .scrapers }
    var dirty: Bool { inAutomations ? flows.dirty : draft?.isDirty == true }
    var dirtyName: String {
        let name = inAutomations ? flows.draft?.name : draft?.fields.name
        if let name, !name.trimmed.isEmpty { return name }
        return inAutomations ? (flows.draft?.isScraper == true ? "Untitled scraper" : "Untitled flow") : "Untitled profile"
    }

    /// Runs `action` now, or after the user decides what to do with unsaved changes.
    func guarded(_ action: @escaping () -> Void) {
        commitEditing()
        if dirty { pending = action } else { action() }
    }

    /// Save and Revert mean the window in front: Settings, or the profile or flow open in the main window.
    func saveCurrent() async -> Bool {
        if settingsInFront { return await saveSettings() }
        return inAutomations ? await flows.save() : await save()
    }
    func discardCurrent() {
        if settingsInFront { revertSettings() } else if inAutomations { flows.discard() } else { discard() }
    }

    // MARK: Settings

    /// What is stored. An open window with unsaved edits keeps them.
    func loadSettings() async {
        if settingsDirty { return }
        do {
            let s = try await api.getSettings()
            settingsDraft = s
            settingsSaved = s
            settingsError = nil
        } catch { settingsError = error.localizedDescription }
    }

    func saveSettings() async -> Bool {
        commitEditing()
        guard let s = settingsDraft, settingsDirty else { return true }
        savingSettings = true
        defer { savingSettings = false }
        do {
            let before = settingsSaved
            let kept = try await api.saveSettings(s)
            if !Set(kept.licenseKeys).subtracting(before?.licenseKeys ?? []).isEmpty
                || !Set(kept.clearcoteKeys).subtracting(before?.clearcoteKeys ?? []).isEmpty {
                Task { await prepare() }   // a new key: its browser downloads now, not at its first launch
            }
            settingsDraft = kept
            settingsSaved = kept
            settingsError = nil
            await loadInfo()
            notify("Settings saved")
            return true
        } catch {
            settingsError = error.localizedDescription
            // The core stores the settings before it starts the API on its port: a port it couldn't use doesn't mean
            // nothing was kept. Show what is stored now (the edits stay in the window), and the keys as they are.
            if let stored = try? await api.getSettings() { settingsSaved = stored }
            await loadInfo()
            return false
        }
    }

    func revertSettings() {
        settingsDraft = settingsSaved
        settingsError = nil
    }

    /// Opens a profile's settings.
    func openProfile(_ id: String) {
        if id == open { return }
        guarded {
            self.saveError = nil
            self.sidebar = self.inAutomations ? .all : self.sidebar
            self.open = id
            self.tab = .identity
            self.syncDraft()
        }
    }

    /// Goes back from a profile's settings to the list.
    func closeProfile() {
        guarded {
            self.saveError = nil
            self.open = nil
            self.syncDraft()
        }
    }

    /// A choice in the sidebar: shows that list, leaving whatever profile or flow was open.
    func show(_ item: SidebarItem) {
        if item == sidebar, open == nil, flows.selectedID == nil { return }
        guarded {
            self.flows.leave()
            if item != self.sidebar { self.selection = [] }
            self.sidebar = item
            self.saveError = nil
            self.open = nil
            self.syncDraft()
        }
    }

    /// Ticks or unticks a row. With Shift, every row between this one and the last one ticked follows it.
    func tick(_ id: String, range: Bool = false) {
        let ids = visible.map(\.id)
        let on = !selection.contains(id)
        if range, let last = lastTicked, let a = ids.firstIndex(of: last), let b = ids.firstIndex(of: id) {
            for other in ids[min(a, b)...max(a, b)] { if on { selection.insert(other) } else { selection.remove(other) } }
        } else if on { selection.insert(id) } else { selection.remove(id) }
        lastTicked = id
    }

    // MARK: Editing a profile

    var fields: Binding<ProfileFields>? {
        guard let draft else { return nil }
        return Binding(get: { self.draft?.fields ?? draft.fields }, set: { self.draft?.fields = $0; self.saveError = nil })
    }

    func save() async -> Bool {
        commitEditing()
        guard let d = draft, d.isDirty else { return true }
        if !d.fields.seedValid { tab = .identity; saveError = "The fingerprint seed must be from 10000 to 99999."; return false }
        if !d.fields.transparentProxyValid { tab = .compatibility; saveError = "Transparent proxy needs an http:// proxy with a username and password."; return false }
        if d.fields.name.trimmed.isEmpty { tab = .identity; saveError = "Give the profile a name."; return false }
        saving = true
        defer { saving = false }
        do {
            let p = try await api.updateProfile(d.id, d.fields)
            if let i = profiles.firstIndex(where: { $0.id == p.id }) { profiles[i] = p }
            if draft?.id == p.id { draft = ProfileDraft(id: p.id, base: p.fields, fields: p.fields) }
            saveError = nil
            notify("Changes saved")
            return true
        } catch {
            saveError = error.localizedDescription
            // The core's word on a setting goes with the tab that setting is on.
            let why = saveError ?? ""
            if why.localizedCaseInsensitiveContains("proxy") { tab = .network } else if why.contains("Screen resolution") { tab = .hardware }
            return false
        }
    }

    func discard() {
        if let base = draft?.base { draft?.fields = base }
        saveError = nil
    }

    // MARK: License keys

    var keys: KeyUsage? { keyUsage(info, statuses: statuses) }
    var clearcoteKeys: KeyUsage? { clearcoteUsage(info, statuses: statuses, profiles: profiles) }

    /// Why a profile on this engine can't launch right now, if it can't.
    func launchBlocked(_ engine: Engine) -> String? { launchBlock(engine)?.why }
    /// The same, in a button's few words.
    func launchBlockedLabel(_ engine: Engine) -> String? { launchBlock(engine)?.label }

    private func launchBlock(_ engine: Engine) -> (label: String, why: String)? {
        switch engine {
        case .cloak:
            guard let k = keys, k.free == 0 else { return nil }
            return k.valid == 0 ? ("No Valid Key", "None of your license keys are valid. Check them in Settings.")
                : ("No Free Key", "All \(plural(k.valid, "license key")) are in use. Stop a profile to launch another.")
        case .clearcote:
            if clearcoteKeyCount == 0 { return ("Needs a Key", "Add a Clearcote license key in Settings to launch Clearcote profiles.") }
            guard let k = clearcoteKeys else { return nil }
            if k.valid == 0 { return ("No Valid Key", "None of your Clearcote keys are valid. Check them in Settings.") }
            if k.free == 0 { return ("No Free Seat", "All \(k.valid) Clearcote key\(k.valid == 1 ? " is" : "s are") in use. Stop a Clearcote profile to launch another, or add a key in Settings.") }
            return nil
        default: return nil
        }
    }

    // MARK: Browsers

    func launch(_ ids: [String]) async {
        if ids.isEmpty { return }
        let errors: [(id: String, error: String)]
        do { errors = try await api.start(ids) } catch { notify(error.localizedDescription, error: true); return }
        if errors.isEmpty { return }
        // Group identical reasons ("All 4 license keys are in use") instead of repeating them per profile.
        var byReason: [(reason: String, names: [String])] = []
        for (id, error) in errors {
            if let i = byReason.firstIndex(where: { $0.reason == error }) { byReason[i].names.append(name(id)) } else { byReason.append((error, [name(id)])) }
        }
        let started = ids.count - errors.count
        let lines = byReason.map { $0.names.count == 1 ? "\($0.names[0]): \($0.reason)" : "\($0.names.count) profiles didn't launch: \($0.reason)" }
        notify((started > 0 && ids.count > 1 ? "Launched \(started) of \(ids.count).\n" : "") + lines.joined(separator: "\n"), error: true)
        if errors.contains(where: { $0.error.contains("license key") }) { await loadInfo() }
    }

    /// Saves the open profile first if it has edits, then launches it.
    func launchSelected() async {
        guard let p = selected else { return }
        if draft?.isDirty == true, !(await save()) { return }
        await launch([p.id])
    }

    func stop(_ ids: [String]) { run { try await self.api.stop(ids) } }
    func stopAll() { run { try await self.api.stopAll() } }

    // MARK: Making and removing profiles

    func createProfile() {
        guarded {
            self.run {
                var fields = try await self.api.defaultProfile()
                fields.name = "Profile \(self.profiles.count + 1)"
                if case .group(let id) = self.sidebar { fields.groupId = id }
                let p = try await self.api.createProfile(fields)
                self.profiles.append(p)
                if self.sidebar == .running || self.sidebar == .warming || self.inAutomations { self.sidebar = .all }
                self.flows.leave()
                self.search = ""
                self.open = p.id
                self.syncDraft()
                self.tab = .identity
                self.focusName = true
            }
        }
    }

    func clone(_ id: String) {
        guarded {
            self.run {
                let p = try await self.api.cloneProfile(id)
                self.profiles.append(p)
                if self.inAutomations { self.sidebar = .all }
                self.flows.leave()
                self.open = p.id
                self.tab = .identity
                self.syncDraft()
                self.notify("Created “\(p.name)” with a new fingerprint")
            }
        }
    }

    func delete(_ ids: [String]) {
        run {
            // They are deleted one by one, so one that fails may come after others already gone: the list shows what
            // is left either way (reload also lets go of the open page and ticks of deleted ones).
            var failure: Error?
            do { try await self.api.deleteProfiles(ids) } catch { failure = error }
            try await self.reload()
            if let failure { throw failure }
            self.notify(ids.count == 1 ? "Profile deleted" : "\(ids.count) profiles deleted")
        }
    }

    func move(_ ids: [String], toGroup groupId: String?) {
        run {
            try await self.api.setGroup(ids, groupId: groupId)
            try await self.reload()
            self.notify("Moved \(plural(ids.count, "profile"))")
        }
    }

    /// Gives profiles new proxies, saved at once, and says `done`. Only offered from the list, where no profile has unsaved edits open.
    func setProxies(_ proxies: [(id: String, proxy: String)], done: String) async throws {
        try await api.setProxies(proxies)
        try await reload()
        // A browser already open was started with the old proxy.
        notify(proxies.contains { isActive($0.id) } ? "\(done). Open browsers use it from their next launch." : done)
    }

    /// The profiles among these whose proxy login names a session, which is what a new session ID can be made for.
    func withProxySession(_ ids: [String]) -> [Profile] { profiles(ids).filter { hasProxySession($0.proxy) } }

    /// A fresh session ID in the proxy of each of these profiles that has one, so its provider gives it a new exit IP.
    func newProxySessions(_ ids: [String]) {
        let changed = withProxySession(ids).map { (id: $0.id, proxy: withNewProxySession($0.proxy)) }
        if changed.isEmpty { return notify("No session ID to change: \(ids.count == 1 ? "this profile's proxy has" : "these profiles' proxies have") none.", error: true) }
        let skipped = ids.count - changed.count
        run {
            try await self.setProxies(changed, done: "New session ID for \(plural(changed.count, "profile"))" + (skipped > 0 ? "; \(skipped) had none" : ""))
        }
    }

    /// Gives each of these profiles a new fingerprint seed, saved at once. Only offered from the list, where no profile has unsaved edits open.
    func reseed(_ ids: [String]) {
        run {
            try await self.api.reseed(ids)
            try await self.reload()
            self.notify(ids.count == 1 ? "“\(self.name(ids[0]))” has a new seed" : "\(ids.count) profiles have new seeds")
        }
    }

    /// Opens the sync sheet for these profiles, or says why it can't.
    func startSync(_ ids: [String]) {
        if ids.count < 2 { notify("Select at least two profiles to synchronize.", error: true) }
        else if sync != nil { notify("A sync is already running. Stop it first.", error: true) }
        else { sheet = .sync(ids) }
    }
}
