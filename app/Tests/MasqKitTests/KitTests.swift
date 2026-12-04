import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import MasqKit

@Suite struct JSONTests {
    @Test func objectsKeepTheOrderKeysWereAddedIn() {
        var o: JSONObject = ["zeta": 1, "alpha": 2]
        o["mid"] = 3
        #expect(o.keys == ["zeta", "alpha", "mid"])
        o["alpha"] = nil
        o["zeta"] = "changed"
        #expect(o.keys == ["zeta", "mid"])
        #expect(o.pairs.map(\.value) == ["changed", 3])
        #expect(o == ["mid": 3, "zeta": "changed"], "the order of keys doesn't make two objects differ")
        #expect(JSONValue.object(o).json == #"{"mid":3,"zeta":"changed"}"#, "as text, keys are sorted")
    }

    @Test func textRoundTripsEveryKindOfValue() throws {
        let text = #"{"a":[1,2.5,true,null,"x"],"b":{"c":"d/e"}}"#
        #expect(JSONValue(json: text)?.json == text)
        #expect(JSONValue.double(3).text == "3" && JSONValue.int(-2).text == "-2" && JSONValue.null.text == "")
    }

    @Test func profilesDecodeAndTheirFieldsEncodeBack() throws {
        let wire = ##"{"id":"p1","user_data_dir":"/tmp/p1","created_at":"x","updated_at":"x","last_launched_at":null,"name":"Shop","engine":"aliasmode-firefox","group_id":null,"fingerprint_seed":48213,"proxy":"","timezone":"","locale":"","geoip":true,"screen_w":1512,"screen_h":982,"gpu_mode":"auto","gpu_vendor":"","gpu_renderer":"","humanize":true,"human_preset":"default","auto_launch":false,"capture_preview":false,"restore_tabs":true,"allow_3p_cookies":true,"transparent_proxy":false,"portable_cookies":false,"search_engine":"google","tags":[{"tag":"vip","color":"#7c6cf6"}],"extension_paths":[],"launch_args":[],"start_urls":[],"notes":""}"##
        let p = try JSONDecoder().decode(Profile.self, from: Data(wire.utf8))
        #expect(p.name == "Shop" && p.engine == .aliasFirefox && p.fingerprintSeed == 48213 && p.allow3pCookies)
        let back = try JSONValue(encoding: p.fields)
        #expect(back["allow_3p_cookies"] == true && back["fingerprint_seed"] == 48213 && back["human_preset"] == "default")
        #expect(back["group_id"] == nil, "no group is sent as no key at all, which the core reads as none")
    }

    @Test func schedulesKeepTheirRule() throws {
        var s = Schedule(flowId: "f1")
        s.rule = .every(minutes: 90)
        let json = try JSONValue(encoding: s)
        #expect(json["rule"] == ["kind": "every", "minutes": 90])
        #expect(try json.decode(Schedule.self).rule == .every(minutes: 90))
    }
}

@Suite struct FormatTests {
    @Test func proxyLabelsHideTheLogin() {
        #expect(proxyLabel("socks5://user:pw@gate.example.com:1080")?.host == "gate.example.com:1080")
        #expect(proxyLabel("socks5://user:pw@gate.example.com:1080")?.scheme == "SOCKS5")
        #expect(proxyLabel("host.example:8080")?.scheme == "HTTP")
        #expect(proxyLabel("  ") == nil)
    }

    @Test func aStickySessionGetsANewIdOfTheSameKind() {
        let oxy = "http://customer-me-cc-us-sessid-0123456789-sesstime-10:pw@pr.example.com:7777"
        #expect(hasProxySession(oxy))
        let next = withNewProxySession(oxy)
        #expect(next != oxy && next.count == oxy.count)
        #expect(next.hasPrefix("http://customer-me-cc-us-sessid-") && next.hasSuffix("-sesstime-10:pw@pr.example.com:7777"))
        let id = next.dropFirst("http://customer-me-cc-us-sessid-".count).prefix(10)
        #expect(id.allSatisfy { $0.isNumber })
        #expect(!hasProxySession("http://user:session-abc@host:1"), "only the user name is searched")
        #expect(withNewProxySession("socks5://host:1") == "socks5://host:1")
    }

    @Test func timeAgoPicksTheLargestUnit() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func ago(_ seconds: Double) -> String? { timeAgo(isoString(now.addingTimeInterval(-seconds)), now: now) }
        #expect(ago(5) == "just now" && ago(60) == "1 minute ago" && ago(7300) == "2 hours ago" && ago(86400 * 3) == "3 days ago")
        #expect(timeAgo(nil) == nil && timeAgo("not a date") == nil)
        #expect(parseDate("2026-11-29T02:18:39.123456Z") != nil)
    }

    @Test func keysAreMaskedAndCounted() throws {
        #expect(maskKey("cb_1097e7280000000000008ebb") == "cb_1097…8ebb" && maskKey("short") == "•••••")
        let info = try JSONValue(json: #"{"licenses":[{"valid":true},{"valid":true},{"valid":false}],"clearcote_licenses":[{"valid":true,"limit":1},{"valid":null}]}"#)!.decode(RuntimeInfo.self)
        let statuses = try JSONValue(json: #"{"a":{"id":"a","status":"running","license_key":"cb_1…1"},"b":{"id":"b","status":"running","license_key":"cc_lic_…x"},"c":{"id":"c","status":"stopped","license_key":"cb_2…2"}}"#)!.decode([String: StatusInfo].self)
        let keys = try #require(keyUsage(info, statuses: statuses))
        #expect(keys.total == 3 && keys.valid == 2 && keys.used == 1 && keys.free == 1)
        let cc = try #require(clearcoteUsage(info, statuses: statuses, profiles: []))
        #expect(cc.valid == 2 && cc.capacity == 2 && cc.free == 2, "a key that couldn't be checked counts as one seat")
        #expect(keyUsage(RuntimeInfo(), statuses: [:]) == nil)
    }

    @Test func updateNoticesListWhatChangedAndWhatFailed() {
        #expect(updateNotice(["cloak": ["status": "current"]]) == nil)
        let n = updateNotice(["clearcote_sdk": ["status": "updated", "version": "2.1"], "aliasmode-firefox": ["status": "failed", "message": "no network"]])
        #expect(n?.text == "Clearcote SDK updated to 2.1.\nAliasMode Firefox: no network" && n?.isError == true)
        #expect(updateNotice(["error": "offline"])?.text == "Couldn't check for browser updates: offline")
    }

    @Test func pastedTablesSplitOnTabsOrCommas() {
        #expect(parseTable("Profile 1\tshoes\nProfile 2\thats\n") == [["Profile 1", "shoes"], ["Profile 2", "hats"]])
        #expect(parseTable("name,term\r\n\"Shop, A\",\"say \"\"hi\"\"\"\r\n\r\n") == [["name", "term"], ["Shop, A", "say \"hi\""]])
    }

    @Test func rulesReadAsSentences() {
        #expect(ruleText(.every(minutes: 180)) == "Every 3 hours" && ruleText(.every(minutes: 90)) == "Every 90 minutes")
        #expect(ruleText(.daily(time: "09:00", days: [])) == "Every day at 09:00" && ruleText(.daily(time: "18:30", days: [0, 4])) == "Mon, Fri at 18:30")
    }
}

@Suite struct PictureTests {
    let c = Catalog.shared
    func line(_ step: Step) -> String { c.summarize(step) { _ in "" }.map(\.text).joined() }

    /// A PNG of `w` × `h` pixels with some detail, saved at `dpi`.
    func file(_ w: Int, _ h: Int, dpi: Double) throws -> URL {
        let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(CGColor(red: 0.3, green: 0.4, blue: 0.9, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        ctx.setFillColor(CGColor(red: 1, green: 0.8, blue: 0.2, alpha: 1)); ctx.fill(CGRect(x: 4, y: 4, width: w / 4, height: h / 2))
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("masq-pic-\(UUID().uuidString).png")
        let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, ctx.makeImage()!, [kCGImagePropertyDPIWidth: dpi, kCGImagePropertyDPIHeight: dpi] as CFDictionary)
        #expect(CGImageDestinationFinalize(dest))
        return url
    }

    @Test func aRetinaScreenshotIsLookedForAtThePagesSize() throws {
        let p = StepPicture(try StepPicture.from(file: try file(240, 88, dpi: 144)))
        #expect(p.size == CGSize(width: 120, height: 44) && p.object["scale"]?.number == 2 && !p.isEmpty && p.png != nil)
        #expect(StepPicture(try StepPicture.from(file: try file(120, 44, dpi: 72))).object["scale"]?.number == 1)
        #expect(throws: StepPicture.Problem.self) { try StepPicture.from(file: try file(1800, 200, dpi: 72)) }
        #expect(throws: StepPicture.Problem.self) { try StepPicture.from(file: URL(fileURLWithPath: "/etc/hosts")) }
    }

    @Test func pressPointNumberAndMatchAreKeptPlainly() {
        var p = StepPicture(["png": "x", "w": 10, "h": 10])
        p.point = CGPoint(x: 1.4, y: 0.25)
        #expect(p.point == CGPoint(x: 1, y: 0.25), "kept on the picture")
        p.nth = 1
        #expect(p.object["nth"] == nil, "number 1 is the default, so not stored")
        p.nth = 3; p.match = "loose"
        p.replace(with: ["png": "y", "w": 20, "h": 8])
        #expect(p.point == nil && p.nth == nil && p.match == "loose", "a new picture drops what was about the old one, keeps how closely to match")
    }

    @Test func picturesInTargetsSummariesAndChecks() {
        let pic: JSONValue = ["png": "abc", "scale": 1, "w": 20, "h": 10]
        #expect(Target(["by": [["image": [:]]]]).isFilled == false && Target(["by": [["image": pic]]]).isFilled)
        #expect(targetName(["by": [["image": pic]]]) == "the picture" && targetName(["by": [["css": "#go"], ["image": pic]]]) == "#go")
        #expect(Target(["by": [["css": "#go"], ["image": pic]]]).pictures.map(\.index) == [1])
        #expect(line(c.newStep("image", ["image": pic])) == "Click the picture")
        #expect(line(c.newStep("image", ["image": ["png": "abc", "nth": 2], "do": "hold", "seconds": "1-2"])) == "Click and hold the picture (number 2) for 1-2 s")
        #expect(line(c.newStep("image", ["do": "drag", "image": pic])) == "Drag the picture onto …")
        #expect(c.missing(c.newStep("image", ["image": [:]])) == ["Picture"])
        #expect(c.missing(c.newStep("image", ["image": pic, "do": "click"])) == [], "Onto belongs to Drag, hidden with it")
        #expect(c.missing(c.newStep("image", ["image": pic, "do": "drag"])) == ["Onto"])
        let spec = c.spec("image")!
        let seconds = spec.fields.first { $0.key == "seconds" }!
        #expect(!c.shows(seconds, in: spec, ["do": "click"]) && c.shows(seconds, in: spec, ["do": "hold"]))
    }
}

@Suite struct BlockTests {
    let c = Catalog.shared
    func line(_ step: Step) -> String { c.summarize(step) { _ in "" }.map(\.text).joined() }

    @Test func blocksAreListedRenamedAndTheirInputsAreVariables() {
        var login = c.newStep("define", ["name": "Log in", "inputs": "user, password"])
        login.branches?[0].steps = [c.newStep("define", ["name": "Inner"])]
        var off = c.newStep("define", ["name": "Off"])
        off.disabled = true
        let run1 = c.newStep("run_block", ["block": "Log in"]), run2 = c.newStep("run_block", ["block": "Other"])
        var group = c.newStep("group")
        group.branches?[0].steps = [run1]
        let steps = [login, off, group, run2]
        #expect(blocks(steps).map(\.name) == ["Log in", "Inner"] && blocks(steps).first?.inputs == ["user", "password"])
        #expect(writtenVars(steps, varFields: c.varFields).contains("password"))
        #expect(!canRunFrom(steps, login.id) && !canRunFrom(steps, login.branches![0].steps[0].id) && canRunFrom(steps, run1.id))
        let following = callers(steps, ofBlock: "Log in")
        let renamed = renameBlock(setParam(steps, login.id, "name", "Sign in"), callers: following, to: "Sign in")
        #expect(findStep(renamed, run1.id)?.p["block"] == "Sign in" && findStep(renamed, run2.id)?.p["block"] == "Other", "only the steps that ran it follow")
        let twin = steps + [c.newStep("define", ["name": "Log in"])]
        #expect(callers(twin, ofBlock: "Log in").isEmpty, "another block has the same name, so its callers keep it")
        // Typed letter by letter, the name passes through "" and through another block's name ("Other"): the callers
        // taken at the start follow to the end, and no step of the other block's is taken along.
        var typing = steps + [c.newStep("define", ["name": "Other"])]
        let mine = callers(typing, ofBlock: "Log in")
        for name in ["Log", "", "Other", "Othe", "Sign in"] { typing = renameBlock(setParam(typing, login.id, "name", .string(name)), callers: mine, to: name) }
        #expect(findStep(typing, run1.id)?.p["block"] == "Sign in" && findStep(typing, run2.id)?.p["block"] == "Other")
    }

    @Test func newStepsReadPlainly() {
        #expect(line(c.newStep("define", ["name": "Log in"])) == "Block Log in")
        #expect(line(c.newStep("run_block", ["block": "Log in"])) == "Run block Log in")
        #expect(line(c.newStep("run_block")) == "Run block …")
        #expect(line(c.newStep("wait_picture", ["image": ["png": "a"]])) == "Wait until the picture shows")
        #expect(line(c.newStep("if_picture", ["image": ["png": "a"], "state": "hidden"])) == "If the picture isn't showing")
        #expect(c.newStep("if_picture").branches?.map(\.k) == ["then"] && c.newStep("define").branches?.map(\.k) == ["body"])
        #expect(c.missing(c.newStep("wait_picture")) == ["Picture"] && c.missing(c.newStep("run_block")) == ["Block"])
    }
}

@Suite struct CatalogTests {
    let c = Catalog.shared
    func line(_ step: Step) -> String { c.summarize(step) { _ in "Login" }.map(\.text).joined() }

    @Test func theCatalogueLoadsWithEveryGroupUsed() {
        #expect(c.actions.count >= 70)
        #expect(Set(c.actions.map(\.group)) == Set(c.groups.map(\.id)))
    }

    @Test func aNewStepGetsDefaultsAndABlockItsBranches() {
        #expect(c.newStep("loop").branches?.first?.cond == nil, "a branch that takes no condition has none, not an empty one")
        #expect(c.newStep("if").branches?.first?.cond == Cond().json)
        #expect(c.newStep("goto").p["wait"] == "load")
        #expect(c.newStep("if").branches?.map(\.k) == ["then"])
        #expect(c.newStep("try").branches?.map(\.k) == ["try"])
        #expect(c.newStep("switch").branches?.map(\.k) == ["case"])
        #expect(c.newStep("click").branches == nil)
    }

    @Test func summariesFillInTheStepsOwnValues() {
        #expect(line(c.newStep("goto", ["url": "https://example.com"])) == "Go to https://example.com")
        #expect(line(c.newStep("goto")) == "Go to …")
        #expect(line(c.newStep("click", ["target": ["by": [["text": "Sign in"]]]])).contains("Sign in"))
        #expect(line(c.newStep("loop", ["count": 3])) == "Repeat 3 times")
        let ok: JSONValue = ["by": [["text": "OK"]], "name": "OK"]
        #expect(line(c.newStep("hold", ["target": ok])) == "Click and hold OK for 2 s", "an empty time holds for the default 2 s")
        #expect(line(c.newStep("hold", ["target": ok, "until": "change"])) == "Click and hold OK until it changes")
        #expect(line(c.newStep("dblhold", ["on": "point", "x": "480", "y": "345", "seconds": "1-2"])) == "Double click and hold at 480, 345 for 1-2 s")
        #expect(line(c.newStep("hold", ["on": "point", "until": "change", "watch": ["by": [["text": "Done"]], "name": "Done"]])) == "Click and hold at …, … until Done changes")
        #expect(line(c.newStep("loop", ["mode": "each", "list": "{{ rows }}", "as": "row"])) == "For each row in {{ rows }}")
        #expect(line(c.newStep("call", ["flow": "f1"])).contains("Login"))
        var cond = c.newStep("if")
        cond.branches![0].cond = ["rows": [["left": "{{ n }}", "op": "gt", "right": "3"], ["target": ["by": [["css": "#buy"]]], "op": "visible"]], "any": true]
        #expect(line(cond) == "If {{ n }} is greater than 3 or #buy is visible")
        #expect(line(c.newStep("retry")) == "Retry up to 3 times", "an empty number shows what it does when left empty")
    }

    @Test func missingNamesRequiredFieldsLeftEmpty() {
        #expect(c.missing(c.newStep("goto")) == ["Address"])
        #expect(c.missing(c.newStep("goto", ["url": "x"])) == [])
        #expect(c.missing(c.newStep("click", ["target": ["by": [["css": " "]]]])) == ["Element"] || !c.missing(c.newStep("click", ["target": ["by": [["css": " "]]]])).isEmpty)
        #expect(c.missing(c.newStep("loop")) == ["Times"], "only the fields of the chosen way of looping count")
        #expect(c.missing(Step(type: "nope")) == ["Unknown action nope"])
    }
}
