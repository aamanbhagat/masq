import Foundation

// The core's data, as it travels between the core and the app. Field names on the wire are snake_case.

/// The browser a profile runs on. CloakBrowser and Clearcote need license keys; the AliasMode engines are free.
public enum Engine: String, Codable, CaseIterable, Identifiable, Sendable {
    case cloak
    case aliasChromium = "aliasmode-chromium"
    case aliasFirefox = "aliasmode-firefox"
    case clearcote

    public var id: String { rawValue }
    public var name: String {
        switch self {
        case .cloak: "CloakBrowser"
        case .aliasChromium: "AliasMode Chromium"
        case .aliasFirefox: "AliasMode Firefox"
        case .clearcote: "Clearcote"
        }
    }
    public var short: String {
        switch self {
        case .cloak: "CloakBrowser"
        case .aliasChromium: "AM Chromium"
        case .aliasFirefox: "AM Firefox"
        case .clearcote: "Clearcote"
        }
    }
    public var family: String { self == .aliasFirefox ? "Firefox" : "Chromium" }
    /// Masq downloads this engine itself (Settings, Browsers).
    public var isAliasMode: Bool { self == .aliasChromium || self == .aliasFirefox }
    /// Sync, recording and element picking drive the browser over CDP, which Firefox doesn't have.
    public var hasCDP: Bool { self != .aliasFirefox }
    /// Clearcote takes the screen from the seed, so a profile's own screen size does nothing there.
    public var screenFromSeed: Bool { self == .clearcote }
}

public struct Tag: Codable, Hashable, Sendable {
    public var tag: String
    public var color: String
    public init(tag: String, color: String) { self.tag = tag; self.color = color }
}

public enum GPUMode: String, Codable, Sendable { case auto, custom }
public enum HumanPreset: String, Codable, Sendable { case normal = "default", careful }

/// What a profile is set to. `Profile` adds what the core keeps about it.
public struct ProfileFields: Codable, Hashable, Sendable {
    public var name: String
    public var engine: Engine
    public var groupId: String?
    public var fingerprintSeed: Int
    public var proxy: String
    public var timezone: String
    public var locale: String
    public var geoip: Bool
    public var screenW: Int
    public var screenH: Int
    public var gpuMode: GPUMode
    public var gpuVendor: String
    public var gpuRenderer: String
    public var humanize: Bool
    public var humanPreset: HumanPreset
    public var autoLaunch: Bool
    public var capturePreview: Bool
    public var restoreTabs: Bool
    public var allow3pCookies: Bool
    public var transparentProxy: Bool
    public var portableCookies: Bool
    public var searchEngine: String
    public var tags: [Tag]
    public var extensionPaths: [String]
    public var launchArgs: [String]
    public var startUrls: [String]
    public var notes: String

    enum CodingKeys: String, CodingKey {
        case name, engine, proxy, timezone, locale, geoip, humanize, tags, notes
        case groupId = "group_id", fingerprintSeed = "fingerprint_seed", screenW = "screen_w", screenH = "screen_h"
        case gpuMode = "gpu_mode", gpuVendor = "gpu_vendor", gpuRenderer = "gpu_renderer", humanPreset = "human_preset"
        case autoLaunch = "auto_launch", capturePreview = "capture_preview", restoreTabs = "restore_tabs"
        case allow3pCookies = "allow_3p_cookies", transparentProxy = "transparent_proxy", portableCookies = "portable_cookies"
        case searchEngine = "search_engine", extensionPaths = "extension_paths", launchArgs = "launch_args", startUrls = "start_urls"
    }

    public var seedValid: Bool { (10000...99999).contains(fingerprintSeed) }
    /// CloakBrowser's transparent proxy mode only works through an http:// proxy with a login.
    public var transparentProxyValid: Bool {
        engine != .cloak || !transparentProxy || (proxy.trimmed.lowercased().hasPrefix("http://") && proxy.contains("@"))
    }
}

@dynamicMemberLookup
public struct Profile: Decodable, Hashable, Identifiable, Sendable {
    public var id: String
    public var fields: ProfileFields
    public var userDataDir: String
    public var lastLaunchedAt: String?

    enum CodingKeys: String, CodingKey { case id, userDataDir = "user_data_dir", lastLaunchedAt = "last_launched_at" }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        userDataDir = try c.decode(String.self, forKey: .userDataDir)
        lastLaunchedAt = try c.decodeIfPresent(String.self, forKey: .lastLaunchedAt)
        fields = try ProfileFields(from: decoder)
    }

    public subscript<T>(dynamicMember path: KeyPath<ProfileFields, T>) -> T { fields[keyPath: path] }
}

public struct Group: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var color: String
}

public enum BrowserState: String, Codable, Sendable {
    case starting, running, stopping, stopped, error
    /// Open, or on its way to or from being open.
    public var isActive: Bool { self == .starting || self == .running || self == .stopping }
    public var label: String {
        switch self {
        case .starting: "Starting"
        case .running: "Running"
        case .stopping: "Stopping"
        case .stopped: "Not running"
        case .error: "Failed to start"
        }
    }
}

public struct StatusInfo: Decodable, Hashable, Sendable {
    public var id: String
    public var status: BrowserState
    public var cdpWs: String?
    public var error: String?
    /// The masked license key the running browser holds.
    public var licenseKey: String?
    /// What a starting browser is doing, such as downloading its engine.
    public var progress: String?

    enum CodingKeys: String, CodingKey { case id, status, error, progress, cdpWs = "cdp_ws", licenseKey = "license_key" }
}

public struct AppSettings: Codable, Hashable, Sendable {
    /// Each open CloakBrowser profile uses one key, so this is also how many can run at once.
    public var licenseKeys: [String]
    public var releaseChannel: String
    public var clearcoteKeys: [String]
    public var pythonPath: String
    public var apiEnabled: Bool
    public var apiPort: Int
    public var apiToken: String
    /// Values every flow can read as `globals.name`.
    public var globalVars: [String: String]

    enum CodingKeys: String, CodingKey {
        case licenseKeys = "license_keys", releaseChannel = "release_channel", clearcoteKeys = "clearcote_keys", pythonPath = "python_path"
        case apiEnabled = "api_enabled", apiPort = "api_port", apiToken = "api_token", globalVars = "global_vars"
    }
}

/// One license key's check. `valid` is nil when it couldn't be checked; `used` and `limit` are a Clearcote key's seats.
public struct KeyStatus: Decodable, Hashable, Sendable {
    public var plan: String?
    public var valid: Bool?
    public var used: Int?
    public var limit: Int?
    public var reason: String?
}

public struct RuntimeInfo: Decodable, Hashable, Sendable {
    public var wrapperVersion: String?
    public var binaryVersion: String?
    public var licensePlan: String?
    public var licenseValid: Bool?
    /// One entry per saved CloakBrowser key, in Settings order. Absent when none are saved.
    public var licenses: [KeyStatus]?
    public var clearcoteLicenses: [KeyStatus]?

    enum CodingKeys: String, CodingKey {
        case licenses, wrapperVersion = "wrapper_version", binaryVersion = "binary_version", licensePlan = "license_plan"
        case licenseValid = "license_valid", clearcoteLicenses = "clearcote_licenses"
    }
}

/// An AliasMode engine's install state on this Mac.
public struct EngineInfo: Decodable, Hashable, Sendable {
    public var version: String
    public var size: Double
    public var supported: Bool
    public var installed: Bool
    /// The only screen sizes this engine can show to sites, as [width, height]; nil when it takes any size.
    public var screens: [[Int]]?
}

public struct ProxyResult: Decodable, Hashable, Sendable {
    public var ip: String
    public var timezone: String?
    public var locale: String?
    public var latencyMs: Double
    enum CodingKeys: String, CodingKey { case ip, timezone, locale, latencyMs = "latency_ms" }
}

public enum ClearCategory: String, Codable, CaseIterable, Sendable {
    case history, cookies, cache, passwords, session, everything
}

public struct BulkSpec: Encodable, Sendable {
    public var count: Int
    public var namePrefix: String
    public var proxies: [String]
    public var groupId: String?
    public var templateId: String?
    public init(count: Int, namePrefix: String, proxies: [String], groupId: String?, templateId: String?) {
        self.count = count; self.namePrefix = namePrefix; self.proxies = proxies; self.groupId = groupId; self.templateId = templateId
    }
    enum CodingKeys: String, CodingKey { case count, proxies, namePrefix = "name_prefix", groupId = "group_id", templateId = "template_id" }
}

// MARK: Warm-up

public enum WarmupState: String, Codable, Sendable {
    case active, paused, done, stopped
    public var label: String {
        switch self {
        case .active: "Warming up"
        case .paused: "Paused"
        case .done: "Finished"
        case .stopped: "Stopped"
        }
    }
}

public struct WarmupSession: Decodable, Hashable, Sendable {
    public enum State: String, Codable, Sendable {
        case pending, running, done, missed, failed
        public var label: String {
            switch self {
            case .pending: "Planned"
            case .running: "Running now"
            case .done: "Done"
            case .missed: "Skipped"
            case .failed: "Didn't finish"
            }
        }
    }
    public var at: String
    public var minutes: Double
    public var day: Int
    public var state: State
    public var note: String?
}

public struct WarmupLogEntry: Decodable, Hashable, Sendable {
    public var t: String
    public var kind: String
    public var url: String?
    public var title: String?
    public var detail: String?
}

public struct Warmup: Decodable, Hashable, Sendable {
    public struct Persona: Decodable, Hashable, Sendable {
        public var chronotype: String?
        public var wpm: Double?
    }
    public var profileId: String
    public var state: WarmupState
    public var days: Int
    public var timezone: String
    public var locale: String
    public var ip: String?
    public var persona: Persona
    public var sessions: [WarmupSession]
    public var log: [WarmupLogEntry]
    public var reason: String?

    enum CodingKeys: String, CodingKey { case state, days, timezone, locale, ip, persona, sessions, log, reason, profileId = "profile_id" }

    /// Still has sessions to run.
    public var isOpen: Bool { state == .active || state == .paused }
    /// The session that is running, or the next one planned.
    public var next: WarmupSession? { sessions.first { $0.state == .pending || $0.state == .running } }
}

// MARK: Sync

public struct SyncState: Decodable, Hashable, Sendable {
    public struct Follower: Decodable, Hashable, Sendable {
        public var id: String
        public var active: Bool
    }
    public var leader: String
    public var followers: [Follower]
}

// MARK: Runs and schedules

public enum ItemStatus: String, Codable, Sendable {
    case queued, starting, running, paused, ok, failed, stopped
    public var label: String {
        switch self {
        case .queued: "Waiting"
        case .starting: "Opening"
        case .running: "Running"
        case .paused: "Paused"
        case .ok: "Done"
        case .failed: "Failed"
        case .stopped: "Stopped"
        }
    }
    public var isOver: Bool { self == .ok || self == .failed || self == .stopped }
}

public enum RunStatus: String, Codable, Sendable { case running, done, stopped, interrupted }

public struct RunError: Decodable, Hashable, Sendable {
    public var message: String
    public var step: String?
}

public struct RunLogLine: Decodable, Hashable, Sendable {
    public var at: String
    public var level: String
    public var message: String
    public var step: String?
}

public struct RunItem: Decodable, Hashable, Sendable {
    public var profileId: String
    public var profileName: String
    public var status: ItemStatus
    public var note: String?
    public var error: RunError?
    public var startedAt: String?
    public var step: String?
    public var stepsRun: Int
    public var log: [RunLogLine]
    public var outputs: JSONObject?
    public var screenshot: String?

    enum CodingKeys: String, CodingKey {
        case status, note, error, step, log, outputs, screenshot
        case profileId = "profile_id", profileName = "profile_name", startedAt = "started_at", stepsRun = "steps_run"
    }
}

public struct Run: Decodable, Hashable, Sendable {
    public var id: String
    public var status: RunStatus
    public var items: [RunItem]
}

/// What looking for a step's element in an open browser found.
public struct ElementTest: Decodable, Hashable, Sendable {
    public enum Level: Sendable { case good, caution, bad }
    public var found: Bool
    public var matches: Int?
    public var hidden: Bool?
    /// Which way of finding it worked, from 1, out of `ways`.
    public var way: Int?
    public var ways: Int?
    public var title: String?
    public var url: String?
    public var reason: String?
    /// Found (or looked for) by a picture: every place it matched as [x, y, w, h] in the window's CSS pixels,
    /// in reading order, which of them a run uses (from 1), and a small copy of the window (`shot`, JPEG) `view` wide.
    public var picture: Bool?
    public var boxes: [[Double]]?
    public var chosen: Int?
    public var shot: String?
    public var view: [Double]?
    public var message: String?

    /// The result in a sentence or two, and how good the news is.
    public var verdict: (text: String, level: Level) {
        guard found else {
            switch reason {
            case "variable": return ("This element uses a variable, which has a value only while the flow runs.", .caution)
            case "no_page": return ("That browser has no page open.", .bad)
            case "empty": return ("Say how to find the element first.", .caution)
            case "picture": return (message ?? "The picture can't be used.", .bad)
            case "nth": return ("Only \(matches ?? 0) \(matches == 1 ? "place looks" : "places look") like the picture, but number \(chosen ?? 1) is chosen. Choose one below.", .bad)
            default:
                let page = [title, url].compactMap { $0 }.first { !$0.isEmpty } ?? "the page in front"
                return ("Not found on \(page.count > 60 ? String(page.prefix(57)) + "…" : page).", .bad)
            }
        }
        let n = matches ?? 1, first = way ?? 1
        if picture == true {
            var text = n == 1 ? "Found by its picture. It is outlined in the browser for a few seconds."
                : "\(n) places look like the picture; a run uses number \(chosen ?? 1), outlined in the browser. Click another below to use it instead."
            if first > 1 { text += " The ways before it found nothing." }
            return (text, n > 1 || first > 1 ? .caution : .good)
        }
        var text = hidden == true ? "It is in the page, but it isn't showing right now."
            : n == 1 ? "Found. It is outlined in the browser for a few seconds."
            : "\(n) elements match, and a run uses the first. That one is outlined in the browser."
        if first > 1 { text += " Way \(first) of finding it worked; \(first == 2 ? "the first found" : "the ones before it found") nothing." }
        return (text, hidden == true || n > 1 || first > 1 ? .caution : .good)
    }
}

/// Something to tell the person about a run while they are elsewhere.
public struct RunNews: Hashable, Sendable {
    public var id: String
    public var title: String
    public var body: String
}

/// Works out the news from one look at the runs to the next: a run seen in progress that has since ended by itself,
/// and a profile's part of a run that has stopped for the person (a bot check, or a Pause step with a message).
/// A run the person stopped, a pause they pressed, and runs that had ended before the first look are not news.
public struct RunWatch: Sendable {
    private var running: Set<String> = []
    private var told: Set<String> = []          // ended runs and waiting parts already reported

    public init() {}

    public mutating func news(_ runs: [RunSummary]) -> [RunNews] {
        var out: [RunNews] = []
        for run in runs {
            let name = run.flowName.flatMap { $0.isEmpty ? nil : $0 } ?? "A flow"
            if run.status == .running {
                if !told.contains(run.id) { running.insert(run.id) }
                for item in run.items {
                    let key = "\(run.id):\(item.profileId)", note = item.note ?? ""
                    if item.status == .paused, note.hasPrefix("A bot check") || note.hasPrefix("Paused: ") {
                        if told.insert(key).inserted { out.append(RunNews(id: key, title: "\(name) is waiting for you", body: "\(item.profileName): \(note)")) }
                    } else {
                        told.remove(key)
                    }
                }
            } else if running.remove(run.id) != nil, run.status == .done, told.insert(run.id).inserted {
                let failed = run.items.filter { $0.status == .failed }, done = run.items.filter { $0.status == .ok }.count
                if failed.isEmpty {
                    out.append(RunNews(id: run.id, title: "\(name) finished", body: run.items.count == 1 ? "\(run.items[0].profileName): done." : "All \(run.items.count) profiles done."))
                } else {
                    let first = "\(failed[0].profileName): \(failed[0].error ?? "it failed.")"
                    out.append(RunNews(id: run.id, title: "\(name) finished with \(failed.count == 1 ? "a failure" : "\(failed.count) failures")",
                                       body: run.items.count == 1 ? first : "\(done) of \(run.items.count) done. \(first)"))
                }
            }
        }
        return out
    }
}

public struct RunSummary: Decodable, Hashable, Identifiable, Sendable {
    public struct Item: Decodable, Hashable, Sendable {
        public var profileId: String
        public var profileName: String
        public var status: ItemStatus
        public var note: String?
        public var error: String?
        enum CodingKeys: String, CodingKey { case status, note, error, profileId = "profile_id", profileName = "profile_name" }
    }
    public var id: String
    public var flowName: String?
    public var trigger: String
    public var startedAt: String
    public var status: RunStatus
    public var items: [Item]

    enum CodingKeys: String, CodingKey { case id, trigger, status, items, startedAt = "started_at", flowName = "flow_name" }
}

/// When a schedule starts its flow.
public enum Rule: Codable, Hashable, Sendable {
    case once(at: String)
    case every(minutes: Int)
    /// `days` are 0 (Monday) to 6; none means every day.
    case daily(time: String, days: [Int])

    enum CodingKeys: String, CodingKey { case kind, at, minutes, time, days }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "once": self = .once(at: try c.decode(String.self, forKey: .at))
        case "every": self = .every(minutes: try c.decode(Int.self, forKey: .minutes))
        default: self = .daily(time: try c.decode(String.self, forKey: .time), days: try c.decodeIfPresent([Int].self, forKey: .days) ?? [])
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .once(let at): try c.encode("once", forKey: .kind); try c.encode(at, forKey: .at)
        case .every(let minutes): try c.encode("every", forKey: .kind); try c.encode(minutes, forKey: .minutes)
        case .daily(let time, let days): try c.encode("daily", forKey: .kind); try c.encode(time, forKey: .time); try c.encode(days, forKey: .days)
        }
    }
}

public struct Schedule: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var flowId: String
    public var profileIds: [String]
    public var rule: Rule
    public var enabled: Bool
    public var concurrency: Int
    public var lastRun: String?
    public var next: String?
    public var note: String?

    public init(flowId: String) {
        id = ""; self.flowId = flowId; profileIds = []; rule = .daily(time: "09:00", days: []); enabled = true; concurrency = 3
    }

    enum CodingKeys: String, CodingKey { case id, rule, enabled, concurrency, next, note, flowId = "flow_id", profileIds = "profile_ids", lastRun = "last_run" }
}

/// One thing a running flow reported, for one profile of one run.
public struct FlowEvent: Decodable, Sendable {
    public struct Body: Decodable, Sendable {
        public var t: String
        public var step: String?
        public var status: String?
        /// What went wrong: a step's message, or for a whole run (`done`) its error's message (the runner sends that
        /// one as an object with a type, a message and a step).
        public var error: String?
        public var level: String?
        public var message: String?
        public var reason: String?
        public var changed: JSONObject?

        enum CodingKeys: String, CodingKey { case t, step, status, error, level, message, reason, changed }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            t = try c.decode(String.self, forKey: .t)
            step = try c.decodeIfPresent(String.self, forKey: .step)
            status = try c.decodeIfPresent(String.self, forKey: .status)
            let e = try c.decodeIfPresent(JSONValue.self, forKey: .error)
            error = e?.string ?? e?["message"]?.string
            level = try c.decodeIfPresent(String.self, forKey: .level)
            message = try c.decodeIfPresent(String.self, forKey: .message)
            reason = try c.decodeIfPresent(String.self, forKey: .reason)
            changed = try c.decodeIfPresent(JSONObject.self, forKey: .changed)
        }
    }
    public var run: String
    public var profile: String
    public var event: Body
}

/// One edit the recorder made to the steps being recorded.
public struct RecordedEdit: Decodable, Sendable {
    public struct Body: Decodable, Sendable {
        public var op: String
        public var step: Step?
        public var id: String?
        public var p: JSONObject?
        public var `var`: FlowVar?
    }
    public var profile: String
    public var event: Body
}

public struct RunRequest: Encodable, Sendable {
    public var flow: Flow
    public var profileIds: [String]
    public var concurrency: Int
    public var fromStep: String?
    public var mode: String?
    public var keepOpen: Bool

    public init(flow: Flow, profileIds: [String], concurrency: Int, fromStep: String?, stepMode: Bool, keepOpen: Bool) {
        self.flow = flow; self.profileIds = profileIds; self.concurrency = concurrency; self.fromStep = fromStep
        mode = stepMode ? "step" : nil; self.keepOpen = keepOpen
    }
    enum CodingKeys: String, CodingKey { case flow, concurrency, mode, profileIds = "profile_ids", fromStep = "from_step", keepOpen = "keep_open" }
}

public struct FlowProblem: Decodable, Hashable, Sendable {
    public var step: String?
    public var message: String
}

/// What one profile holds for a flow: its row on the Data tab, and values the flow stored on earlier runs.
public struct ProfileFlowData: Decodable, Hashable, Sendable {
    public var vars: JSONObject
    public var store: JSONObject
}

public let tagColors = ["#7c6cf6", "#5fb85f", "#d9a63a", "#d0624f", "#6aaed6", "#9b5de5", "#e08a3c", "#d3649b"]

extension String {
    public var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
