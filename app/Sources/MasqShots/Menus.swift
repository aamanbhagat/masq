import AppKit
import MasqKit
@testable import MasqUI
import SwiftUI

private final class Chosen: ObservableObject { @Published var value = "load" }

/// One dropdown inside the app's own styling, as every screen has it.
private struct OneDropdown: View {
    @ObservedObject var chosen: Chosen
    var body: some View {
        Dropdown("Wait until", selection: $chosen.value, current: chosen.value) {
            Text("The page has loaded").tag("load")
            Text("The page is ready to use").tag("ready")
            Text("Don't wait").tag("none")
        }
        .padding(60).masqChrome()
    }
}

/// Opens the app's dropdowns the way a click does and says whether their options can be chosen.
/// A menu's options exist only while it is open, and a drawing never opens one. So unlike the other checks this one
/// does show a window (bottom left of the screen, for a few seconds) and each menu flashes open in it.
@MainActor func menuCheck() {
    NSApplication.shared.setActivationPolicy(.accessory)
    var failures = 0
    func check(_ what: String, _ ok: Bool) { print(ok ? "  ok   " : "  FAIL ", what); if !ok { failures += 1 } }

    // What the menu that opened last offered, and which of its choosable options to choose.
    var offered: [(title: String, canChoose: Bool)]?
    var pick: ([NSMenuItem]) -> NSMenuItem? = { _ in nil }
    let watching = NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: nil) { note in
        guard let opened = note.object as? NSMenu else { return }
        nonisolated(unsafe) let menu = opened   // menus live on the main thread, where this notification and the timer both run
        // A moment later, in the menu's own event loop: a menu told to close while it is still opening stays open.
        let timer = Timer(timeInterval: 0.25, repeats: false) { _ in
            MainActor.assumeIsolated {
                menu.update()
                let items = menu.items.filter { !$0.title.isEmpty && !$0.isSeparatorItem }
                offered = items.map { ($0.title, $0.isEnabled && $0.action != nil) }
                if let item = pick(items.filter { $0.isEnabled && $0.action != nil }) { menu.performActionForItem(at: menu.index(of: item)) }
                menu.cancelTrackingWithoutAnimation()
            }
        }
        RunLoop.main.add(timer, forMode: .common)
    }
    defer { NotificationCenter.default.removeObserver(watching) }

    /// Shows a view in a window, clicks the spot `find` names (in the hosting view's coordinates) and returns what the menu there offered.
    func open(_ view: some View, size: CGSize, choose: @escaping ([NSMenuItem]) -> NSMenuItem?, at find: @MainActor (NSView) -> CGPoint?,
              after: @MainActor (NSView) -> Void = { _ in }) -> [(title: String, canChoose: Bool)]? {
        let host = NSHostingView(rootView: view.frame(width: size.width, height: size.height))
        let window = NSWindow(contentRect: CGRect(origin: .zero, size: size), styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host
        window.setFrameOrigin(NSScreen.main?.visibleFrame.origin ?? .zero)
        window.orderFrontRegardless()
        defer { window.orderOut(nil) }
        spin(0.8)
        guard let spot = find(host) else { return nil }
        offered = nil
        pick = choose
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            if let event = NSEvent.mouseEvent(with: type, location: host.convert(spot, to: nil), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                              windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) { window.sendEvent(event) }
        }
        spin(0.6)
        after(host)
        return offered
    }
    /// The middle of the control that is `width` wide. SwiftUI keeps one focus ring view per control, with the control's frame.
    func control(in host: NSView, width: CGFloat) -> CGPoint? {
        var found: NSView?
        @MainActor func walk(_ v: NSView) {
            if found == nil, String(describing: type(of: v)).contains("FocusRing"), abs(v.bounds.width - width) < 1 { found = v }
            v.subviews.forEach(walk)
        }
        walk(host)
        return found.map { host.convert(CGPoint(x: $0.bounds.midX, y: $0.bounds.midY), from: $0) }
    }

    // The dropdown by itself, in the app's styling.
    let chosen = Chosen()
    let plain = open(OneDropdown(chosen: chosen), size: CGSize(width: 420, height: 160), choose: { $0.last }) { CGPoint(x: $0.bounds.midX, y: $0.bounds.midY) }
    print("  note  a dropdown offers: \(plain?.map { "\($0.title) (\($0.canChoose ? "can be chosen" : "disabled"))" }.joined(separator: ", ") ?? "its menu never opened")")
    check("a dropdown's menu opens with its three options", plain?.count == 3)
    check("every option can be chosen", plain?.allSatisfy(\.canChoose) == true)
    check("choosing one changes the value", chosen.value == "none")

    // The screen resolution menu on a profile's Hardware tab, for a browser that takes any size.
    let model = loaded()
    model.openProfile("p5")
    model.tab = .hardware
    let before = model.draft?.fields
    let sizes = open(MainWindow().environment(model), size: CGSize(width: 1360, height: 860), choose: { $0.first { $0.state == .off } }) { control(in: $0, width: 250) }
    check("Hardware: the screen resolution menu opens with the sizes", (sizes?.count ?? 0) > 5)
    check("every size can be chosen", sizes?.allSatisfy(\.canChoose) == true)
    let after = model.draft?.fields
    check("choosing a size changes the profile's screen (\(before?.screenW ?? 0) × \(before?.screenH ?? 0) became \(after?.screenW ?? 0) × \(after?.screenH ?? 0))",
          before != nil && (after?.screenW != before?.screenW || after?.screenH != before?.screenH))

    // The Test link beside a step's element: pressing it asks the core to look for that element in the open profile,
    // and what comes back is said under it.
    let flowsModel = loaded { $0.answers["test_element"] = ["found": true, "matches": 3, "hidden": false, "way": 1, "ways": 1, "title": "Shop", "url": "https://shop.example.com"] }
    flowsModel.show(.flows)
    flowsModel.flows.select("f1")
    spin(0.3)
    flowsModel.flows.pick("sMissing")
    let backend = lastBackend
    _ = open(MainWindow().environment(flowsModel), size: CGSize(width: 1360, height: 860), choose: { _ in nil }) { host in
        // The links under the element's field, left to right: Pick in…, then Test in….
        var rings: [CGRect] = []
        @MainActor func walk(_ v: NSView) {
            if String(describing: type(of: v)).contains("FocusRing") { rings.append(host.convert(v.bounds, from: v)) }
            v.subviews.forEach(walk)
        }
        walk(host)
        let links = rings.filter { $0.minX > 1010 && $0.height < 20 && $0.width > 60 && $0.width < 170 }.sorted { ($0.minY, $0.minX) < ($1.minY, $1.minX) }   // text links are the low ones
        guard links.count >= 2, abs(links[0].minY - links[1].minY) < 4 else { return nil }
        return CGPoint(x: links[1].midX, y: links[1].midY)
    } after: { host in
        spin(0.6)
        if let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) {
            host.cacheDisplay(in: host.bounds, to: rep)
            try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(folder)/29-element-tested.png"))
        }
    }
    let asked = backend?.asked.last { $0.method == "test_element" }
    check("pressing Test asks about this step's element in the open profile", asked?.params["profile_id"]?.string == "p1" && asked?.params["target"]?.object?["by"] != nil)
    print("  note  what it found is drawn in \(folder)/29-element-tested.png")

    print(failures == 0 ? "MENUS: all checks passed" : "MENUS: \(failures) check(s) failed")
}
