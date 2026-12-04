import MasqKit
import SwiftUI

/// The panel beside the steps: the actions to add, or the selected step's settings.
struct FlowInspector: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let flows = model.flows
        VStack(spacing: 0) {
            Segmented(selection: Binding(get: { flows.inspectorShowsStep }, set: { flows.inspectorShowsStep = $0 }), options: [(false, "Actions"), (true, "Step")])
                .padding(12)
            Paint.line.frame(height: 1)
            if !flows.inspectorShowsStep {
                ActionLibrary()
            } else if let step = flows.step {
                StepSettings(step: step).id(step.id)
            } else {
                EmptyState("slider.horizontal.3", flows.selected.count > 1 ? "\(flows.selected.count) steps selected" : "No step selected", "Select one step to see its settings.")
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
    }
}

// MARK: Actions

/// Every action, by group, and the user's other flows to run as one step. Click to add after the selected step, or drag into place.
private struct ActionLibrary: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""
    @State private var closed: Set<String> = []

    var body: some View {
        let flows = model.flows, catalog = flows.catalog
        let needle = query.trimmed.lowercased()
        let mine = flows.flows.filter { !$0.id.isEmpty && $0.id != flows.draft?.id && (needle.isEmpty || $0.name.lowercased().contains(needle)) }
        VStack(spacing: 0) {
            SearchField(text: $query, prompt: "Find an action").padding(.horizontal, 12).padding(.vertical, 10)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 1) {
                    ForEach(catalog.groups) { group in
                        let actions = catalog.actions.filter { a in a.group == group.id && a.hidden != true && (needle.isEmpty || a.label.lowercased().contains(needle) || (a.hint ?? "").lowercased().contains(needle)) }
                        if !actions.isEmpty {
                            let open = !needle.isEmpty || !closed.contains(group.id)
                            heading(group.label, open: open) { if open { closed.insert(group.id) } else { closed.remove(group.id) } }
                            if open { ForEach(actions) { a in ActionItem(label: a.label, symbol: stepSymbol(a.type), group: a.group, hint: a.hint) { catalog.newStep(a.type) } } }
                        }
                    }
                    if !mine.isEmpty {
                        heading("My actions", open: true, toggle: nil)
                        ForEach(mine) { f in
                            ActionItem(label: f.name, symbol: "arrow.triangle.branch", group: "logic", hint: "Runs this flow as one step, with its inputs and outputs.") { catalog.newStep("call", ["flow": .string(f.id)]) }
                        }
                    }
                    Text("Click to add after the selected step, or drag into place.").font(.callout).foregroundStyle(Paint.text3).padding(.horizontal, 8).padding(.top, 12)
                }
                .padding(.horizontal, 8).padding(.bottom, 14)
            }
        }
    }

    private func heading(_ title: String, open: Bool, toggle: (() -> Void)?) -> some View {
        Button { toggle?() } label: {
            HStack(spacing: 5) {
                if toggle != nil { Image(systemName: open ? "chevron.down" : "chevron.right").font(.system(size: 8, weight: .bold)).frame(width: 10) }
                Text(title).font(.system(size: 11.5, weight: .medium))
                Spacer()
            }
            .foregroundStyle(Paint.text2).padding(.horizontal, 8).padding(.top, 12).padding(.bottom, 4).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// One action in the list. A click adds it; it can also be dragged into the steps.
private struct ActionItem: View {
    @Environment(AppModel.self) private var model
    var label: String
    var symbol: String
    var group: String?
    var hint: String?
    var make: () -> Step
    @State private var hover = false

    var body: some View {
        let flows = model.flows
        HStack(spacing: 9) {
            StepIcon(symbol: symbol, group: group)
            Text(label).lineLimit(1)
            Spacer(minLength: 0)
            if hover { Image(systemName: "plus").font(.system(size: 10, weight: .bold)).foregroundStyle(Paint.text3) }
        }
        .padding(.horizontal, 8).frame(height: 32)
        .background(hover ? Paint.hover : .clear, in: RoundedRectangle(cornerRadius: corner, style: .continuous))
        .contentShape(Rectangle())
        .onHover { hover = $0 }
        .onTapGesture { flows.addStep(make()) }
        .onDrag { flows.startDrag(.add(make())) }
        .help(hint ?? label)
        .accessibilityAddTraits(.isButton)
    }
}

// MARK: Step settings

private struct StepSettings: View {
    @Environment(AppModel.self) private var model
    var step: Step
    @State private var more = false

    var body: some View {
        let flows = model.flows, catalog = flows.catalog
        if let spec = catalog.spec(step.type) {
            let fields = spec.fields.filter { catalog.shows($0, in: spec, step.p) }
            let conditions = (step.branches ?? []).enumerated().filter { _, b in spec.branches?.first { $0.k == b.k }.map { $0.cond == true || $0.match == true } == true }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(alignment: .top, spacing: 10) {
                        StepIcon(type: step.type, size: 30)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(spec.label).font(.system(size: 14, weight: .semibold))
                            if let hint = spec.hint { Text(hint).font(.callout).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true) }
                        }
                    }
                    ForEach(fields) { f in
                        if f.kind == "bool" {
                            Toggle(isOn: Binding(get: { flows.param(step.id, f.key).wrappedValue?.bool ?? f.default?.bool ?? false }, set: { flows.param(step.id, f.key).wrappedValue = .bool($0) })) {
                                Explained(f.label, f.hint)
                            }
                        } else {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(f.label).foregroundStyle(Paint.text2)
                                if let hint = f.hint { Text(hint).font(.caption).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true) }
                                FieldEditor(field: f, step: step)
                            }
                        }
                    }
                    ForEach(conditions, id: \.offset) { i, b in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(i == 0 && step.type == "if" ? "If" : branchLabels[b.k] ?? b.k).foregroundStyle(Paint.text2)
                            if b.match != nil {
                                VarText(text: Binding(get: { findStep(flows.steps, step.id)?.branches?[safe: i]?.match ?? "" },
                                                      set: { m in flows.change(setBranch(flows.steps, step.id, at: i) { $0.match = m }, merge: "\(step.id).b\(i)") }),
                                        vars: flows.vars, placeholder: "Value, or a list such as {{ ['a', 'b'] }}")
                            } else {
                                CondEditor(value: Binding(get: { findStep(flows.steps, step.id)?.branches?[safe: i]?.cond },
                                                          set: { c in flows.change(setBranch(flows.steps, step.id, at: i) { $0.cond = c }, merge: "\(step.id).b\(i)") }))
                            }
                        }
                    }
                    if step.type == "scrape", step.p["mode"]?.string != "value" { ScrapeStepCard(step: step) }
                    if fields.isEmpty, conditions.isEmpty { Text("Nothing to set for this step.").foregroundStyle(Paint.text2) }

                    Paint.line.frame(height: 1)
                    Button { more.toggle() } label: {
                        HStack(spacing: 6) {
                            Image(systemName: more ? "chevron.down" : "chevron.right").font(.system(size: 9, weight: .bold)).frame(width: 10)
                            Text("Timing, errors and notes").fontWeight(.medium)
                            Spacer()
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    if more { extras(spec, flows) }
                    Paint.line.frame(height: 1)

                    HStack {
                        if canRunFrom(flows.steps, step.id) { Button("Run from Here", systemImage: "play") { flows.openRun(from: step.id) } }
                        if step.branches != nil {
                            Button("Remove Block, Keep Steps") { flows.change(unwrap(flows.steps, step.id)) }.help("Remove this block and keep the steps inside it")
                        }
                    }
                }
                .controlSize(.small)
                .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            }
        } else {
            Text("This version of Masq doesn't know the action “\(step.type)”.").foregroundStyle(Paint.text2).padding()
            Spacer()
        }
    }

    /// A step's own text setting (note, time limit), as a field's binding.
    private func meta(_ merge: String, _ get: @escaping (Step) -> String?, _ set: @escaping (inout Step, String?) -> Void) -> Binding<String> {
        let flows = model.flows, id = step.id
        return Binding(get: { findStep(flows.steps, id).flatMap(get) ?? "" }, set: { text in flows.setMeta(id, merge: merge) { set(&$0, text.isEmpty ? nil : text) } })
    }

    @ViewBuilder private func extras(_ spec: Action, _ flows: FlowModel) -> some View {
        let policy = step.onError ?? ErrorPolicy(mode: "stop")
        let wholeStep = spec.timeout == false
        let limit = flows.draft?.settings.stepTimeout ?? 30
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                Text("Give up after").foregroundStyle(Paint.text2)
                Text(wholeStep ? "Seconds for the whole step. Empty means no limit." : "Seconds to wait for the page (for an element to appear). Empty uses the flow's setting.")
                    .font(.caption).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true)
                TextField("Give up after", text: meta("timeout", { $0.timeout?.text }, { $0.timeout = $1.map(LooseText.init) }), prompt: Text(wholeStep ? "No limit" : JSONValue.double(limit).text))
                    .labelsHidden()
            }
            VStack(alignment: .leading, spacing: 5) {
                Text("If this step fails").foregroundStyle(Paint.text2)
                let inherited = "Do what the flow does (\(flows.draft?.settings.onError == "continue" ? "carry on" : "stop"))"
                let modes = [("", inherited), ("stop", "Stop the flow"), ("continue", "Carry on with the next step"), ("retry", "Try again")]
                Dropdown("If this step fails", selection: Binding(get: { step.onError?.mode ?? "" }, set: { mode in
                    flows.setMeta(step.id, merge: "err") { s in
                        if mode.isEmpty { s.onError = nil } else { var p = s.onError ?? ErrorPolicy(mode: mode); p.mode = mode; s.onError = p }
                    }
                }), current: modes.first { $0.0 == (step.onError?.mode ?? "") }?.1 ?? inherited) {
                    ForEach(modes, id: \.0) { Text($0.1).tag($0.0) }
                }
                if step.onError?.mode == "retry" {
                    HStack(spacing: 5) {
                        TextField("Attempts", value: Binding(get: { policy.attempts ?? 3 }, set: { n in flows.setMeta(step.id, merge: "err") { $0.onError?.attempts = min(50, max(2, n)) } }), format: .number)
                            .labelsHidden().frame(width: 52)
                        Text("tries,")
                        TextField("Seconds between tries", value: Binding(get: { policy.delay ?? 1 }, set: { d in flows.setMeta(step.id, merge: "err") { $0.onError?.delay = max(0, d) } }), format: .number)
                            .labelsHidden().frame(width: 52)
                        Text("s apart,")
                        let waits = [("fixed", "steady"), ("grow", "doubling"), ("random", "random")]
                        Dropdown("How the wait changes", selection: Binding(get: { policy.backoff ?? "fixed" }, set: { b in flows.setMeta(step.id, merge: "err") { $0.onError?.backoff = b } }),
                                 current: waits.first { $0.0 == (policy.backoff ?? "fixed") }?.1 ?? "steady") {
                            ForEach(waits, id: \.0) { Text($0.1).tag($0.0) }
                        }
                    }
                }
            }
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Pause before").foregroundStyle(Paint.text2)
                    TextField("Pause before", text: meta("before", { $0.before?.text }, { $0.before = $1.map(LooseText.init) }), prompt: Text("e.g. 1-3")).labelsHidden()
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text("Pause after").foregroundStyle(Paint.text2)
                    TextField("Pause after", text: meta("after", { $0.after?.text }, { $0.after = $1.map(LooseText.init) }), prompt: Text("seconds")).labelsHidden()
                }
            }
            VStack(alignment: .leading, spacing: 5) {
                Text("Note").foregroundStyle(Paint.text2)
                TextField("Note", text: meta("note", { $0.note }, { $0.note = $1 }), prompt: Text("Shown next to the step")).labelsHidden()
            }
        }
    }
}

/// A Scraper step that scrapes rows: what its setup does, and the button to the whole setup.
private struct ScrapeStepCard: View {
    @Environment(AppModel.self) private var model
    var step: Step

    var body: some View {
        let s = step.scraperSpec
        let flows = model.flows
        let named = s.fields.filter { !$0.name.isEmpty }
        let lines: [(String, String)] = [
            ("Collects", s.collect == "page" ? "Whole pages" : named.isEmpty ? "No fields yet" : named.prefix(4).map(\.name).joined(separator: ", ") + (named.count > 4 ? " and \(named.count - 4) more" : "")),
            ("Each item", s.collect == "page" ? "" : s.items.isEmpty ? "One row per page" : s.items),
            ("More pages", ["click": "Press Next", "more": "Press Load more", "scroll": "Scroll as more loads"][s.next.how] ?? ""),
            ("Item pages", s.follow.field.isEmpty ? "" : "Opens \(s.follow.field)"),
            ("Follows links", s.crawl.on ? "\(s.crawl.depth == 0 ? 2 : s.crawl.depth) deep" : ""),
            ("Files", s.output.save ? formatNames(s.output.formats) : "None: the rows stay in the variable"),
        ].filter { !$0.1.isEmpty }
        let problems = flows.problems.filter { $0.step == step.id }
        VStack(alignment: .leading, spacing: 8) {
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 5) {
                ForEach(lines, id: \.0) { line in
                    GridRow {
                        Text(line.0).foregroundStyle(Paint.text2)
                        Text(verbatim: line.1).lineLimit(2).truncationMode(.middle)
                    }
                }
            }
            .font(.callout)
            if let first = problems.first { InlineNotice(.caution, first.message) }
            Button("Set Up Scraper…", systemImage: "slider.horizontal.3") { flows.setUpScraper(step.id) }
                .help("Items and fields, next pages, each item's page, links across the site, files and pace, with picking on the page and a preview")
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Paint.sunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}

extension Binding where Value == JSONValue? {
    /// The value as text a field can edit.
    var text: Binding<String> { Binding<String>(get: { wrappedValue.text }, set: { wrappedValue = .string($0) }) }
}

/// One setting of a step, edited the way its kind calls for.
private struct FieldEditor: View {
    @Environment(AppModel.self) private var model
    var field: Field
    var step: Step

    var body: some View {
        let flows = model.flows
        let value = flows.param(step.id, field.key)
        let called = step.type == "call" ? flows.flows.first { $0.id == step.p["flow"]?.string } : nil
        switch field.kind {
        case "choice":
            ChoiceDropdown(field.label, selection: Binding(get: { (value.wrappedValue ?? field.default).text }, set: { value.wrappedValue = .string($0) }), choices: field.options ?? [])
        case "choices":
            let on = (value.wrappedValue?.array ?? []).compactMap(\.string)
            FlowLayout(spacing: 6, lineSpacing: 6) {         // more choices than one line holds wrap to the next
                ForEach(field.options ?? [], id: \.value) { o in
                    Toggle(o.label, isOn: Binding(get: { on.contains(o.value) }, set: { add in
                        value.wrappedValue = .array((add ? on + [o.value] : on.filter { $0 != o.value }).map(JSONValue.string))
                    }))
                    .toggleStyle(.chip)
                }
            }
        case "target": TargetEditor(value: value)
        case "image": PictureEditor(value: value)
        case "block":
            let named = blocks(flows.steps)
            let chosen = value.wrappedValue.text.trimmed
            VStack(alignment: .leading, spacing: 4) {
                Dropdown(field.label, selection: Binding(get: { chosen }, set: { value.wrappedValue = .string($0) }),
                         current: chosen.isEmpty ? "Choose a block" : named.contains { $0.name == chosen } ? chosen : "\(chosen) (not in this flow)") {
                    Text("Choose a block").tag("")
                    ForEach(named, id: \.name) { b in Text(b.name).tag(b.name) }
                }
                if named.isEmpty {
                    Text("This flow has no blocks yet. Add a Block from Conditions and loops, give it a name, and put steps in it.")
                        .font(.caption).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true)
                }
            }
        case "cond": CondEditor(value: value)
        case "var":
            HStack(spacing: 4) {
                TextField(field.label, text: Binding(get: { value.wrappedValue.text }, set: { value.wrappedValue = .string($0.replacing(#/[^A-Za-z0-9_]/#, with: "_")) }), prompt: Text(field.placeholder ?? "name"))
                    .labelsHidden().font(.body.monospaced()).autocorrectionDisabled()
                IconMenu(symbol: "chevron.down", help: "Use a variable the flow already has") {
                    ForEach(flows.vars.filter { !$0.contains(".") && $0 != "globals" }, id: \.self) { name in Button(name) { value.wrappedValue = .string(name) } }
                }
            }
        case "flow":
            Dropdown(field.label, selection: value.text, current: flows.flows.first { $0.id == value.wrappedValue?.string }?.name ?? "Choose a flow") {
                Text("Choose a flow").tag("")
                ForEach(flows.flows.filter { !$0.id.isEmpty }) { f in Text(f.name).tag(f.id) }
            }
        case "map":
            let block = step.type == "run_block" ? blocks(flows.steps).first { $0.name == step.p["block"].text.trimmed } : nil
            Pairs(value: value, keyLabel: "Name", valueLabel: "Value",
                  fixed: field.key == "args" ? (called != nil ? called?.inputs : block.map(\.inputs)) : nil)
        case "vars": Pairs(value: value, keyLabel: "Output", valueLabel: "Save into variable", fixed: called?.outputs, plain: true)
        case "code":
            TextEditor(text: value.text).font(.callout.monospaced()).frame(minHeight: 110).autocorrectionDisabled().editorBox()
                .accessibilityLabel(field.label)
        case "columns": Columns(value: value)
        case "file", "files": Files(field: field, value: value)
        case "keys":
            VStack(alignment: .leading, spacing: 5) {
                TextField(field.label, text: value.text, prompt: Text(field.placeholder ?? "")).labelsHidden().font(.body.monospaced()).autocorrectionDisabled()
                FlowLayout(spacing: 5, lineSpacing: 5) {
                    ForEach(["Enter", "Tab", "Escape", "Backspace", "ArrowDown", "Meta+A", "Meta+C", "Meta+V"], id: \.self) { key in
                        Button(key.replacingOccurrences(of: "Meta", with: "⌘")) {
                            let now = value.wrappedValue.text.trimmed
                            value.wrappedValue = .string(now.isEmpty ? key : "\(now), \(key)")
                        }
                        .controlSize(.small)
                    }
                }
            }
        default:
            VarText(text: value.text, vars: flows.vars, placeholder: field.placeholder ?? "", long: field.long == true)
        }
    }
}

/// A small picture that opens a menu.
struct IconMenu<Items: View>: View {
    var symbol: String
    var help: String
    @ViewBuilder var items: Items
    var body: some View {
        Menu { items } label: {
            Image(systemName: symbol).font(.system(size: 11.5, weight: .medium)).foregroundStyle(Paint.text2).frame(width: 24, height: 28).contentShape(Rectangle())
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().help(help).accessibilityLabel(help)
    }
}

/// Text that may hold `{{ variables }}`, with a button to drop one in at the cursor.
struct VarText: View {
    @Binding var text: String
    var vars: [String]
    var placeholder = ""
    var long = false
    var mono = false
    @State private var selection: TextSelection?

    private func insert(_ name: String) {
        let token = "{{ \(name) }}"
        if case .selection(let range)? = selection?.indices, range.upperBound <= text.endIndex {
            text.replaceSubrange(range, with: token)
        } else {
            text += token
        }
    }

    var body: some View {
        HStack(alignment: .center, spacing: 2) {
            TextField("Value", text: $text, selection: $selection, prompt: Text(placeholder), axis: long ? .vertical : .horizontal)
                .labelsHidden().font(mono ? .body.monospaced() : .body).lineLimit(long ? 3...10 : 1...1).autocorrectionDisabled()
            IconMenu(symbol: "curlybraces", help: "Insert a variable") {
                if vars.isEmpty { Text("No variables yet. Add one on the Variables tab, or save a value with a Read step.") }
                ForEach(vars, id: \.self) { name in Button(name) { insert(name) } }
            }
        }
    }
}

/// How a step finds its element: ways to find it, tried in order.
private struct TargetEditor: View {
    @Environment(AppModel.self) private var model
    @Binding var value: JSONValue?
    /// What the last Test found; gone as soon as the element is described differently.
    @State private var tested: ElementTest?
    @State private var testing = false

    var body: some View {
        let flows = model.flows
        if value?.string != nil {
            VStack(alignment: .leading, spacing: 5) {
                VarText(text: $value.text, vars: flows.vars, placeholder: "{{ item }}", mono: true)
                Button("Describe the element instead") { value = Target().json }.buttonStyle(.textLink)
            }
        } else {
            let target = Target(value)
            let set: ((inout Target) -> Void) -> Void = { change in var t = target; change(&t); value = t.json }
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(target.by.enumerated()), id: \.offset) { i, cand in
                    let kind = Target.kind(of: cand)
                    if kind == "image" {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(target.by.count > 1 ? "Way \(i + 1): its picture on the screen" : "Its picture on the screen").font(.callout.weight(.medium))
                            PictureEditor(value: Binding(get: { cand["image"] }, set: { v in set { $0.by[i]["image"] = v ?? .object([:]) } }),
                                          onRemove: target.by.count > 1 ? { set { $0.by.remove(at: i) } } : nil)
                        }
                        .padding(8).background(Paint.sunken, in: RoundedRectangle(cornerRadius: 6))
                    } else {
                    HStack(spacing: 4) {
                        Dropdown("Find it by", selection: Binding(get: { kind }, set: { k in
                            let text = Target.text(of: cand)
                            set { $0.by[i] = k == "role" ? ["role": "button", "name": .string(text)] : [k: .string(text)] }
                        }), current: Target.kinds.first { $0.key == kind }?.label ?? kind, width: 118) {
                            ForEach(Target.kinds, id: \.key) { Text($0.label).tag($0.key) }
                        }
                        if kind == "role" {
                            TextField("Role", text: Binding(get: { cand["role"].text }, set: { r in set { $0.by[i]["role"] = .string(r) } }), prompt: Text("button"))
                                .labelsHidden().frame(width: 70)
                        }
                        TextField("Value", text: Binding(get: { Target.text(of: cand) }, set: { v in set { $0.by[i][kind == "role" ? "name" : kind] = .string(v) } }),
                                  prompt: Text(kind == "css" ? "#buy, .card button" : "Sign in"))
                            .labelsHidden().font(kind == "css" || kind == "xpath" ? .body.monospaced() : .body).autocorrectionDisabled()
                        if target.by.count > 1 {
                            Button { set { $0.by.remove(at: i) } } label: { Image(systemName: "minus.circle") }.buttonStyle(.icon).accessibilityLabel("Remove this way").help("Remove this way")
                        }
                    }
                    }
                }
                if target.by.count > 1 {
                    Text(target.pictures.isEmpty ? "Tried in this order. The first that finds exactly one visible element is used."
                         : "Tried in this order. A picture is a backup: it is looked for only when the ways that name the element find nothing, and only by steps that point and press.")
                        .font(.caption).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true)
                }
                FlowLayout(spacing: 10, lineSpacing: 4) {
                    pick(flows)
                    test(flows, target)
                    Button("Add another way") { set { $0.by.append(["css": ""]) } }
                    if target.pictures.isEmpty {
                        Button("Add a Picture") {
                            set { t in
                                t.by.removeAll { Target.kind(of: $0) != "image" && Target.kind(of: $0) != "role" && Target.text(of: $0).trimmed.isEmpty }
                                t.by.append(["image": .object([:])])
                            }
                        }
                        .help("A picture of the element, looked for on the screen when the other ways find nothing (the page changed, or it has no stable name).")
                    }
                    Button(target.frame != nil ? "Not in a frame" : "It's inside a frame") { set { $0.frame = target.frame != nil ? nil : "" } }
                    Button("Use a variable") { value = "{{ item }}" }
                }
                .buttonStyle(.textLink).font(.callout)
                if let tested {
                    TestVerdict(test: tested)
                    MatchChooser(test: tested) { n in
                        guard let way = tested.way, way >= 1, way <= target.by.count, target.by[way - 1]["image"] != nil else { return }
                        set { t in var p = StepPicture(t.by[way - 1]["image"]); p.nth = n; t.by[way - 1]["image"] = p.json }
                        self.tested?.chosen = n
                    }
                }
                if let frame = target.frame {
                    TextField("Frame", text: Binding(get: { frame }, set: { f in set { $0.frame = f } }), prompt: Text("Part of the frame's address, e.g. checkout.example.com"))
                        .labelsHidden().autocorrectionDisabled()
                }
                TextField("Name", text: Binding(get: { target.name ?? "" }, set: { n in set { $0.name = n } }), prompt: Text("What to call it in the list (optional)"))
                    .labelsHidden()
            }
            .onChange(of: target.by) { tested = nil }
            .onChange(of: target.frame) { tested = nil }
        }
    }

    /// Looking for the element in an open browser, before any run: is it there, and is it the only one?
    @ViewBuilder private func test(_ flows: FlowModel, _ target: Target) -> some View {
        let open = flows.openProfiles
        let look: (String) -> Void = { id in
            testing = true
            Task { tested = await flows.testElement(target.json, in: id); testing = false }
        }
        if testing {
            ProgressView().controlSize(.small)
        } else if open.count == 1 {
            Button("Test in \(open[0].name)", systemImage: "checkmark.circle") { look(open[0].id) }
                .help("Looks for this element on the page open in \(open[0].name) and outlines it there. Nothing is clicked.")
        } else if open.count > 1 {
            Menu {
                ForEach(open) { p in Button(p.name) { look(p.id) } }
            } label: {
                Label("Test in a Browser", systemImage: "checkmark.circle").foregroundStyle(Paint.accentText).contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        }
    }

    /// Picking by clicking the element in an open browser.
    @ViewBuilder private func pick(_ flows: FlowModel) -> some View {
        let open = flows.pickers
        let kept = Target(value).pictures.map { ["image": $0.picture.json] as JSONObject }
        let choose: (String) -> Void = { id in
            Task {
                guard let got = await flows.pickElement(in: id) else { return }
                var t = Target(got)
                if got.object != nil { t.by += kept }            // a picture taken before stays as the backup
                value = got.object != nil ? t.json : got
            }
        }
        if flows.picking != nil {
            HStack(spacing: 5) {
                ProgressView().controlSize(.small)
                Text("Click the element in the browser…")
                Button("Cancel") { flows.cancelPick() }
            }
        } else if open.count == 1 {
            Button("Pick in \(open[0].name)", systemImage: "scope") { choose(open[0].id) }
        } else if open.count > 1 {
            Menu {
                ForEach(open) { p in Button(p.name) { choose(p.id) } }
            } label: {
                Label("Pick in a Browser", systemImage: "scope").foregroundStyle(Paint.accentText).contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        } else {
            Text("Open a profile to pick by clicking").foregroundStyle(Paint.text3)
                .help("Open a Chromium-based profile and go to the page; then you can click the element there.")
        }
    }
}

/// One or more conditions, all or any of which must hold.
private struct CondEditor: View {
    @Environment(AppModel.self) private var model
    @Binding var value: JSONValue?

    private func kind(_ row: CondRow, _ ops: Operators) -> String {
        row.op == "expr" ? "expr" : ops.isElement(row.op) ? "element" : ops.isPage(row.op) ? "page" : "value"
    }

    var body: some View {
        let flows = model.flows, ops = flows.catalog.operators
        let cond = Cond(value)
        let setRow: (Int, JSONValue) -> Void = { i, row in var c = cond; c.rows[i] = row; value = c.json }
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(cond.rows.enumerated()), id: \.offset) { i, raw in
                if raw["rows"] == nil {
                    let row = CondRow(raw), kind = kind(row, ops)
                    let edit: ((inout CondRow) -> Void) -> Void = { change in var r = row; change(&r); setRow(i, r.json) }
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(spacing: 4) {
                            let kinds = [("value", "A value"), ("element", "An element"), ("page", "The page"), ("expr", "Expression")]
                            Dropdown("What to check", selection: Binding(get: { kind }, set: { k in
                                setRow(i, k == "element" ? ["target": Target().json, "op": "exists"] : k == "page" ? ["op": "url_contains", "right": ""] : k == "expr" ? ["left": "", "op": "expr"] : CondRow.blank)
                            }), current: kinds.first { $0.0 == kind }?.1 ?? kind, width: 108) {
                                ForEach(kinds, id: \.0) { Text($0.1).tag($0.0) }
                            }
                            if kind != "expr" {
                                ChoiceDropdown("Comparison", selection: Binding(get: { row.op }, set: { op in edit { $0.op = op } }),
                                               choices: kind == "element" ? ops.element : kind == "page" ? ops.page : ops.value)
                            }
                            Toggle("not", isOn: Binding(get: { row.not }, set: { n in edit { $0.not = n } })).toggleStyle(.chip)
                                .help(row.not ? "Stop reversing this" : "Reverse this (not)")
                            if cond.rows.count > 1 {
                                Button { var c = cond; c.rows.remove(at: i); value = c.json } label: { Image(systemName: "minus.circle") }
                                    .buttonStyle(.icon).accessibilityLabel("Remove this condition").help("Remove this condition")
                            }
                        }
                        if kind == "element" { TargetEditor(value: Binding(get: { row.target }, set: { t in edit { $0.target = t } })) }
                        if kind == "value" || kind == "expr" {
                            VarText(text: Binding(get: { row.left }, set: { v in edit { $0.left = v } }), vars: flows.vars,
                                    placeholder: kind == "expr" ? "count > 3 and status == 'ok'" : "{{ variable }}", mono: kind == "expr")
                        }
                        if kind != "expr", !ops.unary.contains(row.op) {
                            VarText(text: Binding(get: { row.right }, set: { v in edit { $0.right = v } }), vars: flows.vars,
                                    placeholder: kind == "page" ? "Text or part of the address" : "Value to compare with")
                        }
                    }
                    .padding(9).background(Paint.sunken, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Paint.line) }
                }
            }
            HStack {
                Button("Add a Condition", systemImage: "plus") { var c = cond; c.rows.append(CondRow.blank); value = c.json }.buttonStyle(.textLink)
                if cond.rows.count > 1 {
                    Dropdown("How conditions combine", selection: Binding(get: { cond.any }, set: { a in var c = cond; c.any = a; value = c.json }), current: cond.any ? "Any one is enough" : "All must be true") {
                        Text("All must be true").tag(false)
                        Text("Any one is enough").tag(true)
                    }
                }
            }
            .font(.callout)
        }
    }
}

/// Names and values: request headers, a called flow's inputs, where its outputs go.
private struct Pairs: View {
    @Environment(AppModel.self) private var model
    @Binding var value: JSONValue?
    var keyLabel: String
    var valueLabel: String
    /// The names are given (a called flow's inputs) and can't be changed.
    var fixed: [String]?
    /// Values are plain names, with no variables to insert.
    var plain = false
    /// A name typed that another row already has (two rows can't share one).
    @State private var clash: String?

    var body: some View {
        let have = value?.object ?? [:]
        let all: [(key: String, value: JSONValue)] = fixed.map { names in names.map { ($0, have[$0] ?? "") } } ?? have.pairs
        // A given name left empty isn't stored: the flow it runs then uses that input's default (and says when it has none).
        let write: ([(key: String, value: JSONValue)]) -> Void = { pairs in
            value = .object(JSONObject(pairs.filter { fixed == nil || !$0.value.text.isEmpty }.map { ($0.key, $0.value) }))
        }
        VStack(alignment: .leading, spacing: 5) {
            ForEach(Array(all.enumerated()), id: \.offset) { i, pair in
                HStack(spacing: 4) {
                    if fixed != nil {
                        Text(pair.key).font(.body.monospaced()).lineLimit(1).frame(width: 104, alignment: .leading).help(pair.key)
                    } else {
                        TextField(keyLabel, text: Binding(get: { pair.key }, set: { k in
                            if !k.isEmpty, all.indices.contains(where: { $0 != i && all[$0].key == k }) { clash = k; return }
                            clash = nil
                            var next = all; next[i].key = k; write(next)
                        }), prompt: Text(keyLabel))
                            .labelsHidden().font(.body.monospaced()).frame(width: 104).autocorrectionDisabled()
                    }
                    let text = Binding<String>(get: { pair.value.text }, set: { v in var next = all; next[i].value = .string(v); write(next) })
                    if plain {
                        TextField(valueLabel, text: text, prompt: Text(valueLabel)).labelsHidden().font(.body.monospaced()).autocorrectionDisabled()
                    } else {
                        VarText(text: text, vars: model.flows.vars, placeholder: valueLabel)
                    }
                    if fixed == nil {
                        Button { var next = all; next.remove(at: i); write(next) } label: { Image(systemName: "minus.circle") }.buttonStyle(.icon).accessibilityLabel("Remove").help("Remove")
                    }
                }
            }
            if fixed == nil { Button("Add", systemImage: "plus") { write(all + [("", "")]) }.buttonStyle(.textLink).font(.callout).disabled(all.contains { $0.key.isEmpty }) }
            if fixed?.isEmpty == true { Text("That flow has none.").font(.callout).foregroundStyle(Paint.text2) }
            if let clash { Text("There is already a row called \(clash).").font(.callout).foregroundStyle(Paint.warn) }
        }
    }
}

/// The columns a Read table step takes from each row.
private struct Columns: View {
    @Binding var value: JSONValue?

    var body: some View {
        let cols = (value?.array ?? []).compactMap(\.object)
        let write: ([JSONObject]) -> Void = { value = .array($0.map(JSONValue.object)) }
        let cell: (Int, String) -> Binding<String> = { i, key in
            Binding(get: { cols[i][key].text }, set: { v in
                var next = cols
                next[i][key] = .string(v)
                if key == "attr" { next[i]["what"] = v.isEmpty ? "text" : "attr" }
                write(next)
            })
        }
        VStack(alignment: .leading, spacing: 5) {
            ForEach(cols.indices, id: \.self) { i in
                HStack(spacing: 4) {
                    TextField("Column name", text: cell(i, "name"), prompt: Text("name")).frame(width: 84)
                    TextField("Selector inside the row", text: cell(i, "selector"), prompt: Text(".price (inside the row)")).font(.body.monospaced())
                    TextField("Attribute, or empty for its text", text: cell(i, "attr"), prompt: Text("text")).font(.body.monospaced()).frame(width: 70)
                    Button { var next = cols; next.remove(at: i); write(next) } label: { Image(systemName: "minus.circle") }.buttonStyle(.icon).accessibilityLabel("Remove column").help("Remove column")
                }
                .labelsHidden().autocorrectionDisabled()
            }
            Button("Add a Column", systemImage: "plus") { write(cols + [["name": "", "selector": ""]]) }.buttonStyle(.textLink).font(.callout)
        }
    }
}

/// A file or folder on this Mac, typed in or chosen.
private struct Files: View {
    @Environment(AppModel.self) private var model
    var field: Field
    @Binding var value: JSONValue?

    var body: some View {
        let many = field.kind == "files"
        let list: [String] = many ? (value?.array?.compactMap(\.string) ?? value?.string.map { [$0] } ?? []) : []
        VStack(alignment: .leading, spacing: 5) {
            if many {
                ForEach(Array(list.enumerated()), id: \.offset) { i, path in
                    HStack {
                        Text(path).font(.callout.monospaced()).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                        Spacer()
                        Button { var next = list; next.remove(at: i); value = .array(next.map(JSONValue.string)) } label: { Image(systemName: "minus.circle") }
                            .buttonStyle(.icon).accessibilityLabel("Remove").help("Remove")
                    }
                }
            } else {
                VarText(text: $value.text, vars: model.flows.vars, placeholder: "/Users/you/Documents/file.csv", mono: true)
            }
            Button(many ? "Add Files…" : field.folder == true ? "Choose Folder…" : "Choose…") {
                if field.save == true {
                    if let path = askSavePath(name: "") { value = .string(path) }
                } else {
                    let got = askOpenPaths(folders: field.folder == true, many: many)
                    if got.isEmpty { return }
                    value = many ? .array((list + got).map(JSONValue.string)) : .string(got[0])
                }
            }
        }
    }
}
