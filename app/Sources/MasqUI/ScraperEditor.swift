import AppKit
import MasqKit
import SwiftUI

// Scrapers: the list of them, and one scraper's page: what to scrape and how on the left, trying it on an
// open page on the right. A scraper is a flow (see MasqKit's Scraper.swift), so its runs, schedules and run
// history are the flows' own.

func formatNames(_ formats: [String]) -> String {
    let names = ScrapeOutput.all.filter { formats.contains($0.0) }.map(\.1)
    return names.isEmpty ? "CSV" : names.joined(separator: ", ")      // with none ticked, the runner saves CSV
}

// MARK: The list

/// Every scraper, as a table. A click opens one.
struct ScrapersPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let flows = model.flows
        let list = flows.scrapers
        VStack(spacing: 0) {
            TopBar {
                Text("Scrapers").font(.system(size: 19, weight: .semibold))
                Text("\(list.count)").font(.system(size: 12, weight: .medium)).monospacedDigit().foregroundStyle(Paint.text2)
                    .padding(.horizontal, 8).frame(height: 21).background(Paint.hover, in: Capsule()).accessibilityLabel(plural(list.count, "scraper"))
            } trailing: {
                Button("Import…", systemImage: "square.and.arrow.down") { flows.importFlows() }.help("Add scrapers or flows from a file exported from Masq")
                Button("New Scraper", systemImage: "plus") { flows.createScraper() }.buttonStyle(.primary)
            }
            if !flows.loaded {
                ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if list.isEmpty {
                EmptyState(symbol: "tablecells", title: "Collect data from websites",
                           text: "Click the things you want on a page (a product's name, price, picture) and Masq collects them from every item, every page and every address you give it, into CSV, Excel, JSON and more. It can also save whole pages, follow a site's links, and run on a schedule in any profile.") {
                    Button("New Scraper", systemImage: "plus") { flows.createScraper() }.buttonStyle(.primary)
                }
            } else {
                ScrollView {
                    VStack(spacing: 0) {
                        HStack(spacing: 0) {
                            Text("Name").frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 16)
                            Text("Addresses").frame(width: 110, alignment: .leading)
                            Text("Collects").frame(width: 150, alignment: .leading)
                            Text("Saves as").frame(width: 170, alignment: .leading)
                            Color.clear.frame(width: ScraperRow.actionsWidth, height: 1)
                        }
                        .font(.system(size: 11.5, weight: .medium)).foregroundStyle(Paint.text2).frame(height: 36).background(Paint.sunken)
                        .overlay(alignment: .bottom) { Paint.line.frame(height: 1) }
                        ForEach(list) { f in ScraperRow(flow: f, last: f.id == list.last?.id) }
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

private struct ScraperRow: View {
    @Environment(AppModel.self) private var model
    var flow: Flow
    var last: Bool
    @State private var hover = false
    static let actionsWidth: CGFloat = 178

    var body: some View {
        let flows = model.flows
        let spec = flow.scraper
        let addresses = !spec.urlsFile.trimmed.isEmpty ? "From a file"
            : spec.addressCount.map { $0 > ScraperSpec.maxAddresses ? "Too many" : plural($0, "address", "addresses") } ?? "Set by the run"
        HStack(spacing: 0) {
            HStack(spacing: 11) {
                StepIcon(symbol: "tablecells", group: "read", size: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(flow.name.isEmpty ? "Untitled scraper" : flow.name).font(.system(size: 13, weight: .medium)).lineLimit(1)
                    let first = spec.urls.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty && !$0.hasPrefix("#") }
                    Text(verbatim: first ?? "No address yet").font(.system(size: 11.5)).foregroundStyle(Paint.text2).lineLimit(1).truncationMode(.middle)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 16).padding(.trailing, 12)
            Text(addresses).foregroundStyle(spec.addressCount == 0 ? Paint.text3 : Paint.text).frame(width: 110, alignment: .leading)
            Text(spec.collect == "page" ? "Whole pages" : plural(spec.fields.count, "field")).frame(width: 150, alignment: .leading)
            Text(formatNames(spec.output.formats)).lineLimit(1).frame(width: 170, alignment: .leading)
            HStack(spacing: 6) {
                Button("Run", systemImage: "play.fill") { flows.run(flow.id) }.buttonStyle(.tinted).controlSize(.small)
                    .help("Choose profiles and run this scraper").accessibilityLabel("Run \(flow.name)")
                Button("Open") { flows.select(flow.id) }.controlSize(.small).help("See and change what it collects")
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

    @ViewBuilder private var actions: some View {
        let flows = model.flows
        Button("Run…", systemImage: "play") { flows.run(flow.id) }
        Button("Open", systemImage: "arrow.right") { flows.select(flow.id) }
        Button("Show Output Folder", systemImage: "folder") { revealFolder(flow.scraper.output.folder) }
        Button("Export…", systemImage: "square.and.arrow.up") { flows.exportFlow(flow.id) }
        Divider()
        Button("Delete Scraper…", systemImage: "trash", role: .destructive) { flows.deleting = flow.id }
    }
}

@MainActor private func revealFolder(_ path: String) {
    let url = URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
    try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    NSWorkspace.shared.open(url)
}

// MARK: One scraper

struct ScraperEditor: View {
    @Environment(AppModel.self) private var model
    @FocusState private var nameFocused: Bool

    var body: some View {
        let flows = model.flows
        let busy = flows.activeRun != nil
        VStack(spacing: 0) {
            TopBar {
                BackButton(title: "Scrapers") { flows.close() }
                TextField("Scraper name", text: Binding(get: { flows.draft?.name ?? "" }, set: { name in flows.edit(merge: "name") { $0.name = name } }), prompt: Text("Scraper name"))
                    .labelsHidden().textFieldStyle(.plain).font(.system(size: 17, weight: .semibold)).focused($nameFocused).frame(maxWidth: 380)
            } trailing: {
                Button("Output Folder", systemImage: "folder") { revealFolder(flows.draft?.scraper.output.folder ?? "") }.help("Open the folder the files go into")
                Button("Run", systemImage: "play.fill") { flows.openRun() }.buttonStyle(.primary).disabled(busy).help("Choose profiles and run this scraper (⌘R)")
            }
            HStack(spacing: 0) {
                TabStrip(selection: Binding(get: { flows.tab == .steps || flows.tab == .schedule || flows.tab == .runs ? flows.tab : .steps }, set: { flows.tab = $0 }), items: [
                    .init(value: FlowTab.steps, label: "Setup", changed: flows.stepsChanged),
                    .init(value: .schedule, label: "Schedule"),
                    .init(value: .runs, label: flows.runs.isEmpty ? "Runs" : "Runs (\(flows.runs.count))"),
                ])
                Spacer()
            }
            .padding(.leading, 14).padding(.trailing, 18)
            .overlay(alignment: .bottom) { Paint.line.frame(height: 1) }
            if let run = flows.shownRun { RunStrip(run: run).padding(.horizontal, 24).padding(.top, 12) }
            if let draft = flows.draft {
                SwiftUI.Group {
                    switch flows.tab {
                    case .schedule: ScheduleTab(flow: draft).id(draft.id)
                    case .runs: RunsTab()
                    default: ScraperSetup(spec: draft.scraper)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            if flows.dirty || flows.saveError != nil {
                SaveBar(text: "Unsaved changes", error: flows.saveError, saving: flows.saving, canSave: flows.dirty, onRevert: flows.discard) { Task { await flows.save() } }
            }
        }
        .onAppear { if model.focusName { model.focusName = false; nameFocused = true } }
        .onChange(of: model.focusName) { if model.focusName { model.focusName = false; nameFocused = true } }
    }
}

/// The setup on the left, trying it on a page on the right.
private struct ScraperSetup: View {
    @Environment(AppModel.self) private var model
    var spec: ScraperSpec

    var body: some View {
        let flows = model.flows
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                ScraperForm(spec: spec).frame(maxWidth: .infinity)
                Paint.line.frame(width: 1)
                ScrapeLab(spec: spec).frame(width: 420).background(Paint.surface)
            }
            if flows.showLog, flows.watching != nil { RunLog() }
        }
    }
}

/// A Scraper step's whole setup, over the flow it is in: the same form and page lab as a scraper's own page.
/// Edits go into the flow's draft at once (undo and the flow's Save bar cover them).
struct ScraperStepSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let flows = model.flows
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                StepIcon(type: "scrape", size: 26)
                VStack(alignment: .leading, spacing: 1) {
                    Text("Scraper step").font(.system(size: 15, weight: .semibold))
                    Text("Changes go into the flow; save the flow to keep them.").font(.callout).foregroundStyle(Paint.text2)
                }
                Spacer()
                Button("Done") { commitEditing(); dismiss() }.buttonStyle(.primary).keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)
            Paint.line.frame(height: 1)
            if let spec = flows.scraperSpec {
                HStack(spacing: 0) {
                    ScraperForm(spec: spec).frame(maxWidth: .infinity)
                    Paint.line.frame(width: 1)
                    ScrapeLab(spec: spec).frame(width: 400).background(Paint.surface)
                }
            } else {
                EmptyState("trash", "The step is gone", "It was removed or undone. Press Done.").frame(maxHeight: .infinity)
            }
        }
        .frame(minWidth: 1080, idealWidth: 1180, minHeight: 600, idealHeight: 780)
        .background(Paint.canvas)
        .onDisappear { flows.cancelPick() }          // a pick still waiting in the browser would land nowhere
    }
}

/// A binding into the open scraper's setup. Typing into one field within a moment counts as one undo step.
@MainActor private func bind<T>(_ flows: FlowModel, _ spec: ScraperSpec, _ path: WritableKeyPath<ScraperSpec, T>, _ key: String) -> Binding<T> {
    Binding(get: { spec[keyPath: path] }, set: { v in flows.editScraper(merge: key) { $0[keyPath: path] = v } })
}

private extension Binding where Value == Int {
    /// An Int shown as text: empty or junk typed in reads as `empty`.
    func text(empty: Int = 0) -> Binding<String> {
        Binding<String>(get: { wrappedValue == empty ? "" : String(wrappedValue) }, set: { wrappedValue = Int($0.filter(\.isNumber)) ?? empty })
    }
}

private extension Binding where Value == [String] {
    func has(_ item: String) -> Binding<Bool> {
        Binding<Bool>(get: { wrappedValue.contains(item) }, set: { on in
            if on, !wrappedValue.contains(item) { wrappedValue.append(item) } else if !on { wrappedValue.removeAll { $0 == item } }
        })
    }
}

private struct ScraperForm: View {
    @Environment(AppModel.self) private var model
    var spec: ScraperSpec

    var body: some View {
        let flows = model.flows
        // A step in a flow: the flow's other steps have problems of their own, not shown here.
        let problems = inFlow(flows) ? flows.problems.filter { $0.step == flows.scraperStepID } : flows.problems
        FormPage(width: 720) {
            if !problems.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(problems.prefix(6).enumerated()), id: \.offset) { _, p in InlineNotice(.caution, p.message) }
                }
            }
            addresses(flows)
            collect(flows)
            if spec.collect == "fields" { pages(flows) } else { site(flows) }
            if spec.collect == "fields" { details(flows); site(flows) }
            output(flows)
            limits(flows)
        }
    }

    /// A Scraper step in a flow, not a scraper of its own.
    private func inFlow(_ flows: FlowModel) -> Bool { flows.draft?.isScraper != true }

    // ---- where ----
    @ViewBuilder private func addresses(_ flows: FlowModel) -> some View {
        if inFlow(flows) {
            Panel("Start from") {
                Segmented(selection: bind(flows, spec, \.source, "source"), options: [("here", "The page open now"), ("urls", "These addresses")])
                if spec.source == "here" {
                    Text("Reads the page the flow is on when this step comes, so it can be one reached by signing in or searching. Next pages, each item's page and links across the site go on from there; then the flow carries on from that page.")
                        .font(.callout).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        if !inFlow(flows) || spec.source != "here" { addressList(flows) }
    }

    @ViewBuilder private func addressList(_ flows: FlowModel) -> some View {
        let count = spec.addressCount
        Panel("Addresses", note: "One address per line. {1-20} stands for every number from 1 to 20, so example.com/page/{1-20} is twenty pages. Lines starting with # are notes.") {
            TextEditor(text: bind(flows, spec, \.urls, "urls")).font(.body.monospaced()).frame(minHeight: 76, maxHeight: 180).editorBox().autocorrectionDisabled()
            LabeledContent {
                if !spec.urlsFile.isEmpty {
                    Button { flows.editScraper { $0.urlsFile = "" } } label: { Image(systemName: "xmark.circle") }.buttonStyle(.icon).accessibilityLabel("Don't use the file").help("Don't use the file")
                }
                Button(spec.urlsFile.isEmpty ? "Choose File…" : "Change…") {
                    if let path = askOpenPaths(types: ["txt", "csv", "tsv"]).first { flows.editScraper { $0.urlsFile = path } }
                }
            } label: {
                Text("Also take addresses from a file")
                Text(verbatim: spec.urlsFile.isEmpty ? "A text or CSV file; every web address in it is scraped." : spec.urlsFile).lineLimit(1).truncationMode(.middle)
            }
            Toggle(isOn: bind(flows, spec, \.split, "split")) {
                Text("Share the addresses out between profiles")
                Text(count.flatMap { $0 > 1 && $0 <= ScraperSpec.maxAddresses ? "When it runs in several profiles at once, each takes its own part of the \($0) addresses instead of all of them." : nil } ?? "When it runs in several profiles at once, each takes its own part of the list instead of all of it.")
            }
        }
    }

    // ---- what ----
    @ViewBuilder private func collect(_ flows: FlowModel) -> some View {
        Panel("What to collect") {
            Segmented(selection: bind(flows, spec, \.collect, "collect"), options: [("fields", "Things I pick on the page"), ("page", "Whole pages")])
            if spec.collect == "fields" {
                LabeledContent {
                    SelectorBox(text: bind(flows, spec, \.items, "items"), placeholder: "Every item, e.g. .product-card", mode: "items")
                } label: {
                    Text("Each item")
                    Text("Something that repeats: a product card, a search result, a table row. Each one becomes a row. Leave empty for one row per page.")
                }
                FieldsEditor(fields: bind(flows, spec, \.fields, "fields"), path: \.fields, within: spec.items, mergeKey: "fields")
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Each page becomes a row with:").font(.callout).foregroundStyle(Paint.text2)
                    ForEach(ScraperSpec.captures, id: \.0) { c in
                        Toggle(isOn: bind(flows, spec, \.page, "page").has(c.0)) {
                            Text(c.1)
                            Text(c.2)
                        }
                        .toggleStyle(.check)
                    }
                }
            }
        }
    }

    // ---- next pages ----
    @ViewBuilder private func pages(_ flows: FlowModel) -> some View {
        Panel("More pages", note: "How the list goes on past the first page. Masq presses buttons and scrolls with its human-like hands.") {
            LabeledContent {
                ChoiceDropdown("More pages", selection: bind(flows, spec, \.next.how, "next.how"), choices: [
                    Choice("none", "Only the first page"), Choice("click", "Press Next for the next page"),
                    Choice("more", "Press Load more on the same page"), Choice("scroll", "Scroll down as more loads"),
                ], width: 260)
            } label: {
                Text("Go on by")
            }
            if spec.next.how == "click" || spec.next.how == "more" {
                LabeledContent {
                    SelectorBox(text: bind(flows, spec, \.next.sel, "next.sel"), placeholder: spec.next.how == "click" ? "a.next, [rel=next]" : "button.load-more", mode: "one")
                } label: {
                    Text(spec.next.how == "click" ? "The Next button or link" : "The Load more button")
                    Text("It stops when this is gone, disabled, or pressing it changes nothing.")
                }
            }
            if spec.next.how != "none" {
                LabeledContent {
                    TextField("Pages", text: bind(flows, spec, \.next.max, "next.max").text(), prompt: Text("20")).frame(width: 80)
                } label: {
                    Text(spec.next.how == "click" ? "At most this many pages" : "At most this many rounds")
                }
            }
        }
    }

    // ---- item pages ----
    @ViewBuilder private func details(_ flows: FlowModel) -> some View {
        let links = spec.fields.filter { ($0.take == "link" || $0.take == "attr") && !$0.name.isEmpty }
        Panel("Each item's own page", note: "Open the link in each row and read more from that page (a product's description, a profile's details). The columns are added to the row.") {
            LabeledContent {
                Dropdown("Open", selection: bind(flows, spec, \.follow.field, "follow.field"), current: spec.follow.field.isEmpty ? "Don't open them" : spec.follow.field, width: 200) {
                    Text("Don't open them").tag("")
                    ForEach(links) { f in Text(f.name).tag(f.name) }
                }
                .disabled(links.isEmpty && spec.follow.field.isEmpty)
            } label: {
                Text("Open the link in")
                Text(links.isEmpty ? "Add a field that takes a link address first." : "A field that holds the item's link.")
            }
            if !spec.follow.field.isEmpty {
                FieldsEditor(fields: bind(flows, spec, \.follow.fields, "follow.fields"), path: \.follow.fields, within: "", mergeKey: "follow.fields", detail: true)
                LabeledContent {
                    TextField("Most", text: bind(flows, spec, \.follow.max, "follow.max").text(), prompt: Text("All")).frame(width: 80)
                } label: {
                    Text("Open at most")
                    Text("Item pages, from the first row. Empty for all of them.")
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("Also from each item's page").font(.callout).foregroundStyle(Paint.text2)
                    FlowLayout(spacing: 6, lineSpacing: 6) {
                        ForEach(ScraperSpec.captures, id: \.0) { c in Toggle(c.1, isOn: bind(flows, spec, \.follow.page, "follow.page").has(c.0)).toggleStyle(.chip).help(c.2) }
                    }
                }
            }
        }
    }

    // ---- crawling ----
    @ViewBuilder private func site(_ flows: FlowModel) -> some View {
        Panel("Follow links across the site") {
            Toggle(isOn: bind(flows, spec, \.crawl.on, "crawl.on")) {
                Text("Open the links each page leads to")
                Text("Every page found is scraped the same way, up to the page limit below.")
            }
            if spec.crawl.on {
                LabeledContent {
                    TextField("Depth", text: bind(flows, spec, \.crawl.depth, "crawl.depth").text(empty: 0), prompt: Text("2")).frame(width: 80)
                } label: {
                    Text("How many links deep")
                    Text("1: only the pages the addresses link to. 2: and the pages those link to.")
                }
                LabeledContent {
                    TextField("Match", text: bind(flows, spec, \.crawl.match, "crawl.match"), prompt: Text("/blog/, /product/")).font(.body.monospaced()).frame(width: 260)
                } label: {
                    Text("Only links containing")
                    Text("Comma separated. * matches anything; re: starts a regular expression. Empty: every link.")
                }
                LabeledContent {
                    TextField("Skip", text: bind(flows, spec, \.crawl.skip, "crawl.skip"), prompt: Text("/login, /cart, ?sort=")).font(.body.monospaced()).frame(width: 260)
                } label: {
                    Text("Never links containing")
                }
                Toggle("Stay on the same site", isOn: bind(flows, spec, \.crawl.sameSite, "crawl.same_site"))
            }
        }
    }

    // ---- where it goes ----
    @ViewBuilder private func output(_ flows: FlowModel) -> some View {
        let o = spec.output
        Panel("Save", note: o.save ? "Files go in the folder below, named from the pattern: {scraper}, {date}, {time} and {profile} are filled in." : nil) {
            if inFlow(flows) {
                Toggle(isOn: bind(flows, spec, \.output.save, "output.save")) {
                    Text("Also save the rows to files")
                    Text("The rows are always in the step's variable for the steps after it.")
                }
            }
            if o.save { files(flows, o) }
            LabeledContent {
                TextField("Key", text: bind(flows, spec, \.dedupe, "dedupe"), prompt: Text("link")).font(.body.monospaced()).frame(width: 200)
            } label: {
                Text("Leave out repeats by")
                Text("The column (or columns, comma separated) that tells rows apart. \"row\" compares whole rows. Empty keeps every row.")
            }
            Toggle(isOn: bind(flows, spec, \.meta, "meta")) {
                Text("Add the page address and the time")
                Text("Columns page_url and scraped_at on every row.")
            }
        }
    }

    @ViewBuilder private func files(_ flows: FlowModel, _ o: ScrapeOutput) -> some View {
            VStack(alignment: .leading, spacing: 6) {
                Text("Formats").font(.callout).foregroundStyle(Paint.text2)
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    ForEach(ScrapeOutput.all, id: \.0) { f in Toggle(f.1, isOn: bind(flows, spec, \.output.formats, "output.formats").has(f.0)).toggleStyle(.chip) }
                }
            }
            LabeledContent {
                Button("Choose…") { if let path = askOpenPaths(folders: true).first { flows.editScraper { $0.output.folder = path } } }
                Button { revealFolder(o.folder) } label: { Image(systemName: "folder") }.buttonStyle(.icon).help("Open it in Finder").accessibilityLabel("Open the folder")
            } label: {
                Text("Folder")
                Text(verbatim: o.folder).lineLimit(1).truncationMode(.middle)
            }
            LabeledContent {
                TextField("File name", text: bind(flows, spec, \.output.name, "output.name"), prompt: Text("{scraper} {date} {time}")).frame(width: 260)
            } label: {
                Text("File name")
            }
            LabeledContent {
                ChoiceDropdown("If the file exists", selection: bind(flows, spec, \.output.exists, "output.exists"), choices: [
                    Choice("new", "Make a new file"), Choice("add", "Add the new rows to it"), Choice("replace", "Replace it"),
                ], width: 220)
            } label: {
                Text("If a file of that name exists")
                Text(o.exists == "add" ? "Rows already in the file are kept; with a key below, only rows not seen before are added. Good for checking a site on a schedule. Use a name without {time}." : "A new file is numbered, so nothing is ever overwritten.")
            }
            Toggle(isOn: bind(flows, spec, \.output.images, "output.images")) {
                Text("Download the images")
                Text("Image columns are saved into a folder beside the files, through the profile's proxy, and a column with each file's path is added.")
            }
            VStack(alignment: .leading, spacing: 6) {
                Text("Also keep each page as").font(.callout).foregroundStyle(Paint.text2)
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    ForEach(ScraperSpec.pageFiles, id: \.0) { f in Toggle(f.1, isOn: bind(flows, spec, \.files, "files").has(f.0)).toggleStyle(.chip) }
                }
            }
    }

    // ---- pace ----
    @ViewBuilder private func limits(_ flows: FlowModel) -> some View {
        Panel("Pace and limits", note: "Pausing between pages, as a person reading would, is gentler on the site and less likely to be blocked.") {
            LabeledContent {
                TextField("Seconds", text: bind(flows, spec, \.pace, "pace"), prompt: Text("2-5")).frame(width: 90)
            } label: {
                Text("Pause between pages")
                Text("Seconds; 2-5 picks a random time in that range each time. A site's robots.txt can ask for longer.")
            }
            LabeledContent {
                SelectorBox(text: bind(flows, spec, \.waitFor, "wait_for"), placeholder: "Optional, e.g. .results", mode: "one")
            } label: {
                Text("Before reading, wait for")
                Text("An element that shows the content has loaded.")
            }
            LabeledContent {
                TextField("Seconds", text: bind(flows, spec, \.wait, "wait"), prompt: Text("0")).frame(width: 90)
            } label: {
                Text("Then wait a little longer")
            }
            LabeledContent {
                TextField("Pages", text: bind(flows, spec, \.maxPages, "max_pages").text(), prompt: Text("500")).frame(width: 90)
            } label: {
                Text("Stop after this many pages")
            }
            LabeledContent {
                TextField("Rows", text: bind(flows, spec, \.maxRows, "max_rows").text(), prompt: Text("No limit")).frame(width: 90)
            } label: {
                Text("Stop after this many rows")
            }
            LabeledContent {
                TextField("Tries", text: bind(flows, spec, \.retries, "retries").text(), prompt: Text("0")).frame(width: 60)
                TextField("Seconds", text: bind(flows, spec, \.timeout, "timeout").text(), prompt: Text("45")).frame(width: 60)
            } label: {
                Text("Tries again, and waits for a page")
                Text("A page that doesn't load (or says it is busy) is tried again that many times, waiting longer each time. Then the seconds a page may take.")
            }
            LabeledContent {
                ChoiceDropdown("When a page fails", selection: bind(flows, spec, \.onError, "on_error"), choices: [Choice("skip", "Skip it and go on"), Choice("stop", "Stop the scraper")], width: 200)
            } label: {
                Text("When a page fails")
                Text("Rows collected before a stop are still saved, as a file marked partial.")
            }
            Toggle(isOn: bind(flows, spec, \.robots, "robots")) {
                Text("Follow each site's robots.txt")
                Text("Pages a site asks scrapers to leave alone are skipped, and its crawl delay is kept.")
            }
        }
    }
}

// MARK: Selectors and fields

/// A selector to type, with a button to pick it by clicking in an open browser.
private struct SelectorBox: View {
    @Environment(AppModel.self) private var model
    @Binding var text: String
    var placeholder: String
    /// How a click becomes a selector: items, field or one.
    var mode: String
    var within = ""
    var taken: [String] = []
    /// Whether a pick writes the selector into `text` itself; off when `onPicked` writes it with the rest at once.
    var setsText = true
    var onPicked: (ScrapePicked) -> Void = { _ in }

    var body: some View {
        let flows = model.flows
        HStack(spacing: 4) {
            TextField("Selector", text: $text, prompt: Text(placeholder)).labelsHidden().font(.body.monospaced()).autocorrectionDisabled().frame(minWidth: 180, maxWidth: 300)
            if flows.picking != nil {
                Button { flows.cancelPick() } label: { Image(systemName: "xmark.circle") }.buttonStyle(.icon).help("Stop picking").accessibilityLabel("Stop picking")
            } else {
                Button { pick(flows) } label: { Image(systemName: "scope") }.buttonStyle(.icon)
                    .disabled(flows.pickers.isEmpty)
                    .help(flows.pickers.isEmpty ? "Open a Chromium-based profile on the page to pick by clicking" : "Pick it by clicking on the page in \(flows.lookProfile?.name ?? "the browser")")
                    .accessibilityLabel("Pick on the page")
            }
        }
    }

    private func pick(_ flows: FlowModel) {
        guard let id = (flows.pickers.first { $0.id == flows.lookProfile?.id } ?? flows.pickers.first)?.id else { return }
        Task {
            guard let got = await flows.scrapePick(in: id, mode: mode, within: within, taken: taken), let sel = got.selector else { return }
            if setsText { text = sel }
            onPicked(got)
            if mode == "items", let n = got.count { model.notify("\(plural(n, "item")) like it on the page.") }
            await flows.scrapePreview()
        }
    }
}

/// A list of fields: a row each, with its clean-up behind a disclosure.
private struct FieldsEditor: View {
    @Environment(AppModel.self) private var model
    @Binding var fields: [ScrapeField]
    /// Where these fields are in the setup, so an edit can be made to them as they are now.
    var path: WritableKeyPath<ScraperSpec, [ScrapeField]>
    var within: String
    var mergeKey: String
    var detail = false
    @State private var open: Set<String> = []

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(detail ? "From each item's page" : "Fields").font(.system(size: 12.5, weight: .semibold))
                Spacer()
                Text(detail ? "Selectors on the item's page" : within.isEmpty ? "Selectors on the page" : "Selectors inside each item").font(.callout).foregroundStyle(Paint.text3)
            }
            if fields.isEmpty {
                Text(detail ? "Add the things to read from each item's page." : "Add a field for each thing you want, or press Find Items on the right to let Masq suggest them.")
                    .font(.callout).foregroundStyle(Paint.text2)
            }
            ForEach($fields) { $f in
                let id = f.id
                FieldRow(field: $f, open: Binding(get: { open.contains(f.id) }, set: { if $0 { open.insert(f.id) } else { open.remove(f.id) } }),
                         within: detail ? "" : within, taken: fields.map(\.name).filter { $0 != f.name }, detail: detail,
                         update: { change in
                             // One edit of the field as it is now (a pick answers long after this row was drawn).
                             model.flows.editScraper(merge: mergeKey) { s in
                                 if let i = s[keyPath: path].firstIndex(where: { $0.id == id }) { change(&s[keyPath: path][i]) }
                             }
                         }) {
                    fields.removeAll { $0.id == f.id }
                }
            }
            Button("Add Field", systemImage: "plus") {
                var f = ScrapeField(name: nextName(), sel: "")
                if detail { f.take = "text" }
                fields.append(f)
            }
            .controlSize(.small)
        }
    }

    private func nextName() -> String {
        var n = fields.count + 1
        while fields.contains(where: { $0.name == "field_\(n)" }) { n += 1 }
        return "field_\(n)"
    }
}

private struct FieldRow: View {
    @Binding var field: ScrapeField
    @Binding var open: Bool
    var within: String
    var taken: [String]
    var detail: Bool
    var update: ((inout ScrapeField) -> Void) -> Void
    var remove: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Button { open.toggle() } label: { Image(systemName: open ? "chevron.down" : "chevron.right").font(.system(size: 10, weight: .semibold)).frame(width: 14) }
                    .buttonStyle(.plain).foregroundStyle(Paint.text2).help(open ? "Hide the clean-up" : "Clean up the value").accessibilityLabel("Clean-up")
                TextField("Name", text: $field.name, prompt: Text("Column name")).labelsHidden().frame(width: 120)
                SelectorBox(text: $field.sel, placeholder: within.isEmpty ? "CSS or XPath" : "Inside the item; empty for the item", mode: within.isEmpty || detail ? "one" : "field",
                            within: within, taken: taken, setsText: false) { got in
                    // Selector, name and kind in one edit: three writes through this row's binding would each start
                    // from the field as it was drawn, and the last would undo the others.
                    update { f in
                        if let sel = got.selector { f.sel = sel }
                        if f.name.hasPrefix("field_"), let name = got.name, !name.isEmpty { f.name = name }
                        if let take = got.take, f.take == "text" { f.take = take }
                    }
                }
                Dropdown("Take", selection: $field.take, current: ScrapeField.takes.first { $0.0 == field.take }?.1 ?? field.take, width: 128) {
                    ForEach(ScrapeField.takes, id: \.0) { Text($0.1).tag($0.0) }
                }
                Button(action: remove) { Image(systemName: "minus.circle") }.buttonStyle(.icon).help("Remove this field").accessibilityLabel("Remove \(field.name)")
            }
            if field.take == "attr" {
                HStack(spacing: 6) {
                    Color.clear.frame(width: 14, height: 1)
                    TextField("Attribute", text: $field.attr, prompt: Text("Attribute, e.g. data-id")).labelsHidden().font(.body.monospaced()).frame(width: 220)
                }
            }
            if open {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 14) {
                        Toggle("Read as a number", isOn: $field.number).toggleStyle(.check).help("$1,299.99 becomes 1299.99; any country's separators")
                        Toggle("Every match, as a list", isOn: $field.all).toggleStyle(.check).help("All the elements it finds, not just the first")
                        Toggle("Leave out rows without it", isOn: $field.required).toggleStyle(.check).help("Rows where this is empty are skipped (ads, placeholders)")
                    }
                    HStack(spacing: 6) {
                        TextField("Keep only", text: $field.regex, prompt: Text("Keep only a pattern, e.g. SKU-(\\d+)")).labelsHidden().font(.body.monospaced())
                        TextField("When empty", text: $field.default, prompt: Text("When empty")).labelsHidden().frame(width: 130)
                    }
                    TextField("Replace", text: $field.replace, prompt: Text("Replace: one per line, as  old => new"), axis: .vertical).labelsHidden().lineLimit(1...4).font(.body.monospaced())
                }
                .padding(.leading, 20)
            }
        }
        .padding(10)
        .background(Paint.sunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

// MARK: Trying it on a page

private struct ScrapeLab: View {
    @Environment(AppModel.self) private var model
    var spec: ScraperSpec
    @State private var last: ScrapeSummary?

    var body: some View {
        let flows = model.flows
        let open = flows.openProfiles
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Try it on a page").font(.system(size: 13, weight: .semibold))
                if open.isEmpty {
                    Text("Open a profile and go to a page you want to scrape. Then you can pick things by clicking them, let Masq find the items, and see the rows before you run it.")
                        .font(.callout).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true)
                } else {
                    if open.count > 1 {
                        Dropdown("Profile", selection: Binding(get: { flows.lookProfile?.id ?? "" }, set: { flows.lookID = $0 }), current: flows.lookProfile?.name ?? "", width: 240) {
                            ForEach(open) { p in Text(p.name).tag(p.id) }
                        }
                    } else {
                        Label(open[0].name, systemImage: "globe").font(.callout).foregroundStyle(Paint.text2)
                    }
                    HStack(spacing: 6) {
                        Button("Find Items", systemImage: "wand.and.stars") { Task { await flows.scrapeDetect() } }
                            .disabled(flows.looking)
                            .help("Looks for things that repeat on the page (cards, results, rows) and the fields inside them")
                        Button("Preview", systemImage: "eye") { Task { await flows.scrapePreview() } }.disabled(flows.looking)
                            .help("Shows what this setup collects from the page in front, without going anywhere")
                        if flows.looking { ProgressView().controlSize(.small) }
                    }
                    .controlSize(.small)
                    if flows.detected.count > 1 {
                        HStack(spacing: 6) {
                            Text("Guess \(flows.detectedAt + 1) of \(flows.detected.count)").font(.callout).foregroundStyle(Paint.text2)
                            Button("Try Another") { flows.useDetected((flows.detectedAt + 1) % flows.detected.count) }.buttonStyle(.textLink).font(.callout)
                        }
                    }
                    if flows.picking != nil {
                        InlineNotice(tone: .info, text: "Click it on the page in the browser.") { Button("Cancel") { flows.cancelPick() } }
                    }
                }
            }
            .padding(16)
            Paint.line.frame(height: 1)
            if let p = flows.preview { PreviewTable(preview: p, spec: spec) } else {
                Text(open.isEmpty ? "" : "Press Preview to see the rows from the page in front.").font(.callout).foregroundStyle(Paint.text3)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            if let last {
                Paint.line.frame(height: 1)
                ScrapeFiles(summary: last, title: "Last run").padding(16)
            }
        }
        .task(id: "\(flows.runs.first?.id ?? "")|\(flows.runs.first?.status.rawValue ?? "")") {
            guard let r = flows.runs.first(where: { $0.status != .running }), let run = try? await model.api.getRun(r.id) else { last = nil; return }
            last = run.items.lazy.compactMap { ScrapeSummary($0.outputs?["scrape"]) }.first
        }
    }
}

private struct PreviewTable: View {
    var preview: ScrapePreview
    var spec: ScraperSpec

    var body: some View {
        let rows = preview.rows
        let cols: [String] = {
            var seen: [String] = spec.collect == "page" ? [] : spec.fields.map(\.name).filter { !$0.isEmpty }
            for r in rows { for k in r.keys where !seen.contains(k) { seen.append(k) } }
            return seen
        }()
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                if let error = preview.error { InlineNotice(.error, error) }
                Text(spec.collect == "page" ? "The page as one row" : spec.items.isEmpty ? "One row for the page" :
                        "\(plural(preview.items, "item")) on the page\(preview.kept.map { $0 != preview.items ? ", \($0) kept" : "" } ?? "")")
                    .font(.callout.weight(.medium))
                Text(verbatim: preview.title.isEmpty ? preview.url : preview.title).font(.callout).foregroundStyle(Paint.text2).lineLimit(1).truncationMode(.middle)
            }
            if spec.collect == "fields", !spec.items.isEmpty, !preview.found.isEmpty {
                FlowLayout(spacing: 5, lineSpacing: 5) {
                    ForEach(spec.fields.filter { !$0.name.isEmpty }) { f in
                        let n = preview.found[f.name] ?? 0
                        Pill(text: "\(f.name) \(n)/\(preview.items)", color: n == 0 ? Paint.bad : n < preview.items ? Paint.warn : Paint.good,
                             fill: n == 0 ? Paint.badSoft : n < preview.items ? Paint.warnSoft : Paint.goodSoft)
                            .help(n == 0 ? "Found in none of the items: check its selector" : "Found in \(n) of \(preview.items) items")
                    }
                }
            }
            if rows.isEmpty {
                Text("Nothing collected from this page.").font(.callout).foregroundStyle(Paint.text3)
            } else {
                ScrollView([.horizontal, .vertical]) {
                    Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                        GridRow {
                            ForEach(cols, id: \.self) { c in
                                Text(c).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(Paint.text2)
                                    .padding(.horizontal, 8).padding(.vertical, 6).frame(width: 170, alignment: .leading).background(Paint.sunken)
                            }
                        }
                        ForEach(Array(rows.enumerated()), id: \.offset) { _, r in
                            GridRow {
                                ForEach(cols, id: \.self) { c in
                                    Text(verbatim: r[c]?.text ?? "").font(.system(size: 11.5)).lineLimit(3).textSelection(.enabled)
                                        .padding(.horizontal, 8).padding(.vertical, 5).frame(width: 170, alignment: .leading)
                                        .overlay(alignment: .bottom) { Paint.line.frame(height: 1) }
                                        .help(r[c]?.text ?? "")
                                }
                            }
                        }
                    }
                }
                .defaultScrollAnchor(.topLeading)
                .background(Paint.raised, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Paint.line) }
                if rows.count < (preview.kept ?? rows.count) { Text("The first \(rows.count) rows.").font(.caption).foregroundStyle(Paint.text3) }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// What a scrape saved, with buttons to open the files.
struct ScrapeFiles: View {
    var summary: ScrapeSummary
    var title: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title).font(.callout.weight(.semibold)).foregroundStyle(Paint.text2)
                Spacer()
                Button("Show in Finder", systemImage: "folder") {
                    let urls = summary.files.map { URL(fileURLWithPath: $0) }.filter { FileManager.default.fileExists(atPath: $0.path) }
                    if urls.isEmpty { revealFolder(summary.folder) } else { NSWorkspace.shared.activateFileViewerSelecting(urls) }
                }
                .buttonStyle(.textLink).font(.callout)
            }
            Text("\(plural(summary.rows, "row")) from \(plural(summary.pages, "page"))\(summary.new.map { $0 != summary.rows ? ", \($0) new" : "" } ?? "")\(summary.failed > 0 ? ", \(summary.failed) failed" : "")")
                .font(.callout)
            FlowLayout(spacing: 6, lineSpacing: 6) {
                ForEach(summary.files, id: \.self) { path in
                    Button((path as NSString).lastPathComponent, systemImage: "doc") { NSWorkspace.shared.open(URL(fileURLWithPath: path)) }
                        .controlSize(.small).help(path)
                        .disabled(!FileManager.default.fileExists(atPath: path))
                }
            }
        }
    }
}
