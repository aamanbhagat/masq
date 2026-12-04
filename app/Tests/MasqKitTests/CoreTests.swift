import Foundation
import Testing
@testable import MasqKit

/// Talks to the real core the way the app does, against a throwaway data folder. Needs a debug build of the
/// core (`cargo build` in core); without one these checks are skipped.
@Suite struct CoreTests {
    static let core = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../core/target/debug/masq-core").standardizedFileURL
    static var built: Bool { FileManager.default.isExecutableFile(atPath: core.path) }

    /// A core with an empty home folder of its own, so nothing of the user's is read or changed.
    func start() throws -> (CoreProcess, API) {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("masq-core-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: home.appendingPathComponent("Library/Application Support"), withIntermediateDirectories: true)
        var env = ProcessInfo.processInfo.environment
        env["HOME"] = home.path
        let process = try CoreProcess(executable: Self.core, environment: env)
        return (process, API(process))
    }

    @Test(.enabled(if: built)) func profilesGroupsAndSettingsRoundTrip() async throws {
        let (process, api) = try start()
        defer { process.shutdown() }

        var fields = try await api.defaultProfile()
        #expect(fields.seedValid && fields.engine == .cloak)
        fields.name = "From Swift"
        fields.engine = .aliasChromium
        fields.tags = [Tag(tag: "new", color: tagColors[2])]
        fields.startUrls = ["https://example.com"]
        let made = try await api.createProfile(fields)
        #expect(made.name == "From Swift" && made.engine == .aliasChromium && made.tags == fields.tags && !made.userDataDir.isEmpty)

        var edited = made.fields
        edited.proxy = "socks5://u:p@host.example:1080"
        edited.geoip = false
        edited.screenW = 1920
        edited.humanPreset = .careful
        let saved = try await api.updateProfile(made.id, edited)
        #expect(saved.fields == edited)
        #expect(try await api.listProfiles().map(\.id) == [made.id])

        let group = try await api.saveGroup(id: nil, name: "Clients", color: tagColors[1])
        try await api.setGroup([made.id], groupId: group.id)
        #expect(try await api.listProfiles().first?.groupId == group.id)
        try await api.setGroup([made.id], groupId: nil)
        #expect(try await api.listProfiles().first?.groupId == nil)

        let copy = try await api.cloneProfile(made.id)
        #expect(copy.id != made.id && copy.fingerprintSeed != made.fingerprintSeed)
        let many = try await api.bulkCreate(BulkSpec(count: 3, namePrefix: "Bulk", proxies: ["http://a.example:1"], groupId: group.id, templateId: nil))
        #expect(many.map(\.name) == ["Bulk 1", "Bulk 2", "Bulk 3"] && many.allSatisfy { $0.groupId == group.id })

        var settings = try await api.getSettings()
        #expect(!settings.apiToken.isEmpty && settings.licenseKeys.isEmpty)
        settings.globalVars = ["site": "https://example.com"]
        settings.apiEnabled = false
        #expect(try await api.saveSettings(settings).globalVars == ["site": "https://example.com"])
        #expect(try await api.regenerateToken() != settings.apiToken)

        #expect(try await api.statuses().isEmpty)
        #expect(try await api.syncState() == nil)
        #expect(try await api.listWarmups().isEmpty)
        try await api.deleteProfiles([copy.id])
        #expect(try await api.listProfiles().count == 4)
    }

    @Test(.enabled(if: built)) func flowsSchedulesAndRunsRoundTrip() async throws {
        let (process, api) = try start()
        defer { process.shutdown() }
        let c = Catalog.shared

        var flow = Flow(name: "Hello")
        flow.vars = [FlowVar(name: "term", type: "text", default: "shoes")]
        flow.vars[0].perProfile = true
        var loop = c.newStep("loop", ["count": 2])
        loop.branches![0].steps = [c.newStep("log", ["message": "{{ term }}"])]
        flow.steps = [c.newStep("goto", ["url": "https://example.com"]), loop]
        let saved = try await api.saveFlow(flow)
        #expect(!saved.id.isEmpty && saved.vars == flow.vars && saved.steps == flow.steps, "a flow comes back as it was sent")
        #expect(try await api.listFlows() == [saved])

        let profile = try await api.createProfile(try await api.defaultProfile())
        try await api.saveFlowInputs(saved.id, rows: [profile.id: ["term": "hats"]])
        #expect(try await api.flowInputs(saved.id)[profile.id]?.vars["term"] == "hats")

        var schedule = Schedule(flowId: saved.id)
        schedule.profileIds = [profile.id]
        schedule.rule = .daily(time: "09:30", days: [0, 2])
        try await api.saveSchedule(schedule)
        let kept = try #require(try await api.listSchedules().first)
        #expect(kept.rule == schedule.rule && kept.profileIds == [profile.id] && kept.next != nil && !kept.id.isEmpty)
        try await api.deleteSchedule(kept.id)
        #expect(try await api.listSchedules().isEmpty)

        #expect(try await api.listRuns(flowId: saved.id).isEmpty)
        try await api.deleteFlow(saved.id)
        #expect(try await api.listFlows().isEmpty)
    }

    @Test(.enabled(if: built)) func errorsAndEventsArrive() async throws {
        let (process, api) = try start()
        defer { process.shutdown() }

        let seen = Task { () -> [String] in
            var names: [String] = []
            for await event in process.events {
                names.append(event.name)
                if event.name == "flows-changed" { break }
            }
            return names
        }
        await #expect(throws: CoreError.self) { _ = try await api.cloneProfile("nope") }
        await #expect(throws: CoreError.self) { _ = try await process.call("fly_to_the_moon") }
        _ = try await api.saveFlow(Flow(name: "Event"))
        #expect(await seen.value.contains("flows-changed"))
    }
}
