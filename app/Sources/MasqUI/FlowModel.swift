import AppKit
import MasqKit
import Observation
import SwiftUI

enum FlowTab: String, CaseIterable, Identifiable {
    case steps, variables, data, schedule, runs
    var id: String { rawValue }
}

enum StepState { case running, ok, failed, retry }

/// One line of the run log shown under the steps.
struct LiveLine: Identifiable {
    let id = UUID()
    var at: Date
    var level: String
    var message: String
    var step: String?
}

/// What the watched profile's run is doing right now.
struct Live {
    var states: [String: StepState] = [:]
    var current: String?
    var lines: [LiveLine] = []
    var vars: [(name: String, value: String)] = []
}

enum FlowSheet: Identifiable {
    /// The flow is the one to run: the open flow as edited, or a saved one chosen in the list of flows.
    case run(Flow, from: String?, stepMode: Bool), record
    /// A Scraper step's whole setup, by the step's id.
    case scraper(String)
    var id: String {
        switch self {
        case .run: "run"
        case .record: "record"
        case .scraper(let step): "scraper-\(step)"
        }
    }
}

/// What is being dragged over the step list: steps already in the flow, or a new one from the action list.
enum FlowDrag {
    case steps([String])
    case add(Step)
}

/// The Automations side of the app: the flows, the one being edited, and its runs.
@MainActor @Observable
public final class FlowModel {
    let api: API
    weak var app: AppModel?
    let catalog = Catalog.shared

    var flows: [Flow] = []
    var loaded = false
    var selectedID: String?
    /// The selected flow as saved, and the copy being edited.
    private(set) var base: Flow?
    private(set) var draft: Flow?
    var tab: FlowTab = .steps
    /// Selected step ids; the last is the one keyboard moves start from.
    var selected: [String] = []
    var collapsed: Set<String> = []
    var saving = false
    var saveError: String?
    var problems: [FlowProblem] = []
    var sheet: FlowSheet?
    /// The flow the user is being asked about deleting.
    var deleting: String?
    /// Bumped when the core says schedules changed, so the Schedule tab loads them again.
    var scheduleTick = 0

    var runs: [RunSummary] = []
    var watching: (run: String, profile: String)?
    var live = Live()
    var showLog = false
    var recording: (profileId: String, at: Loc)?
    /// The profile whose browser is waiting for a click on an element.
    var picking: String?
    /// A scraper's try-out on an open page: the profile it looks in, what it found there.
    var lookID: String?
    var preview: ScrapePreview?
    var detected: [ScrapeCandidate] = []
    var detectedAt = 0
    var looking = false
    @ObservationIgnored private var watch = RunWatch()

    var inspectorShown = true
    var inspectorShowsStep = false
    var drag: FlowDrag?
    /// What this drag carries, so a drop that brings something else (text from another app, after a drag of ours was
    /// let go somewhere else) is never taken for it.
    private(set) var dragToken = ""

    /// Starts a drag of steps (or of a new one from the list of actions).
    func startDrag(_ what: FlowDrag) -> NSItemProvider {
        drag = what
        dragToken = "masq-steps:" + UUID().uuidString
        return NSItemProvider(object: dragToken as NSString)
    }

    func cancelDrag() {
        drag = nil
        dropLine = nil
    }
    /// The row the dragged steps would land above.
    var dropLine: Int?

    private var past: [Flow] = []
    private var future: [Flow] = []
    private var mergeKey = ""
    private var mergeAt = Date.distantPast

    static let builtIn = ["profile.name", "profile.tags", "run.started", "loop.index", "loop.round", "error.message", "last_error.message", "globals"]

    init(api: API) { self.api = api }

    func notify(_ text: String, error: Bool = false) { app?.notify(text, error: error) }

    // MARK: Loading and choosing

    func load() async {
        // The core answers requests side by side: only the newest look at the list counts, so an older answer that
        // arrives last can't put back a version from before a save.
        flowsAsked += 1
        let mine = flowsAsked
        do {
            // Every step the editor holds has an id of its own; a flow saved without that is repaired here and stored so on its next save.
            let got = try await api.listFlows().map { flow in var flow = flow; flow.steps = uniqueIDs(flow.steps); return flow }
            guard mine == flowsAsked else { return }
            flows = got
            if !flows.contains(where: { $0.id == selectedID }) { selectedID = nil }
            syncDraft()
            await loadRuns()
            await announce()                // the first look: runs already over are not news
        } catch { notify(error.localizedDescription, error: true) }
        loaded = true
    }

    /// The draft follows the selected flow as saved; edits stay until saved or discarded.
    private func syncDraft() {
        guard let flow = flows.first(where: { $0.id == selectedID }) else { base = nil; draft = nil; return }
        if base?.id == flow.id {
            if draft == base { draft = flow }
            base = flow
        } else {
            base = flow
            draft = flow
            past = []; future = []; mergeKey = ""
            selected = []; problems = []; live = Live(); watching = nil; saveError = nil; showLog = false
            dataRows = [:]; dataStored = [:]; dataFor = nil
            preview = nil; detected = []; detectedAt = 0
        }
    }

    /// Unsaved edits: the flow's own, and the Data tab's and shared values', which are saved apart but asked about alike.
    var dirty: Bool { (draft != nil && draft != base) || dataDirty || globalsDirty }

    // MARK: Values kept apart from the flow

    /// The Data tab's rows (a profile's values for the per-profile variables) as edited, and as saved with what each
    /// profile has stored. Saved on their own, but kept here so switching tabs keeps them and leaving asks about them.
    var dataRows: [String: [String: String]] = [:]
    var dataStored: [String: ProfileFlowData] = [:]
    private var dataFor: String?
    var dataSavedRows: [String: [String: String]] { rowsOf(dataStored) }
    var dataDirty: Bool { dataFor != nil && dataFor == selectedID && dataRows != dataSavedRows }

    /// The values every flow shares, as edited, and as saved (nil until looked up).
    var globalRows: [GlobalRow] = []
    var globalsSaved: [String: String]?
    var globalsDirty: Bool { globalsSaved.map { $0 != globalsOf(globalRows) } ?? false }

    struct GlobalRow: Identifiable, Equatable {
        let id = UUID()
        var name: String
        var value: String
    }

    private func rowsOf(_ data: [String: ProfileFlowData]) -> [String: [String: String]] {
        data.filter { !$0.value.vars.isEmpty }.mapValues { d in Dictionary(d.vars.pairs.map { ($0.key, $0.value.text) }, uniquingKeysWith: { $1 }) }
    }

    func globalsOf(_ rows: [GlobalRow]) -> [String: String] {
        Dictionary(rows.filter { !$0.name.trimmed.isEmpty }.map { ($0.name, $0.value) }, uniquingKeysWith: { $1 })
    }

    /// The open flow's Data rows as stored, unless there are edits to them not saved yet.
    func loadData() async {
        guard let id = selectedID, !id.isEmpty, !(dataFor == id && dataDirty) else { return }
        do {
            let got = try await api.flowInputs(id)
            guard selectedID == id else { return }
            (dataStored, dataRows, dataFor) = (got, rowsOf(got), id)
        } catch { notify(error.localizedDescription, error: true) }
    }

    func saveData() async -> Bool {
        guard let id = dataFor, dataDirty else { return true }
        do {
            try await api.saveFlowInputs(id, rows: dataRows)
            let got = try await api.flowInputs(id)
            if selectedID == id { (dataStored, dataRows) = (got, rowsOf(got)) }
            notify("Data saved")
            return true
        } catch {
            notify(error.localizedDescription, error: true)
            return false
        }
    }

    func loadGlobals() async {
        if globalsDirty { return }
        guard let s = try? await api.getSettings() else { return }
        globalsSaved = s.globalVars
        globalRows = s.globalVars.sorted { $0.key < $1.key }.map { GlobalRow(name: $0.key, value: $0.value) }
    }

    func saveGlobals() async -> Bool {
        guard globalsDirty else { return true }
        do {
            // Onto the settings as they are now, not as they were when the tab opened: a key saved in Settings
            // meanwhile must stay.
            var next = try await api.getSettings()
            next.globalVars = globalsOf(globalRows)
            let kept = try await api.saveSettings(next)
            if let app {
                // The Settings window's own copy follows, so its next save doesn't put the old values back.
                if app.settingsDraft?.globalVars == app.settingsSaved?.globalVars { app.settingsDraft?.globalVars = kept.globalVars }
                app.settingsSaved?.globalVars = kept.globalVars
            }
            globalsSaved = kept.globalVars
            notify("Shared values saved")
            return true
        } catch {
            notify(error.localizedDescription, error: true)
            return false
        }
    }
    var canUndo: Bool { !past.isEmpty }
    var canRedo: Bool { !future.isEmpty }
    var stepsChanged: Bool { draft?.steps != base?.steps }
    var variablesChanged: Bool { draft?.vars != base?.vars || draft?.settings != base?.settings || draft?.inputs != base?.inputs || draft?.outputs != base?.outputs }

    func select(_ id: String?) {
        guard let id, id != selectedID else { return }
        app?.guarded {
            self.show(id)
            Task { await self.loadRuns() }
        }
    }

    /// Makes a flow the open one without asking. For callers that know nothing unsaved is open.
    private func show(_ id: String) {
        stopRecording()
        selectedID = id
        tab = .steps
        syncDraft()
    }

    /// Goes back from a flow to the list of flows, asking about unsaved changes first.
    func close() { app?.guarded { self.leave() } }

    /// Leaves the open flow without asking. For callers that have already dealt with unsaved changes.
    func leave() {
        cancelPick()             // a pick still waiting would land in whatever is open next
        stopRecording()
        selectedID = nil
        syncDraft()
        runs = []
    }

    // MARK: Editing, with undo

    /// Changes the draft and remembers what it was, so the change can be undone. Quick edits to one field
    /// (the same `merge` key within a moment) count as one.
    /// The block whose name is being typed, and the Run block steps that follow it (fixed when typing began).
    private var blockRename: (id: String, callers: [String])?

    func edit(merge: String? = nil, _ change: (inout Flow) -> Void) {
        guard let current = draft else { return }
        if let r = blockRename, merge != "\(r.id).name" { blockRename = nil }     // anything else done: the next rename looks again
        var next = current
        change(&next)
        if next == current { return }
        // A problem about a step that is gone can't be shown any more (its Show Step would lead nowhere).
        if !problems.isEmpty { problems.removeAll { p in p.step.map { findStep(next.steps, $0) == nil } ?? false } }
        let now = Date()
        if !(merge != nil && merge == mergeKey && now.timeIntervalSince(mergeAt) < 1.5) { past = Array((past + [current]).suffix(100)) }
        future = []
        mergeKey = merge ?? ""
        mergeAt = now
        draft = next
        saveError = nil
    }

    func change(_ steps: [Step], merge: String? = nil) { edit(merge: merge) { $0.steps = steps } }

    func undo() {
        blockRename = nil
        guard let current = draft, let to = past.popLast() else { return }
        future.append(current)
        mergeKey = ""
        draft = to
        selected = selected.filter { findStep(to.steps, $0) != nil }     // steps the undo took away aren't selected
    }

    func redo() {
        blockRename = nil
        guard let current = draft, let to = future.popLast() else { return }
        past.append(current)
        mergeKey = ""
        draft = to
        selected = selected.filter { findStep(to.steps, $0) != nil }     // steps the redo took away aren't selected
    }

    func save() async -> Bool {
        commitEditing()
        guard await saveData() else { return false }
        guard await saveGlobals() else { return false }
        guard let d = draft, draft != base else { return true }
        if d.name.trimmed.isEmpty { saveError = d.isScraper ? "Give the scraper a name." : "Give the flow a name."; return false }
        saving = true
        defer { saving = false }
        do {
            let saved = try await api.saveFlow(d)
            flows = flows.map { $0.id == saved.id ? saved : $0 }.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
            base = saved
            draft = saved
            saveError = nil
            notify(saved.isScraper ? "Scraper saved" : "Flow saved")
            // Problems shown from the last check are looked at again, so the ones just fixed go.
            if !problems.isEmpty, let fresh = try? await api.checkFlow(saved), draft?.id == saved.id { problems = fresh }
            return true
        } catch {
            saveError = error.localizedDescription
            return false
        }
    }

    func discard() {
        draft = base
        past = []; future = []; mergeKey = ""
        saveError = nil
        dataRows = dataSavedRows
        if let g = globalsSaved { globalRows = g.sorted { $0.key < $1.key }.map { GlobalRow(name: $0.key, value: $0.value) } }
    }

    func createFlow() {
        app?.guarded {
            Task {
                do {
                    let made = try await self.api.saveFlow(Flow(name: self.freeName("Flow")))
                    self.flows.append(made)
                    self.app?.sidebar = .flows
                    self.selectedID = made.id
                    self.tab = .steps
                    self.syncDraft()
                    self.runs = []
                    self.app?.focusName = true
                } catch { self.notify(error.localizedDescription, error: true) }
            }
        }
    }

    func createScraper() {
        app?.guarded {
            Task {
                do {
                    let made = try await self.api.saveFlow(Flow.newScraper(name: self.freeName("Scraper")))
                    self.flows.append(made)
                    self.app?.sidebar = .scrapers
                    self.selectedID = made.id
                    self.tab = .steps
                    self.syncDraft()
                    self.runs = []
                    self.app?.focusName = true
                } catch { self.notify(error.localizedDescription, error: true) }
            }
        }
    }

    /// The Scraper step whose setup is open over a plain flow (nil: a scraper's own page, or none).
    var scraperStepID: String? { if case .scraper(let id) = sheet { id } else { nil } }

    /// The setup being edited: the open scraper's, or that of the Scraper step open over a flow.
    var scraperSpec: ScraperSpec? {
        guard let d = draft else { return nil }
        if d.isScraper { return d.scraper }
        guard let id = scraperStepID, let step = findStep(d.steps, id), step.type == "scrape" else { return nil }
        return step.scraperSpec
    }

    func setUpScraper(_ stepID: String) {
        preview = nil; detected = []; detectedAt = 0
        sheet = .scraper(stepID)
    }

    /// Changes the setup being edited (undoable like any edit).
    func editScraper(merge: String? = nil, _ change: (inout ScraperSpec) -> Void) {
        guard let d = draft else { return }
        if d.isScraper {
            edit(merge: merge) { f in
                var spec = f.scraper
                change(&spec)
                f.scraper = spec
            }
            return
        }
        // A plain flow: only the step whose setup is open (writing `scraper` would replace all its steps with one).
        guard let id = scraperStepID, findStep(d.steps, id)?.type == "scrape" else { return }
        edit(merge: merge.map { "\(id).\($0)" }) { f in
            f.steps = update(f.steps, id) { s in
                var s = s
                var spec = s.scraperSpec
                change(&spec)
                s.scraperSpec = spec
                return s
            }
        }
    }

    // MARK: Flows as files

    /// Saves a flow, as it was last saved, to a file the person chooses.
    func exportFlow(_ id: String) {
        guard let flow = flows.first(where: { $0.id == id }) else { return }
        let name = flow.name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
        if let path = askSavePath(name: "\(name).masqflow.json", types: ["json"]) { exportFlow(id, to: path) }
    }

    func exportFlow(_ id: String, to path: String) {
        guard let flow = flows.first(where: { $0.id == id }) else { return }
        do {
            try flowFile(for: flow, among: flows).write(to: URL(fileURLWithPath: path))
            notify("Exported \(flow.name)")
        } catch { notify("Couldn't save the file: \(error.localizedDescription)", error: true) }
    }

    func importFlows() {
        let paths = askOpenPaths(many: true, types: ["json"])
        if !paths.isEmpty { Task { await importFlows(from: paths) } }
    }

    /// "Flow 3": the first number no flow or scraper's name already has (a count would repeat a name after a delete).
    private func freeName(_ base: String) -> String {
        var n = 1
        while flows.contains(where: { $0.name == "\(base) \(n)" }) { n += 1 }
        return "\(base) \(n)"
    }

    /// Adds the flows in exported files as new flows; nothing already here is replaced.
    func importFlows(from paths: [String]) async {
        var made = 0, scrapersMade = 0
        for path in paths {
            do {
                let found = try MasqKit.flows(inFile: Data(contentsOf: URL(fileURLWithPath: path)), taken: flows.map(\.name))
                for flow in found {
                    flows.append(try await api.saveFlow(flow))
                    if flow.isScraper { scrapersMade += 1 } else { made += 1 }
                }
            } catch is NotAFlowFile {
                notify("\(URL(fileURLWithPath: path).lastPathComponent) isn't a flow exported from Masq.", error: true)
            } catch { notify(error.localizedDescription, error: true) }
        }
        await load()
        let parts = [made > 0 ? plural(made, "flow") : nil, scrapersMade > 0 ? plural(scrapersMade, "scraper") : nil].compactMap { $0 }
        if !parts.isEmpty { notify("Imported " + parts.joined(separator: " and ")) }
    }

    func deleteFlow(_ id: String) {
        Task {
            do {
                try await api.deleteFlow(id)
                if draft?.id == id { base = nil; draft = nil }
                await load()
                notify("Flow deleted")
            } catch { notify(error.localizedDescription, error: true) }
        }
    }

    // MARK: The step list

    var steps: [Step] { draft?.steps ?? [] }
    var rows: [Row] { MasqKit.rows(steps, collapsed: collapsed) }
    var primary: String? { selected.last }
    /// The step whose settings the inspector shows.
    var step: Step? { selected.count == 1 ? findStep(steps, selected[0]) : nil }

    /// The flows of steps, and the scrapers: each has a list of its own.
    var plainFlows: [Flow] { flows.filter { !$0.isScraper } }
    var scrapers: [Flow] { flows.filter(\.isScraper) }

    func flowName(_ id: String) -> String { flows.first { $0.id == id }?.name ?? "a flow that no longer exists" }

    /// Variable names the pickers offer: the flow's own, those its steps write, and the built-in ones.
    var vars: [String] {
        guard let d = draft else { return [] }
        var out: [String] = []
        for name in d.vars.map(\.name) + writtenVars(d.steps, varFields: catalog.varFields) + Self.builtIn where !name.isEmpty && !out.contains(name) { out.append(name) }
        return out
    }

    /// Open profiles: where a step's element can be looked for.
    var openProfiles: [Profile] {
        guard let app else { return [] }
        return app.profiles.filter { app.statuses[$0.id]?.status == .running }
    }

    /// Open Chromium-based profiles: where an element can be picked by clicking it.
    var pickers: [Profile] {
        guard let app else { return [] }
        return app.profiles.filter { app.statuses[$0.id]?.status == .running && $0.engine.hasCDP }
    }

    /// A click on a step: alone it selects that step, with Command it adds or removes it, with Shift it selects the range.
    func pick(_ id: String, modifiers: NSEvent.ModifierFlags = []) {
        if modifiers.contains(.command) {
            if selected.contains(id) { selected.removeAll { $0 == id } } else { selected.append(id) }
        } else if modifiers.contains(.shift), let primary, let a = rows.compactMap(\.step?.id).firstIndex(of: primary), let b = rows.compactMap(\.step?.id).firstIndex(of: id) {
            let ids = rows.compactMap(\.step?.id)
            selected = ids[min(a, b)...max(a, b)].filter { $0 != id } + [id]
        } else {
            selected = [id]
        }
        inspectorShowsStep = selected.count == 1
    }

    func moveSelection(_ dir: Int) {
        let ids = rows.compactMap(\.step?.id)
        guard !ids.isEmpty else { return }
        let i = primary.flatMap(ids.firstIndex(of:)) ?? (dir > 0 ? -1 : ids.count)
        selected = [ids[min(max(0, i + dir), ids.count - 1)]]
    }

    func nudgeSelection(_ dir: Int) {
        guard let primary else { return }
        change(nudge(steps, primary, by: dir), merge: "nudge")
    }

    func selectAll() { selected = rows.compactMap(\.step?.id) }

    func deleteSteps(_ ids: [String]) {
        if ids.isEmpty { return }
        change(remove(steps, ids))
        selected = []
    }

    func duplicateSteps(_ ids: [String]) {
        let (out, copies) = duplicate(steps, ids)
        if copies.isEmpty { return }
        change(out)
        selected = copies
    }

    func toggleDisabled(_ id: String) {
        change(update(steps, id) { s in var s = s; s.disabled = s.isDisabled ? nil : true; return s })
    }

    func toggleCollapsed(_ id: String) {
        if collapsed.contains(id) { collapsed.remove(id) } else { collapsed.insert(id) }
    }

    /// Copies the selected steps to the clipboard as text, so they can be pasted into any flow.
    func copySteps() {
        let picked = roots(steps, selected)
        guard !picked.isEmpty, let text = try? JSONValue(encoding: picked).json else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    /// Pastes copied steps after the selected one.
    func pasteSteps() {
        guard let text = NSPasteboard.general.string(forType: .string), let copied = try? JSONValue(json: text)?.decode([Step].self), !copied.isEmpty else { return }
        let copies = copied.map(clone)
        change(insert(steps, at: placeAfterSelection(), copies))
        selected = copies.map(\.id)
    }

    private func placeAfterSelection() -> Loc {
        if let primary, let at = locate(steps, primary) { return Loc(parent: at.parent, branch: at.branch, index: at.index + 1) }
        return Loc(parent: nil, branch: 0, index: steps.count)
    }

    /// Adds a step after the selected one, or into a selected block that is still empty.
    func addStep(_ step: Step) {
        var at = placeAfterSelection()
        if let primary, let target = findStep(steps, primary), let first = target.branches?.first, first.steps.isEmpty {
            at = Loc(parent: target.id, branch: 0, index: 0)
        }
        change(insert(steps, at: at, [step]))
        selected = [step.id]
        tab = .steps
    }

    /// Puts the selected steps inside a new block of this kind.
    func wrapSelection(in type: String) {
        let block = catalog.newStep(type)
        let out = wrap(steps, selected, in: block)
        if out == steps { notify("Select steps that sit next to each other to put them in one block.", error: true); return }
        change(out)
        selected = [block.id]
        inspectorShowsStep = true
    }

    /// Ends a drag over the step list by putting the steps where the line is.
    func drop() {
        defer { drag = nil; dropLine = nil }
        guard let drag, let line = dropLine else { return }
        let to = dropLoc(rows, line, steps: steps)
        switch drag {
        case .add(let step):
            change(insert(steps, at: to, [step]))
            selected = [step.id]
        case .steps(let ids):
            change(move(steps, ids, to: to))
        }
    }

    /// Shows a step: selects it and opens the blocks around it.
    func jump(_ id: String) {
        guard findStep(steps, id) != nil else { return }
        tab = .steps
        selected = [id]
        inspectorShowsStep = true
        var at = locate(steps, id)
        while let parent = at?.parent {
            collapsed.remove(parent)
            at = locate(steps, parent)
        }
    }

    /// A step's setting, for a field to edit.
    func param(_ id: String, _ key: String) -> Binding<JSONValue?> {
        Binding(get: { findStep(self.steps, id)?.p[key] }, set: { v in
            var next = setParam(self.steps, id, key, v)
            if key == "name", let s = findStep(self.steps, id), s.type == "define" {
                if self.blockRename?.id != id { self.blockRename = (id, callers(self.steps, ofBlock: s.p["name"].text)) }
                next = renameBlock(next, callers: self.blockRename?.callers ?? [], to: v.text)
            }
            self.change(next, merge: "\(id).\(key)")
        })
    }

    /// Changes something about a step other than its settings (its note, its time limit).
    func setMeta(_ id: String, merge: String, _ change: @escaping (inout Step) -> Void) {
        self.change(update(steps, id) { s in var s = s; change(&s); return s }, merge: "\(id).\(merge)")
    }

    // MARK: Runs

    private var flowsAsked = 0
    private var runsAsked = 0

    func loadRuns() async {
        guard let id = selectedID, !id.isEmpty else { runs = []; return }
        runsAsked += 1
        let mine = runsAsked
        if let list = try? await api.listRuns(flowId: id), selectedID == id, mine == runsAsked {
            runs = list
            // The part being watched ended without a last word (its browser closed): nothing is going on its steps.
            if let w = watching, let item = list.first(where: { $0.id == w.run })?.items.first(where: { $0.profileId == w.profile }),
               item.status != .running, item.status != .paused { settleLive() }
        }
    }

    /// The watched part is over: no step is shown as going any more.
    private func settleLive() {
        live.current = nil
        for (step, state) in live.states where state == .running { live.states[step] = nil }
    }

    /// Notifies the person of runs that ended, or that stopped for them, since the last look.
    private func announce() async {
        guard let all = try? await api.listRuns(flowId: nil) else { return }
        for news in watch.news(all) { Notifier.post(news) }
    }

    var activeRun: RunSummary? { runs.first { $0.status == .running } }
    /// What the toolbar's buttons and the menu's shortcuts both allow.
    var canRun: Bool { draft != nil && activeRun == nil && recording == nil }
    var canRecord: Bool { draft != nil && draft?.isScraper != true && activeRun == nil && recording == nil }
    /// The run the strip under the toolbar shows: one in progress, or the one being looked at.
    var shownRun: RunSummary? { activeRun ?? watching.flatMap { w in runs.first { $0.id == w.run } } }

    func handle(_ event: CoreEvent) {
        switch event.name {
        case "flow-event": if let e = try? event.payload.decode(FlowEvent.self) { progress(e) }
        case "runs-changed": Task { await loadRuns(); await announce() }
        case "flows-changed": Task { await load() }
        case "schedules-changed": scheduleTick += 1
        case "flow-recorded": if let e = try? event.payload.decode(RecordedEdit.self) { recorded(e) }
        default: break
        }
    }

    private func progress(_ e: FlowEvent) {
        guard let w = watching, w.run == e.run, w.profile == e.profile else { return }
        let ev = e.event
        func line(_ level: String, _ message: String) {
            live.lines = Array((live.lines + [LiveLine(at: Date(), level: level, message: message, step: ev.step)]).suffix(300))
        }
        switch ev.t {
        case "step_start":
            if let step = ev.step { live.states[step] = .running; live.current = step }
        case "step_end":
            guard let step = ev.step else { return }
            if ev.status == "stopped" { live.states[step] = nil; return }      // stopped by you: it neither failed nor finished
            live.states[step] = ev.status == "ok" ? .ok : ev.status == "retry" ? .retry : .failed
            if ev.status == "retry" { line("warn", "\(ev.error ?? "The step failed.") Trying again.") }
            else if ev.status != "ok" { line("error", ev.error ?? "The step failed.") }
        case "log": line(ev.level ?? "info", ev.message ?? "")
        case "vars":
            for (name, value) in ev.changed?.pairs ?? [] {
                if let i = live.vars.firstIndex(where: { $0.name == name }) { live.vars[i].value = value.text } else { live.vars.append((name, value.text)) }
            }
        case "paused":
            let message = ev.message ?? ""
            line("warn", ev.reason == "challenge" ? "Paused for you: \(message.isEmpty ? "a bot check is showing" : message)"
                : ev.reason == "step" ? "Paused after this step." : message.isEmpty ? "Paused." : "Paused: \(message)")
        case "done":
            settleLive()
            line(ev.status == "ok" ? "info" : "error", ev.status == "ok" ? "Finished." : ev.status == "stopped" ? "Stopped."
                 : ev.error.map { "Failed: \($0)" } ?? "Failed.")
        default: break
        }
    }

    /// Follows one profile of a run in the log and on the steps.
    func watch(_ run: String, _ profile: String) {
        if watching?.run == run && watching?.profile == profile { showLog = true; return }    // already followed: its marks stay
        watching = (run, profile)
        live = Live()
        showLog = true
        Task {
            guard let r = try? await api.getRun(run), let item = r.items.first(where: { $0.profileId == profile }), watching?.run == run, watching?.profile == profile else { return }
            live.current = item.status == .running || item.status == .paused ? item.step : nil
            if live.lines.isEmpty { live.lines = item.log.map { LiveLine(at: parseDate($0.at) ?? Date(), level: $0.level, message: $0.message, step: $0.step) } }
        }
    }

    func hideRun() {
        watching = nil
        live = Live()
        showLog = false
    }

    /// Checks the flow, then asks which profiles to run it in.
    func openRun(from: String? = nil, stepMode: Bool = false) {
        guard let d = draft else { return }
        Task {
            do {
                problems = try await api.checkFlow(d)
                if !problems.isEmpty {
                    tab = .steps
                    notify("Fix \(plural(problems.count, "problem")) before running.", error: true)
                    return
                }
                sheet = .run(d, from: from, stepMode: stepMode)
            } catch { notify(error.localizedDescription, error: true) }
        }
    }

    /// Runs a saved flow from the list of flows. The list stays until there is something to see in the flow:
    /// a run already going, problems to fix, or the run this starts.
    func run(_ id: String) {
        guard let flow = flows.first(where: { $0.id == id }) else { return }
        Task {
            do {
                let going = try await api.listRuns(flowId: id).contains { $0.status == .running }
                let found = going ? [] : try await api.checkFlow(flow)
                guard selectedID == nil else { return }       // the user opened a flow meanwhile
                if !going && found.isEmpty { sheet = .run(flow, from: nil, stepMode: false); return }
                show(id)
                problems = found
                await loadRuns()
                if going { notify("“\(flow.name)” is already running.") } else { notify("Fix \(plural(found.count, "problem")) before running.", error: true) }
            } catch { notify(error.localizedDescription, error: true) }
        }
    }

    func startRun(_ flow: Flow, in ids: [String], concurrency: Int, keepOpen: Bool, from: String?, stepMode: Bool) async throws {
        guard let first = ids.first else { return }
        Notifier.prepare()
        let run = try await api.runFlow(RunRequest(flow: flow, profileIds: ids, concurrency: concurrency, fromStep: from, stepMode: stepMode, keepOpen: keepOpen))
        if selectedID != flow.id { show(flow.id) }            // started from the list: open it, to watch the run
        live = Live()
        watching = (run, first)
        showLog = true
        tab = .steps
        await loadRuns()
    }

    func control(_ op: String, run: String, profile: String) {
        Task { do { try await api.controlRun(run, profileId: profile, op: op) } catch { notify(error.localizedDescription, error: true) } }
    }

    func stopRun(_ run: String) {
        Task { do { try await api.stopRun(run) } catch { notify(error.localizedDescription, error: true) } }
    }

    // MARK: Recording and picking

    func startRecording(_ profileId: String, adaptive: Bool) async throws {
        let at = placeAfterSelection()
        recording = (profileId, at)
        do {
            try await api.recordStart(profileId, taken: draft?.vars.map(\.name) ?? [], adaptive: adaptive)
            notify("Recording. Do the task in the browser, then press Stop Recording.")
        } catch {
            recording = nil
            throw error
        }
    }

    func stopRecording() {
        guard let rec = recording else { return }
        recording = nil
        Task { try? await api.recordStop(rec.profileId) }
    }

    private func recorded(_ e: RecordedEdit) {
        guard let rec = recording, rec.profileId == e.profile else { return }
        let ev = e.event
        if ev.op == "var", let v = ev.var {
            // A password typed while recording: kept as a secret variable, never shown in the steps.
            edit(merge: "rec.\(v.name)") { f in
                if let i = f.vars.firstIndex(where: { $0.name == v.name }) { f.vars[i].default = v.default } else { f.vars.append(FlowVar(name: v.name, type: "secret", default: v.default)) }
            }
            return
        }
        var at = rec.at
        edit(merge: ev.op == "update" ? "rec.\(ev.id ?? "")" : nil) { f in
            (f.steps, at) = applyRecorded(f.steps, op: ev.op, step: ev.step, id: ev.id, p: ev.p, at: rec.at)
        }
        recording = (rec.profileId, at)
    }

    /// Waits for a click on an element in a profile's browser and hands back how to find it.
    func pickElement(in profileId: String, image: Bool = false) async -> JSONValue? {
        picking = profileId
        defer { picking = nil }
        do {
            if let got = try await api.pickElement(profileId, image: image) { return got }
            notify(image ? "No picture was taken." : "No element was picked.")
        } catch { notify(error.localizedDescription, error: true) }
        return nil
    }

    /// Looks for a step's element in a profile's open browser, the way a run would, and outlines it there.
    func testElement(_ target: JSONValue, in profileId: String) async -> ElementTest? {
        do { return try await api.testElement(profileId, target: target) } catch { notify(error.localizedDescription, error: true) }
        return nil
    }

    /// For a scraper: waits for a click in a profile's browser and returns a selector for what was clicked.
    func scrapePick(in profileId: String, mode: String, within: String = "", taken: [String] = []) async -> ScrapePicked? {
        picking = profileId
        defer { picking = nil }
        let asked = draft?.id
        do {
            if let got = try await api.scrapePick(profileId, mode: mode, within: within, taken: taken) {
                if draft?.id != asked { return nil }        // another flow is open now: it isn't about that one
                if got.error == "outside" { notify("That isn't inside one of the items. Pick something inside an item, or change the items first.", error: true); return nil }
                return got
            }
            notify("Nothing was picked.")
        } catch { notify(error.localizedDescription, error: true) }
        return nil
    }

    /// The open profile a scraper is tried in: the one chosen, while it stays open, else the first open one that can pick.
    var lookProfile: Profile? {
        let open = openProfiles
        return open.first { $0.id == lookID } ?? pickers.first ?? open.first
    }

    func scrapePreview() async {
        guard let id = lookProfile?.id, let d = draft, let spec = scraperSpec else { return }
        looking = true
        defer { looking = false }
        do {
            let got = try await api.scrapePreview(id, scraper: spec)
            if draft?.id == d.id { preview = got }
        } catch { if draft?.id == d.id { notify(error.localizedDescription, error: true) } }
    }

    /// Looks for repeating items on the page and takes the best guess (undo brings the earlier setup back).
    func scrapeDetect() async {
        guard let id = lookProfile?.id, let asked = draft?.id else { return }
        looking = true
        do {
            let got = try await api.scrapeDetect(id)
            looking = false
            guard draft?.id == asked else { return }       // left for another flow meanwhile
            detected = got.found
            if got.found.isEmpty { notify("Found no repeating items on that page. Pick an item yourself, or collect the whole page.", error: true); return }
            useDetected(0)
        } catch {
            looking = false
            notify(error.localizedDescription, error: true)
        }
    }

    func useDetected(_ i: Int) {
        guard detected.indices.contains(i) else { return }
        detectedAt = i
        let c = detected[i]
        editScraper { $0.collect = "fields"; $0.items = c.items; $0.fields = c.fields }
        notify("Found \(plural(c.count, "item")) with \(plural(c.fields.count, "field")). ⌘Z puts back what you had.")
        Task { await scrapePreview() }
    }

    func cancelPick() {
        guard let id = picking else { return }
        Task { try? await api.pickCancel(id) }
    }
}
