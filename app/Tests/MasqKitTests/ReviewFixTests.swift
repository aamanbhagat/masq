import Foundation
import Testing
@testable import MasqKit

/// Regressions for what the review of 2026-12-01 found in MasqKit.
@Suite struct ReviewFixTests {
    let c = Catalog.shared

    @Test func addressesPastTheLimitAreCountedWithoutOverflowing() {
        var spec = ScraperSpec()
        spec.urls = "https://x.test/{1-100000}/{1-100000}/{1-100000}/{1-100000}"
        #expect(spec.addressCount == ScraperSpec.maxAddresses + 1, "too many, said plainly, never a crash")
        spec.urls = "https://x.test/{1-99999999999999999999999}"
        #expect(spec.addressCount == ScraperSpec.maxAddresses + 1)
        spec.urls = "https://x.test/{1-5:0}\nhttps://x.test/a"
        #expect(spec.addressCount == 1, "a step of 0, which the runner refuses, gives no addresses")
        spec.urls = "https://x.test/{0-100:10}"
        #expect(spec.addressCount == 11)
    }

    @Test func aFailedRunsLastEventIsRead() throws {
        let json = #"{"run":"r","profile":"p","event":{"t":"done","status":"failed","error":{"type":"failed","message":"No button","step":"s1"}}}"#
        let e = try JSONDecoder().decode(FlowEvent.self, from: Data(json.utf8))
        #expect(e.event.t == "done" && e.event.error == "No button")
        let step = try JSONDecoder().decode(FlowEvent.self, from: Data(#"{"run":"r","profile":"p","event":{"t":"step_end","error":"plain"}}"#.utf8))
        #expect(step.event.error == "plain")
    }

    @Test func wrappingStepsThatArentNextToEachOtherChangesNothing() {
        let a = c.newStep("log"), x = c.newStep("log"), b = c.newStep("log")
        let steps = [a, x, b]
        #expect(wrap(steps, [a.id, b.id], in: c.newStep("group")) == steps)
        #expect(wrap(steps, [a.id, x.id], in: c.newStep("group")).count == 2)
    }

    @Test func aBlockWithNoBranchesHasNoEndRowToDropOn() {
        var odd = c.newStep("group")
        odd.branches = []
        let steps = [odd, c.newStep("log")]
        let list = rows(steps)
        #expect(!list.contains { if case .end = $0 { return true } else { return false } })
        for i in 0...list.count { _ = dropLoc(list, i, steps: steps) }     // no line of the list crashes
    }

    @Test func importedFlowsWithoutIdsStayApart() throws {
        let file = try JSONEncoder().encode(FlowFile(flows: [Flow(name: "A"), Flow(name: "B")]))
        let got = try flows(inFile: file, taken: [])
        #expect(got.count == 2 && got[0].id != got[1].id && !got[0].id.isEmpty)
    }

    @Test func fieldsShowAsTheRunnerReadsThem() throws {
        let loop = try #require(c.spec("loop"))
        let count = try #require(loop.fields.first { $0.key == "count" })
        #expect(c.shows(count, in: loop, ["mode": ""]), "an empty choice is the default (times), as in the runner")
        #expect(c.shows(count, in: loop, ["mode": .null]))
        #expect(!c.shows(count, in: loop, ["mode": "each"]))
    }

    @Test func spacesAloneAreAnEmptyRequiredField() {
        var goto = c.newStep("goto")
        goto.p["url"] = "   "
        #expect(!c.missing(goto).isEmpty)
    }

    @Test func recordingIntoABlockThatWasDeletedGoesOnAtTheEnd() {
        let kept = c.newStep("log")
        let (steps, at) = applyRecorded([kept], op: "add", step: c.newStep("click"), at: Loc(parent: "gone", branch: 0, index: 0))
        #expect(steps.count == 2 && steps[0].id == kept.id && at.parent == nil && at.index == 2)
    }

    @Test func aKeyThatCouldntBeCheckedStillCountsAsUsable() {
        let info = try? JSONDecoder().decode(RuntimeInfo.self, from: Data(#"{"licenses":[{"plan":null,"valid":null},{"plan":"pro","valid":false}]}"#.utf8))
        #expect(keyUsage(info, statuses: [:])?.valid == 1)
    }
}
