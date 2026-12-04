import AppKit
import MasqKit
@testable import MasqUI
import SwiftUI

/// Drives the app's own state against the real core (with a throwaway home folder), the way clicks would,
/// and says what happened. Nothing is shown on screen and no browser is opened.
@MainActor func liveCheck() {
    guard let coreURL = CoreProcess.locate() else { print("LIVE: no core built"); return }
    let home = FileManager.default.temporaryDirectory.appendingPathComponent("masq-live-\(UUID().uuidString)")
    try? FileManager.default.createDirectory(at: home.appendingPathComponent("Library/Application Support"), withIntermediateDirectories: true)
    var env = ProcessInfo.processInfo.environment
    env["HOME"] = home.path
    guard let core = try? CoreProcess(executable: coreURL, environment: env) else { print("LIVE: the core didn't start"); return }
    defer { core.shutdown() }
    let model = AppModel(backend: core)
    var failures = 0
    func check(_ what: String, _ ok: Bool) { print(ok ? "  ok   " : "  FAIL ", what); if !ok { failures += 1 } }
    func wait(_ what: String, seconds: Double = 15, _ done: () -> Bool) {
        let end = Date().addingTimeInterval(seconds)
        while !done(), Date() < end { spin(0.02) }
        check(what, done())
    }
    func settle(_ task: Task<Void, Never>) { var done = false; Task { await task.value; done = true }; while !done { spin(0.02) } }

    settle(Task { await model.start() })
    check("starts empty", model.loaded && model.profiles.isEmpty && model.flows.loaded)
    wait("the runner's list of engines arrives", seconds: 40) { model.engines[Engine.aliasFirefox.rawValue] != nil }

    // Profiles: make one, edit it, save it.
    model.createProfile()
    wait("a new profile appears and is selected") { model.profiles.count == 1 && model.draft != nil }
    if var odd = model.draft?.fields {
        // Which sizes Firefox can show comes from the runner's fingerprint data. The runner this check starts can't
        // always load it (a throwaway home folder has no Python packages); then no limit is known and every size fits.
        let known = model.screenSizes(.aliasFirefox) != nil
        print("  note  Firefox screen sizes from the runner: \(model.screenSizes(.aliasFirefox).map { "\($0.count) sizes" } ?? "not available here")")
        check("the size new profiles start with fits every browser", Engine.allCases.allSatisfy { e in var f = odd; f.engine = e; return model.screenFits(f) })
        odd.screenW = 1234
        odd.screenH = 777
        func fits(_ e: Engine) -> Bool { odd.engine = e; return model.screenFits(odd) }
        check("a size no Mac has fits the Chromium engines, Clearcote ignores it, and Firefox refuses it when its sizes are known", fits(.cloak) && fits(.aliasChromium) && fits(.clearcote) && fits(.aliasFirefox) == !known)
        check("only Firefox has a list of sizes", model.screenSizes(.aliasChromium) == nil && model.screenSizes(.cloak) == nil && model.screenSizes(.clearcote) == nil)
    }
    model.draft?.fields.name = "Shop A"
    model.draft?.fields.proxy = "socks5://user:pass@gate.example.net:1080"
    model.draft?.fields.fingerprintSeed = 5
    check("edits make it unsaved, by setting", model.draft?.changed == ["fingerprint_seed", "name", "proxy"])
    settle(Task { _ = await model.save() })
    check("a bad seed stops the save and says why", model.saveError?.contains("10000") == true && model.dirty)
    model.draft?.fields.fingerprintSeed = 48213
    settle(Task { _ = await model.save() })
    check("save keeps the edits", !model.dirty && model.profiles.first?.name == "Shop A" && model.saveError == nil)

    // A second profile while the first has unsaved edits asks first.
    model.draft?.fields.notes = "unsaved"
    model.createProfile()
    check("making another profile with unsaved edits waits for an answer", model.pending != nil && model.profiles.count == 1)
    let next = model.pending
    model.pending = nil
    model.discardCurrent()
    next?()
    wait("after Don't Save the new profile is made") { model.profiles.count == 2 && model.selected?.name == "Profile 2" }

    // Groups and moving.
    settle(Task { await model.attempt { _ = try await model.api.saveGroup(id: nil, name: "Shops", color: tagColors[1]); try await model.reload() } })
    check("a group is listed", model.groups.map(\.name) == ["Shops"])
    model.move(model.profiles.map(\.id), toGroup: model.groups[0].id)
    wait("both profiles move to it") { model.count(.group(model.groups[0].id)) == 2 }
    model.show(.group(model.groups[0].id))
    model.search = "gate.example"
    check("search narrows the list by proxy", model.visible.map(\.name) == ["Shop A"])
    model.search = ""

    // Flows: make one, add steps, nest, undo, save, check before a run.
    let flows = model.flows, c = flows.catalog
    flows.createFlow()
    wait("a new flow opens") { flows.draft != nil && model.sidebar == .flows }
    flows.edit(merge: "name") { $0.name = "Restock" }
    flows.addStep(c.newStep("goto", ["url": "https://example.com"]))
    flows.addStep(c.newStep("loop", ["count": 3]))
    flows.addStep(c.newStep("click"))                                   // goes into the empty loop that is selected
    check("a step added with an empty block selected goes inside it", flows.steps.count == 2 && flows.steps[1].branches?[0].steps.count == 1)
    check("the list shows the nesting", flows.rows.count == 4)          // goto, loop, click, end
    let before = flows.steps
    flows.wrapSelection(in: "try")
    check("wrapping puts the step in a block", flows.steps != before && flows.step?.type == "try")
    flows.undo()
    check("undo takes the block away", flows.steps == before && flows.canRedo)
    flows.redo()
    flows.undo()
    settle(Task { _ = await flows.save() })
    check("the flow saves and comes back the same", !flows.dirty && flows.flows.first?.name == "Restock" && flows.steps == before)
    flows.openRun()
    wait("the check before a run finds the click with no element") { !flows.problems.isEmpty }
    check("and the run sheet stays shut", flows.sheet == nil && flows.problems.contains { $0.message.contains("Click") })

    // Run, from a row in the list of flows.
    let fid = flows.draft!.id
    flows.leave()
    flows.run(fid)
    wait("Run in the list opens a flow that has problems, to show them") { flows.selectedID == fid && !flows.problems.isEmpty && flows.sheet == nil }
    flows.edit { $0.steps = [c.newStep("goto", ["url": "https://example.com"])] }
    settle(Task { _ = await flows.save() })
    flows.leave()
    flows.run(fid)
    wait("Run in the list asks for profiles over the list when the flow is sound") {
        if case .run(let f, _, _)? = flows.sheet { return f.id == fid && flows.draft == nil }
        return false
    }
    flows.sheet = nil
    flows.select(fid)
    check("and the flow opens as before", flows.draft?.id == fid)

    // A flow recorded into twice before 0.3.7: both recordings numbered their steps from 1, and the core stores what it is given.
    var twice = Flow(name: "Recorded twice")
    twice.steps = [Step(id: "rec1", type: "goto", p: ["url": "https://example.com/a"]), Step(id: "rec2", type: "scroll"), Step(id: "rec1", type: "goto", p: ["url": "https://example.com/b"])]
    var twiceID = ""
    settle(Task { twiceID = (try? await model.api.saveFlow(twice))?.id ?? ""; await flows.load() })
    flows.select(twiceID)
    check("steps stored with one id between them each have their own in the editor", flows.steps.count == 3 && Set(flows.steps.map(\.id)).count == 3)
    if flows.steps.count == 3 { flows.deleteSteps([flows.steps[2].id]) }
    check("and deleting one of them leaves the other", flows.steps.map { $0.p["url"]?.string ?? $0.type } == ["https://example.com/a", "scroll"])
    flows.discard()
    settle(Task { try? await model.api.deleteFlow(twiceID); await flows.load() })

    // A flow to a file and back, as the Export and Import buttons do once a place is chosen.
    let file = home.appendingPathComponent("restock.masqflow.json").path
    flows.exportFlow(fid, to: file)
    settle(Task { await flows.importFlows(from: [file]) })
    let copy = flows.flows.first { $0.id != fid }
    check("an exported flow imports as a new flow beside the first", flows.flows.count == 2 && copy?.name == "Restock 2" && copy?.steps.map(\.type) == ["goto"])
    settle(Task { await flows.importFlows(from: [coreURL.path]) })
    check("and a file that isn't a flow is turned down and adds nothing", flows.flows.count == 2 && model.notice?.isError == true)
    settle(Task { if let copy { try? await model.api.deleteFlow(copy.id) }; await flows.load() })
    flows.select(fid)

    // Schedules and per-profile data, through the same calls the tabs make.
    settle(Task {
        await model.attempt {
            var s = Schedule(flowId: flows.draft!.id)
            s.profileIds = [model.profiles[0].id]
            try await model.api.saveSchedule(s)
            try await model.api.saveFlowInputs(flows.draft!.id, rows: [model.profiles[0].id: ["term": "hats"]])
        }
    })
    wait("the core's own notice of a new schedule arrives") { flows.scheduleTick > 0 }

    // Scrapers: a flow of their own kind, in a list of their own.
    model.show(.scrapers)
    let flowsBefore = flows.plainFlows.count
    flows.createScraper()
    wait("a new scraper opens on its own page") { flows.draft?.isScraper == true && model.sidebar == .scrapers }
    check("and is listed with the scrapers, not the flows", flows.scrapers.count == 1 && flows.plainFlows.count == flowsBefore)
    let sid = flows.draft!.id
    settle(Task { flows.openRun() })
    wait("an empty scraper can't run, and says what is missing") { flows.problems.contains { $0.message.contains("address") } }
    flows.editScraper(merge: "urls") { $0.urls = "shop.test/list?page={1-3}"; $0.items = ".card"; $0.fields = [ScrapeField(name: "title", sel: "h3")]; $0.output.formats = ["csv", "jsonl"] }
    check("editing the setup makes it unsaved", flows.dirty && flows.stepsChanged)
    settle(Task { _ = await flows.save() })
    check("the setup saves and comes back the same", !flows.dirty && flows.flows.first { $0.id == sid }?.scraper.output.formats == ["csv", "jsonl"])
    settle(Task { await model.attempt { flows.problems = try await model.api.checkFlow(flows.draft!) } })
    check("and a complete setup has no problems", flows.problems.isEmpty)
    flows.undo()
    check("undo puts back the setup before the edit", flows.draft?.scraper.urls == "" && flows.dirty)
    flows.discard()
    flows.deleteFlow(sid)
    wait("a deleted scraper leaves the list") { flows.scrapers.isEmpty && flows.draft == nil }
    model.show(.flows)

    // Deleting.
    model.show(.all)
    model.delete([model.profiles[1].id])
    wait("a deleted profile leaves the list") { model.profiles.count == 1 }
    flows.deleteFlow(flows.flows[0].id)
    wait("a deleted flow leaves the list") { flows.flows.isEmpty && flows.draft == nil }

    check("the list shows again after the flow is deleted", model.open == nil && flows.selectedID == nil)
    model.tick(model.profiles[0].id)
    check("ticking a row selects it without opening it", model.selection.count == 1 && model.draft == nil)
    let kept = model.profiles[0]
    model.reseed([kept.id])
    wait("Change Seed gives a ticked profile another seed and nothing else changes") {
        guard let now = model.profiles.first, now.fingerprintSeed != kept.fingerprintSeed else { return false }
        return now.name == kept.name && now.proxy == kept.proxy && (10000...99999).contains(now.fingerprintSeed) && model.selection == [kept.id]
    }

    // The quick proxy change and a new session ID, from the bar for ticked rows.
    let sticky = "http://user-zone-res-sessid-12345678:pw@pr.example.com:7777"
    settle(Task { await model.attempt { try await model.setProxies([(id: kept.id, proxy: sticky)], done: "Proxy changed") } })
    check("the quick proxy change saves the address and nothing else", model.profiles.first?.proxy == sticky && model.profiles.first?.name == kept.name)
    model.newProxySessions([kept.id])
    wait("Change Session puts a new ID of the same kind in the proxy and keeps the rest") {
        guard let now = model.profiles.first?.proxy, now != sticky else { return false }
        return now.hasPrefix("http://user-zone-res-sessid-") && now.hasSuffix(":pw@pr.example.com:7777") && now.count == sticky.count
    }
    settle(Task { await model.attempt { try await model.setProxies([(id: kept.id, proxy: "socks5://user:pw@gate.example.net:1080")], done: "Proxy changed") } })
    model.newProxySessions([kept.id])
    check("a proxy with no session ID is left alone, and the app says why", model.profiles.first?.proxy == "socks5://user:pw@gate.example.net:1080" && model.notice?.isError == true && model.withProxySession([kept.id]).isEmpty)
    model.openProfile(model.profiles[0].id)
    check("opening a profile shows its settings", model.selected?.name == "Shop A" && model.draft != nil)
    model.closeProfile()
    check("and Back returns to the list", model.open == nil && model.draft == nil)
    model.openProfile(model.profiles[0].id)
    shot("90-live", MainWindow().environment(model))
    print(failures == 0 ? "LIVE: all checks passed" : "LIVE: \(failures) check(s) failed")
}
