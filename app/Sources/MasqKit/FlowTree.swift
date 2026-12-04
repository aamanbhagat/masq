import Foundation

// The flow's step tree and every edit the builder makes to it. Each function returns a new tree and
// leaves its input alone, so undo is a list of earlier flows. No screens and no catalogue in here.

/// Text that the core may hold as a number (a step's time limit written by hand in a flow file).
public struct LooseText: Codable, Hashable, Sendable {
    public var text: String
    public init(_ text: String) { self.text = text }
    public init(from decoder: Decoder) throws { text = try JSONValue(from: decoder).text }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(text) }
}

public struct ErrorPolicy: Codable, Hashable, Sendable {
    public var mode: String            // stop, continue or retry
    public var attempts: Int?
    public var delay: Double?
    public var backoff: String?        // fixed, grow or random
    public init(mode: String) { self.mode = mode }
}

public struct Branch: Codable, Hashable, Sendable {
    public var k: String
    public var steps: [Step]
    public var cond: JSONValue?
    public var match: String?
    public init(k: String, steps: [Step] = [], cond: JSONValue? = nil, match: String? = nil) {
        self.k = k; self.steps = steps; self.cond = cond; self.match = match
    }
}

public struct Step: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var type: String
    public var p: JSONObject
    public var branches: [Branch]?
    public var disabled: Bool?
    public var note: String?
    public var timeout: LooseText?
    public var onError: ErrorPolicy?
    public var before: LooseText?
    public var after: LooseText?

    public init(id: String = newStepID(), type: String, p: JSONObject = [:], branches: [Branch]? = nil) {
        self.id = id; self.type = type; self.p = p; self.branches = branches
    }

    enum CodingKeys: String, CodingKey { case id, type, p, branches, disabled, note, timeout, before, after, onError = "on_error" }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? newStepID()
        type = try c.decode(String.self, forKey: .type)
        p = try c.decodeIfPresent(JSONObject.self, forKey: .p) ?? [:]
        branches = try c.decodeIfPresent([Branch].self, forKey: .branches)
        disabled = try c.decodeIfPresent(Bool.self, forKey: .disabled)
        note = try c.decodeIfPresent(String.self, forKey: .note)
        timeout = try c.decodeIfPresent(LooseText.self, forKey: .timeout)
        onError = try c.decodeIfPresent(ErrorPolicy.self, forKey: .onError)
        before = try c.decodeIfPresent(LooseText.self, forKey: .before)
        after = try c.decodeIfPresent(LooseText.self, forKey: .after)
    }

    public var isDisabled: Bool { disabled == true }
    /// Every step inside this one, at any depth.
    public var inner: [Step] { walk((branches ?? []).flatMap(\.steps)) }
}

public struct FlowVar: Codable, Hashable, Sendable {
    public var name: String
    public var type: String            // text, number, bool, list, object or secret
    public var `default`: JSONValue?
    public var perProfile: Bool?
    public init(name: String, type: String, default value: JSONValue? = nil) { self.name = name; self.type = type; self.default = value }
    enum CodingKeys: String, CodingKey { case name, type, `default`, perProfile = "per_profile" }
}

public struct FlowSettings: Codable, Hashable, Sendable {
    public var pace: String?           // careful, normal or quick
    public var stepTimeout: Double?
    public var onError: String?        // stop or continue
    public var keepOpen: Bool?
    public init(pace: String? = "normal") { self.pace = pace }
    enum CodingKeys: String, CodingKey { case pace, stepTimeout = "step_timeout", onError = "on_error", keepOpen = "keep_open" }
}

public struct Flow: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var description: String?
    /// nil for a flow of steps; "scraper" for a scraper (one scrape step, edited on a page of its own).
    public var kind: String?
    public var vars: [FlowVar]
    public var inputs: [String]
    public var outputs: [String]
    public var settings: FlowSettings
    public var steps: [Step]

    public init(name: String) {
        id = ""; self.name = name; vars = []; inputs = []; outputs = []; settings = FlowSettings(); steps = []
    }

    enum CodingKeys: String, CodingKey { case id, name, description, kind, vars, inputs, outputs, settings, steps }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        description = try c.decodeIfPresent(String.self, forKey: .description)
        kind = try c.decodeIfPresent(String.self, forKey: .kind)
        vars = try c.decodeIfPresent([FlowVar].self, forKey: .vars) ?? []
        inputs = try c.decodeIfPresent([String].self, forKey: .inputs) ?? []
        outputs = try c.decodeIfPresent([String].self, forKey: .outputs) ?? []
        settings = try c.decodeIfPresent(FlowSettings.self, forKey: .settings) ?? FlowSettings()
        steps = try c.decodeIfPresent([Step].self, forKey: .steps) ?? []
    }
}

/// A place a step can go: position `index` in branch `branch` of step `parent` (nil for the top level).
public struct Loc: Hashable, Sendable {
    public var parent: String?
    public var branch: Int
    public var index: Int
    public init(parent: String?, branch: Int, index: Int) { self.parent = parent; self.branch = branch; self.index = index }
}

public func newStepID() -> String {
    "s" + String((0..<7).map { _ in "abcdefghijklmnopqrstuvwxyz0123456789".randomElement()! })
}

// MARK: Reading the tree

/// Every step in the tree, parents before children.
public func walk(_ steps: [Step]) -> [Step] {
    steps.flatMap { [$0] + walk(($0.branches ?? []).flatMap(\.steps)) }
}

public func findStep(_ steps: [Step], _ id: String) -> Step? {
    for s in steps {
        if s.id == id { return s }
        for b in s.branches ?? [] { if let hit = findStep(b.steps, id) { return hit } }
    }
    return nil
}

/// Where a step is.
public func locate(_ steps: [Step], _ id: String, parent: String? = nil, branch: Int = 0) -> Loc? {
    for (i, s) in steps.enumerated() {
        if s.id == id { return Loc(parent: parent, branch: branch, index: i) }
        for (b, br) in (s.branches ?? []).enumerated() {
            if let hit = locate(br.steps, id, parent: s.id, branch: b) { return hit }
        }
    }
    return nil
}

/// The steps at a place's list: the top level, or one branch of a block.
private func list(_ steps: [Step], at loc: Loc) -> [Step]? {
    guard let parent = loc.parent else { return steps }
    guard let bs = findStep(steps, parent)?.branches, bs.indices.contains(loc.branch) else { return nil }
    return bs[loc.branch].steps
}

/// Is `id` the step `inside` or somewhere within it?
public func within(_ steps: [Step], _ id: String, inside: String) -> Bool {
    guard let top = findStep(steps, inside) else { return false }
    return top.id == id || top.inner.contains { $0.id == id }
}

/// The chosen steps without any that sit inside another chosen step, in the order they appear.
public func roots(_ steps: [Step], _ ids: [String]) -> [Step] {
    let chosen = Set(ids)
    var out: [Step] = []
    func visit(_ list: [Step]) {
        for s in list {
            if chosen.contains(s.id) { out.append(s) } else { for b in s.branches ?? [] { visit(b.steps) } }
        }
    }
    visit(steps)
    return out
}

// MARK: Editing the tree

/// Rebuilds the tree with the list at (`parent`, `branch`) replaced by `f(list)`.
private func editList(_ steps: [Step], parent: String?, branch: Int, _ f: ([Step]) -> [Step]) -> [Step] {
    guard let parent else { return f(steps) }
    return steps.map { s in
        guard let bs = s.branches else { return s }
        var s = s
        s.branches = bs.enumerated().map { i, b in
            var b = b
            b.steps = s.id == parent ? (i == branch ? f(b.steps) : b.steps) : editList(b.steps, parent: parent, branch: branch, f)
            return b
        }
        return s
    }
}

/// Rebuilds the tree with one step replaced by `f(step)`.
public func update(_ steps: [Step], _ id: String, _ f: (Step) -> Step) -> [Step] {
    steps.map { s in
        if s.id == id { return f(s) }
        guard let bs = s.branches else { return s }
        var s = s
        s.branches = bs.map { b in var b = b; b.steps = update(b.steps, id, f); return b }
        return s
    }
}

public func setParam(_ steps: [Step], _ id: String, _ key: String, _ value: JSONValue?) -> [Step] {
    update(steps, id) { s in var s = s; s.p[key] = value; return s }
}

public func insert(_ steps: [Step], at loc: Loc, _ added: [Step]) -> [Step] {
    editList(steps, parent: loc.parent, branch: loc.branch) { list in
        let i = min(max(0, loc.index), list.count)
        return Array(list[..<i]) + added + Array(list[i...])
    }
}

public func remove(_ steps: [Step], _ ids: [String]) -> [Step] {
    let gone = Set(ids)
    func prune(_ list: [Step]) -> [Step] {
        list.filter { !gone.contains($0.id) }.map { s in
            guard let bs = s.branches else { return s }
            var s = s
            s.branches = bs.map { b in var b = b; b.steps = prune(b.steps); return b }
            return s
        }
    }
    return prune(steps)
}

/// Moves steps to a place. Returns the tree unchanged when the place is inside one of the steps being moved.
public func move(_ steps: [Step], _ ids: [String], to: Loc) -> [Step] {
    let moving = roots(steps, ids)
    if moving.isEmpty { return steps }
    if let parent = to.parent, moving.contains(where: { within(steps, parent, inside: $0.id) }) { return steps }
    guard let target = list(steps, at: to) else { return steps }
    // Taking the steps out shifts later places in the same list down.
    let movingIDs = Set(moving.map(\.id))
    let before = target.prefix(to.index).filter { movingIDs.contains($0.id) }.count
    return insert(remove(steps, moving.map(\.id)), at: Loc(parent: to.parent, branch: to.branch, index: to.index - before), moving)
}

/// The same tree with an id of its own for every step: a step whose id an earlier step has gets that id with "-2", "-3"… added.
/// Recordings made before 0.3.7 numbered their steps from 1 each time, so a flow recorded into twice holds steps that share
/// an id, and to the editor those are one step (choosing or deleting one does the same to the other).
/// The ids depend only on the tree, so a flow loaded again gets the same ones.
public func uniqueIDs(_ steps: [Step]) -> [Step] {
    var taken = Set(walk(steps).map(\.id))
    var seen: Set<String> = []
    func fix(_ list: [Step]) -> [Step] {
        list.map { step in
            var step = step
            if !seen.insert(step.id).inserted {
                var n = 2
                while taken.contains("\(step.id)-\(n)") { n += 1 }
                step.id = "\(step.id)-\(n)"
                taken.insert(step.id)
            }
            step.branches = step.branches?.map { b in var b = b; b.steps = fix(b.steps); return b }
            return step
        }
    }
    return fix(steps)
}

// MARK: Flows as files

/// What an exported file holds: a flow and every flow it runs, so it works wherever it is imported.
public struct FlowFile: Codable, Sendable {
    public var masq = "flows"
    public var version = 1
    public var flows: [Flow]
}

public struct NotAFlowFile: Error {}

private func mapSteps(_ steps: [Step], _ change: (Step) -> Step) -> [Step] {
    steps.map { step in
        var step = change(step)
        step.branches = step.branches?.map { b in var b = b; b.steps = mapSteps(b.steps, change); return b }
        return step
    }
}

/// A flow as a file to keep or pass on, with the flows its Run flow steps use. Secret variables go without their values:
/// a password typed while recording stays on this Mac.
public func flowFile(for flow: Flow, among all: [Flow]) throws -> Data {
    var out: [Flow] = []
    func add(_ flow: Flow) {
        guard !out.contains(where: { $0.id == flow.id }) else { return }
        var kept = flow
        kept.vars = kept.vars.map { v in var v = v; if v.type == "secret" { v.default = nil }; return v }
        out.append(kept)
        for step in walk(flow.steps) where step.type == "call" {
            if let called = all.first(where: { $0.id == step.p["flow"]?.string }) { add(called) }
        }
    }
    add(flow)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    return try encoder.encode(FlowFile(flows: out))
}

/// The flows in an exported file, ready to save as new ones: new ids (their Run flow steps follow), names not in `taken`,
/// and an id of its own for every step.
public func flows(inFile data: Data, taken: [String]) throws -> [Flow] {
    guard let file = try? JSONDecoder().decode(FlowFile.self, from: data), file.masq == "flows", !file.flows.isEmpty else { throw NotAFlowFile() }
    // Every flow in the file is a new one, whatever its id (a file put together by hand may give two the same, or none).
    // A Run flow step follows an id only one flow in the file had.
    let fresh = file.flows.map { _ in UUID().uuidString.lowercased() }
    var ids: [String: String] = [:], shared = Set<String>()
    for (old, new) in zip(file.flows, fresh) where !old.id.isEmpty {
        if ids[old.id] == nil { ids[old.id] = new } else { shared.insert(old.id) }
    }
    for id in shared { ids[id] = nil }
    var names = Set(taken)
    return zip(file.flows, fresh).map { old, new in
        var flow = old
        flow.id = new
        let base = old.name.isEmpty ? "Imported flow" : old.name
        var name = base, n = 2
        while names.contains(name) { name = "\(base) \(n)"; n += 1 }
        names.insert(name)
        flow.name = name
        flow.steps = uniqueIDs(mapSteps(old.steps) { step in
            guard step.type == "call", let to = ids[step.p["flow"]?.string ?? ""] else { return step }
            var step = step
            step.p["flow"] = .string(to)
            return step
        })
        return flow
    }
}

/// A copy with fresh ids all the way down.
public func clone(_ step: Step) -> Step {
    var copy = step
    copy.id = newStepID()
    copy.branches = step.branches?.map { b in var b = b; b.steps = b.steps.map(clone); return b }
    return copy
}

/// Copies the chosen steps, right after the last of them. Returns the tree and the copies' ids.
public func duplicate(_ steps: [Step], _ ids: [String]) -> ([Step], [String]) {
    let picked = roots(steps, ids)
    guard let last = picked.last, let at = locate(steps, last.id) else { return (steps, []) }
    let copies = picked.map(clone)
    return (insert(steps, at: Loc(parent: at.parent, branch: at.branch, index: at.index + 1), copies), copies.map(\.id))
}

/// Puts the chosen steps (which must sit next to each other in one list) inside a new block, in its first branch.
public func wrap(_ steps: [Step], _ ids: [String], in block: Step) -> [Step] {
    let picked = roots(steps, ids)
    guard let first = picked.first, let at = locate(steps, first.id), var branches = block.branches, !branches.isEmpty else { return steps }
    let places = picked.compactMap { locate(steps, $0.id) }
    let siblings = places.count == picked.count && places.allSatisfy { $0.parent == at.parent && $0.branch == at.branch }
    let indices = places.map(\.index).sorted()
    // Next to each other, too: wrapping A and B of A, X, B would move X after them.
    if !siblings || indices.last! - indices.first! != indices.count - 1 { return steps }
    var filled = block
    branches[0].steps = picked
    filled.branches = branches
    return insert(remove(steps, picked.map(\.id)), at: at, [filled])
}

/// Replaces a block by the steps of all its branches, in order.
public func unwrap(_ steps: [Step], _ id: String) -> [Step] {
    guard let at = locate(steps, id), let branches = findStep(steps, id)?.branches else { return steps }
    return insert(remove(steps, [id]), at: at, branches.flatMap(\.steps))
}

public func addBranch(_ steps: [Step], _ id: String, _ branch: Branch, at index: Int? = nil) -> [Step] {
    update(steps, id) { s in
        var s = s
        var bs = s.branches ?? []
        bs.insert(branch, at: min(index ?? bs.count, bs.count))
        s.branches = bs
        return s
    }
}

/// Removes a branch; its steps go with it.
public func removeBranch(_ steps: [Step], _ id: String, at index: Int) -> [Step] {
    update(steps, id) { s in
        var s = s
        if s.branches?.indices.contains(index) == true { s.branches?.remove(at: index) }
        return s
    }
}

public func setBranch(_ steps: [Step], _ id: String, at index: Int, _ change: (inout Branch) -> Void) -> [Step] {
    update(steps, id) { s in
        var s = s
        if s.branches?.indices.contains(index) == true { change(&s.branches![index]) }
        return s
    }
}

// MARK: What the list shows

/// One line of the step list.
public enum Row: Hashable, Identifiable, Sendable {
    case step(Step, depth: Int, number: Int, loc: Loc)
    /// A branch's heading: Else, Case, If it fails.
    case branch(owner: Step, branch: Int, depth: Int)
    /// "Nothing here yet": a place to drop into an empty branch.
    case empty(owner: Step, branch: Int, depth: Int)
    case end(owner: Step, depth: Int)

    public var id: String {
        switch self {
        case .step(let s, _, _, _): s.id
        case .branch(let o, let b, _): "\(o.id)-b\(b)"
        case .empty(let o, let b, _): "\(o.id)-e\(b)"
        case .end(let o, _): "\(o.id)-end"
        }
    }
    public var depth: Int {
        switch self {
        case .step(_, let d, _, _), .branch(_, _, let d), .empty(_, _, let d), .end(_, let d): d
        }
    }
    public var step: Step? { if case .step(let s, _, _, _) = self { return s } else { return nil } }
}

/// The tree as the rows of the list, top to bottom. A collapsed block shows only its own row.
public func rows(_ steps: [Step], collapsed: Set<String> = []) -> [Row] {
    var out: [Row] = []
    var n = 0
    func visit(_ list: [Step], depth: Int, parent: String?, branch: Int) {
        for (index, step) in list.enumerated() {
            n += 1
            out.append(.step(step, depth: depth, number: n, loc: Loc(parent: parent, branch: branch, index: index)))
            guard let branches = step.branches, !branches.isEmpty else { continue }   // no branches (a file may say []): no End
            if collapsed.contains(step.id) { n += step.inner.count; continue }
            for (bi, b) in branches.enumerated() {
                // The first branch reads from the block's own row.
                if bi > 0 || !["body", "then", "try"].contains(b.k) { out.append(.branch(owner: step, branch: bi, depth: depth)) }
                if b.steps.isEmpty { out.append(.empty(owner: step, branch: bi, depth: depth + 1)) }
                else { visit(b.steps, depth: depth + 1, parent: step.id, branch: bi) }
            }
            out.append(.end(owner: step, depth: depth))
        }
    }
    visit(steps, depth: 0, parent: nil, branch: 0)
    return out
}

/// Where a step dropped on the line just above row `i` goes (`i` may be one past the last row). Every line
/// between two rows is exactly one place, because a block's End is a row of its own: above the End is
/// "inside, at the end"; below it is "after the block".
public func dropLoc(_ list: [Row], _ i: Int, steps: [Step]) -> Loc {
    guard list.indices.contains(i) else { return Loc(parent: nil, branch: 0, index: steps.count) }
    switch list[i] {
    case .step(_, _, _, let loc): return loc
    case .empty(let owner, let branch, _): return Loc(parent: owner.id, branch: branch, index: 0)
    case .branch(let owner, 0, _): return Loc(parent: owner.id, branch: 0, index: 0)   // under the block's own row
    case .branch(let owner, let branch, _):
        return Loc(parent: owner.id, branch: branch - 1, index: owner.branches?[branch - 1].steps.count ?? 0)
    case .end(let owner, _):
        guard let branches = owner.branches, !branches.isEmpty else { return locate(steps, owner.id).map { Loc(parent: $0.parent, branch: $0.branch, index: $0.index + 1) } ?? Loc(parent: nil, branch: 0, index: steps.count) }
        return Loc(parent: owner.id, branch: branches.count - 1, index: branches[branches.count - 1].steps.count)
    }
}

/// One place up or down for a step, stepping into and out of blocks the way the list reads.
public func nudge(_ steps: [Step], _ id: String, by dir: Int) -> [Step] {
    guard let at = locate(steps, id), let siblings = list(steps, at: at) else { return steps }
    let parent = at.parent.flatMap { findStep(steps, $0) }
    if dir < 0 {
        if at.index > 0 {
            let prev = siblings[at.index - 1]
            if let bs = prev.branches, let last = bs.last {                 // into the end of the block above
                return move(steps, [id], to: Loc(parent: prev.id, branch: bs.count - 1, index: last.steps.count))
            }
            return move(steps, [id], to: Loc(parent: at.parent, branch: at.branch, index: at.index - 1))
        }
        guard let parent, let bs = parent.branches else { return steps }
        if at.branch > 0 { return move(steps, [id], to: Loc(parent: parent.id, branch: at.branch - 1, index: bs[at.branch - 1].steps.count)) }
        return locate(steps, parent.id).map { move(steps, [id], to: $0) } ?? steps     // out, above the block
    }
    if at.index < siblings.count - 1 {
        let next = siblings[at.index + 1]
        if next.branches?.isEmpty == false { return move(steps, [id], to: Loc(parent: next.id, branch: 0, index: 0)) }   // into the block below
        return move(steps, [id], to: Loc(parent: at.parent, branch: at.branch, index: at.index + 2))
    }
    guard let parent, let bs = parent.branches else { return steps }
    if at.branch < bs.count - 1 { return move(steps, [id], to: Loc(parent: parent.id, branch: at.branch + 1, index: 0)) }
    guard let out = locate(steps, parent.id) else { return steps }
    return move(steps, [id], to: Loc(parent: out.parent, branch: out.branch, index: out.index + 1))   // out, below the block
}

// MARK: Helpers the screens share

/// Every variable a flow's steps write to, so pickers can offer it. `varFields` names a step kind's fields that hold a variable name.
public func writtenVars(_ steps: [Step], varFields: (String) -> [String]) -> [String] {
    var out: [String] = []
    func add(_ name: String?) { if let name, !name.isEmpty, !out.contains(name) { out.append(name) } }
    for s in walk(steps) {
        for key in varFields(s.type) {
            switch s.p[key] {
            case .string(let name): add(name)
            case .object(let o): o.pairs.forEach { add($0.value.string) }
            default: break
            }
        }
        let mode = s.p["mode"]?.string
        if s.type == "loop", mode == "each" || mode == "elements" { add(s.p["as"]?.string.flatMap { $0.isEmpty ? nil : $0 } ?? "item") }
        if s.type == "try" { add(s.p["as"]?.string.flatMap { $0.isEmpty ? nil : $0 } ?? "error") }
        if s.type == "define" { blockInputs(s).forEach { add($0) } }
    }
    return out
}

// MARK: Named blocks

/// A Block step's input names, from its comma-separated list (as the runner reads them).
public func blockInputs(_ step: Step) -> [String] {
    step.p["inputs"].text.split(whereSeparator: { $0 == "," || $0.isWhitespace }).map(String.init)
}

/// The flow's named blocks, in order, for a Run block step to choose from. Blocks switched off can't be run.
public func blocks(_ steps: [Step]) -> [(name: String, inputs: [String])] {
    var out: [(name: String, inputs: [String])] = []
    for s in walk(steps) where s.type == "define" && s.disabled != true {
        let name = s.p["name"].text.trimmed
        if !name.isEmpty, !out.contains(where: { $0.name == name }) { out.append((name, blockInputs(s))) }
    }
    return out
}

/// A run can't start at a named block or inside one: a block runs only when a Run block step calls it.
public func canRunFrom(_ steps: [Step], _ id: String) -> Bool {
    !walk(steps).contains { $0.type == "define" && within(steps, id, inside: $0.id) }
}

/// The Run block steps that run the block called `name`, which follow it when it is renamed; none when another block
/// has that name too (they may mean that one). Taken once, as renaming starts: the name passes through "" and through
/// other blocks' names while it is typed, and the callers must neither be lost nor handed to another block on the way.
public func callers(_ steps: [Step], ofBlock name: String) -> [String] {
    let name = name.trimmed
    let all = walk(steps)
    guard !name.isEmpty, all.filter({ $0.type == "define" && $0.disabled != true && $0.p["name"].text.trimmed == name }).count == 1 else { return [] }
    return all.filter { $0.type == "run_block" && $0.p["block"].text.trimmed == name }.map(\.id)
}

/// A Block renamed: its callers (from `callers(_:ofBlock:)`, taken before the first keystroke) run it by its new name.
public func renameBlock(_ steps: [Step], callers ids: [String], to new: String) -> [Step] {
    var out = steps
    for id in ids { out = setParam(out, id, "block", .string(new.trimmed)) }
    return out
}

/// Applies one edit from the recorder to the steps being recorded. `at` says where new steps go; the place that follows is returned.
public func applyRecorded(_ steps: [Step], op: String, step: Step? = nil, id: String? = nil, p: JSONObject? = nil, at: Loc) -> ([Step], Loc) {
    if op == "add", let step {
        // The block being recorded into was deleted meanwhile: the steps go on at the end of the flow instead of nowhere.
        let at = at.parent.map { findStep(steps, $0) == nil } == true ? Loc(parent: nil, branch: 0, index: steps.count) : at
        return (insert(steps, at: at, [step]), Loc(parent: at.parent, branch: at.branch, index: at.index + 1))
    }
    if op == "update", let id {
        return (update(steps, id) { s in var s = s; if let p { s.p = p }; return s }, at)
    }
    if op == "remove", let id {
        let was = locate(steps, id)
        let back = was.map { $0.parent == at.parent && $0.branch == at.branch && $0.index < at.index } == true ? 1 : 0
        return (remove(steps, [id]), Loc(parent: at.parent, branch: at.branch, index: at.index - back))
    }
    return (steps, at)
}
