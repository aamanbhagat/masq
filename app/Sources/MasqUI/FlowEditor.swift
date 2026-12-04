import AppKit
import MasqKit
import SwiftUI
import UniformTypeIdentifiers

private let groupSymbols: [String: String] = [
    "browser": "globe", "mouse": "cursorarrow.click", "human": "person", "keyboard": "keyboard", "wait": "clock", "read": "text.viewfinder", "data": "curlybraces",
    "files": "doc.text", "web": "paperplane", "site": "tray.full", "logic": "arrow.triangle.branch", "errors": "exclamationmark.shield", "custom": "wrench.and.screwdriver",
]
private let typeSymbols: [String: String] = ["loop": "repeat", "js": "chevron.left.forwardslash.chevron.right", "breakpoint": "ladybug", "store": "cylinder", "recall": "cylinder",
                                             "browse": "eyeglasses", "mouse_move": "cursorarrow.motionlines", "consent": "checkmark.shield",
                                             "close_browser": "xmark.rectangle", "sometimes": "dice", "one_of": "shuffle",
                                             "hold": "hand.tap", "dblhold": "hand.tap", "image": "photo",
                                             "wait_picture": "photo.badge.checkmark", "if_picture": "photo.on.rectangle", "define": "square.stack.3d.up", "run_block": "play.square.stack"]
/// Each group of actions has its own colour, so a flow's shape can be read at a glance.
private let groupTints: [String: String] = [
    "browser": "#2C9BD6", "mouse": "#8D5BE0", "human": "#86A52F", "keyboard": "#3FA6A0", "wait": "#D9822B", "read": "#1FA97A", "data": "#D6557A",
    "files": "#B8922A", "web": "#4C8DF0", "site": "#7C8798", "logic": "#5B67F1", "errors": "#E0554E", "custom": "#7C8798",
]

/// The symbol for a kind of step.
func stepSymbol(_ type: String) -> String {
    typeSymbols[type] ?? groupSymbols[Catalog.shared.spec(type)?.group ?? ""] ?? "gearshape"
}

/// A step's picture on its group's colour.
struct StepIcon: View {
    var symbol: String
    var group: String?
    var size: CGFloat = 22
    init(type: String, size: CGFloat = 22) {
        symbol = stepSymbol(type)
        group = Catalog.shared.spec(type)?.group
        self.size = size
    }
    init(symbol: String, group: String?, size: CGFloat = 22) {
        self.symbol = symbol
        self.group = group
        self.size = size
    }
    var body: some View {
        let tint = Color(hex: groupTints[group ?? ""] ?? "#7C8798")
        Image(systemName: symbol).font(.system(size: size * 0.5, weight: .semibold)).foregroundStyle(tint).brightness(0.06)
            .frame(width: size, height: size).background(tint.opacity(0.18), in: RoundedRectangle(cornerRadius: size * 0.27, style: .continuous))
            .accessibilityHidden(true)
    }
}

let branchLabels: [String: String] = [
    "then": "Then", "elif": "Else if", "else": "Else", "case": "Case", "default": "Otherwise", "body": "Do", "try": "Try", "catch": "If it fails", "finally": "Always, at the end",
]

/// The Automations side of the window: the list of flows, or the one that is open.
struct FlowsArea: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let flows = model.flows
        @Bindable var bound = flows
        SwiftUI.Group {
            if let draft = flows.draft { if draft.isScraper { ScraperEditor() } else { FlowEditor() } }
            else if model.sidebar == .scrapers { ScrapersPage() } else { FlowsPage() }
        }
        .sheet(item: $bound.sheet) { sheet in
            switch sheet {
            case .run(let flow, let from, let stepMode): RunSheet(flow: flow, from: from, stepMode: stepMode)
            case .record: RecordSheet()
            case .scraper: ScraperStepSheet()
            }
        }
        .alert("Delete “\(flows.flows.first { $0.id == flows.deleting }?.name ?? "")”?", isPresented: Binding(get: { flows.deleting != nil }, set: { if !$0 { flows.deleting = nil } }), presenting: flows.deleting) { id in
            Button(flows.flows.first { $0.id == id }?.isScraper == true ? "Delete Scraper" : "Delete Flow", role: .destructive) { flows.deleteFlow(id) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Its schedules and each profile's data for it are deleted too. Past runs stay in the history.")
        }
    }
}

/// Every flow, as a table. A click opens one.
struct FlowsPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let flows = model.flows
        VStack(spacing: 0) {
            TopBar {
                Text("Flows").font(.system(size: 19, weight: .semibold))
                Text("\(flows.plainFlows.count)").font(.system(size: 12, weight: .medium)).monospacedDigit().foregroundStyle(Paint.text2)
                    .padding(.horizontal, 8).frame(height: 21).background(Paint.hover, in: Capsule()).accessibilityLabel(plural(flows.plainFlows.count, "flow"))
            } trailing: {
                Button("Import…", systemImage: "square.and.arrow.down") { flows.importFlows() }.help("Add flows from a file exported from Masq")
                Button("New Flow", systemImage: "plus") { flows.createFlow() }.buttonStyle(.primary).help("New Flow (⇧⌘N)")
            }
            if !flows.loaded {
                ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if flows.plainFlows.isEmpty {
                EmptyState(symbol: "wand.and.stars", title: "Automate a task",
                           text: "Record what you do in a browser once, or build it from actions: clicks, typing, loops, conditions. Masq then does it for you in any profile, moving and typing the way a person does.") {
                    Button("New Flow", systemImage: "plus") { flows.createFlow() }.buttonStyle(.primary)
                }
            } else {
                ScrollView {
                    VStack(spacing: 0) {
                        HStack(spacing: 0) {
                            Text("Name").frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 16)
                            Text("Steps").frame(width: 90, alignment: .leading)
                            Text("Variables").frame(width: 110, alignment: .leading)
                            Text("Used as an action").frame(width: 170, alignment: .leading)
                            Color.clear.frame(width: FlowRow.actionsWidth, height: 1)
                        }
                        .font(.system(size: 11.5, weight: .medium)).foregroundStyle(Paint.text2).frame(height: 36).background(Paint.sunken)
                        .overlay(alignment: .bottom) { Paint.line.frame(height: 1) }
                        ForEach(flows.plainFlows) { f in FlowRow(flow: f, last: f.id == flows.plainFlows.last?.id) }
                    }
                    .background(Paint.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Paint.line) }
                    .padding(.horizontal, 24).padding(.bottom, 24)
                }
            }
        }
    }
}

private struct FlowRow: View {
    @Environment(AppModel.self) private var model
    var flow: Flow
    var last: Bool
    @State private var hover = false
    /// The width of the buttons at the end of a row; the table's heading leaves the same room.
    static let actionsWidth: CGFloat = 178

    var body: some View {
        let flows = model.flows
        let count = walk(flow.steps).count
        HStack(spacing: 0) {
            HStack(spacing: 11) {
                StepIcon(symbol: "arrow.triangle.branch", group: "logic", size: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(flow.name.isEmpty ? "Untitled flow" : flow.name).font(.system(size: 13, weight: .medium)).lineLimit(1)
                    if let about = flow.description, !about.isEmpty { Text(about).font(.system(size: 11.5)).foregroundStyle(Paint.text2).lineLimit(1) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 16).padding(.trailing, 12)
            Text(plural(count, "step")).foregroundStyle(count == 0 ? Paint.text3 : Paint.text).frame(width: 90, alignment: .leading)
            Text(flow.vars.isEmpty ? "None" : "\(flow.vars.count)").foregroundStyle(flow.vars.isEmpty ? Paint.text3 : Paint.text).frame(width: 110, alignment: .leading)
            SwiftUI.Group {
                if flow.inputs.isEmpty && flow.outputs.isEmpty { Text("No inputs or outputs").foregroundStyle(Paint.text3) }
                else { Text("\(plural(flow.inputs.count, "input")), \(plural(flow.outputs.count, "output"))") }
            }
            .lineLimit(1).frame(width: 170, alignment: .leading)
            HStack(spacing: 6) {
                Button("Run", systemImage: "play.fill") { flows.run(flow.id) }.buttonStyle(.tinted).controlSize(.small)
                    .help("Choose profiles and run this flow").accessibilityLabel("Run \(flow.name)")
                Button("Open") { flows.select(flow.id) }.controlSize(.small).help("See and edit its steps")
                Menu {
                    actions
                } label: {
                    Image(systemName: "ellipsis").font(.system(size: 13, weight: .semibold)).foregroundStyle(Paint.text2).frame(width: 26, height: 26).contentShape(Rectangle())
                }
                .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().help("More").accessibilityLabel("More for \(flow.name)")
            }
            .frame(width: Self.actionsWidth - 14, alignment: .trailing).padding(.trailing, 14)
        }
        .font(.system(size: 12.5))
        .frame(height: 56)
        .background(hover ? Paint.hover : .clear)
        .overlay(alignment: .bottom) { if !last { Paint.line.frame(height: 1).padding(.leading, 16) } }
        .contentShape(Rectangle())
        .onTapGesture { flows.select(flow.id) }
        .onHover { hover = $0 }
        .contextMenu { actions }
    }

    /// The same in the row's menu and its right-click menu.
    @ViewBuilder private var actions: some View {
        let flows = model.flows
        Button("Run…", systemImage: "play") { flows.run(flow.id) }
        Button("Open", systemImage: "arrow.right") { flows.select(flow.id) }
        Button("Export…", systemImage: "square.and.arrow.up") { flows.exportFlow(flow.id) }
        Divider()
        Button("Delete Flow…", systemImage: "trash", role: .destructive) { flows.deleting = flow.id }
    }
}

/// One flow: its steps, variables, per-profile data, schedules and runs.
struct FlowEditor: View {
    @Environment(AppModel.self) private var model
    @FocusState private var nameFocused: Bool

    var body: some View {
        let flows = model.flows
        let busy = flows.activeRun != nil
        VStack(spacing: 0) {
            TopBar {
                BackButton(title: "Flows") { flows.close() }
                TextField("Flow name", text: Binding(get: { flows.draft?.name ?? "" }, set: { name in flows.edit(merge: "name") { $0.name = name } }), prompt: Text("Flow name"))
                    .labelsHidden().textFieldStyle(.plain).font(.system(size: 17, weight: .semibold)).focused($nameFocused).frame(maxWidth: 380)
            } trailing: {
                if flows.recording != nil {
                    Button("Stop Recording", systemImage: "stop.circle.fill", role: .destructive) { flows.stopRecording() }
                } else {
                    Button("Record", systemImage: "record.circle") { flows.sheet = .record }.disabled(busy)
                        .help("Record what you do in a browser as steps")
                }
                Button("Step Through", systemImage: "forward.frame") { flows.openRun(stepMode: true) }.disabled(busy || flows.recording != nil)
                    .help("Run one step at a time")
                Button("Run", systemImage: "play.fill") { flows.openRun() }.buttonStyle(.primary).disabled(busy || flows.recording != nil)
                    .help("Run this flow (⌘R)")
            }
            HStack(spacing: 0) {
                TabStrip(selection: Binding(get: { flows.tab }, set: { flows.tab = $0 }), items: [
                    .init(value: FlowTab.steps, label: "Steps (\(walk(flows.steps).count))", changed: flows.stepsChanged),
                    .init(value: .variables, label: "Variables", changed: flows.variablesChanged),
                    .init(value: .data, label: "Data"),
                    .init(value: .schedule, label: "Schedule"),
                    .init(value: .runs, label: flows.runs.isEmpty ? "Runs" : "Runs (\(flows.runs.count))"),
                ])
                Spacer()
                if flows.tab == .steps {
                    Button { flows.inspectorShown.toggle() } label: { Image(systemName: "sidebar.trailing") }.buttonStyle(.icon)
                        .help(flows.inspectorShown ? "Hide the actions and step settings" : "Show the actions and step settings").accessibilityLabel("Actions and step settings")
                }
            }
            .padding(.leading, 14).padding(.trailing, 18)
            .overlay(alignment: .bottom) { Paint.line.frame(height: 1) }
            if let run = flows.shownRun { RunStrip(run: run).padding(.horizontal, 24).padding(.top, 12) }
            if let draft = flows.draft {
                HStack(spacing: 0) {
                    SwiftUI.Group {
                        switch flows.tab {
                        case .steps: StepsPane()
                        case .variables: VariablesTab(flow: draft)
                        case .data: FlowDataTab(flow: draft).id(draft.id)
                        case .schedule: ScheduleTab(flow: draft).id(draft.id)
                        case .runs: RunsTab()
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    if flows.inspectorShown, flows.tab == .steps {
                        Paint.line.frame(width: 1)
                        FlowInspector().frame(width: 348).background(Paint.surface)
                    }
                }
            }
            if flows.dirty || flows.saveError != nil {
                SaveBar(text: "Unsaved changes", error: flows.saveError, saving: flows.saving, canSave: flows.dirty, onRevert: flows.discard) { Task { await flows.save() } }
            }
        }
        .onAppear { if model.focusName { model.focusName = false; nameFocused = true } }
        .onChange(of: model.focusName) { if model.focusName { model.focusName = false; nameFocused = true } }
    }
}

// MARK: Steps

private struct StepsPane: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let flows = model.flows
        VStack(spacing: 0) {
            if !flows.problems.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(flows.problems.prefix(6).enumerated()), id: \.offset) { _, p in
                        InlineNotice(tone: .caution, text: p.message) {
                            if let step = p.step { Button("Show Step") { flows.jump(step) } }
                        }
                    }
                    if flows.problems.count > 6 { Text("And \(flows.problems.count - 6) more.").font(.callout).foregroundStyle(Paint.text2) }
                }
                .padding(.horizontal, 24).padding(.top, 12)
            }
            StepList()
            if flows.selected.count > 1 { WrapBar() }
            if flows.showLog, flows.watching != nil { RunLog() }
        }
    }
}

/// Where dragged steps land: the line above the row the pointer is nearest to.
private struct StepDrop: DropDelegate {
    let flows: FlowModel
    let heights: [CGFloat]

    private func line(_ y: CGFloat) -> Int {
        var top: CGFloat = 0
        for (i, h) in heights.enumerated() {
            if y < top + h / 2 { return i }
            top += h
        }
        return heights.count
    }
    func validateDrop(info: DropInfo) -> Bool { flows.drag != nil && info.hasItemsConforming(to: [.plainText]) }
    func dropEntered(info: DropInfo) { flows.dropLine = line(info.location.y) }
    func dropUpdated(info: DropInfo) -> DropProposal? {
        flows.dropLine = line(info.location.y)
        return DropProposal(operation: .move)
    }
    func dropExited(info: DropInfo) { flows.dropLine = nil }
    func performDrop(info: DropInfo) -> Bool {
        // Only a drop carrying this drag's own token is one of ours: a drag of ours let go elsewhere leaves `drag`
        // set, and text dropped later from anywhere would otherwise put its steps in.
        let at = line(info.location.y), token = flows.dragToken, flows = flows
        guard let provider = info.itemProviders(for: [.plainText]).first else { flows.cancelDrag(); return false }
        _ = provider.loadObject(ofClass: NSString.self) { got, _ in
            let text = (got as? NSString).map { $0 as String }
            Task { @MainActor in
                if text == token, flows.dragToken == token {
                    flows.dropLine = at
                    flows.drop()
                } else { flows.cancelDrag() }
            }
        }
        return true
    }
}

/// The flow as a numbered, nested list. Click to select, drag to reorder, right-click for more.
struct StepList: View {
    @Environment(AppModel.self) private var model
    @FocusState private var focused: Bool

    private static func height(_ row: Row) -> CGFloat {
        switch row {
        case .step: 40
        case .branch, .end: 26
        case .empty: 34
        }
    }
    private static let indent: CGFloat = 22
    /// The width of the column of step numbers, to the left of everything else.
    private static let gutter: CGFloat = 36

    var body: some View {
        let flows = model.flows, rows = flows.rows
        ScrollViewReader { proxy in
            ScrollView {
                if rows.isEmpty { empty(flows) } else {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(rows.enumerated()), id: \.element.id) { _, row in
                            rowView(row, flows).frame(height: Self.height(row)).id(row.id)
                        }
                    }
                    .overlay(alignment: .topLeading) { dropLine(flows, rows) }
                    .onDrop(of: [.text], delegate: StepDrop(flows: flows, heights: rows.map(Self.height)))
                    .padding(.leading, 12).padding(.trailing, 24).padding(.vertical, 14)
                }
                if flows.recording != nil {
                    Label("Recording: new steps appear here as you work in the browser.", systemImage: "record.circle.fill")
                        .foregroundStyle(Paint.bad).symbolEffect(.pulse).font(.callout).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 24).padding(.bottom, 12)
                }
            }
            .onChange(of: flows.primary) { _, id in if let id { proxy.scrollTo(id) } }
            .onChange(of: flows.dropLine) { _, line in
                // While steps are dragged, keep two rows either side of the line in view, so the list scrolls at its edges.
                guard let line, !rows.isEmpty else { return }
                proxy.scrollTo(rows[min(rows.count - 1, line + 2)].id)
                proxy.scrollTo(rows[max(0, line - 2)].id)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(Rectangle())
        .onTapGesture {
            flows.selected = []
            flows.inspectorShowsStep = false
            focused = true
        }
        .focusable().focused($focused).focusEffectDisabled()
        .onKeyPress(keys: [.upArrow, .downArrow]) { press in
            let dir = press.key == .downArrow ? 1 : -1
            if press.modifiers.contains(.option) { flows.nudgeSelection(dir) } else { flows.moveSelection(dir) }
            return .handled
        }
        .onKeyPress(keys: [.delete, .deleteForward]) { _ in
            flows.deleteSteps(flows.selected)
            return .handled
        }
        .onKeyPress(.escape) {
            flows.selected = []
            return .handled
        }
        .accessibilityLabel("Steps")
    }

    private func empty(_ flows: FlowModel) -> some View {
        VStack(spacing: 6) {
            Text("This flow has no steps yet").font(.system(size: 14, weight: .semibold))
            Text("Pick actions from the list on the right, or press Record and do the task once in a browser. Masq writes the steps as you go.")
                .foregroundStyle(Paint.text2).multilineTextAlignment(.center).frame(maxWidth: 420)
        }
        .frame(maxWidth: .infinity, minHeight: 200)
        .background { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(flows.dropLine != nil ? Paint.accent : Paint.lineStrong, style: StrokeStyle(lineWidth: 1, dash: [5, 4])) }
        .onDrop(of: [.text], delegate: StepDrop(flows: flows, heights: []))
        .padding(24)
    }

    @ViewBuilder private func dropLine(_ flows: FlowModel, _ rows: [Row]) -> some View {
        if let line = flows.dropLine, flows.drag != nil {
            let y = rows.prefix(line).reduce(0) { $0 + Self.height($1) }
            let depth: Int = rows.indices.contains(line) ? { switch rows[line] { case .step, .empty: rows[line].depth; default: rows[line].depth + 1 } }() : 0
            Capsule().fill(Paint.accent).frame(height: 3).padding(.leading, CGFloat(depth) * Self.indent + Self.gutter).offset(y: y - 1.5).allowsHitTesting(false)
        }
    }

    /// The lines that show how deep a row sits inside blocks.
    private func guides(_ depth: Int) -> some View {
        HStack(spacing: 0) {
            ForEach(0..<max(0, depth), id: \.self) { _ in
                Paint.lineStrong.frame(width: 1).frame(width: Self.indent, alignment: .center)
            }
        }
        .frame(width: CGFloat(depth) * Self.indent, alignment: .leading)
    }

    @ViewBuilder private func rowView(_ row: Row, _ flows: FlowModel) -> some View {
        switch row {
        case .step(let s, _, let n, _): stepRow(s, number: n, depth: row.depth, flows)
        case .branch(let owner, let bi, _):
            let b = owner.branches![bi], spec = flows.catalog.spec(owner.type)?.branches?.first { $0.k == b.k }
            let name = branchLabels[b.k] ?? spec?.label ?? b.k
            HStack(spacing: 0) {
                Color.clear.frame(width: Self.gutter)
                guides(row.depth + 1)
                HStack(spacing: 6) {
                    Text(name).fontWeight(.semibold).foregroundStyle(Paint.accentText)
                    if b.cond != nil { Text(flows.catalog.condText(b.cond)).foregroundStyle(Paint.text2).lineLimit(1) }
                    if let match = b.match { Text(match.isEmpty ? "…" : match).foregroundStyle(Paint.text2).lineLimit(1) }
                    if spec?.optional == true || (spec?.many == true && owner.branches!.filter({ $0.k == b.k }).count > 1) {
                        Button { flows.change(removeBranch(flows.steps, owner.id, at: bi)) } label: { Image(systemName: "xmark.circle.fill") }
                            .buttonStyle(.plain).foregroundStyle(Paint.text3).help("Remove this branch and its steps").accessibilityLabel("Remove this \(name)")
                    }
                    Spacer(minLength: 0)
                }
                .padding(.leading, 4)
            }
            .font(.callout).contentShape(Rectangle())
            .onTapGesture { flows.pick(owner.id) }
        case .empty:
            HStack(spacing: 0) {
                Color.clear.frame(width: Self.gutter)
                guides(row.depth)
                Text("Drop steps here").font(.callout).foregroundStyle(Paint.text3)
                    .padding(.horizontal, 10).frame(height: 26)
                    .overlay { RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Paint.lineStrong, style: StrokeStyle(lineWidth: 1, dash: [4, 3])) }
                Spacer(minLength: 0)
            }
        case .end(let owner, _):
            let spec = flows.catalog.spec(owner.type), have = owner.branches ?? []
            let addable = (spec?.branches ?? []).filter { b in b.many == true || (b.optional == true && !have.contains { $0.k == b.k }) }
            HStack(spacing: 0) {
                Color.clear.frame(width: Self.gutter)
                guides(row.depth + 1)
                HStack(spacing: 8) {
                    Text("End \((spec?.label ?? "").lowercased())").foregroundStyle(Paint.text3)
                    ForEach(addable, id: \.k) { b in
                        Button("\(branchLabels[b.k] ?? b.label)", systemImage: "plus") {
                            // A new branch goes where its kind belongs: Else if before Else, Catch before Finally.
                            let order = (spec?.branches ?? []).map(\.k)
                            var at = have.count
                            while at > 0, (order.firstIndex(of: have[at - 1].k) ?? 0) > (order.firstIndex(of: b.k) ?? 0) { at -= 1 }
                            flows.change(addBranch(flows.steps, owner.id, flows.catalog.newBranch(b), at: at))
                            flows.pick(owner.id)
                        }
                        .buttonStyle(.icon)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.leading, 4)
            }
            .font(.callout)
        }
    }

    private func stepRow(_ s: Step, number: Int, depth: Int, _ flows: FlowModel) -> some View {
        let spec = flows.catalog.spec(s.type)
        let on = flows.selected.contains(s.id), state = flows.live.states[s.id], shut = flows.collapsed.contains(s.id)
        let gaps = flows.catalog.missing(s)
        let current = flows.live.current == s.id
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        return HStack(spacing: 0) {
            Text("\(number)").font(.system(size: 11)).monospacedDigit().foregroundStyle(Paint.text3).frame(width: Self.gutter - 10, alignment: .trailing).padding(.trailing, 10)
            guides(depth)
            HStack(spacing: 8) {
                if s.branches != nil {
                    Button { flows.toggleCollapsed(s.id) } label: { Image(systemName: shut ? "chevron.right" : "chevron.down").font(.system(size: 9, weight: .bold)).frame(width: 12, height: 22).contentShape(Rectangle()) }
                        .buttonStyle(.plain).foregroundStyle(Paint.text2).accessibilityLabel(shut ? "Show its steps" : "Hide its steps").help(shut ? "Show its steps" : "Hide its steps")
                }
                StepIcon(type: s.type)
                summary(s, flows).lineLimit(1)
                if shut { Text("\(plural(s.inner.count, "step")) inside").font(.callout).foregroundStyle(Paint.text3) }
                if let note = s.note, !note.isEmpty { Text(note).font(.callout).foregroundStyle(Paint.text2).lineLimit(1) }
                Spacer(minLength: 4)
                if state == nil, !gaps.isEmpty {
                    Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Paint.warn).help("Not filled in: \(gaps.joined(separator: ", "))")
                }
                if state == nil, s.onError?.mode == "retry" { Pill(text: "Retries").help("Tries again when it fails") }
                switch state {
                case .running: ProgressView().controlSize(.small).scaleEffect(0.8).accessibilityLabel("Running")
                case .ok: Image(systemName: "checkmark.circle.fill").foregroundStyle(Paint.good).accessibilityLabel("Done")
                case .failed: Image(systemName: "xmark.circle.fill").foregroundStyle(Paint.bad).accessibilityLabel("Failed")
                case .retry: Image(systemName: "arrow.clockwise").foregroundStyle(Paint.warn).accessibilityLabel("Trying again")
                case nil: EmptyView()
                }
            }
            .padding(.leading, s.branches != nil ? 8 : 9).padding(.trailing, 11)
            .frame(maxWidth: .infinity, alignment: .leading).frame(height: 34)
            .background { shape.fill(on ? Paint.accentSoft : Paint.surface) }
            .overlay { shape.strokeBorder(on || current ? Paint.accent : spec?.block == true ? Paint.lineStrong : Paint.line, lineWidth: on || current ? 1.5 : 1) }
        }
        .frame(maxHeight: .infinity)
        .opacity(s.isDisabled ? 0.45 : 1)
        .contentShape(Rectangle())
        .onTapGesture {
            focused = true
            if NSApp.currentEvent?.clickCount == 2, s.branches != nil { flows.toggleCollapsed(s.id) } else { flows.pick(s.id, modifiers: NSEvent.modifierFlags) }
        }
        .onDrag { flows.startDrag(.steps(on ? flows.selected : [s.id])) }
        .contextMenu {
            if canRunFrom(flows.steps, s.id) { Button("Run from Here", systemImage: "play") { flows.openRun(from: s.id) } }
            Button(s.isDisabled ? "Turn This Step On" : "Skip This Step", systemImage: s.isDisabled ? "eye" : "eye.slash") { flows.toggleDisabled(s.id) }
            Button("Duplicate", systemImage: "plus.square.on.square") { flows.duplicateSteps(on ? flows.selected : [s.id]) }
            if s.branches != nil { Button("Remove Block, Keep Steps") { flows.change(unwrap(flows.steps, s.id)) } }
            Divider()
            Button("Delete", systemImage: "trash", role: .destructive) { flows.deleteSteps(on ? flows.selected : [s.id]) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func summary(_ s: Step, _ flows: FlowModel) -> Text {
        if s.type == "comment" { return Text(s.p["text"].text.isEmpty ? "Comment" : s.p["text"].text).italic().foregroundStyle(Paint.text2) }
        return flows.catalog.summarize(s, flowName: flows.flowName).reduce(Text("")) { text, part in
            text + (part.value ? Text(part.text).fontWeight(.medium) : Text(part.text).foregroundStyle(Paint.text2))
        }
    }
}

/// For several selected steps: put them in a block, or delete them.
private struct WrapBar: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let flows = model.flows
        HStack(spacing: 8) {
            Text("\(flows.selected.count) steps selected").fontWeight(.medium)
            Text("Put them in a").foregroundStyle(Paint.text2).padding(.leading, 6)
            ForEach([("loop", "Loop"), ("if", "If"), ("retry", "Retry"), ("try", "Try"), ("group", "Group")], id: \.0) { type, label in
                Button(label) { flows.wrapSelection(in: type) }
            }
            Spacer()
            Button("Delete", systemImage: "trash", role: .destructive) { flows.deleteSteps(flows.selected) }
        }
        .controlSize(.small).padding(.horizontal, 24).frame(height: 44)
        .background(Paint.surface).overlay(alignment: .top) { Paint.line.frame(height: 1) }
    }
}
