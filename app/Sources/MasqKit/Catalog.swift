import Foundation

// The action catalogue (catalog.json, shared with the runner) and what the builder derives from it:
// a new step with its defaults, a step's one-line summary, which fields show.

public struct Choice: Decodable, Hashable, Sendable {
    public var value: String
    public var label: String
    public init(_ value: String, _ label: String) { self.value = value; self.label = label }
    public init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        value = try c.decode(String.self)
        label = try c.decode(String.self)
    }
}

public struct Field: Decodable, Hashable, Identifiable, Sendable {
    public struct When: Decodable, Hashable, Sendable {
        public var key: String
        public var `in`: [String]
    }
    public var key: String
    public var label: String
    public var kind: String
    public var required: Bool?
    public var placeholder: String?
    public var hint: String?
    public var options: [Choice]?
    public var `default`: JSONValue?
    public var when: When?
    public var long: Bool?
    public var folder: Bool?
    public var save: Bool?
    public var id: String { key }
}

public struct BranchSpec: Decodable, Hashable, Sendable {
    public var k: String
    public var label: String
    public var cond: Bool?
    public var match: Bool?
    public var many: Bool?
    public var optional: Bool?
    /// How many of this branch a new block starts with (one, unless said: Do one of starts with two options).
    public var start: Int?
}

public struct Action: Decodable, Hashable, Identifiable, Sendable {
    public var type: String
    public var group: String
    public var label: String
    public var summary: String
    public var fields: [Field]
    public var block: Bool?
    public var branches: [BranchSpec]?
    /// False for blocks, whose time limit covers the whole block instead of one wait for the page.
    public var timeout: Bool?
    public var hint: String?
    /// Not offered in the builder's list of actions (a scraper's step is set up on its own page).
    public var hidden: Bool?
    public var id: String { type }
}

public struct ActionGroup: Decodable, Hashable, Identifiable, Sendable {
    public var id: String
    public var label: String
}

public struct Operators: Decodable, Hashable, Sendable {
    public var value: [Choice]
    public var element: [Choice]
    public var page: [Choice]
    /// Comparisons that take nothing on the right (is empty, exists).
    public var unary: [String]

    public func label(_ op: String) -> String { (value + element + page).first { $0.value == op }?.label ?? op }
    public func isElement(_ op: String) -> Bool { element.contains { $0.value == op } }
    public func isPage(_ op: String) -> Bool { page.contains { $0.value == op } }
}

public struct Catalog: Decodable, Sendable {
    public var groups: [ActionGroup]
    public var actions: [Action]
    public var operators: Operators

    /// The catalogue the app ships with. In a built app it is a bundle resource; from a source checkout it is the runner's own copy.
    public static let shared: Catalog = {
        let candidates = [
            Bundle.main.url(forResource: "catalog", withExtension: "json"),
            URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../runner/catalog.json").standardizedFileURL,
        ]
        for case let url? in candidates {
            if let data = try? Data(contentsOf: url), let c = try? JSONDecoder().decode(Catalog.self, from: data) { return c }
        }
        fatalError("Masq's action list (catalog.json) is missing from the app")
    }()

    public func spec(_ type: String) -> Action? { actions.first { $0.type == type } }

    /// Does a field apply, given the step's other choices?
    /// A field under a choice that is itself hidden is hidden too (the runner's check reads them the same way).
    public func shows(_ field: Field, in spec: Action, _ p: JSONObject, depth: Int = 0) -> Bool {
        guard let when = field.when else { return true }
        let other = spec.fields.first { $0.key == when.key }
        // As the runner reads it (`p.get(key) or default`): a choice left empty, false or null is the default.
        let given = p[when.key]
        let falsy: Bool = switch given {
        case nil, .null?, .bool(false)?, .int(0)?, .string("")?: true
        case .double(let d)?: d == 0
        case .array(let a)?: a.isEmpty
        case .object(let o)?: o.isEmpty
        default: false
        }
        guard when.in.contains((falsy ? other?.default : given).text) else { return false }
        return other.map { depth > 8 || shows($0, in: spec, p, depth: depth + 1) } ?? true
    }

    public func newBranch(_ b: BranchSpec) -> Branch {
        Branch(k: b.k, cond: b.cond == true ? Cond().json : nil, match: b.match == true ? "" : nil)
    }

    /// A fresh step of a kind, with the catalogue's defaults and the branches a block always has.
    public func newStep(_ type: String, _ p: JSONObject = [:]) -> Step {
        let spec = spec(type)
        var params = JSONObject()
        for f in spec?.fields ?? [] {
            if let d = f.default { params[f.key] = d } else if f.kind == "cond", f.required == true { params[f.key] = Cond().json }
        }
        if type == "scrape", let setup = (try? JSONValue(encoding: ScraperSpec.inFlow))?.object {
            for (k, v) in setup.pairs { params[k] = v }       // a scraper in a flow starts on the page the flow is on
        }
        for (k, v) in p.pairs { params[k] = v }
        return Step(type: type, p: params, branches: spec?.branches.map { $0.filter { $0.optional != true }.flatMap { b in (0..<(b.start ?? 1)).map { _ in newBranch(b) } } })
    }

    /// The fields of a kind that name a variable the step writes.
    public func varFields(_ type: String) -> [String] {
        (spec(type)?.fields ?? []).filter { $0.kind == "var" || $0.kind == "vars" }.map(\.key)
    }

    public func condText(_ value: JSONValue?) -> String {
        let cond = Cond(value)
        if cond.rows.isEmpty { return "always" }
        let parts = cond.rows.map { raw -> String in
            if raw["rows"]?.array != nil { return "(\(condText(raw)))" }
            let row = CondRow(raw)
            if row.op == "expr" { let t = cut(row.left, 40); return t.isEmpty ? "…" : t }
            let element = operators.isElement(row.op)
            if !element && row.left.trimmed.isEmpty && row.right.trimmed.isEmpty { return "…" }
            let subject = element ? targetName(row.target ?? raw["left"]) : operators.isPage(row.op) ? "" : cut(row.left, 28)
            let right = operators.unary.contains(row.op) ? "" : " " + cut(row.right, 24)
            return "\(subject) \(operators.label(row.op))\(right)".trimmed
        }
        return parts.joined(separator: cond.any ? " or " : " and ")
    }

    /// A step in one line: the catalogue's summary with the step's own values filled in.
    public func summarize(_ step: Step, flowName: (String) -> String) -> [SummaryPart] {
        guard let spec = spec(step.type) else { return [SummaryPart(step.type)] }
        let p = step.p
        if step.type == "if" { return [SummaryPart("If "), SummaryPart(condText(step.branches?.first?.cond), value: true)] }
        if step.type == "image" {
            let doing = p["do"]?.string ?? "click"
            let verb: [String: String] = ["click": "Click", "dblclick": "Double click", "rclick": "Right click", "hover": "Hover over", "move": "Move the mouse to",
                                          "hold": "Click and hold", "dblhold": "Double click and hold", "drag": "Drag"]
            let pic = StepPicture(p["image"])
            var out = [SummaryPart("\(verb[doing] ?? "Click") "), SummaryPart(pic.isEmpty ? "…" : "the picture", value: true)]
            if let n = pic.nth { out.append(SummaryPart(" (number \(n))")) }
            if doing == "hold" || doing == "dblhold" {
                out += p["until"]?.string == "change" ? [SummaryPart(" until it changes")]
                    : [SummaryPart(" for "), SummaryPart(p["seconds"].text.isEmpty ? "2" : p["seconds"].text, value: true), SummaryPart(" s")]
            } else if doing == "drag" {
                out += p["to"]?.string == "offset" ? [SummaryPart(" by "), SummaryPart("\(p["dx"].text.isEmpty ? "0" : p["dx"].text), \(p["dy"].text.isEmpty ? "0" : p["dy"].text)", value: true)]
                    : [SummaryPart(" onto "), SummaryPart(StepPicture(p["dest"]).isEmpty ? "…" : "another picture", value: true)]
            }
            return out
        }
        if step.type == "hold" || step.type == "dblhold" {
            let at: [SummaryPart]
            if p["on"]?.string == "point" {
                let x = p["x"].text.isEmpty ? "…" : p["x"].text, y = p["y"].text.isEmpty ? "…" : p["y"].text
                at = [SummaryPart(" at "), SummaryPart("\(x), \(y)", value: true)]
            } else {
                let name = targetName(p["target"])
                at = [SummaryPart(" "), SummaryPart(name.isEmpty ? "…" : name, value: true)]
            }
            let until = p["until"]?.string == "change"
                ? [SummaryPart(" until "), SummaryPart(p["watch"].map(targetName).flatMap { $0.isEmpty ? nil : $0 } ?? "it", value: true), SummaryPart(" changes")]
                : [SummaryPart(" for "), SummaryPart(p["seconds"].text.isEmpty ? "2" : p["seconds"].text, value: true), SummaryPart(" s")]
            return [SummaryPart(spec.label)] + at + until
        }
        if step.type == "scrape" { return scrapeSummary(step) }
        if step.type == "loop" {
            let alias = p["as"].text.isEmpty ? "item" : p["as"].text
            switch p["mode"]?.string ?? "times" {
            case "times": return [SummaryPart("Repeat "), SummaryPart(p["count"].text.isEmpty ? "?" : p["count"].text, value: true), SummaryPart(" times")]
            case "each": return [SummaryPart("For each "), SummaryPart(alias, value: true), SummaryPart(" in "), SummaryPart(cut(p["list"].text), value: true)]
            case "elements":
                let name = targetName(p["target"])
                return [SummaryPart("For each "), SummaryPart(alias, value: true), SummaryPart(" of "), SummaryPart(name.isEmpty ? "elements" : name, value: true)]
            case "time": return [SummaryPart("Repeat for "), SummaryPart(p["seconds"].text.isEmpty ? "…" : p["seconds"].text, value: true), SummaryPart(" s")]
            case let mode: return [SummaryPart(mode == "while" ? "While " : "Repeat until "), SummaryPart(condText(p["cond"]), value: true)]
            }
        }
        var out: [SummaryPart] = []
        var rest = Substring(spec.summary)
        while let m = rest.firstMatch(of: #/\{(\w+)\}/#) {
            if m.range.lowerBound > rest.startIndex { out.append(SummaryPart(String(rest[..<m.range.lowerBound]))) }
            rest = rest[m.range.upperBound...]
            let key = String(m.output.1)
            let field = spec.fields.first { $0.key == key }
            let v = p[key]
            var text = ""
            switch field?.kind {
            case "target": text = targetName(v)
            case "flow": text = v.text.isEmpty ? "" : flowName(v.text)
            case "choice":
                let chosen = (v ?? field?.default).text
                text = (field?.options?.first { $0.value == chosen }?.label ?? chosen).lowercased()
            case "cond": text = condText(v)
            default:
                if let v, v.object == nil, v.array == nil, !v.text.isEmpty { text = cut(v.text) }
                else if field?.kind == "number" || field?.kind == "seconds", let ph = field?.placeholder, ph.wholeMatch(of: #/[\d.-]+/#) != nil { text = ph }   // what it does when left empty
            }
            let showing = field.map { shows($0, in: spec, p) } ?? true
            if !text.isEmpty && showing { out.append(SummaryPart(text, value: true)) }
            else if field?.required == true && showing { out.append(SummaryPart("…", value: true)) }
        }
        if !rest.trimmingCharacters(in: .whitespaces).isEmpty { out.append(SummaryPart(String(rest))) }
        if !out.contains(where: { !$0.text.trimmed.isEmpty }) { return [SummaryPart(spec.label)] }
        return out
    }

    private func scrapeSummary(_ step: Step) -> [SummaryPart] {
        let p = step.p
        if p["mode"]?.string == "value" {
            let find: String = switch p["find"]?.string ?? "all" {
            case "code": "a code"
            case "number": "a number"
            case "email": "an email address"
            case "link": "a web address"
            case "phone": "a phone number"
            case "between": p["after"].text.trimmed.isEmpty ? "text between…" : "the text after “\(cut(p["after"].text.trimmed, 20))”"
            case "pattern": "a pattern"
            default: "the text"
            }
            let place: String = switch p["from"]?.string ?? "page" {
            case "element": targetName(p["target"]).isEmpty ? "…" : targetName(p["target"])
            case "var": p["text"].text.trimmed.isEmpty ? "…" : cut(p["text"].text.trimmed, 30)
            case "url": "the page address"
            default: "the page"
            }
            let into = p["into"].text.trimmed
            let on = (p["from"]?.string ?? "page") == "page" ? " on " : " in "
            return [SummaryPart("Find "), SummaryPart(find, value: true), SummaryPart(on), SummaryPart(place, value: true), SummaryPart(" into "), SummaryPart(into.isEmpty ? "…" : into, value: true)]
        }
        let spec = step.scraperSpec
        let lines = spec.urls.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty && !$0.hasPrefix("#") }
        let start: String = if spec.source == "here" { "the page open now" }
            else if let first = lines.first { lines.count > 1 ? "\(cut(first, 34)) and \(lines.count - 1) more" : cut(first) }
            else if !spec.urlsFile.trimmed.isEmpty { "addresses from a file" } else { "…" }
        let what = spec.collect == "page" ? "whole pages" : spec.fields.isEmpty ? "no fields yet" : spec.fields.count == 1 ? "1 field" : "\(spec.fields.count) fields"
        let into = p["rows_into"].text.trimmed
        return [SummaryPart("Scrape "), SummaryPart(start, value: true), SummaryPart(" (\(what)) into "), SummaryPart(into.isEmpty ? "scraped" : into, value: true)]
    }

    /// Required fields left empty: the quick check the list shows a mark for (the full check runs before a run).
    public func missing(_ step: Step) -> [String] {
        guard let spec = spec(step.type) else { return ["Unknown action \(step.type)"] }
        func empty(_ v: JSONValue?) -> Bool {
            switch v {
            case nil, .null?: return true
            case .string(let s)?: return s.trimmed.isEmpty          // as the runner's check: spaces alone are empty
            case .array(let a)?: return a.isEmpty
            case .object(let o)? where o["by"] != nil: return !Target(v).isFilled
            case .object(let o)?: return o.isEmpty
            default: return false
            }
        }
        return spec.fields.filter { $0.required == true && shows($0, in: spec, step.p) && ($0.kind == "image" ? StepPicture(step.p[$0.key]).isEmpty : empty(step.p[$0.key])) }.map(\.label)
    }
}

/// A piece of a step's summary; `value` marks the step's own values, which the list shows stronger.
public struct SummaryPart: Hashable, Sendable {
    public var text: String
    public var value: Bool
    public init(_ text: String, value: Bool = false) { self.text = text; self.value = value }
}

private func cut(_ s: String, _ n: Int = 46) -> String { s.count > n ? String(s.prefix(n - 1)) + "…" : s }

/// What to call a step's element in the list.
public func targetName(_ value: JSONValue?) -> String {
    if let s = value?.string { return cut(s.trimmed) }
    let t = Target(value)
    if let name = t.name, !name.isEmpty { return name }
    guard let c = t.by.first(where: { $0["image"] == nil }) ?? t.by.first else { return "" }
    if c["image"] != nil { return StepPicture(c["image"]).isEmpty ? "" : "the picture" }
    for key in ["label", "text", "placeholder", "testid"] { if let v = c[key]?.string { return cut(v) } }
    if let role = c["role"]?.string { return cut("\(role) \(c["name"].text)".trimmed) }
    return cut(c["css"]?.string ?? c["xpath"]?.string ?? "")
}

// MARK: Typed views of a step's free-form values

/// How a step finds its element: ways to find it, tried in order. Kept as JSON so nothing the picker returns is lost.
public struct Target: Hashable, Sendable {
    public static let kinds: [(key: String, label: String)] = [
        ("text", "Text"), ("label", "Label"), ("role", "Role and name"), ("placeholder", "Placeholder"), ("testid", "Test ID"), ("css", "CSS selector"), ("xpath", "XPath"),
    ]
    public var object: JSONObject

    public init(_ value: JSONValue? = nil) {
        object = value?.object ?? [:]
        if object["by"]?.array == nil { object["by"] = [["css": ""]] }
    }

    public var json: JSONValue { .object(object) }
    public var by: [JSONObject] {
        get { (object["by"]?.array ?? []).compactMap(\.object) }
        set { object["by"] = .array(newValue.map(JSONValue.object)) }
    }
    public var name: String? {
        get { object["name"]?.string }
        set { object["name"] = newValue.flatMap { $0.isEmpty ? nil : .string($0) } }
    }
    /// Part of the address (or the name) of the frame the element is in; nil when it isn't in a frame.
    public var frame: String? {
        get { object["frame"]?.array.map { $0.first?["url"]?.string ?? $0.first?["name"]?.string ?? "" } }
        set { object["frame"] = newValue.map { JSONValue.array([.object(["url": .string($0)])]) } }
    }
    public var isFilled: Bool {
        by.contains { c in c["image"] != nil ? !StepPicture(c["image"]).isEmpty : c.pairs.contains { $0.key != "exact" && !$0.value.text.trimmed.isEmpty } }
    }
    /// The ways that are pictures, by their place among all the ways.
    public var pictures: [(index: Int, picture: StepPicture)] { by.enumerated().compactMap { i, c in c["image"].map { (i, StepPicture($0)) } } }

    /// "image" for a picture; otherwise the kind of text the way holds.
    public static func kind(of cand: JSONObject) -> String { cand["image"] != nil ? "image" : kinds.first { cand[$0.key] != nil }?.key ?? "css" }
    /// The text a way of finding holds: the name for a role, the value otherwise.
    public static func text(of cand: JSONObject) -> String { cand[kind(of: cand) == "role" ? "name" : kind(of: cand)].text }
}

/// Conditions joined by "all" or "any".
public struct Cond: Hashable, Sendable {
    public var object: JSONObject
    public init(_ value: JSONValue? = nil) {
        object = value?.object ?? ["rows": [CondRow.blank]]
    }
    public var json: JSONValue { .object(object) }
    public var rows: [JSONValue] {
        get { object["rows"]?.array ?? [] }
        set { object["rows"] = .array(newValue) }
    }
    public var any: Bool {
        get { object["any"]?.bool ?? false }
        set { object["any"] = newValue ? .bool(true) : nil }
    }
}

public struct CondRow: Hashable, Sendable {
    public static let blank: JSONValue = ["left": "", "op": "eq", "right": ""]
    public var object: JSONObject
    public init(_ value: JSONValue) { object = value.object ?? [:] }
    public var json: JSONValue { .object(object) }
    public var op: String { get { object["op"]?.string ?? "eq" } set { object["op"] = .string(newValue) } }
    public var left: String { get { object["left"].text } set { object["left"] = .string(newValue) } }
    public var right: String { get { object["right"].text } set { object["right"] = .string(newValue) } }
    public var target: JSONValue? { get { object["target"] } set { object["target"] = newValue } }
    public var not: Bool { get { object["not"]?.bool ?? false } set { object["not"] = newValue ? .bool(true) : nil } }
}
