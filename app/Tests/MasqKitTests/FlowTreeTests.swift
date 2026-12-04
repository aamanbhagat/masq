import Foundation
import Testing
@testable import MasqKit

/// The tree as text: "a b if(c d | e) f".
private func show(_ steps: [Step]) -> String {
    steps.map { s in s.branches.map { "\(s.id)(\($0.map { show($0.steps) }.joined(separator: " | ")))" } ?? s.id }.joined(separator: " ")
}

private func st(_ id: String, _ branches: [Branch]? = nil) -> Step { Step(id: id, type: String(id.filter(\.isLetter)), branches: branches) }

/// a1 b2 if8(c3 loop7(d4) | e5) f6
private func sample() -> [Step] {
    let inner = st("loop7", [Branch(k: "body", steps: [st("d4")])])
    let cond = st("if8", [Branch(k: "then", steps: [st("c3"), inner]), Branch(k: "else", steps: [st("e5")])])
    return [st("a1"), st("b2"), cond, st("f6")]
}

@Suite struct FlowTreeTests {
    let steps = sample()

    @Test func sampleReadsAsExpected() {
        #expect(show(steps) == "a1 b2 if8(c3 loop7(d4) | e5) f6")
    }

    @Test func insertRemoveAndUpdateLeaveTheOriginalAlone() {
        let x = st("x9")
        #expect(show(insert(steps, at: Loc(parent: "loop7", branch: 0, index: 1), [x])) == "a1 b2 if8(c3 loop7(d4 x9) | e5) f6")
        #expect(show(steps) == "a1 b2 if8(c3 loop7(d4) | e5) f6")
        #expect(show(insert(steps, at: Loc(parent: "if8", branch: 1, index: 0), [x])) == "a1 b2 if8(c3 loop7(d4) | x9 e5) f6")
        #expect(show(remove(steps, ["loop7", "a1"])) == "b2 if8(c3 | e5) f6")
        #expect(findStep(setParam(steps, "d4", "url", "x"), "d4")?.p == ["url": "x"])
        #expect(findStep(steps, "d4")?.p == [:])
    }

    @Test func locateCountAndWalkSeeEveryLevel() {
        #expect(locate(steps, "d4") == Loc(parent: "loop7", branch: 0, index: 0))
        #expect(locate(steps, "e5") == Loc(parent: "if8", branch: 1, index: 0))
        #expect(locate(steps, "f6") == Loc(parent: nil, branch: 0, index: 3))
        #expect(locate(steps, "nope") == nil)
        #expect(walk(steps).map(\.id) == ["a1", "b2", "if8", "c3", "loop7", "d4", "e5", "f6"])
    }

    @Test func moveWithinAListAccountsForTheGapItLeaves() {
        #expect(show(move(steps, ["a1"], to: Loc(parent: nil, branch: 0, index: 4))) == "b2 if8(c3 loop7(d4) | e5) f6 a1")
        #expect(show(move(steps, ["f6"], to: Loc(parent: nil, branch: 0, index: 0))) == "f6 a1 b2 if8(c3 loop7(d4) | e5)")
        #expect(show(move(steps, ["a1"], to: Loc(parent: nil, branch: 0, index: 1))) == "a1 b2 if8(c3 loop7(d4) | e5) f6", "dropping a step right after itself changes nothing")
        #expect(show(move(steps, ["a1", "b2"], to: Loc(parent: "loop7", branch: 0, index: 1))) == "if8(c3 loop7(d4 a1 b2) | e5) f6")
        #expect(show(move(steps, ["d4"], to: Loc(parent: "if8", branch: 1, index: 1))) == "a1 b2 if8(c3 loop7() | e5 d4) f6")
    }

    @Test func aBlockCannotMoveIntoItselfAndTakesItsContentsAlong() {
        #expect(move(steps, ["if8"], to: Loc(parent: "loop7", branch: 0, index: 0)) == steps)
        #expect(move(steps, ["if8"], to: Loc(parent: "if8", branch: 1, index: 0)) == steps)
        #expect(show(move(steps, ["if8"], to: Loc(parent: nil, branch: 0, index: 0))) == "if8(c3 loop7(d4) | e5) a1 b2 f6")
        #expect(show(move(steps, ["if8", "d4", "a1"], to: Loc(parent: nil, branch: 0, index: 4))) == "b2 f6 a1 if8(c3 loop7(d4) | e5)", "a step chosen along with its block moves once, inside it")
    }

    @Test func duplicateGivesCopiesNewIdsAllTheWayDown() throws {
        let (out, ids) = duplicate(steps, ["if8"])
        #expect(ids.count == 1 && out.count == 5 && out[3].id == ids[0])
        let copy = try #require(findStep(out, ids[0]))
        let originals = Set(walk(steps).map(\.id))
        let fresh = walk([copy]).allSatisfy { !originals.contains($0.id) }
        #expect(fresh)
        #expect(copy.inner.map(\.type) == ["c", "loop", "d", "e"])
    }

    @Test func wrapPutsNeighboursInABlockAndUnwrapTakesThemOut() {
        let block = st("retry9", [Branch(k: "body")])
        let wrapped = wrap(steps, ["a1", "b2"], in: block)
        #expect(show(wrapped) == "retry9(a1 b2) if8(c3 loop7(d4) | e5) f6")
        #expect(show(unwrap(wrapped, "retry9")) == show(steps))
        #expect(wrap(steps, ["a1", "d4"], in: block) == steps, "steps from different places can't share a block")
        #expect(show(wrap(steps, ["c3", "loop7"], in: st("try10", [Branch(k: "try"), Branch(k: "catch")]))) == "a1 b2 if8(try10(c3 loop7(d4) | ) | e5) f6")
        #expect(show(unwrap(steps, "if8")) == "a1 b2 c3 loop7(d4) e5 f6")
    }

    @Test func branchesCanBeAddedEditedAndRemoved() {
        let more = addBranch(steps, "if8", Branch(k: "elif", cond: Cond().json), at: 1)
        #expect(findStep(more, "if8")?.branches?.map(\.k) == ["then", "elif", "else"])
        #expect(findStep(setBranch(more, "if8", at: 1) { $0.match = "x" }, "if8")?.branches?[1].match == "x")
        #expect(show(removeBranch(steps, "if8", at: 1)) == "a1 b2 if8(c3 loop7(d4)) f6")
    }

    private func text(_ rows: [Row]) -> [String] {
        rows.map { row in
            switch row {
            case .step(let s, let depth, let n, _): "\(n):\(s.id)@\(depth)"
            case .branch(let owner, let b, _): "[\(owner.branches![b].k)]"
            case .empty: "(empty)"
            case .end(let owner, _): "end:\(owner.id)"
            }
        }
    }

    @Test func rowsListHeadersEmptyPlacesAndEnds() {
        #expect(text(rows(steps)) == ["1:a1@0", "2:b2@0", "3:if8@0", "4:c3@1", "5:loop7@1", "6:d4@2", "end:loop7", "[else]", "7:e5@1", "end:if8", "8:f6@0"])
        #expect(text(rows(steps, collapsed: ["if8"])) == ["1:a1@0", "2:b2@0", "3:if8@0", "8:f6@0"], "numbers don't change when a block is collapsed")
        #expect(Array(text(rows([st("try9", [Branch(k: "try"), Branch(k: "catch")])])).dropFirst()) == ["(empty)", "[catch]", "(empty)", "end:try9"])
        #expect(Array(text(rows([st("switch10", [Branch(k: "case"), Branch(k: "default")])])).dropFirst()) == ["[case]", "(empty)", "[default]", "(empty)", "end:switch10"])
    }

    @Test func everyLineBetweenRowsIsOnePlaceToDrop() {
        let list = rows(steps)
        func at(_ i: Int) -> String { let l = dropLoc(list, i, steps: steps); return "\(l.parent ?? "top")/\(l.branch)/\(l.index)" }
        // rows: 0 a1, 1 b2, 2 if8, 3 c3, 4 loop7, 5 d4, 6 end:loop7, 7 [else], 8 e5, 9 end:if8, 10 f6
        #expect((0...11).map(at) == ["top/0/0", "top/0/1", "top/0/2", "if8/0/0", "if8/0/1", "loop7/0/0", "loop7/0/1", "if8/0/2", "if8/1/0", "if8/1/1", "top/0/3", "top/0/4"])
        // Dropping f6 on each line never loses a step.
        for i in 0...list.count { #expect(walk(move(steps, ["f6"], to: dropLoc(list, i, steps: steps))).count == 8) }
        let empty = [st("loop1", [Branch(k: "body")])]
        #expect(dropLoc(rows(empty), 1, steps: empty) == Loc(parent: "loop1", branch: 0, index: 0), "onto an empty block")
    }

    @Test func keyboardMovesStepIntoAndOutOfBlocks() {
        func trail(_ id: String, _ dir: Int, _ times: Int) -> [String] {
            var s = steps
            return (0..<times).map { _ in s = nudge(s, id, by: dir); return show(s) }
        }
        #expect(trail("b2", 1, 5) == [
            "a1 if8(b2 c3 loop7(d4) | e5) f6", "a1 if8(c3 b2 loop7(d4) | e5) f6", "a1 if8(c3 loop7(b2 d4) | e5) f6", "a1 if8(c3 loop7(d4 b2) | e5) f6", "a1 if8(c3 loop7(d4) b2 | e5) f6"])
        #expect(trail("f6", -1, 3) == ["a1 b2 if8(c3 loop7(d4) | e5 f6)", "a1 b2 if8(c3 loop7(d4) | f6 e5)", "a1 b2 if8(c3 loop7(d4) f6 | e5)"])
        #expect(nudge(steps, "a1", by: -1) == steps, "the first step can't go higher")
        #expect(nudge(steps, "f6", by: 1) == steps)
        #expect(show(nudge(steps, "e5", by: 1)) == "a1 b2 if8(c3 loop7(d4) | ) e5 f6")
    }

    @Test func recordedEditsLandWhereRecordingStartedAndKeepTheirPlace() {
        var s = steps
        var at = Loc(parent: "loop7", branch: 0, index: 1)
        (s, at) = applyRecorded(s, op: "add", step: Step(id: "rec1", type: "click"), at: at)
        (s, at) = applyRecorded(s, op: "add", step: Step(id: "rec2", type: "type", p: ["text": "a"]), at: at)
        (s, at) = applyRecorded(s, op: "update", id: "rec2", p: ["text": "ana"], at: at)
        #expect(show(s) == "a1 b2 if8(c3 loop7(d4 rec1 rec2) | e5) f6")
        #expect(findStep(s, "rec2")?.p["text"] == "ana")
        (s, at) = applyRecorded(s, op: "remove", id: "rec1", at: at)
        (s, at) = applyRecorded(s, op: "add", step: Step(id: "rec3", type: "press"), at: at)
        #expect(show(s) == "a1 b2 if8(c3 loop7(d4 rec2 rec3) | e5) f6")
    }

    @Test func stepsThatShareAnIDGetOneEach() {
        // What recording into one flow twice left behind before 0.3.7: both recordings numbered their steps from 1.
        let twice = [st("a1"), st("rec1"), st("rec2"), st("rec1"), st("loop7", [Branch(k: "body", steps: [st("rec2"), st("rec1"), st("rec1-2")])])]
        let fixed = uniqueIDs(twice)
        #expect(show(fixed) == "a1 rec1 rec2 rec1-3 loop7(rec2-2 rec1-4 rec1-2)", "the first keeps its id, and a new id is never one already in use")
        #expect(Set(walk(fixed).map(\.id)).count == walk(twice).count)
        #expect(show(remove(fixed, ["rec1"])) == "a1 rec2 rec1-3 loop7(rec2-2 rec1-4 rec1-2)", "deleting one step leaves the others")
        #expect(uniqueIDs(fixed) == fixed && uniqueIDs(twice) == fixed, "the same flow always gets the same ids")
        #expect(uniqueIDs(steps) == steps)
    }

    @Test func newBlocksStartWithTheBranchesTheyNeedAndReadPlainly() {
        let c = Catalog.shared
        func line(_ s: Step) -> String { c.summarize(s) { $0 }.map(\.text).joined() }
        #expect(c.newStep("one_of").branches?.map(\.k) == ["option", "option"], "one option would be no choice")
        #expect(c.newStep("sometimes").branches?.map(\.k) == ["body"])
        #expect(line(c.newStep("sometimes")) == "50% of the time" && line(c.newStep("sometimes", ["percent": "30"])) == "30% of the time")
        #expect(line(c.newStep("loop", ["mode": "time", "seconds": "45-90"])) == "Repeat for 45-90 s")
        #expect(line(c.newStep("close_tab")) == "Close this tab" && line(c.newStep("close_tab", ["which": "others"])) == "Close all other tabs")
        #expect(c.missing(c.newStep("close_browser")).isEmpty && c.missing(c.newStep("consent")).isEmpty)
        #expect(c.missing(c.newStep("loop", ["mode": "time"])) == ["Repeat for"])
    }

    @Test func aFlowGoesToAFileAndComesBackAsANewOne() throws {
        var helper = Flow(name: "Log in")
        helper.id = "f-helper"
        helper.steps = [st("a1")]
        var main = Flow(name: "Restock")
        main.id = "f-main"
        main.vars = [FlowVar(name: "password", type: "secret", default: "hunter2"), FlowVar(name: "limit", type: "number", default: "40")]
        main.steps = [Step(id: "c1", type: "call", p: ["flow": "f-helper"]), st("rec1"), st("rec1")]
        var other = Flow(name: "Unrelated")
        other.id = "f-other"

        let data = try flowFile(for: main, among: [other, helper, main])
        #expect(String(decoding: data, as: UTF8.self).contains("hunter2") == false, "a secret's value never leaves in a file")
        let back = try flows(inFile: data, taken: ["Restock", "Restock 2"])
        #expect(back.map(\.name) == ["Restock 3", "Log in"], "the flow and the flow it runs, not the others; names that are taken get a number")
        #expect(Set(back.map(\.id)).isDisjoint(with: ["f-main", "f-helper"]) && Set(back.map(\.id)).count == 2, "they are new flows")
        #expect(back[0].steps[0].p["flow"]?.string == back[1].id, "and the Run flow step runs the copy that came with it")
        #expect(back[0].vars.map(\.default) == [nil, "40"] && Set(back[0].steps.map(\.id)).count == 3)
        #expect(throws: NotAFlowFile.self) { try flows(inFile: Data("{\"flows\": []}".utf8), taken: []) }
        #expect(throws: NotAFlowFile.self) { try flows(inFile: Data("not json".utf8), taken: []) }
    }

    @Test func tryingAnElementReadsAsWhatARunWouldMeet() throws {
        func verdict(_ json: String) throws -> (text: String, level: ElementTest.Level) { try JSONDecoder().decode(ElementTest.self, from: Data(json.utf8)).verdict }
        var v = try verdict(#"{"found": true, "matches": 1, "hidden": false, "way": 1, "ways": 2, "title": "Shop", "url": "https://shop.example.com"}"#)
        #expect(v.level == .good && v.text == "Found. It is outlined in the browser for a few seconds.")
        v = try verdict(#"{"found": true, "matches": 3, "hidden": false, "way": 1, "ways": 1}"#)
        #expect(v.level == .caution && v.text.hasPrefix("3 elements match, and a run uses the first."))
        v = try verdict(#"{"found": true, "matches": 1, "hidden": false, "way": 2, "ways": 2}"#)
        #expect(v.level == .caution && v.text.hasSuffix("Way 2 of finding it worked; the first found nothing."))
        v = try verdict(#"{"found": true, "matches": 1, "hidden": true, "way": 1, "ways": 1}"#)
        #expect(v.level == .caution && v.text == "It is in the page, but it isn't showing right now.")
        v = try verdict(#"{"found": false, "title": "Shop", "url": "https://shop.example.com", "ways": 1}"#)
        #expect(v.level == .bad && v.text == "Not found on Shop.")
        v = try verdict(#"{"found": false, "reason": "variable"}"#)
        #expect(v.level == .caution && v.text.contains("variable"))
    }

    @Test func aRunIsNewsOnlyWhenItEndsByItselfOrStopsForThePerson() throws {
        func runs(_ status: String, _ items: String) throws -> [RunSummary] {
            try JSONDecoder().decode([RunSummary].self, from: Data(#"[{"id": "r1", "flow_name": "Restock", "trigger": "manual", "started_at": "2026-11-30T10:00:00Z", "status": "\#(status)", "items": [\#(items)]}]"#.utf8))
        }
        func item(_ id: String, _ name: String, _ status: String, note: String? = nil, error: String? = nil) -> String {
            #"{"profile_id": "\#(id)", "profile_name": "\#(name)", "status": "\#(status)", "note": \#(note.map { "\"\($0)\"" } ?? "null"), "error": \#(error.map { "\"\($0)\"" } ?? "null")}"#
        }
        var watch = RunWatch()
        #expect(watch.news(try runs("done", item("p1", "Shop A", "ok"))).isEmpty, "a run that was over at the first look is not news")

        watch = RunWatch()
        #expect(watch.news(try runs("running", item("p1", "Shop A", "running") + "," + item("p2", "Shop B", "queued"))).isEmpty)
        var news = watch.news(try runs("running", item("p1", "Shop A", "paused", note: "A bot check needs you: Cloudflare") + "," + item("p2", "Shop B", "running")))
        #expect(news == [RunNews(id: "r1:p1", title: "Restock is waiting for you", body: "Shop A: A bot check needs you: Cloudflare")])
        #expect(watch.news(try runs("running", item("p1", "Shop A", "paused", note: "A bot check needs you: Cloudflare") + "," + item("p2", "Shop B", "running"))).isEmpty, "said once")
        #expect(watch.news(try runs("running", item("p1", "Shop A", "running") + "," + item("p2", "Shop B", "paused", note: "Paused"))).isEmpty, "a pause the person pressed is not news")
        news = watch.news(try runs("done", item("p1", "Shop A", "ok") + "," + item("p2", "Shop B", "failed", error: "The element Buy wasn't found.")))
        #expect(news == [RunNews(id: "r1", title: "Restock finished with a failure", body: "1 of 2 done. Shop B: The element Buy wasn't found.")])
        #expect(watch.news(try runs("done", item("p1", "Shop A", "ok") + "," + item("p2", "Shop B", "failed", error: "x"))).isEmpty, "and only once")
        let stale = watch.news(try runs("running", item("p1", "Shop A", "running"))) + watch.news(try runs("done", item("p1", "Shop A", "ok")))
        #expect(stale.isEmpty, "a late, stale look doesn't bring it back")

        watch = RunWatch()
        _ = watch.news(try runs("running", item("p1", "Shop A", "running")))
        #expect(watch.news(try runs("done", item("p1", "Shop A", "ok"))) == [RunNews(id: "r1", title: "Restock finished", body: "Shop A: done.")])
        watch = RunWatch()
        _ = watch.news(try runs("running", item("p1", "Shop A", "running")))
        #expect(watch.news(try runs("stopped", item("p1", "Shop A", "stopped"))).isEmpty, "a run the person stopped is not news to them")
    }

    @Test func writtenVariablesComeFromStepsAndBlocks() {
        let c = Catalog.shared
        let list = [
            c.newStep("read_text", ["into": "title"]),
            c.newStep("loop", ["mode": "each", "list": "{{ items }}"]),
            c.newStep("try"),
            c.newStep("call", ["into": ["out": "saved"]]),
        ]
        #expect(writtenVars(list, varFields: c.varFields) == ["title", "item", "error", "saved"])
    }
}
