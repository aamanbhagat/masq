import AppKit
import MasqKit
import SwiftUI

/// What the app is made of once it has started: the core process and the state the windows show.
@MainActor
final class Launch {
    static let shared = Launch()
    let core: CoreProcess?
    let model: AppModel?
    let failure: String?

    private init() {
        guard let url = CoreProcess.locate() else {
            (core, model, failure) = (nil, nil, "Masq's background service is missing from the app. Put Masq back in place from its disk image.")
            return
        }
        do {
            let core = try CoreProcess(executable: url)
            let model = AppModel(backend: core)
            (self.core, self.model, failure) = (core, model, nil)
            Task { await model.start() }
        } catch {
            (core, model, failure) = (nil, nil, "Masq's background service couldn't start: \(error.localizedDescription)")
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    /// Quitting with unsaved changes asks first, in the window that has them (brought forward if it was minimized or
    /// Masq was hidden); the answer then quits. With the core gone nothing can be saved, so there is nothing to ask.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let model = Launch.shared.model, !model.coreStopped else { return .terminateNow }
        commitEditing()
        let quit = { NSApp.terminate(nil) }
        if model.settingsDirty, let w = model.settingsWindow {
            forward(w)
            model.settingsPending = quit
            return .terminateCancel
        }
        if model.dirty, let w = model.mainWindow {
            forward(w)
            model.pending = quit
            return .terminateCancel
        }
        return .terminateNow
    }

    private func forward(_ w: NSWindow) {
        NSApp.unhide(nil)
        if w.isMiniaturized { w.deminiaturize(nil) }
        w.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    /// The core closes every browser it opened before it leaves.
    func applicationWillTerminate(_ notification: Notification) {
        Launch.shared.core?.shutdown()
    }
}

public struct MasqApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    private let launch = Launch.shared

    public init() {}

    public var body: some Scene {
        Window("Masq", id: "main") {
            if let model = launch.model {
                MainWindow().environment(model)
                    .background(CloseGuard(register: { model.mainWindow = $0 }) { close in
                        // With unsaved changes the window stays, and the question about them decides.
                        guard model.dirty else { return true }
                        model.pending = close
                        return false
                    })
                    .frame(minWidth: 1100, minHeight: 640)
            } else {
                EmptyState("exclamationmark.triangle", "Masq can't start", launch.failure ?? "").frame(width: 520, height: 320).background(Paint.canvas).masqChrome()
            }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1400, height: 880)
        .commands { if let model = launch.model { MasqCommands(model: model) } }

        Settings {
            if let model = launch.model { SettingsView().environment(model) }
        }
    }
}

/// The menu bar: the app's own commands, and Edit's commands sent to the step list when it, not a text field, is in use.
struct MasqCommands: Commands {
    let model: AppModel

    /// A flow's or scraper's editor is in front, with no sheet over it.
    private var flowOpen: Bool { model.inAutomations && model.flows.draft != nil && model.sheet == nil && model.flows.sheet == nil }
    /// A flow is open and no text is being typed, so Undo and Redo mean the flow's.
    private var flowActive: Bool { flowOpen && !textIsFocused }
    /// The step list is what Copy, Paste and Select All act on.
    private var stepsActive: Bool { flowActive && model.flows.tab == .steps }

    private func send(_ action: Selector) { NSApp.sendAction(action, to: nil, from: nil) }

    var body: some Commands {
        let flows = model.flows
        CommandGroup(replacing: .newItem) {
            Button("New Profile") { model.createProfile() }.keyboardShortcut("n")
            Button("New Flow") { flows.createFlow() }.keyboardShortcut("n", modifiers: [.command, .shift])
            Button("Create Several Profiles…") { model.sheet = .bulkCreate }
            Button("New Group…") { model.sheet = .group(nil) }
        }
        CommandGroup(replacing: .saveItem) {
            Button("Save") { Task { _ = await model.saveCurrent() } }.keyboardShortcut("s")
            Button("Revert Changes") { model.discardCurrent() }
        }
        CommandGroup(replacing: .undoRedo) {
            Button("Undo") { if flowActive { flows.undo() } else { send(Selector(("undo:"))) } }.keyboardShortcut("z")
            Button("Redo") { if flowActive { flows.redo() } else { send(Selector(("redo:"))) } }.keyboardShortcut("z", modifiers: [.command, .shift])
        }
        CommandGroup(replacing: .pasteboard) {
            Button("Cut") { send(#selector(NSText.cut(_:))) }.keyboardShortcut("x")
            Button("Copy") { if stepsActive { flows.copySteps() } else { send(#selector(NSText.copy(_:))) } }.keyboardShortcut("c")
            Button("Paste") { if stepsActive { flows.pasteSteps() } else { send(#selector(NSText.paste(_:))) } }.keyboardShortcut("v")
            Button("Delete") { if stepsActive { flows.deleteSteps(flows.selected) } else { send(#selector(NSText.delete(_:))) } }
            Button("Select All") { if stepsActive { flows.selectAll() } else { send(#selector(NSText.selectAll(_:))) } }.keyboardShortcut("a")
        }
        CommandGroup(after: .textEditing) {
            Button("Find Profiles") {
                if model.inAutomations || model.open != nil { model.show(model.inAutomations ? .all : model.sidebar) }
                model.searching = true
            }
            .keyboardShortcut("f")
        }
        CommandMenu("Profile") {
            // These act on the profile whose settings are open, or else on the rows ticked in the list.
            Button(model.open != nil && model.draft?.isDirty == true ? "Save and Launch" : "Launch") {
                let ids = model.targets
                Task { if model.open != nil { await model.launchSelected() } else { await model.launch(ids.filter { !model.isActive($0) }) } }
            }
            .keyboardShortcut("l", modifiers: [.command, .shift])
            Button("Stop") { if !model.targets.isEmpty { model.stop(model.targets) } }
            Button("Stop All Browsers") { model.stopAll() }
            Divider()
            Button("Clone") { if model.targets.count == 1 { model.clone(model.targets[0]) } }
            Button("Clear Data…") { if !model.targets.isEmpty { model.sheet = .clear(model.targets) } }
            Button("Delete…") { if !model.targets.isEmpty { model.deleting = model.targets } }
        }
        CommandMenu("Flow") {
            // The same as the toolbar allows: no second run while one is going, none in a profile being recorded.
            Button("Run…") { if flowOpen && flows.canRun { flows.openRun() } }.keyboardShortcut("r").disabled(!(flowOpen && flows.canRun))
            Button("Step Through…") { if flowOpen && flows.canRun { flows.openRun(stepMode: true) } }
                .keyboardShortcut("r", modifiers: [.command, .shift]).disabled(!(flowOpen && flows.canRun))
            Button("Record…") { if flowOpen && flows.canRecord { flows.sheet = .record } }.disabled(!(flowOpen && flows.canRecord))
            Button("Stop Recording") { flows.stopRecording() }
            Divider()
            Button("Duplicate Step") { flows.duplicateSteps(flows.selected) }.keyboardShortcut("d")
            Button("Move Step Up") { flows.nudgeSelection(-1) }
            Button("Move Step Down") { flows.nudgeSelection(1) }
            Button("Skip or Turn On Step") { if let id = flows.primary { flows.toggleDisabled(id) } }
            // ⌘⌫ as in Finder. Typed while a text field has the keyboard, it stays the field's own "delete to the start of the line";
            // chosen from the menu with the mouse, it always means the selected steps.
            Button("Delete Step") {
                if textIsFocused && NSApp.currentEvent?.type == .keyDown { send(#selector(NSResponder.deleteToBeginningOfLine(_:))) }
                else if flowOpen && flows.tab == .steps { flows.deleteSteps(flows.selected) }
            }
            .keyboardShortcut(.delete, modifiers: .command)
            Divider()
            Button("Delete Flow…") { flows.deleting = flows.draft?.id }
        }
    }
}

/// Lets the window ask before it closes. `shouldClose` gets what to run if the user goes ahead, and says whether to close now.
/// `register` is told which window it is.
struct CloseGuard: NSViewRepresentable {
    var register: (NSWindow) -> Void = { _ in }
    var shouldClose: (@escaping () -> Void) -> Bool

    func makeCoordinator() -> Proxy { Proxy() }
    func makeNSView(context: Context) -> NSView {
        let view = Probe()
        context.coordinator.register = register
        view.proxy = context.coordinator
        return view
    }
    func updateNSView(_ view: NSView, context: Context) { context.coordinator.shouldClose = shouldClose }

    final class Probe: NSView {
        weak var proxy: Proxy?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window, let proxy, window.delegate !== proxy {
                proxy.original = window.delegate
                window.delegate = proxy
            }
            if let window { proxy?.register(window) }
        }
    }

    /// Stands in front of the window's own delegate: answers the close question, passes everything else on.
    final class Proxy: NSObject, NSWindowDelegate {
        weak var original: NSWindowDelegate?
        var shouldClose: ((@escaping () -> Void) -> Bool)?
        var register: (NSWindow) -> Void = { _ in }

        func windowShouldClose(_ sender: NSWindow) -> Bool {
            if shouldClose?({ sender.close() }) == false { return false }
            return original?.windowShouldClose?(sender) ?? true
        }
        override func responds(to selector: Selector!) -> Bool { super.responds(to: selector) || original?.responds(to: selector) == true }
        override func forwardingTarget(for selector: Selector!) -> Any? { original }
    }
}
