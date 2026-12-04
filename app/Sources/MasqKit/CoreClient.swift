import Foundation

/// Something the core announced on its own: a browser changed state, a run moved on.
public struct CoreEvent: Sendable {
    public var name: String
    public var payload: JSONValue
    public init(name: String, payload: JSONValue) { self.name = name; self.payload = payload }
}

public struct CoreError: LocalizedError, Sendable {
    public var message: String
    public init(_ message: String) { self.message = message }
    public var errorDescription: String? { message }
}

/// What answers the app's requests: the core process, or a stand-in when screens are drawn for review.
public protocol Backend: AnyObject, Sendable {
    func call(_ method: String, _ params: JSONObject) async throws -> JSONValue
    /// Everything the core announces, in order. Read by one listener.
    var events: AsyncStream<CoreEvent> { get }
}

/// The core, run as a child process. Requests and answers are JSON, one per line, over its stdin and stdout.
public final class CoreProcess: Backend, @unchecked Sendable {
    public let events: AsyncStream<CoreEvent>
    private let emit: AsyncStream<CoreEvent>.Continuation
    private let process = Process()
    private let input: FileHandle
    private let lock = NSLock()
    private var nextID = 1
    private var waiting: [Int: CheckedContinuation<JSONValue, Error>] = [:]
    private var buffer = Data()
    private var scanned = 0          // bytes at the start of `buffer` known to hold no newline
    private var stopped = false

    private struct Line: Decodable {
        var id: Int?
        var ok: Bool?
        var result: JSONValue?
        var error: String?
        var event: String?
        var payload: JSONValue?
    }

    /// The core next to the app's own program, or the one a source checkout built.
    public static func locate() -> URL? {
        let fm = FileManager.default
        if let path = ProcessInfo.processInfo.environment["MASQ_CORE"] { return URL(fileURLWithPath: path) }
        if let sibling = Bundle.main.executableURL?.deletingLastPathComponent().appendingPathComponent("masq-core"), fm.isExecutableFile(atPath: sibling.path) { return sibling }
        let dev = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../core/target/debug/masq-core").standardizedFileURL
        return fm.isExecutableFile(atPath: dev.path) ? dev : nil
    }

    public init(executable: URL, environment: [String: String]? = nil) throws {
        signal(SIGPIPE, SIG_IGN)   // a write to a core that has gone must fail, not end the app
        let stdin = Pipe(), stdout = Pipe()
        (events, emit) = AsyncStream<CoreEvent>.makeStream()
        input = stdin.fileHandleForWriting
        process.executableURL = executable
        process.standardInput = stdin
        process.standardOutput = stdout
        if let environment { process.environment = environment }
        stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                self?.ended()
            } else {
                self?.received(data)
            }
        }
        try process.run()
    }

    public func call(_ method: String, _ params: JSONObject = [:]) async throws -> JSONValue {
        try await withCheckedThrowingContinuation { cont in
            lock.lock()
            defer { lock.unlock() }
            if stopped { cont.resume(throwing: CoreError("Masq's background service isn't running.")); return }
            let id = nextID
            nextID += 1
            let line = JSONValue.object(["id": .int(id), "method": .string(method), "params": .object(params)]).json + "\n"
            do {
                try input.write(contentsOf: Data(line.utf8))
                waiting[id] = cont
            } catch {
                cont.resume(throwing: CoreError("Masq's background service isn't answering."))
            }
        }
    }

    private func received(_ data: Data) {
        buffer.append(data)
        // Only what arrived since the last look is searched for the line's end: a long answer (a flow with pictures)
        // comes in many pieces, and searching all of it each time would cost the square of its length.
        while let newline = buffer[(buffer.startIndex + scanned)...].firstIndex(of: 0x0A) {
            let line = buffer.subdata(in: buffer.startIndex..<newline)
            buffer.removeSubrange(buffer.startIndex...newline)
            scanned = 0
            guard let msg = try? JSONDecoder().decode(Line.self, from: line) else { continue }
            if let name = msg.event {
                emit.yield(CoreEvent(name: name, payload: msg.payload ?? .null))
            } else if let id = msg.id {
                lock.lock()
                let cont = waiting.removeValue(forKey: id)
                lock.unlock()
                if msg.ok == true { cont?.resume(returning: msg.result ?? .null) } else { cont?.resume(throwing: CoreError(msg.error ?? "The request failed.")) }
            }
        }
        scanned = buffer.count
    }

    private func ended() {
        lock.lock()
        let wasStopped = stopped
        stopped = true
        let left = waiting
        waiting = [:]
        lock.unlock()
        for cont in left.values { cont.resume(throwing: CoreError("Masq's background service stopped.")) }
        if !wasStopped { emit.yield(CoreEvent(name: "core-exit", payload: .null)) }
        emit.finish()
    }

    /// Asks the core to close every browser and leave, and waits for it. The core does this whenever its
    /// stdin closes, so it also happens if the app ends any other way.
    public func shutdown(timeout: TimeInterval = 8) {
        lock.lock()
        stopped = true
        lock.unlock()
        try? input.close()
        let deadline = Date().addingTimeInterval(timeout)
        while process.isRunning && Date() < deadline { usleep(50_000) }
        if process.isRunning { process.terminate() }
    }
}

/// The core's requests by name, with their arguments and answers typed.
public struct API: Sendable {
    public let backend: Backend
    public init(_ backend: Backend) { self.backend = backend }

    private func get<T: Decodable>(_ method: String, _ params: JSONObject = [:]) async throws -> T {
        try await backend.call(method, params).decode()
    }
    private func run(_ method: String, _ params: JSONObject = [:]) async throws {
        _ = try await backend.call(method, params)
    }
    /// A list of `[profile id, what went wrong]` pairs, as several requests answer.
    private func failures(_ method: String, _ params: JSONObject) async throws -> [(id: String, error: String)] {
        let pairs: [[String]] = try await get(method, params)
        return pairs.compactMap { $0.count == 2 ? ($0[0], $0[1]) : nil }
    }
    private func strings(_ list: [String]) -> JSONValue { .array(list.map(JSONValue.string)) }
    private func optional(_ s: String?) -> JSONValue { s.map(JSONValue.string) ?? .null }

    // Profiles and groups
    public func listProfiles() async throws -> [Profile] { try await get("list_profiles") }
    public func defaultProfile() async throws -> ProfileFields { try await get("default_profile") }
    public func createProfile(_ fields: ProfileFields) async throws -> Profile { try await get("create_profile", ["fields": try JSONValue(encoding: fields)]) }
    public func updateProfile(_ id: String, _ fields: ProfileFields) async throws -> Profile {
        try await get("update_profile", ["id": .string(id), "fields": try JSONValue(encoding: fields)])
    }
    public func cloneProfile(_ id: String) async throws -> Profile { try await get("clone_profile", ["id": .string(id)]) }
    public func bulkCreate(_ spec: BulkSpec) async throws -> [Profile] { try await get("bulk_create", ["spec": try JSONValue(encoding: spec)]) }
    public func deleteProfiles(_ ids: [String]) async throws { try await run("delete_profiles", ["ids": strings(ids)]) }
    public func newSeed() async throws -> Int { try await get("new_seed") }
    /// Gives each profile the proxy beside its id; an empty one means a direct connection.
    public func setProxies(_ proxies: [(id: String, proxy: String)]) async throws {
        try await run("set_proxies", ["proxies": .array(proxies.map { .array([.string($0.id), .string($0.proxy)]) })])
    }
    /// Gives each of these profiles a new fingerprint seed.
    public func reseed(_ ids: [String]) async throws { try await run("reseed_profiles", ["ids": strings(ids)]) }
    public func listGroups() async throws -> [Group] { try await get("list_groups") }
    public func saveGroup(id: String?, name: String, color: String) async throws -> Group {
        try await get("save_group", ["id": optional(id), "name": .string(name), "color": .string(color)])
    }
    public func deleteGroup(_ id: String) async throws { try await run("delete_group", ["id": .string(id)]) }
    public func setGroup(_ ids: [String], groupId: String?) async throws { try await run("set_group", ["ids": strings(ids), "group_id": optional(groupId)]) }

    // Browsers and their data
    public func statuses() async throws -> [StatusInfo] { try await get("statuses") }
    public func start(_ ids: [String]) async throws -> [(id: String, error: String)] { try await failures("start_profiles", ["ids": strings(ids)]) }
    public func stop(_ ids: [String]) async throws { try await run("stop_profiles", ["ids": strings(ids)]) }
    public func stopAll() async throws { try await run("stop_all") }
    public func clearData(_ ids: [String], _ categories: [ClearCategory]) async throws -> Int {
        try await get("clear_data", ["ids": strings(ids), "categories": strings(categories.map(\.rawValue))])
    }
    public func exportCookies(_ id: String, format: String, path: String) async throws {
        try await run("export_cookies", ["id": .string(id), "format": .string(format), "path": .string(path)])
    }
    /// Returns how many cookies went in.
    /// How many cookies went in, and how many of those last only while the browser is open (session cookies, which a
    /// closed profile's browser forgets as it closes).
    public func importCookies(_ id: String, path: String) async throws -> (imported: Int, session: Int) {
        let got = try await backend.call("import_cookies", ["id": .string(id), "path": .string(path)])
        return (got["imported"]?.int ?? 0, got["session"]?.int ?? 0)
    }
    public func testProxy(_ proxy: String) async throws -> ProxyResult { try await get("test_proxy", ["proxy": .string(proxy)]) }
    /// The last preview screenshot, as a `data:` address.
    public func preview(_ id: String) async throws -> String? { try await get("get_preview", ["id": .string(id)]) }

    // Runtime and settings
    public func runtimeInfo() async throws -> RuntimeInfo { try await get("runtime_info") }
    public func browserUpdates() async throws -> JSONValue { try await backend.call("browser_updates", [:]) }
    /// Downloads the browsers a new Mac is missing, reporting `setup-progress` events; answers at once when none are.
    public func setup() async throws -> JSONValue { try await backend.call("setup", [:]) }
    public func listEngines() async throws -> [String: EngineInfo] { try await get("list_engines") }
    public func installEngine(_ engine: Engine) async throws { try await run("install_engine", ["engine": .string(engine.rawValue)]) }
    public func getSettings() async throws -> AppSettings { try await get("get_settings") }
    @discardableResult
    public func saveSettings(_ settings: AppSettings) async throws -> AppSettings { try await get("save_settings", ["settings": try JSONValue(encoding: settings)]) }
    public func regenerateToken() async throws -> String { try await get("regenerate_token") }

    // Warm-up
    public func listWarmups() async throws -> [Warmup] { try await get("list_warmups") }
    public func warmupStart(_ ids: [String], days: Int, targets: [String]) async throws -> [(id: String, error: String)] {
        try await failures("warmup_start", ["ids": strings(ids), "days": .int(days), "targets": strings(targets)])
    }
    public func warmupPause(_ id: String) async throws { try await run("warmup_pause", ["id": .string(id)]) }
    public func warmupResume(_ id: String) async throws { try await run("warmup_resume", ["id": .string(id)]) }
    public func warmupStop(_ id: String) async throws { try await run("warmup_stop", ["id": .string(id)]) }
    public func warmupDelete(_ id: String) async throws { try await run("warmup_delete", ["id": .string(id)]) }
    public func warmupRunNow(_ id: String) async throws { try await run("warmup_run_now", ["id": .string(id)]) }

    // Sync
    public func syncState() async throws -> SyncState? { try await get("sync_state") }
    public func syncStart(leader: String, followers: [String]) async throws -> [(id: String, error: String)] {
        try await failures("sync_start", ["leader": .string(leader), "followers": strings(followers)])
    }
    public func syncStop() async throws { try await run("sync_stop") }
    public func syncSetFollower(_ id: String, active: Bool) async throws { try await run("sync_set_follower", ["id": .string(id), "active": .bool(active)]) }
    public func syncAlign() async throws -> [(id: String, error: String)] { try await failures("sync_align", [:]) }

    // Automations
    public func listFlows() async throws -> [Flow] { try await get("list_flows") }
    public func saveFlow(_ flow: Flow) async throws -> Flow { try await get("save_flow", ["flow": try JSONValue(encoding: flow)]) }
    public func deleteFlow(_ id: String) async throws { try await run("delete_flow", ["id": .string(id)]) }
    public func checkFlow(_ flow: Flow) async throws -> [FlowProblem] { try await get("check_flow", ["flow": try JSONValue(encoding: flow)]) }
    public func flowInputs(_ flowId: String) async throws -> [String: ProfileFlowData] { try await get("flow_inputs", ["flow_id": .string(flowId)]) }
    public func saveFlowInputs(_ flowId: String, rows: [String: [String: String]]) async throws {
        try await run("save_flow_inputs", ["flow_id": .string(flowId), "rows": try JSONValue(encoding: rows)])
    }
    /// Starts a run and returns its id.
    public func runFlow(_ request: RunRequest) async throws -> String { try await get("run_flow", ["request": try JSONValue(encoding: request)]) }
    public func controlRun(_ runId: String, profileId: String, op: String) async throws {
        try await run("control_run", ["run_id": .string(runId), "profile_id": .string(profileId), "op": .string(op)])
    }
    public func stopRun(_ runId: String) async throws { try await run("stop_run", ["run_id": .string(runId)]) }
    public func listRuns(flowId: String?) async throws -> [RunSummary] { try await get("list_runs", ["flow_id": optional(flowId)]) }
    public func getRun(_ id: String) async throws -> Run { try await get("get_run", ["id": .string(id)]) }
    public func listSchedules() async throws -> [Schedule] { try await get("list_schedules") }
    public func saveSchedule(_ schedule: Schedule) async throws { try await run("save_schedule", ["schedule": try JSONValue(encoding: schedule)]) }
    public func deleteSchedule(_ id: String) async throws { try await run("delete_schedule", ["id": .string(id)]) }
    /// `taken`: the flow's variable names, so a password recorded now gets a name none of them has.
    /// `adaptive`: the Adaptive Recorder, which keeps nothing a site made up for one visit (tokens, ids, row order).
    public func recordStart(_ profileId: String, taken: [String] = [], adaptive: Bool = false) async throws {
        try await run("record_start", ["profile_id": .string(profileId), "taken": strings(taken), "adaptive": .bool(adaptive)])
    }
    public func recordStop(_ profileId: String) async throws { try await run("record_stop", ["profile_id": .string(profileId)]) }
    /// Waits for a click in the profile's browser and returns the element clicked (with `image`, a picture of it,
    /// as `StepPicture` JSON); nil when picking was cancelled.
    public func pickElement(_ profileId: String, image: Bool = false) async throws -> JSONValue? {
        let got = try await backend.call("pick_element", ["profile_id": .string(profileId), "image": .bool(image)])
        return got.isNull ? nil : got
    }
    public func pickCancel(_ profileId: String) async throws { try await run("pick_cancel", ["profile_id": .string(profileId)]) }
    /// For a scraper: the person clicks an element; a selector for it (`items`: every element like it,
    /// `field`: the element inside an item matching `within`, `one`: just it). nil when cancelled.
    public func scrapePick(_ profileId: String, mode: String, within: String = "", taken: [String] = []) async throws -> ScrapePicked? {
        let got = try await backend.call("scrape_pick", ["profile_id": .string(profileId), "mode": .string(mode), "within": .string(within), "taken": .array(taken.map { .string($0) })])
        return got.isNull ? nil : try got.decode(ScrapePicked.self)
    }
    /// What a scraper would collect from the page in front of an open profile.
    public func scrapePreview(_ profileId: String, scraper: ScraperSpec) async throws -> ScrapePreview {
        try await get("scrape_preview", ["profile_id": .string(profileId), "scraper": try JSONValue(encoding: scraper)])
    }
    /// The repeating items on the page in front, with the fields inside them, best first.
    public func scrapeDetect(_ profileId: String) async throws -> ScrapeDetected {
        try await get("scrape_detect", ["profile_id": .string(profileId)])
    }
    /// Looks for a step's element in an open profile's browser and outlines it there.
    public func testElement(_ profileId: String, target: JSONValue) async throws -> ElementTest {
        try await get("test_element", ["profile_id": .string(profileId), "target": target])
    }
}
