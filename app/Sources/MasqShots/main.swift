// Draws the app's screens to PNG files without opening a window, with made-up data standing in for the core.
// Usage: MasqShots <folder> [name-filter]     MasqShots <folder> live   drives the app's state against the real core instead
//        MasqShots <folder> menus   opens the dropdowns for real and checks their options can be chosen (this one shows a window)
import AppKit
import MasqKit
@testable import MasqUI
import SwiftUI

/// Answers requests from a table of made-up data.
final class MockBackend: Backend, @unchecked Sendable {
    let events: AsyncStream<CoreEvent>
    let emit: AsyncStream<CoreEvent>.Continuation
    var answers: [String: JSONValue] = [:]
    /// Every request made, in order, for checks that press things. Requests come from several tasks at once.
    var asked: [(method: String, params: JSONObject)] { lock.withLock { log } }
    private var log: [(method: String, params: JSONObject)] = []
    private let lock = NSLock()

    init() { (events, emit) = AsyncStream<CoreEvent>.makeStream() }

    func call(_ method: String, _ params: JSONObject) async throws -> JSONValue {
        lock.withLock { log.append((method, params)) }
        if method == "get_run", let id = params["id"]?.string, let run = answers["get_run:\(id)"] { return run }
        if method == "check_flow" { return [] }
        return answers[method] ?? .null
    }
}

func profile(_ id: String, _ name: String, engine: String = "cloak", group: String? = nil, proxy: String = "", tags: [(String, Int)] = [], seed: Int, launched: String? = nil, notes: String = "") -> JSONValue {
    [
        "id": .string(id), "user_data_dir": .string("/Users/you/Library/Application Support/Masq/profiles/\(id)"), "created_at": "2026-11-01T10:00:00Z", "updated_at": "2026-11-20T10:00:00Z",
        "last_launched_at": launched.map(JSONValue.string) ?? .null, "name": .string(name), "engine": .string(engine), "group_id": group.map(JSONValue.string) ?? .null,
        "fingerprint_seed": .int(seed), "proxy": .string(proxy), "timezone": "", "locale": "", "geoip": true, "screen_w": 1512, "screen_h": 982, "gpu_mode": "auto",
        "gpu_vendor": "", "gpu_renderer": "", "humanize": true, "human_preset": "default", "auto_launch": false, "capture_preview": true, "restore_tabs": true,
        "allow_3p_cookies": true, "transparent_proxy": false, "portable_cookies": false, "search_engine": "google",
        "tags": .array(tags.map { ["tag": .string($0.0), "color": .string(tagColors[$0.1])] }), "extension_paths": [], "launch_args": [],
        "start_urls": ["https://example.com"], "notes": .string(notes),
    ]
}

@MainActor func makeBackend() -> MockBackend {
    let c = Catalog.shared
    let b = MockBackend()
    let ago: (Double) -> String = { isoString(Date().addingTimeInterval(-$0)) }
    b.answers["list_profiles"] = [
        profile("p1", "Shop A", group: "g1", proxy: "socks5://user:pass@gate.example.net:1080", tags: [("Warmed", 1), ("VIP", 0)], seed: 48213, launched: ago(7200), notes: "Main storefront account."),
        profile("p2", "Shop B", engine: "aliasmode-chromium", group: "g1", proxy: "http://user:pass@pr.example.com:7777", tags: [("New", 4)], seed: 71590, launched: ago(86400 * 3)),
        profile("p3", "Research", engine: "aliasmode-firefox", seed: 30377),
        profile("p4", "Client Northwind", engine: "clearcote", group: "g2", proxy: "http://user:pass@res.example.org:8000", seed: 55210, launched: ago(600)),
        profile("p5", "Client Contoso", group: "g2", proxy: "socks5://user:pass@gate.example.net:1081", tags: [("Paused", 3)], seed: 19384, launched: ago(86400 * 9)),
        profile("p6", "Scratch", engine: "aliasmode-chromium", seed: 90215),
    ]
    b.answers["list_groups"] = [["id": "g1", "name": "Shops", "color": .string(tagColors[1])], ["id": "g2", "name": "Clients", "color": .string(tagColors[4])]]
    b.answers["statuses"] = [
        ["id": "p1", "status": "running", "cdp_ws": "ws://127.0.0.1:52144/devtools/browser/0d6b8e0e-7a9c-4a50-9a55-1d2f3c4b5a69", "cdp_http": .null, "error": .null, "license_key": "cb_demo…a1b2", "progress": .null],
        ["id": "p4", "status": "starting", "cdp_ws": .null, "cdp_http": .null, "error": .null, "license_key": "cc_lic_…9xk2", "progress": "Checking the proxy…"],
        ["id": "p5", "status": "error", "cdp_ws": .null, "cdp_http": .null, "error": "The proxy didn't connect: the exit node went offline (session ended).", "license_key": .null, "progress": .null],
    ]
    b.answers["runtime_info"] = ["wrapper_version": "0.9.4", "binary_version": "146.0.7680.80", "binary_installed": true, "license_plan": "pro", "license_valid": true,
        "licenses": [["key": "cb_demo…a1b2", "plan": "pro", "valid": true], ["key": "cb_demo…c3d4", "plan": "pro", "valid": true], ["key": "cb_demo…e5f6", "plan": .null, "valid": false]],
        "clearcote_licenses": [["key": "cc_lic_…9xk2", "plan": "free", "valid": true, "used": 1, "limit": 1]]]
    b.answers["get_settings"] = ["license_keys": ["cb_demo0000000000000000a1b2", "cb_demo0000000000000000c3d4", "cb_demo0000000000000000e5f6"], "release_channel": "stable",
        "clearcote_keys": ["cc_lic_demo00000000000009xk2"], "python_path": "python3", "api_enabled": true, "api_port": 18200, "api_token": "demo-token-7f3a9c1e5b2d4f6a8c0e",
        "global_vars": ["site": "https://shop.example.com", "team": "growth"]]
    b.answers["list_engines"] = ["aliasmode-chromium": ["label": "AliasMode Chromium", "version": "155.0.1", "release": "r1", "size": 182_000_000, "supported": true, "installed": true],
        "aliasmode-firefox": ["label": "AliasMode Firefox", "version": "135.0.1", "release": "r2", "size": 96_000_000, "supported": true, "installed": false,
                              "screens": [[1440, 900], [1512, 982], [1728, 1117], [1920, 1080], [2560, 1440], [3440, 1440]]]]
    b.answers["sync_state"] = .null
    let at: (Double) -> String = { isoString(Date().addingTimeInterval($0)) }
    b.answers["list_warmups"] = [[
        "profile_id": "p2", "state": "active", "days": 5, "created_at": .string(ago(86400)), "timezone": "America/Chicago", "locale": "en-US", "lang": "en", "country": "US", "ip": "203.0.113.24",
        "persona": ["chronotype": "evening", "wpm": 238], "targets": ["https://shop.example.com"], "visited": [], "reason": .null,
        "sessions": [
            ["at": .string(ago(80000)), "minutes": 14, "day": 1, "state": "done", "note": .null], ["at": .string(ago(60000)), "minutes": 9, "day": 1, "state": "done", "note": .null],
            ["at": .string(ago(20000)), "minutes": 12, "day": 2, "state": "missed", "note": "masq was closed"], ["at": .string(at(5400)), "minutes": 11, "day": 2, "state": "pending", "note": "evening session"],
            ["at": .string(at(90000)), "minutes": 16, "day": 3, "state": "pending", "note": .null], ["at": .string(at(180000)), "minutes": 8, "day": 4, "state": "pending", "note": .null],
        ],
        "log": [
            ["t": .string(ago(80000)), "kind": "start"], ["t": .string(ago(79900)), "kind": "search", "detail": "weather this weekend"],
            ["t": .string(ago(79700)), "kind": "visit", "url": "https://www.example.com/news/local", "title": "Local news roundup"],
            ["t": .string(ago(79300)), "kind": "read", "url": "https://www.example.com/news/local/markets", "title": "Markets open higher", "detail": "2 min"],
            ["t": .string(ago(79000)), "kind": "challenge", "url": "https://tickets.example.org", "title": "tickets.example.org"], ["t": .string(ago(78800)), "kind": "done"],
        ],
    ]]

    var login = Flow(name: "Log in")
    login.id = "f2"
    login.vars = [FlowVar(name: "user", type: "text", default: ""), FlowVar(name: "password", type: "secret", default: "")]
    login.inputs = ["user", "password"]
    login.steps = [c.newStep("goto", ["url": "https://shop.example.com/login"]), c.newStep("type", ["target": ["by": [["label": "Email"]]], "text": "{{ user }}"])]

    var check = c.newStep("if")
    check.id = "sIf"
    check.branches![0].cond = ["rows": [["left": "{{ price }}", "op": "lt", "right": "{{ limit }}"]]]
    var buy = c.newStep("click", ["target": ["by": [["role": "button", "name": "Add to cart"]], "name": "Add to cart"]])
    buy.id = "sBuy"
    check.branches![0].steps = [buy, c.newStep("wait_element", ["target": ["by": [["text": "Added to your cart"]]]])]
    check.branches!.append(Branch(k: "else", steps: [c.newStep("log", ["message": "{{ item.name }} is over the limit"])]))
    var loop = c.newStep("loop", ["mode": "each", "list": "{{ products }}", "as": "item"])
    loop.id = "sLoop"
    var read = c.newStep("read_text", ["target": ["by": [["css": ".price"]]], "into": "price"])
    read.id = "sRead"
    var open = c.newStep("goto", ["url": "{{ globals.site }}/p/{{ item.id }}"])
    open.id = "sOpen"
    loop.branches![0].steps = [open, read, check]
    var retry = c.newStep("retry", ["attempts": 3])
    retry.branches![0].steps = [c.newStep("click", ["target": ["by": [["text": "Checkout"]]], "expects_nav": true])]
    var attempt = c.newStep("try")
    attempt.branches![0].steps = [retry]
    attempt.branches!.append(Branch(k: "catch", steps: [c.newStep("screenshot"), c.newStep("fail", ["message": "Checkout didn't open: {{ error.message }}"])]))
    var first = c.newStep("call", ["flow": "f2", "args": ["user": "{{ account }}", "password": "{{ secret }}"]])
    first.id = "sCall"
    var noted = c.newStep("wait", ["seconds": "2-5"])
    noted.note = "let the page settle"
    var missing = c.newStep("type", ["target": ["by": [["placeholder": "Search"]]]])
    missing.id = "sMissing"
    var flow = Flow(name: "Restock check")
    flow.id = "f1"
    flow.vars = [FlowVar(name: "products", type: "list", default: "[]"), FlowVar(name: "limit", type: "number", default: "40"),
                 FlowVar(name: "account", type: "text", default: ""), FlowVar(name: "secret", type: "secret", default: "hunter2")]
    flow.vars[2].perProfile = true
    flow.vars[3].perProfile = true
    flow.outputs = ["limit"]
    var look = c.newStep("browse", ["site": "article", "seconds": "60-120", "do": ["scroll", "select"]])
    look.id = "sBrowse"
    var down = c.newStep("scroll", ["mode": "end", "limit": "40"])
    down.id = "sScroll"
    flow.steps = [first, noted, missing, loop, attempt, look, c.newStep("mouse_move"), down]
    b.answers["list_flows"] = (try? JSONValue(encoding: [flow, login])) ?? []

    let runItems: JSONValue = [
        ["profile_id": "p1", "profile_name": "Shop A", "status": "running", "note": .null, "step": "sRead", "error": .null],
        ["profile_id": "p2", "profile_name": "Shop B", "status": "paused", "note": "A bot check is showing", "step": "sOpen", "error": .null],
        ["profile_id": "p6", "profile_name": "Scratch", "status": "queued", "note": .null, "step": .null, "error": .null],
    ]
    b.answers["list_runs"] = [
        ["id": "r2", "flow_id": "f1", "flow_name": "Restock check", "trigger": "manual", "started_at": .string(ago(90)), "ended_at": .null, "status": "running", "concurrency": 2, "items": runItems],
        ["id": "r1", "flow_id": "f1", "flow_name": "Restock check", "trigger": "schedule", "started_at": .string(ago(86400)), "ended_at": .string(ago(86000)), "status": "done", "concurrency": 3,
         "items": [["profile_id": "p1", "profile_name": "Shop A", "status": "ok", "note": .null, "step": .null, "error": .null],
                   ["profile_id": "p5", "profile_name": "Client Contoso", "status": "failed", "note": .null, "step": "sBuy", "error": "The element “Add to cart” wasn't found."]]],
    ]
    let log: JSONValue = [["at": .string(ago(85990)), "level": "info", "message": "Opened https://shop.example.com/p/118", "step": "sOpen"],
                          ["at": .string(ago(85980)), "level": "warn", "message": "Used the second way of finding “Price”.", "step": "sRead"],
                          ["at": .string(ago(85970)), "level": "error", "message": "The element “Add to cart” wasn't found.", "step": "sBuy"]]
    b.answers["get_run:r1"] = ["id": "r1", "status": "done", "items": [
        ["profile_id": "p1", "profile_name": "Shop A", "status": "ok", "note": .null, "error": .null, "started_at": .string(ago(86400)), "ended_at": .string(ago(86100)), "step": .null,
         "steps_run": 23, "log": log, "outputs": ["limit": 40], "screenshot": .null],
        ["profile_id": "p5", "profile_name": "Client Contoso", "status": "failed", "note": .null, "error": ["type": "not_found", "message": "The element “Add to cart” wasn't found.", "step": "sBuy"],
         "started_at": .string(ago(86300)), "ended_at": .string(ago(86000)), "step": "sBuy", "steps_run": 11, "log": log, "outputs": .null,
         "screenshot": "/Users/you/Library/Application Support/Masq/runs/r1-p5.png"],
    ]]
    b.answers["get_run:r2"] = ["id": "r2", "status": "running", "items": [
        ["profile_id": "p1", "profile_name": "Shop A", "status": "running", "note": .null, "error": .null, "started_at": .string(ago(90)), "ended_at": .null, "step": "sRead", "steps_run": 6, "log": [], "outputs": .null, "screenshot": .null]]]
    b.answers["list_schedules"] = [
        ["id": "s1", "flow_id": "f1", "profile_ids": ["p1", "p2", "p5"], "rule": ["kind": "daily", "time": "09:00", "days": [0, 1, 2, 3, 4]], "enabled": true, "concurrency": 2,
         "last_run": .string(ago(86400)), "next": .string(at(40000)), "note": .null],
        ["id": "s2", "flow_id": "f1", "profile_ids": ["p1"], "rule": ["kind": "every", "minutes": 180], "enabled": false, "concurrency": 3, "last_run": .null, "next": .null, "note": .null],
    ]
    b.answers["flow_inputs"] = ["p1": ["vars": ["account": "shop-a@example.com", "secret": "x"], "store": ["last_id": 118]], "p2": ["vars": ["account": "shop-b@example.com"], "store": [:]]]
    return b
}

// MARK: Drawing

let folder = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "shots"
let only = CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : ""
try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)

@MainActor func spin(_ seconds: Double) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }

/// Draws a view in a window that is never shown, title bar and toolbar included.
@MainActor func shot(_ name: String, size: CGSize = CGSize(width: 1360, height: 860), dark: Bool = false, chrome: Bool = true, wait: Double = 0.6, _ view: some View) {
    if !only.isEmpty, only != "live", !name.contains(only) { return }
    // A sheet (no chrome) is as tall as its content wants, as it is in the app; `size` gives only its width.
    var size = size
    if !chrome { size.height = NSHostingView(rootView: view.frame(width: size.width)).fittingSize.height }
    let host = NSHostingView(rootView: view.frame(width: size.width, height: size.height))
    let style: NSWindow.StyleMask = chrome ? [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView] : [.borderless]
    let window = NSWindow(contentRect: CGRect(origin: .zero, size: size), styleMask: style, backing: .buffered, defer: false)
    window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    if chrome { window.titlebarAppearsTransparent = true; window.titleVisibility = .hidden }   // as the app's hidden title bar
    window.contentView = host
    window.layoutIfNeeded()
    spin(wait)
    let target = window.contentView!.superview ?? host
    guard let rep = target.bitmapImageRepForCachingDisplay(in: target.bounds) else { return }
    target.cacheDisplay(in: target.bounds, to: rep)
    let path = "\(folder)/\(name)\(dark ? "-dark" : "").png"
    try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    print("wrote", path)
}

/// The stand-in core behind the app state made last, for a check to ask what was requested of it.
@MainActor var lastBackend: MockBackend?

/// A fresh app state on the made-up data, loaded and ready to draw.
@MainActor func loaded(_ setup: (MockBackend) -> Void = { _ in }) -> AppModel {
    let backend = makeBackend()
    setup(backend)
    lastBackend = backend
    let model = AppModel(backend: backend)
    var done = false
    Task { await model.start(); done = true }
    while !done { spin(0.02) }
    return model
}

NSApplication.shared.setActivationPolicy(.prohibited)   // never shows a window or takes the keyboard

MainActor.assumeIsolated {
    if only == "live" { liveCheck(); exit(0) }
    if only == "menus" { menuCheck(); exit(0) }
    // Every symbol the app names must exist on this Mac.
    let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../MasqUI")
    var missing: Set<String> = []
    for file in (try? FileManager.default.contentsOfDirectory(at: sources, includingPropertiesForKeys: nil)) ?? [] {
        guard let text = try? String(contentsOf: file, encoding: .utf8) else { continue }
        for m in text.matches(of: #/(?:systemImage|systemName): (?:[^"\n,)]*\? )?"([a-z0-9.]+)"(?: : "([a-z0-9.]+)")?/#) {
            for name in [m.output.1, m.output.2].compactMap({ $0 }).map(String.init) where NSImage(systemSymbolName: name, accessibilityDescription: nil) == nil { missing.insert(name) }
        }
        for m in text.matches(of: #/"([a-z0-9]+(?:\.[a-z0-9]+)+)"/#) where file.lastPathComponent == "FlowEditor.swift" || file.lastPathComponent == "FlowRun.swift" {
            let name = String(m.output.1)
            if name.contains(".") && !name.contains("masq") && NSImage(systemSymbolName: name, accessibilityDescription: nil) == nil { missing.insert(name) }
        }
    }
    print("symbols missing:", missing.sorted())

    for dark in [true, false] {
        let list = loaded()
        shot("00-profiles", dark: dark, MainWindow().environment(list))
        let model = loaded()
        model.openProfile("p1")
        shot("01-profile-identity", dark: dark, MainWindow().environment(model))
    }
    for tab in EditorTab.allCases.dropFirst() {
        let model = loaded()
        model.openProfile(tab == .warmup ? "p2" : tab == .compatibility ? "p1" : "p5")
        model.tab = tab
        if tab == .network { model.draft?.fields.proxy = "http://customer-me-sessid-0123456789:pw@pr.example.com:7777"; model.draft?.fields.geoip = false }
        if tab == .hardware { model.draft?.fields.gpuMode = .custom }
        shot("02-profile-\(tab.rawValue)", dark: tab != .hardware && tab != .data, wait: tab == .warmup ? 2 : 0.6, MainWindow().environment(model))
    }
    // The screen size, in a browser that can't show the chosen one and in one where the seed decides.
    for (id, name) in [("p3", "firefox"), ("p4", "clearcote")] {
        let model = loaded()
        model.openProfile(id)
        model.tab = .hardware
        model.draft?.fields.screenW = 1680
        model.draft?.fields.screenH = 1050
        shot("02-profile-hardware-\(name)", dark: true, wait: 0.6, MainWindow().environment(model))
    }
    do {
        let model = loaded()
        model.selection = ["p1", "p2", "p5"]
        model.sort(by: .name)
        shot("03-profiles-several", dark: true, MainWindow().environment(model))
        shot("03-profiles-several-wide", size: CGSize(width: 1500, height: 700), dark: true, MainWindow().environment(model))
        let narrow = loaded()
        narrow.show(.group("g1"))
        narrow.selection = ["p1"]                  // the bar for ticked rows has to fit the narrowest window
        shot("03-profiles-narrow", size: CGSize(width: 1100, height: 640), dark: true, MainWindow().environment(narrow))
        let searching = loaded()
        searching.search = "zzz"
        shot("04-profiles-nomatch", dark: true, MainWindow().environment(searching))
        let empty = loaded { $0.answers["list_profiles"] = []; $0.answers["list_groups"] = []; $0.answers["statuses"] = []; $0.answers["list_warmups"] = []; $0.answers["list_flows"] = [] }
        shot("04-profiles-none", dark: true, MainWindow().environment(empty))
        let fresh = loaded { $0.answers["list_profiles"] = []; $0.answers["statuses"] = [] }
        fresh.firstSetup = FirstSetup(done: 141_000_000, total: 305_000_000, labels: ["AliasMode Chromium", "AliasMode Firefox"])
        shot("06-first-setup", MainWindow().environment(fresh))
        fresh.firstSetup = FirstSetup(done: 412_000_000, total: 1_305_000_000, estimated: true, labels: ["AliasMode Chromium", "AliasMode Firefox", "CloakBrowser", "Clearcote"])
        shot("06-first-setup-keys", dark: true, MainWindow().environment(fresh))
        fresh.firstSetup?.error = "Couldn't download AliasMode Firefox: [Errno 51] Network is unreachable"
        shot("06-first-setup-failed", dark: true, MainWindow().environment(fresh))
        let synced = loaded { $0.answers["sync_state"] = ["leader": "p1", "followers": [["id": "p2", "active": true], ["id": "p6", "active": false]]] }
        synced.notify("Launched 2 of 3.\nShop B: All 2 license keys are in use. Stop a profile to launch another.", error: true)
        shot("05-profiles-sync", dark: true, MainWindow().environment(synced))
    }
    do {
        let model = loaded()
        model.selection = ["p1"]
        shot("10-sheet-clear", size: CGSize(width: 480, height: 470), dark: true, chrome: false, ClearDataSheet(profiles: model.profiles(["p1", "p3"])).environment(model))
        shot("11-sheet-bulk", size: CGSize(width: 540, height: 600), dark: true, chrome: false, BulkCreateSheet().environment(model))
        shot("12-sheet-group", size: CGSize(width: 400, height: 220), dark: true, chrome: false, GroupSheet(group: model.groups[0]).environment(model))
        shot("13-sheet-warmup", size: CGSize(width: 540, height: 430), chrome: false, BulkWarmupSheet(profiles: model.profiles(["p1", "p3"])).environment(model))
        shot("15-sheet-proxy-one", size: CGSize(width: 540, height: 300), dark: true, chrome: false, ProxySheet(profiles: model.profiles(["p1"])).environment(model))
        shot("15-sheet-proxy-several", size: CGSize(width: 540, height: 360), dark: true, chrome: false, ProxySheet(profiles: model.profiles(["p1", "p2", "p3", "p5"])).environment(model))
        shot("14-sheet-sync", size: CGSize(width: 500, height: 420), dark: true, chrome: false, SyncSheet(selected: model.profiles(["p1", "p2", "p3", "p6"])).environment(model))
        shot("15-settings", size: CGSize(width: 700, height: 620), wait: 1.0, SettingsView().environment(model))
        shot("15-settings", size: CGSize(width: 700, height: 620), dark: true, wait: 1.0, SettingsView().environment(model))
    }
    for dark in [true, false] {
        let model = loaded()
        model.show(.flows)
        if dark { shot("19-flows", dark: dark, MainWindow().environment(model)) }
        model.flows.select("f1")
        spin(0.3)
        shot("20-flow-actions", dark: dark, MainWindow().environment(model))
    }
    do {
        let model = loaded()
        model.show(.flows)
        model.flows.select("f1")
        spin(0.3)
        model.flows.pick("sMissing")
        model.flows.edit { $0.name = "Restock check (edited)" }
        shot("21-flow-step", dark: true, MainWindow().environment(model))
        model.flows.discard()
        model.flows.pick("sIf")
        shot("22-flow-condition", dark: true, MainWindow().environment(model))
        model.flows.pick("sCall")
        shot("23-flow-call", MainWindow().environment(model))
        model.flows.pick("sBrowse")
        shot("23-flow-browse", dark: true, MainWindow().environment(model))
        model.flows.pick("sScroll")
        shot("23-flow-scroll", dark: true, MainWindow().environment(model))
        model.flows.pick("sLoop")
        shot("23-flow-loop", dark: true, MainWindow().environment(model))
        model.flows.selected = ["sOpen", "sRead"]
        model.flows.watch("r2", "p1")
        spin(0.2)
        model.flows.live.states = ["sCall": .ok, "sOpen": .ok, "sRead": .running, "sMissing": .failed]
        model.flows.live.current = "sRead"
        model.flows.live.lines = [LiveLine(at: Date(), level: "info", message: "Opened https://shop.example.com/p/118", step: "sOpen"),
                                  LiveLine(at: Date(), level: "warn", message: "The element “Search” wasn't found. Trying again.", step: "sMissing"),
                                  LiveLine(at: Date(), level: "error", message: "The element “Search” wasn't found.", step: "sMissing")]
        model.flows.live.vars = [("item", "{\"id\":118,\"name\":\"Canvas tote\"}"), ("price", "32.50")]
        model.flows.problems = (try? JSONValue.array([["step": "sMissing", "message": "Step 3, Type text: the text is empty."]]).decode([FlowProblem].self)) ?? []
        model.flows.dropLine = 5
        model.flows.drag = .steps(["sCall"])
        shot("24-flow-running", dark: true, MainWindow().environment(model))
        for tab in [FlowTab.variables, .data, .schedule, .runs] {
            let m = loaded()
            m.show(.flows)
            m.flows.select("f1")
            spin(0.3)
            m.flows.tab = tab
            shot("25-flow-\(tab.rawValue)", dark: tab != .data, wait: 1.0, MainWindow().environment(m))
        }
        shot("26-sheet-run", size: CGSize(width: 500, height: 420), dark: true, chrome: false, RunSheet(flow: model.flows.draft!, from: nil, stepMode: false).environment(model))
        shot("27-sheet-record", size: CGSize(width: 500, height: 520), chrome: false, RecordSheet().environment(model))
        shot("27-sheet-record", size: CGSize(width: 500, height: 520), dark: true, chrome: false, RecordSheet().environment(model))
    }
    do {   // Blocks that make runs differ, a timed loop, and the steps that tidy up at the end.
        let c = Catalog.shared
        var some = c.newStep("sometimes", ["percent": "30"])
        some.branches![0].steps = [c.newStep("consent")]
        var pick = c.newStep("one_of")
        pick.branches![0].steps = [c.newStep("mouse_move")]
        pick.branches![1].steps = [c.newStep("close_tab", ["which": "others"])]
        var timed = c.newStep("loop", ["mode": "time", "seconds": "45-90"])
        timed.branches![0].steps = [c.newStep("browse", ["site": "feed"])]
        var flow = Flow(name: "Evening visit")
        flow.id = "f9"
        flow.steps = [c.newStep("goto", ["url": "https://example.com"]), some, pick, timed, c.newStep("close_browser")]
        let m = loaded { $0.answers["list_flows"] = (try? JSONValue(encoding: [flow])) ?? [] }
        m.show(.flows)
        shot("28-flows-import", dark: true, MainWindow().environment(m))
        m.flows.select("f9")
        spin(0.3)
        shot("28-flow-variety", dark: true, MainWindow().environment(m))
    }
    do {   // Scrapers: the list, one being set up and tried on a page, its runs with the files they saved.
        let ago: (Double) -> String = { isoString(Date().addingTimeInterval(-$0)) }
        var shop = Flow.newScraper(name: "Furniture prices")
        shop.id = "sc1"
        var spec = shop.scraper
        spec.urls = "https://shop.example.com/catalog?page={1-12}\nhttps://shop.example.com/sale"
        spec.items = "#grid > li.card"
        var price = ScrapeField(name: "price", sel: ".price", take: "text")
        price.number = true
        var stock = ScrapeField(name: "stock", sel: "#stock")
        stock.number = true
        spec.fields = [ScrapeField(name: "title", sel: "h3"), price, ScrapeField(name: "link", sel: "a.title", take: "link"), ScrapeField(name: "image", sel: "img", take: "image")]
        spec.next.how = "click"; spec.next.sel = "a.next"
        spec.follow.field = "link"; spec.follow.fields = [stock]
        spec.output.formats = ["csv", "xlsx", "json"]; spec.output.images = true; spec.dedupe = "link"
        shop.scraper = spec
        var blog = Flow.newScraper(name: "Blog archive")
        blog.id = "sc2"
        var b2 = blog.scraper
        b2.urls = "https://blog.example.org"; b2.collect = "page"; b2.page = ["meta", "markdown", "links"]; b2.crawl.on = true; b2.output.formats = ["jsonl", "md"]
        blog.scraper = b2
        let summary: JSONValue = ["rows": 214, "new": 214, "total": 214, "pages": 12, "failed": 1, "folder": "/Users/you/Documents/Masq Scrapes",
                                  "files": ["/Users/you/Documents/Masq Scrapes/Furniture prices 2026-11-30 09-00-04.csv", "/Users/you/Documents/Masq Scrapes/Furniture prices 2026-11-30 09-00-04.xlsx"]]
        let m = loaded {
            $0.answers["list_flows"] = (try? JSONValue(encoding: [shop, blog])) ?? []
            $0.answers["list_runs"] = [["id": "r9", "flow_id": "sc1", "flow_name": "Furniture prices", "trigger": "schedule", "started_at": .string(ago(4000)), "ended_at": .string(ago(3500)), "status": "done", "concurrency": 1,
                                        "items": [["profile_id": "p1", "profile_name": "Shop A", "status": "ok", "note": .null, "step": .null, "error": .null]]]]
            $0.answers["get_run:r9"] = ["id": "r9", "status": "done", "items": [["profile_id": "p1", "profile_name": "Shop A", "status": "ok", "note": .null, "error": .null, "started_at": .string(ago(4000)),
                "ended_at": .string(ago(3500)), "step": .null, "steps_run": 1, "log": [["at": .string(ago(3990)), "level": "info", "message": "Page 1 of shop.example.com: 24 new rows (24 in all).", "step": .null]],
                "outputs": ["scrape": summary], "screenshot": .null]]]
        }
        m.show(.scrapers)
        shot("40-scrapers", dark: true, MainWindow().environment(m))
        m.flows.select("sc1")
        spin(0.3)
        m.flows.preview = try? JSONValue(json: """
            {"url": "https://shop.example.com/catalog?page=1", "title": "Catalog page 1 - Shop", "items": 24, "kept": 24, "found": {"title": 24, "price": 24, "link": 24, "image": 0},
             "rows": [{"title": "Lamp", "price": 1010.5, "link": "https://shop.example.com/item/1", "image": ""}, {"title": "Desk", "price": 14.99, "link": "https://shop.example.com/item/2", "image": ""}]}
            """)!.decode(ScrapePreview.self)
        shot("41-scraper-setup", size: CGSize(width: 1360, height: 1000), dark: true, wait: 1.0, MainWindow().environment(m))
        shot("41-scraper-setup-light", size: CGSize(width: 1360, height: 1000), wait: 1.0, MainWindow().environment(m))
        shot("41-scraper-form-tall", size: CGSize(width: 1360, height: 3300), dark: true, wait: 1.0, MainWindow().environment(m))
        m.flows.tab = .runs
        shot("42-scraper-runs", dark: true, wait: 1.0, MainWindow().environment(m))
        let empty = loaded { $0.answers["list_flows"] = [] }
        empty.show(.scrapers)
        shot("43-scrapers-none", dark: true, MainWindow().environment(empty))
        let page = loaded { $0.answers["list_flows"] = (try? JSONValue(encoding: [blog])) ?? [] }
        page.show(.scrapers)
        page.flows.select("sc2")
        spin(0.3)
        shot("44-scraper-pages", size: CGSize(width: 1360, height: 1000), dark: true, wait: 1.0, MainWindow().environment(page))
    }
    do {   // Counting up and down, random numbers and text, lists typed in or read from a file.
        let c = Catalog.shared
        let steps = [c.newStep("change", ["name": "tries", "dir": "down", "by": "2"]), c.newStep("random_number", ["into": "age", "min": "21", "max": "60"]),
                     c.newStep("random_number", ["into": "qty", "pick": "list", "numbers": "1, 2, 5"]),
                     c.newStep("random_text", ["into": "password", "length": "16", "use": ["lower", "upper", "digits", "special"]]),
                     c.newStep("list_create", ["name": "colors", "items": "red\ngreen\nblue"]),
                     c.newStep("file_read", ["path": "~/Desktop/urls.txt", "format": "lines", "into": "urls"]),
                     c.newStep("goto", ["url": "{{ urls[0] }}"])]
        var flow = Flow(name: "Sign-up data")
        flow.id = "f10"
        flow.steps = steps
        let m = loaded { $0.answers["list_flows"] = (try? JSONValue(encoding: [flow])) ?? [] }
        m.show(.flows)
        m.flows.select("f10")
        spin(0.3)
        for (n, step) in steps.enumerated() {
            m.flows.pick(step.id)
            shot("30-flow-random-\(n + 1)", dark: true, MainWindow().environment(m))
        }
    }
    do {   // The Scraper action in a flow: rows from the page open now, and a code pulled out of a mailbox.
        let c = Catalog.shared
        var rows = c.newStep("scrape", ["rows_into": "products"])
        var setup = rows.scraperSpec
        setup.items = "li.product"
        setup.fields = [ScrapeField(name: "title", sel: "h3"), ScrapeField(name: "price", sel: ".price"), ScrapeField(name: "link", sel: "a", take: "link")]
        setup.next.how = "click"; setup.next.sel = "a.next"
        rows.scraperSpec = setup
        let steps = [c.newStep("goto", ["url": "https://shop.example/search?q=lamps"]), rows,
                     c.newStep("scrape", ["mode": "value", "find": "code", "look": "60", "reload": "15", "into": "otp"]),
                     c.newStep("scrape", ["mode": "value", "from": "element", "target": ["by": [["css": "#order-id"]]], "find": "pattern", "pattern": "ORD-(\\d+)", "into": "order"]),
                     c.newStep("type", ["target": ["by": [["label": "Code"]]], "text": "{{ otp }}"])]
        var flow = Flow(name: "Sign in with an emailed code")
        flow.id = "f30"
        flow.steps = steps
        let m = loaded { $0.answers["list_flows"] = (try? JSONValue(encoding: [flow])) ?? [] }
        m.show(.flows)
        m.flows.select("f30")
        spin(0.3)
        for (n, step) in steps.enumerated() where n > 0 && n < 4 {
            m.flows.pick(step.id)
            shot("35-flow-scraper-\(n)", size: CGSize(width: 1360, height: 1000), dark: true, MainWindow().environment(m))
        }
        m.flows.pick(rows.id)
        m.flows.setUpScraper(rows.id)
        shot("35-flow-scraper-sheet", size: CGSize(width: 1180, height: 1300), dark: true, chrome: false, wait: 1.0, ScraperStepSheet().environment(m))
        shot("35-flow-scraper-sheet-light", size: CGSize(width: 1180, height: 1300), chrome: false, wait: 1.0, ScraperStepSheet().environment(m))
    }
    do {   // Click and hold: an element for a time, until it changes, and a double click held on a place in the window.
        let c = Catalog.shared
        let button: JSONValue = ["by": [["role": "button", "name": "Hold to confirm"]], "name": "Hold to confirm"]
        let steps = [c.newStep("hold", ["target": button, "seconds": "3"]), c.newStep("hold", ["target": button, "until": "change"]),
                     c.newStep("dblhold", ["on": "point", "x": "480", "y": "345", "seconds": "1-2"])]
        var flow = Flow(name: "Hold to confirm")
        flow.id = "f11"
        flow.steps = steps
        let m = loaded { $0.answers["list_flows"] = (try? JSONValue(encoding: [flow])) ?? [] }
        m.show(.flows)
        m.flows.select("f11")
        spin(0.3)
        for (n, step) in steps.enumerated() {
            m.flows.pick(step.id)
            shot("31-flow-hold-\(n + 1)", dark: true, MainWindow().environment(m))
        }
    }
    do {   // Pictures: a Mouse on a picture step with its press point, an element with a picture as its backup, and the match chooser.
        let c = Catalog.shared
        let blue = badge(CGColor(red: 0.36, green: 0.40, blue: 0.95, alpha: 1)), green = badge(CGColor(red: 0.12, green: 0.66, blue: 0.48, alpha: 1))
        var pic = StepPicture(blue)
        pic.point = CGPoint(x: 0.8, y: 0.5)
        let steps = [c.newStep("image", ["image": pic.json, "do": "click"]),
                     c.newStep("click", ["target": ["by": [["role": "button", "name": "Go"], ["image": green]], "name": "Go button"]]),
                     c.newStep("image", ["image": blue, "do": "drag", "dest": green])]
        var flow = Flow(name: "Pictures")
        flow.id = "f12"
        flow.steps = steps
        let m = loaded { $0.answers["list_flows"] = (try? JSONValue(encoding: [flow])) ?? [] }
        m.show(.flows)
        m.flows.select("f12")
        spin(0.3)
        for (n, step) in steps.enumerated() {
            m.flows.pick(step.id)
            shot("32-flow-picture-\(n + 1)", size: CGSize(width: 1360, height: 1000), dark: true, MainWindow().environment(m))
        }
        let found: JSONValue = ["found": true, "picture": true, "matches": 3, "chosen": 2, "way": 1, "view": [640, 440], "shot": .string(window(blue, green)),
                                "boxes": [[60, 140, 110, 44], [360, 146, 110, 44], [60, 330, 110, 44]]]
        let test = try! found.decode(ElementTest.self)
        var login = c.newStep("define", ["name": "Log in", "inputs": "user, password"])
        login.branches?[0].steps = [c.newStep("type", ["target": ["by": [["label": "Email"]]], "text": "{{ user }}"]),
                                    c.newStep("type", ["target": ["by": [["label": "Password"]]], "text": "{{ password }}"]),
                                    c.newStep("click", ["target": ["by": [["role": "button", "name": "Sign in"]]]]),
                                    c.newStep("return", ["values": ["ok": "{{ url_contains('/account') }}"]])]
        var check = c.newStep("if_picture", ["image": green, "state": "hidden"])
        check.branches?[0].steps = [c.newStep("run_block", ["block": "Log in", "args": ["user": "{{ email }}", "password": "{{ pw }}"], "into": ["ok": "signed_in"]])]
        let blockSteps = [login, c.newStep("goto", ["url": "https://shop.example.com"]), c.newStep("wait_picture", ["image": blue]), check]
        var bflow = Flow(name: "Blocks")
        bflow.id = "f13"
        bflow.steps = blockSteps
        let bm = loaded { $0.answers["list_flows"] = (try? JSONValue(encoding: [bflow])) ?? [] }
        bm.show(.flows)
        bm.flows.select("f13")
        spin(0.3)
        for (n, id) in [login.id, blockSteps[2].id, check.id, check.branches![0].steps[0].id].enumerated() {
            bm.flows.pick(id)
            shot("34-flow-blocks-\(n + 1)", size: CGSize(width: 1360, height: 900), dark: true, MainWindow().environment(bm))
        }
        shot("33-picture-matches", size: CGSize(width: 340, height: 330), dark: true,
             VStack(alignment: .leading, spacing: 8) { TestVerdict(test: test); MatchChooser(test: test) { _ in } }.padding(16).frame(width: 340, alignment: .topLeading))
    }
}

/// A made-up picture of a 110 × 44 badge at 2x, as Take would give.
@MainActor func badge(_ colour: CGColor) -> JSONValue {
    let ctx = CGContext(data: nil, width: 220, height: 88, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(colour); ctx.addPath(CGPath(roundedRect: CGRect(x: 0, y: 0, width: 220, height: 88), cornerWidth: 18, cornerHeight: 18, transform: nil)); ctx.fillPath()
    ctx.setFillColor(CGColor(red: 1, green: 0.82, blue: 0.29, alpha: 1)); ctx.fill(CGRect(x: 16, y: 16, width: 20, height: 56))
    ctx.setFillColor(.white); ctx.fill(CGRect(x: 90, y: 30, width: 60, height: 28))
    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    return ["png": .string(rep.representation(using: .png, properties: [:])!.base64EncodedString()), "scale": 2, "w": 110, "h": 44]
}

/// A made-up window with three blue badges and a green one, as a JPEG like Find returns.
@MainActor func window(_ blue: JSONValue, _ green: JSONValue) -> String {
    let ctx = CGContext(data: nil, width: 640, height: 440, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(.white); ctx.fill(CGRect(x: 0, y: 0, width: 640, height: 440))
    func put(_ v: JSONValue, _ x: Double, _ y: Double) {
        let image = NSBitmapImageRep(data: Data(base64Encoded: v["png"]!.string!)!)!.cgImage!
        ctx.draw(image, in: CGRect(x: x, y: 440 - y - 44, width: 110, height: 44))
    }
    put(blue, 60, 140); put(blue, 360, 146); put(blue, 60, 330); put(green, 360, 330)
    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    return rep.representation(using: .jpeg, properties: [.compressionFactor: 0.8])!.base64EncodedString()
}
