import MasqKit
import SwiftUI

extension ItemStatus {
    var symbol: String {
        switch self {
        case .ok: "checkmark.circle.fill"
        case .failed: "xmark.circle.fill"
        case .paused: "pause.circle.fill"
        case .running, .starting: "circle.dotted"
        case .queued: "clock"
        case .stopped: "stop.circle"
        }
    }
    var color: Color {
        switch self {
        case .ok: Paint.good
        case .failed: Paint.bad
        case .paused, .starting: Paint.warn
        case .running: Paint.accentText
        case .queued, .stopped: Paint.text2
        }
    }
}

private func logColor(_ level: String) -> Color { level == "error" ? Paint.bad : level == "warn" ? Paint.warn : Paint.text }
private func clock(_ date: Date) -> String { date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).second(.twoDigits)) }

// MARK: Starting a run or a recording

/// Chooses the profiles a flow runs in.
struct RunSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var flow: Flow
    var from: String?
    var stepMode: Bool
    @State private var ids: [String] = []
    @State private var limit = 3
    @State private var keepOpen = true
    @State private var busy = false
    @State private var error: String?

    private var memory: String { "masq.flow.profiles.\(flow.id)" }

    private func start() {
        busy = true
        error = nil
        UserDefaults.standard.set(ids, forKey: memory)
        Task {
            do {
                try await model.flows.startRun(flow, in: ids, concurrency: limit, keepOpen: ids.count <= 1 && keepOpen, from: from, stepMode: stepMode)
                dismiss()
            } catch {
                self.error = error.localizedDescription
                busy = false
            }
        }
    }

    var body: some View {
        let name = flow.name
        SheetLayout(title: stepMode ? "Step through “\(name)”" : from != nil ? "Run “\(name)” from the chosen step" : "Run “\(name)”",
                    message: stepMode ? "Runs one step, then waits for you. Use it to see where a flow goes wrong."
                        : flow.isScraper ? "Each profile runs it in its own browser." : "Each profile runs it in its own browser, with its own row from the Data tab.",
                    width: 500) {
            ProfilePicker(chosen: $ids, single: stepMode)
            if ids.count > 1 {
                LabeledContent {
                    TextField("At the same time", value: $limit, format: .number).labelsHidden().frame(width: 64)
                        .onChange(of: limit) { limit = min(20, max(1, limit)) }
                } label: {
                    Text("At the same time")
                    Text("The rest wait their turn. Fewer at once is gentler on this Mac and looks less alike.")
                }
            } else {
                Toggle(isOn: $keepOpen) {
                    Text("Leave the browser open afterwards")
                    Text("So you can look at where it ended up. A browser that was already open always stays open.")
                }
            }
            if let error { InlineNotice(.error, error) }
        } actions: {
            Spacer()
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).disabled(busy)
            Button(busy ? "Starting…" : ids.count > 1 ? "Run in \(ids.count) Profiles" : "Run", action: start).buttonStyle(.primary).keyboardShortcut(.defaultAction).disabled(busy || ids.isEmpty)
        }
        .onAppear {
            let known = Set(model.profiles.map(\.id))
            ids = (UserDefaults.standard.stringArray(forKey: memory) ?? []).filter(known.contains)
            if stepMode, ids.count > 1 { ids = [ids[0]] }
        }
    }
}

/// Chooses the open browser to record in, and which recorder.
struct RecordSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @AppStorage("masq.recorder") private var recorder = "adaptive"
    @State private var ids: [String] = []
    @State private var busy = false
    @State private var error: String?

    private var about: String {
        recorder == "adaptive"
            ? "Keeps what you meant, not what the site made up for this visit: addresses without bot-check tokens or session ids, buttons found by the row they're in, a one-time code left for you to type."
            : "Keeps everything exactly as it happened, including the full address of every page the browser lands on."
    }

    private func start() {
        guard let id = ids.first else { return }
        busy = true
        error = nil
        Task {
            do {
                try await model.flows.startRecording(id, adaptive: recorder == "adaptive")
                dismiss()
            } catch {
                self.error = error.localizedDescription
                busy = false
            }
        }
    }

    var body: some View {
        SheetLayout(title: "Record in a browser", message: "Do the task once. Each thing you do becomes a step, added after the selected step.", width: 500) {
            ProfilePicker(chosen: $ids, single: true) { $0.engine.hasCDP ? nil : "Firefox can't record" }
            Panel {
                LabeledContent {
                    Segmented(selection: $recorder, options: [("adaptive", "Adaptive"), ("standard", "Standard")]).frame(width: 200)
                } label: {
                    Explained("Recorder", about)
                }
            }
            Text("Passwords you type are kept as secret variables, never shown in the steps. Scrolling isn't recorded: when the flow runs it scrolls to each element by itself. Hovering to open a menu isn't recorded either; add a Hover step where a menu needs one.")
                .font(.callout).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true)
            if let error { InlineNotice(.error, error) }
        } actions: {
            Spacer()
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).disabled(busy)
            Button(busy ? "Opening…" : "Start Recording", action: start).buttonStyle(.primary).keyboardShortcut(.defaultAction).disabled(busy || ids.isEmpty)
        }
        .onAppear { ids = model.flows.pickers.first.map { [$0.id] } ?? [] }
    }
}

// MARK: While it runs

/// The strip under the toolbar while this flow runs: one chip per profile, and the controls.
struct RunStrip: View {
    @Environment(AppModel.self) private var model
    var run: RunSummary

    var body: some View {
        let flows = model.flows
        let done = run.items.filter(\.status.isOver).count
        let watched = run.items.first { flows.watching?.run == run.id && $0.profileId == flows.watching?.profile } ?? run.items.first
        HStack(spacing: 8) {
            if run.status == .running { ProgressView().controlSize(.small).scaleEffect(0.75) }
            Text(run.status == .running ? "Running, \(done) of \(run.items.count) done" : run.status == .done ? "Last run finished" : run.status == .stopped ? "Last run was stopped" : "Last run was cut off")
                .fontWeight(.medium).lineLimit(1).layoutPriority(1)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(run.items, id: \.profileId) { item in
                        Toggle(isOn: Binding(get: { watched?.profileId == item.profileId }, set: { _ in flows.watch(run.id, item.profileId) })) {
                            Label(item.profileName, systemImage: item.status.symbol)
                        }
                        .toggleStyle(.chip).help(item.note ?? item.error ?? item.status.label)
                    }
                }
            }
            if let watched, run.status == .running {
                if watched.status == .paused {
                    if let note = watched.note { Text(note).font(.callout).foregroundStyle(Paint.warn).lineLimit(1).frame(maxWidth: 240) }
                    Button("Resume", systemImage: "play.fill") { flows.control("resume", run: run.id, profile: watched.profileId) }.buttonStyle(.primary)
                    Button("Step", systemImage: "forward.frame") { flows.control("step", run: run.id, profile: watched.profileId) }.help("Run one step, then pause again")
                } else if watched.status == .running {
                    Button("Pause", systemImage: "pause.fill") { flows.control("pause", run: run.id, profile: watched.profileId) }
                }
                Button("Stop", systemImage: "stop.fill", role: .destructive) { flows.stopRun(run.id) }
            }
            if run.status != .running {
                Button { flows.hideRun() } label: { Image(systemName: "xmark") }.buttonStyle(.icon).help("Hide this").accessibilityLabel("Hide this")
            }
        }
        .controlSize(.small).padding(.leading, 14).padding(.trailing, 8).frame(height: 42)
        .background(Paint.accentSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Paint.accent.opacity(0.35)) }
        .accessibilityElement(children: .contain).accessibilityLabel("Run in progress")
    }
}

/// What the watched profile's run is saying, and its variables right now.
struct RunLog: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let flows = model.flows
        HStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 3) {
                        if flows.live.lines.isEmpty { Text("The run's log appears here.").foregroundStyle(Paint.text2) }
                        ForEach(flows.live.lines) { line in
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Text(clock(line.at)).monospacedDigit().foregroundStyle(Paint.text3)
                                Text(line.message).foregroundStyle(logColor(line.level)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                                if let step = line.step {
                                    Button { flows.jump(step) } label: { Image(systemName: "arrow.up.forward.circle") }.buttonStyle(.icon).help("Show the step").accessibilityLabel("Show the step")
                                }
                            }
                            .id(line.id)
                        }
                    }
                    .font(.callout).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 24).padding(.vertical, 10)
                }
                .onChange(of: flows.live.lines.last?.id) { _, id in if let id { proxy.scrollTo(id, anchor: .bottom) } }
            }
            Paint.line.frame(width: 1)
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text("Variables").font(.callout.weight(.semibold)).foregroundStyle(Paint.text2)
                    Spacer()
                    Button { flows.showLog = false } label: { Image(systemName: "xmark") }.buttonStyle(.icon).help("Hide the log").accessibilityLabel("Hide the log")
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 2) {
                        if flows.live.vars.isEmpty { Text("None set yet.").foregroundStyle(Paint.text3) }
                        ForEach(flows.live.vars, id: \.name) { v in
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(v.name).monospaced().foregroundStyle(Paint.text2)
                                Text(v.value).lineLimit(1).textSelection(.enabled).help(v.value)
                            }
                        }
                    }
                    .font(.callout).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 10).frame(width: 230)
        }
        .frame(height: 176)
        .background(Paint.surface)
        .overlay(alignment: .top) { Paint.line.frame(height: 1) }
        .accessibilityLabel("Run log")
    }
}

// MARK: Variables

private let varTypes = [("text", "Text"), ("number", "Number"), ("bool", "True or false"), ("list", "List"), ("object", "Object"), ("secret", "Secret")]

/// The flow's variables, how it runs, and the values every flow shares.
struct VariablesTab: View {
    @Environment(AppModel.self) private var model
    var flow: Flow

    private func clean(_ name: String) -> String { name.replacing(#/[^A-Za-z0-9_]/#, with: "_") }

    private func flag(_ list: WritableKeyPath<Flow, [String]>, _ name: String) -> Binding<Bool> {
        Binding(get: { flow[keyPath: list].contains(name) }, set: { on in
            model.flows.edit { $0[keyPath: list].removeAll { $0 == name }; if on { $0[keyPath: list].append(name) } }
        })
    }

    var body: some View {
        let flows = model.flows
        FormPage(width: 860) {
            Panel("Variables", note: "Values the steps read as {{ name }} and change as they go. A step can also make a variable just by saving into a new name.") {
                if flow.vars.isEmpty { Text("No variables yet.").foregroundStyle(Paint.text2) }
                ForEach(numbered(flow.vars), id: \.id) { row in
                    let i = row.index, v = row.value
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            TextField("Name", text: Binding(get: { v.name }, set: { name in
                                let next = clean(name)
                                flows.edit(merge: "var\(i).name") { f in
                                    f.vars[i].name = next
                                    f.inputs = f.inputs.map { $0 == v.name ? next : $0 }
                                    f.outputs = f.outputs.map { $0 == v.name ? next : $0 }
                                }
                            })).font(.body.monospaced()).frame(width: 150)
                            Dropdown("Kind", selection: Binding(get: { v.type }, set: { t in flows.edit { $0.vars[i].type = t } }), current: varTypes.first { $0.0 == v.type }?.1 ?? v.type, width: 140) {
                                ForEach(varTypes, id: \.0) { Text($0.1).tag($0.0) }
                            }
                            let value = Binding<String>(get: { v.default.text }, set: { text in flows.edit(merge: "var\(i).default") { $0.vars[i].default = .string(text) } })
                            if v.type == "secret" { SecureField("Starting value", text: value, prompt: Text("Starting value")) }
                            else { TextField("Starting value", text: value, prompt: Text(v.type == "list" ? "[\"a\", \"b\"] or {{ expression }}" : "Starting value")) }
                            Button { flows.edit { f in f.vars.remove(at: i); f.inputs.removeAll { $0 == v.name }; f.outputs.removeAll { $0 == v.name } } } label: { Image(systemName: "minus.circle") }
                                .buttonStyle(.icon).accessibilityLabel("Remove \(v.name)").help("Remove \(v.name)")
                        }
                        .labelsHidden().autocorrectionDisabled()
                        HStack(spacing: 16) {
                            Toggle("Per profile", isOn: Binding(get: { v.perProfile == true }, set: { on in flows.edit { $0.vars[i].perProfile = on ? true : nil } }))
                                .help("Each profile can have its own value, on the Data tab.")
                            Toggle("Input", isOn: flag(\.inputs, v.name)).help("Another flow that runs this one must give it a value.")
                            Toggle("Output", isOn: flag(\.outputs, v.name)).help("Handed back when the flow ends, to a flow that ran it and to the API.")
                        }
                        .toggleStyle(.check).font(.callout)
                    }
                    .padding(.vertical, 2)
                }
                Button("Add Variable", systemImage: "plus") {
                    flows.edit { f in
                        var n = f.vars.count + 1                 // a name no variable has (after a delete, a count repeats one)
                        while f.vars.contains(where: { $0.name == "var\(n)" }) { n += 1 }
                        f.vars.append(FlowVar(name: "var\(n)", type: "text", default: ""))
                    }
                }.controlSize(.small)
            }

            Panel("How it runs") {
                let paces = [("careful", "Careful (slower)"), ("normal", "Normal"), ("quick", "Quick")]
                LabeledContent {
                    Dropdown("Pace", selection: Binding(get: { flow.settings.pace ?? "normal" }, set: { p in flows.edit { $0.settings.pace = p } }),
                             current: paces.first { $0.0 == (flow.settings.pace ?? "normal") }?.1 ?? "Normal", width: 180) {
                        ForEach(paces, id: \.0) { Text($0.1).tag($0.0) }
                    }
                } label: { Explained("Pace", "How long it pauses between steps, as a person does. Mouse, typing and scrolling stay human-like at every pace.") }
                LabeledContent {
                    TextField("Seconds", value: Binding(get: { flow.settings.stepTimeout ?? 30 }, set: { t in flows.edit(merge: "timeout") { $0.settings.stepTimeout = min(600, max(1, t)) } }), format: .number)
                        .labelsHidden().frame(width: 80)
                    Text("seconds").foregroundStyle(Paint.text2)
                } label: {
                    Explained("Wait for the page up to", "How long a step waits for its element before it fails. A step can set its own.")
                }
                LabeledContent {
                    Dropdown("When a step fails", selection: Binding(get: { flow.settings.onError ?? "stop" }, set: { e in flows.edit { $0.settings.onError = e } }),
                             current: flow.settings.onError == "continue" ? "Carry on" : "Stop the flow", width: 180) {
                        Text("Stop the flow").tag("stop")
                        Text("Carry on").tag("continue")
                    }
                } label: { Explained("When a step fails", "A step can set its own, and Try and Retry blocks handle failures inside them.") }
                Toggle(isOn: Binding(get: { flow.settings.keepOpen == true }, set: { on in flows.edit { $0.settings.keepOpen = on } })) {
                    Explained("Leave browsers open when it ends", "Only browsers the run opened itself are ever closed.")
                }
            }

            Panel("Shared with every flow", note: "Read as {{ globals.name }} in any flow. Saved separately from this flow.") {
                ForEach(flows.globalRows) { row in
                    let id = row.id
                    let at = { flows.globalRows.firstIndex { $0.id == id } }
                    HStack(spacing: 6) {
                        TextField("Name", text: Binding(get: { row.name }, set: { v in if let i = at() { flows.globalRows[i].name = clean(v) } }), prompt: Text("name"))
                            .font(.body.monospaced()).frame(width: 180)
                        TextField("Value", text: Binding(get: { row.value }, set: { v in if let i = at() { flows.globalRows[i].value = v } }), prompt: Text("Value"))
                        Button { flows.globalRows.removeAll { $0.id == id } } label: { Image(systemName: "minus.circle") }.buttonStyle(.icon)
                            .accessibilityLabel("Remove \(row.name)").help("Remove this shared value")
                    }
                    .labelsHidden().autocorrectionDisabled()
                }
                HStack {
                    Button("Add a Shared Value", systemImage: "plus") { flows.globalRows.append(.init(name: "", value: "")) }
                    Spacer()
                    Button("Save Shared Values") { Task { _ = await flows.saveGlobals() } }
                        .disabled(flows.globalsSaved == nil || !flows.globalsDirty)
                }
                .controlSize(.small)
            }
        }
        .task { await flows.loadGlobals() }
    }
}

// MARK: Data

/// One row per profile: the values that replace the flow's "per profile" variables when it runs there.
struct FlowDataTab: View {
    @Environment(AppModel.self) private var model
    var flow: Flow
    @State private var pasting = false
    @State private var pasted = ""
    @State private var busy = false

    /// The rows being edited, kept by the flow's model: another tab and back keeps them, and leaving asks.
    private var rows: [String: [String: String]] {
        get { model.flows.dataRows }
        nonmutating set { model.flows.dataRows = newValue }
    }

    private func save() {
        busy = true
        Task {
            _ = await model.flows.saveData()
            busy = false
        }
    }

    /// Fills rows from pasted spreadsheet cells: the first column names the profile.
    private func fill(_ cols: [FlowVar]) {
        let table = parseTable(pasted)
        let header = table.first?.map { $0.trimmed.lowercased() } ?? []
        let hasHeader = cols.contains { header.contains($0.name.lowercased()) }
        var matched = 0
        for cells in hasHeader ? Array(table.dropFirst()) : table {
            guard let name = cells.first?.trimmed.lowercased(), let p = model.profiles.first(where: { $0.name.trimmed.lowercased() == name }) else { continue }
            matched += 1
            for (i, c) in cols.enumerated() {
                let at = hasHeader ? header.firstIndex(of: c.name.lowercased()) ?? 0 : i + 1
                if at > 0, cells.indices.contains(at) { rows[p.id, default: [:]][c.name] = cells[at].trimmed }
            }
            if rows[p.id] == nil { rows[p.id] = [:] }
        }
        pasting = false
        pasted = ""
        model.notify(matched > 0 ? "Filled \(plural(matched, "profile")). Save to keep it." : "No row's first column matched a profile's name.", error: matched == 0)
    }

    var body: some View {
        let cols = flow.vars.filter { $0.perProfile == true }
        if flow.id.isEmpty {
            EmptyState("tablecells", "Save the flow first", "Then each profile can have its own values here.")
        } else if cols.isEmpty {
            EmptyState("tablecells", "No per-profile variables",
                       "On the Variables tab, tick “Per profile” for the values that differ between profiles (a search term, a message, an account name), and fill them in here.")
        } else {
            let shown = model.profiles.filter { rows[$0.id] != nil }
            let rest = model.profiles.filter { rows[$0.id] == nil }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        Text("One row per profile. When the flow runs in a profile, these values replace the variables' starting values.").foregroundStyle(Paint.text2)
                        Spacer()
                        Button("Paste from a Spreadsheet…") { pasting = true }
                        Button(busy ? "Saving…" : "Save Data", action: save).buttonStyle(.primary).disabled(busy || !model.flows.dataDirty)
                    }
                    Grid(alignment: .leading, horizontalSpacing: 8, verticalSpacing: 6) {
                        GridRow {
                            Text("Profile")
                            ForEach(cols, id: \.name) { Text($0.name).monospaced() }
                            Color.clear.frame(width: 20, height: 1)
                        }
                        .font(.callout.weight(.semibold)).foregroundStyle(Paint.text2)
                        Paint.line.frame(height: 1).gridCellUnsizedAxes(.horizontal)
                        ForEach(shown) { p in
                            GridRow {
                                HStack(spacing: 6) {
                                    Text(p.name).lineLimit(1)
                                    if let stored = model.flows.dataStored[p.id]?.store.count, stored > 0 {
                                        Text(plural(stored, "stored value")).font(.caption).foregroundStyle(Paint.text3).help("Values the flow stored in this profile on earlier runs")
                                    }
                                }
                                ForEach(cols, id: \.name) { c in
                                    let cell = Binding<String>(get: { rows[p.id]?[c.name] ?? "" }, set: { rows[p.id, default: [:]][c.name] = $0 })
                                    SwiftUI.Group {
                                        if c.type == "secret" { SecureField("\(c.name) for \(p.name)", text: cell) }
                                        else { TextField("\(c.name) for \(p.name)", text: cell, prompt: Text(c.default.text)) }
                                    }
                                    .labelsHidden().frame(minWidth: 120)
                                }
                                Button { rows[p.id] = nil } label: { Image(systemName: "minus.circle") }.buttonStyle(.icon).accessibilityLabel("Remove \(p.name)'s row").help("Remove \(p.name)'s row")
                            }
                        }
                        if shown.isEmpty { Text("No rows yet. Add the profiles this flow runs in.").foregroundStyle(Paint.text2).gridCellColumns(cols.count + 2) }
                    }
                    .padding(14).background(Paint.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Paint.line) }
                    if !rest.isEmpty {
                        FlowLayout(spacing: 6, lineSpacing: 6) {
                            Text("Add a row for").foregroundStyle(Paint.text2)
                            ForEach(rest.prefix(12)) { p in Button(p.name) { rows[p.id] = [:] } }
                            if rest.count > 1 { Button("All \(rest.count)") { for p in rest { rows[p.id] = [:] } }.buttonStyle(.textLink) }
                        }
                        .controlSize(.small)
                    }
                }
                .padding(24)
            }
            .task { await model.flows.loadData() }
            .sheet(isPresented: $pasting) {
                SheetLayout(title: "Paste from a spreadsheet", message: "First column: the profile's name. Then \(cols.map(\.name).joined(separator: ", ")). A header row with those names is fine.", width: 520) {
                    TextEditor(text: $pasted).font(.body.monospaced()).frame(height: 170).autocorrectionDisabled().editorBox().accessibilityLabel("Pasted rows")
                } actions: {
                    Spacer()
                    Button("Cancel", role: .cancel) { pasting = false }.keyboardShortcut(.cancelAction)
                    Button("Fill In") { fill(cols) }.buttonStyle(.primary).keyboardShortcut(.defaultAction).disabled(pasted.trimmed.isEmpty)
                }
            }
        }
    }
}

// MARK: Schedule

/// When Masq starts this flow by itself.
struct ScheduleTab: View {
    @Environment(AppModel.self) private var model
    var flow: Flow
    @State private var all: [Schedule] = []
    @State private var editing: Schedule?
    @State private var busy = false

    private func load() async { if let list = try? await model.api.listSchedules() { all = list } }

    private func save(_ schedule: Schedule) {
        busy = true
        Task {
            if await model.attempt({ try await model.api.saveSchedule(schedule) }) {
                editing = nil
                model.notify("Schedule saved")
                await load()
            }
            busy = false
        }
    }

    var body: some View {
        if flow.id.isEmpty {
            EmptyState("calendar.badge.clock", "Save the flow first", "Then it can run on a schedule.")
        } else {
            let mine = all.filter { $0.flowId == flow.id }
            FormPage(width: 860) {
                Panel("Schedules", note: "Masq starts the flow at these times while it is open. A run is skipped if the one before it is still going.") {
                    if mine.isEmpty { Text("This flow has no schedule.").foregroundStyle(Paint.text2) }
                    ForEach(mine) { s in
                        HStack(spacing: 10) {
                            Toggle(s.enabled ? "On" : "Off", isOn: Binding(get: { s.enabled }, set: { on in
                                var next = s
                                next.enabled = on
                                model.run { try await model.api.saveSchedule(next); await load() }
                            }))
                            .toggleStyle(.knob)
                            VStack(alignment: .leading, spacing: 1) {
                                Text("\(ruleText(s.rule)) \(Text("in \(plural(s.profileIds.count, "profile"))").foregroundStyle(Paint.text2))")
                                Text("\(s.enabled && s.next != nil ? "Next: \(whenText(s.next) ?? "")" : "Off")\(timeAgo(s.lastRun).map { ". Last ran \($0)" } ?? "")\(s.note.map { ". \($0)" } ?? "")")
                                    .font(.callout).foregroundStyle(Paint.text2)
                            }
                            Spacer()
                            Button("Edit…") { editing = s }.controlSize(.small)
                            Button { model.run { try await model.api.deleteSchedule(s.id); await load() } } label: { Image(systemName: "trash") }
                                .buttonStyle(.icon).help("Delete schedule").accessibilityLabel("Delete schedule")
                        }
                    }
                    Button("Add Schedule…", systemImage: "plus") { editing = Schedule(flowId: flow.id) }.controlSize(.small)
                }
            }
            .task { await load() }
            .onChange(of: model.flows.scheduleTick) { Task { await load() } }
            .sheet(item: $editing) { s in ScheduleSheet(schedule: s, busy: busy, onSave: save) }
        }
    }
}

private struct ScheduleSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State var schedule: Schedule
    var busy: Bool
    var onSave: (Schedule) -> Void

    private var kind: String {
        switch schedule.rule {
        case .once: "once"
        case .every: "every"
        case .daily: "daily"
        }
    }

    /// A time of day as `HH:mm`, and back.
    private static func time(_ text: String) -> Date {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 9, minute: parts.count > 1 ? parts[1] : 0, second: 0, of: Date()) ?? Date()
    }
    private static func text(_ time: Date) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: time)
        return String(format: "%02d:%02d", c.hour ?? 9, c.minute ?? 0)
    }

    var body: some View {
        SheetLayout(title: schedule.id.isEmpty ? "New Schedule" : "Edit Schedule", width: 520) {
            HStack {
                Dropdown("How often", selection: Binding(get: { kind }, set: { k in
                    schedule.rule = k == "once" ? .once(at: isoString(Date().addingTimeInterval(3600))) : k == "every" ? .every(minutes: 60) : .daily(time: "09:00", days: [])
                }), current: kind == "once" ? "Once" : kind == "every" ? "Again and again" : "On days, at a time") {
                    Text("On days, at a time").tag("daily")
                    Text("Again and again").tag("every")
                    Text("Once").tag("once")
                }
                switch schedule.rule {
                case .daily(let time, let days):
                    DatePicker("Time", selection: Binding(get: { Self.time(time) }, set: { schedule.rule = .daily(time: Self.text($0), days: days) }), displayedComponents: .hourAndMinute).labelsHidden()
                case .every(let minutes):
                    Text("every")
                    TextField("Minutes", value: Binding(get: { minutes }, set: { schedule.rule = .every(minutes: max(1, $0)) }), format: .number).labelsHidden().frame(width: 70)
                    Text("minutes")
                case .once(let at):
                    DatePicker("When", selection: Binding(get: { parseDate(at) ?? Date() }, set: { schedule.rule = .once(at: isoString($0)) })).labelsHidden()
                }
                Spacer()
            }
            if case .daily(let time, let days) = schedule.rule {
                HStack(spacing: 5) {
                    ForEach(Array(weekdayNames.enumerated()), id: \.offset) { i, name in
                        Toggle(name, isOn: Binding(get: { days.isEmpty || days.contains(i) }, set: { on in
                            var next = Set(days.isEmpty ? Array(0...6) : days)
                            if on { next.insert(i) } else { next.remove(i) }
                            if next.isEmpty { return }      // no day at all is stored as "every day": the last one stays ticked
                            schedule.rule = .daily(time: time, days: next.count == 7 ? [] : next.sorted())
                        }))
                        .toggleStyle(.chip)
                    }
                }
                .accessibilityElement(children: .contain).accessibilityLabel("Days")
            }
            ProfilePicker(chosen: $schedule.profileIds)
            LabeledContent("At the same time") {
                TextField("At the same time", value: $schedule.concurrency, format: .number).labelsHidden().frame(width: 64)
                    .onChange(of: schedule.concurrency) { schedule.concurrency = min(20, max(1, schedule.concurrency)) }
            }
        } actions: {
            Spacer()
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).disabled(busy)
            Button(busy ? "Saving…" : "Save Schedule") { onSave(schedule) }.buttonStyle(.primary).keyboardShortcut(.defaultAction).disabled(busy || schedule.profileIds.isEmpty)
        }
    }
}

// MARK: Runs

/// What happened each time this flow ran.
struct RunsTab: View {
    @Environment(AppModel.self) private var model
    @State private var openID: String?
    @State private var run: Run?
    @State private var who: String?

    private func title(_ r: RunSummary) -> String {
        let failed = r.items.filter { $0.status == .failed }.count
        switch r.status {
        case .done: return failed > 0 ? "\(failed) failed" : "Finished"
        case .running: return "Running"
        case .stopped: return "Stopped"
        case .interrupted: return "Cut off"
        }
    }
    private func color(_ r: RunSummary) -> Color {
        switch r.status {
        case .running: Paint.accentText
        case .done: r.items.contains { $0.status == .failed } ? Paint.bad : Paint.good
        case .stopped: Paint.text2
        case .interrupted: Paint.warn
        }
    }

    var body: some View {
        let flows = model.flows, runs = flows.runs
        if runs.isEmpty {
            EmptyState("clock.arrow.circlepath", "No runs yet", "Each time this flow runs, what happened is kept here.")
        } else {
            // The newest run shows until another is chosen.
            let shownID = openID.flatMap { id in runs.contains { $0.id == id } ? id : nil } ?? runs[0].id
            let summary = runs.first { $0.id == shownID }
            HStack(spacing: 0) {
                ScrollView {
                    LazyVStack(spacing: 2) {
                        ForEach(runs) { r in
                            let good = r.items.filter { $0.status == .ok }.count, on = r.id == shownID
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Circle().fill(color(r)).frame(width: 7, height: 7)
                                    Text(title(r)).fontWeight(.medium)
                                    Spacer()
                                    Text(timeAgo(r.startedAt) ?? "").font(.callout).foregroundStyle(Paint.text2)
                                }
                                Text("\(plural(r.items.count, "profile"))\(good > 0 ? ", \(good) done" : ""), \(r.trigger == "schedule" ? "by schedule" : r.trigger == "api" ? "from the API" : "started by you")")
                                    .font(.callout).foregroundStyle(Paint.text2).lineLimit(1)
                            }
                            .padding(.horizontal, 11).padding(.vertical, 8)
                            .background(on ? Paint.accentSoft : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .contentShape(Rectangle())
                            .onTapGesture { openID = r.id; who = nil }
                            .accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                    .padding(12)
                }
                .frame(width: 300)
                Paint.line.frame(width: 1)
                ScrollView { detail(flows).padding(24).frame(maxWidth: .infinity, alignment: .leading) }
            }
            .task(id: "\(shownID)|\(summary?.status.rawValue ?? "")|\(summary?.items.map(\.status.rawValue).joined() ?? "")") {
                run = try? await model.api.getRun(shownID)
            }
        }
    }

    @ViewBuilder private func detail(_ flows: FlowModel) -> some View {
        if let run, let item = run.items.first(where: { $0.profileId == who }) ?? run.items.first {
            VStack(alignment: .leading, spacing: 12) {
                if run.items.count > 1 {
                    FlowLayout(spacing: 6, lineSpacing: 6) {
                        ForEach(run.items, id: \.profileId) { i in
                            Toggle(isOn: Binding(get: { item.profileId == i.profileId }, set: { _ in who = i.profileId })) { Label(i.profileName, systemImage: i.status.symbol) }
                                .toggleStyle(.chip)
                        }
                    }
                }
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(item.profileName).font(.system(size: 15, weight: .semibold))
                        Pill(text: item.status.label, color: item.status.color, fill: Paint.hover, symbol: item.status.symbol)
                    }
                    Text("\(plural(item.stepsRun, "step")) run\(parseDate(item.startedAt).map { ", started \($0.formatted(date: .abbreviated, time: .shortened))" } ?? "")\(item.note.map { ". \($0)" } ?? "")")
                        .font(.callout).foregroundStyle(Paint.text2)
                }
                if let error = item.error {
                    InlineNotice(tone: .error, text: error.message + (item.screenshot.map { "\nPicture of the page: \($0)" } ?? "")) {
                        if let step = error.step { Button("Show Step") { flows.jump(step) } }
                    }
                }
                if let scraped = ScrapeSummary(item.outputs?["scrape"]) { ScrapeFiles(summary: scraped, title: "Saved") }
                if let outputs = item.outputs, outputs.pairs.contains(where: { $0.key != "scrape" || ScrapeSummary($0.value) == nil }) {
                    Text("Outputs").font(.callout.weight(.semibold)).foregroundStyle(Paint.text2)
                    Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 3) {
                        ForEach(outputs.pairs.filter { $0.key != "scrape" || ScrapeSummary($0.value) == nil }, id: \.key) { pair in
                            GridRow {
                                Text(pair.key).monospaced().foregroundStyle(Paint.text2)
                                Text(pair.value.text).textSelection(.enabled)
                            }
                        }
                    }
                }
                Text("Log").font(.callout.weight(.semibold)).foregroundStyle(Paint.text2)
                if item.log.isEmpty { Text("Nothing was logged.").foregroundStyle(Paint.text3) }
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(Array(item.log.enumerated()), id: \.offset) { _, line in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(parseDate(line.at).map(clock) ?? "").monospacedDigit().foregroundStyle(Paint.text3)
                            Text(line.message).foregroundStyle(logColor(line.level)).textSelection(.enabled)
                        }
                    }
                }
                .font(.callout)
            }
        } else {
            Text("Choose a run to see what happened.").foregroundStyle(Paint.text2)
        }
    }
}
