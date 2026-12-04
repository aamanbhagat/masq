import MasqKit
import SwiftUI

private let warmupRules = "Warm-up browses like a person: it searches local trending topics, reads articles at a natural pace, watches some videos and comes back to sites it saw before. It never solves CAPTCHAs or bot checks (it leaves those sites), never clicks ads, and never logs in, signs up, fills in forms or buys anything."

private let logLabels: [String: String] = [
    "plan": "Planned", "start": "Session started", "consent": "Accepted cookies", "done": "Session ended", "search": "Searched", "visit": "Visited",
    "read": "Read", "video": "Watched", "revisit": "Returned to", "target": "Visited (logged out)", "refused": "Refused by site",
    "challenge": "Skipped a bot check", "ip": "IP changed", "error": "Problem",
]

/// A time in a profile's own time zone (or this Mac's): `Tue 9:30 AM`.
private func timeText(_ iso: String, zone: String? = nil, day: Bool = true) -> String {
    guard let date = parseDate(iso) else { return iso }
    var style = Date.FormatStyle().hour().minute()
    if day { style = style.weekday(.abbreviated) }
    if let zone, let tz = TimeZone(identifier: zone) { style.timeZone = tz }
    return date.formatted(style)
}

private func host(_ url: String?) -> String {
    guard let url else { return "" }
    let h = URL(string: url)?.host ?? url
    return h.hasPrefix("www.") ? String(h.dropFirst(4)) : h
}

private func capitalized(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }

/// How long a warm-up lasts and which sites it should visit; shared by the profile's tab and the sheet for several profiles.
struct WarmupOptions: View {
    @Binding var days: Int
    @Binding var targets: [String]

    var body: some View {
        Panel {
            LabeledContent {
                Segmented(selection: $days, options: [3, 5, 7].map { ($0, "\($0) days") }).frame(width: 220)
            } label: {
                Explained("Length", "Sessions happen at the profile's local hours, 1 to 3 a day, with the odd day off.")
            }
        }
        Panel("Sites to visit", note: "Optional. Visited logged out from day 3, for example the platform you'll use the profile on.") {
            StringListEditor(values: $targets, placeholder: "https://example.com", addLabel: "Add Site")
        }
    }
}

/// A profile's Warm-up tab: start one, or follow the one that's planned.
struct WarmupTab: View {
    @Environment(AppModel.self) private var model
    var profile: Profile
    var warmup: Warmup?
    @State private var days = 5
    @State private var targets: [String] = []
    @State private var busy = false

    private func act(_ done: String? = nil, _ work: @escaping () async throws -> Void) {
        busy = true
        Task {
            if await model.attempt(work), let done { model.notify(done) }
            busy = false
        }
    }

    private func start() {
        act("Warm-up planned") {
            if warmup != nil { try await model.api.warmupDelete(profile.id) }
            if let failed = try await model.api.warmupStart([profile.id], days: days, targets: targets).first { throw CoreError(failed.error) }
        }
    }

    var body: some View {
        // The plan fixes the exit IP, time zone and language of the profile as saved: edits not saved yet would be left out.
        let unsaved = model.draft?.id == profile.id && model.draft?.isDirty == true
        if let w = warmup { following(w) } else {
            WarmupOptions(days: $days, targets: $targets)
            Panel(footer: "Builds ordinary browsing history and cookies over a few days, so the profile doesn't look brand new. \(warmupRules)") {
                LabeledContent {
                    Button(busy ? "Planning…" : "Start Warm-up", systemImage: "flame", action: start).buttonStyle(.primary).disabled(busy || unsaved)
                        .help(unsaved ? "Save your changes first" : "Plan the warm-up and start it")
                } label: {
                    Text("Warm up this profile")
                    Text(unsaved ? "Save your changes first: the warm-up uses the profile as saved."
                         : profile.proxy.trimmed.isEmpty ? "No proxy set: the warm-up uses your own IP." : "Uses this profile's proxy, time zone and language.")
                }
            }
        }
    }

    @ViewBuilder private func following(_ w: Warmup) -> some View {
        let done = w.sessions.filter { $0.state == .done }.count
        let over = w.sessions.filter { $0.state != .pending && $0.state != .running }.count
        let next = w.next
        let running = next?.state == .running
        let id = profile.id
        Panel {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Image(systemName: "flame.fill").foregroundStyle(w.state == .active ? Paint.warn : Paint.text3)
                    Text(running ? "Session running now" : w.state.label).font(.system(size: 14, weight: .semibold))
                    Spacer()
                    if w.state == .active, !running, next != nil {
                        Button("Run Next Now", systemImage: "forward.end") { act("The next session starts within half a minute") { try await model.api.warmupRunNow(id) } }
                    }
                    if w.state == .active { Button("Pause", systemImage: "pause") { act { try await model.api.warmupPause(id) } } }
                    if w.state == .paused { Button("Resume", systemImage: "play") { act { try await model.api.warmupResume(id) } } }
                    if w.isOpen { Button("Stop", systemImage: "stop", role: .destructive) { act("Warm-up stopped") { try await model.api.warmupStop(id) } } }
                }
                .disabled(busy).controlSize(.small)
                Text(w.isOpen ? "Day \(next?.day ?? w.sessions.map(\.day).max() ?? w.days) of \(w.days). \(done) of \(w.sessions.count) sessions done." : "\(done) of \(w.sessions.count) sessions done.")
                Text(persona(w)).font(.callout).foregroundStyle(Paint.text2)
                GeometryReader { geo in
                    Capsule().fill(Paint.hover)
                    Capsule().fill(w.state == .active ? Paint.warn : Paint.text3).frame(width: geo.size.width * CGFloat(over) / CGFloat(max(1, w.sessions.count)))
                }
                .frame(height: 5).padding(.top, 2)
                .accessibilityLabel("Warm-up progress").accessibilityValue("\(over) of \(w.sessions.count) sessions")
            }
            if let next, w.state == .active, !running {
                Text("Next session \(timeText(next.at, zone: w.timezone)) their time (\(timeText(next.at)) yours), about \(Int(next.minutes.rounded())) minutes.\(next.note.map { " \(capitalized($0))." } ?? "")")
            }
            if let reason = w.reason, w.state == .paused { InlineNotice(.caution, reason) }
            if w.state == .done { InlineNotice(.success, "Finished. The profile is tagged “Warmed”.") }
            if !w.isOpen {
                LabeledContent("Warm up again with a new schedule.") {
                    Button("New Warm-up", systemImage: "arrow.counterclockwise") { act { try await model.api.warmupDelete(id) } }.disabled(busy)
                }
            }
        }

        Panel("Schedule", note: "Times in \(w.timezone).") {
            ForEach(numbered(w.sessions), id: \.id) { row in
                let s = row.value
                HStack(spacing: 14) {
                    Text("Day \(s.day)").foregroundStyle(Paint.text2).frame(width: 46, alignment: .leading)
                    Text(timeText(s.at, zone: w.timezone)).frame(width: 96, alignment: .leading)
                    Text("\(Int(s.minutes.rounded())) min").foregroundStyle(Paint.text2).frame(width: 52, alignment: .leading)
                    Text(s.state.label).foregroundStyle(tone(s.state)).frame(width: 96, alignment: .leading)
                    Text(s.note.map(capitalized) ?? "").font(.callout).foregroundStyle(Paint.text2).lineLimit(1).help(s.note ?? "")
                    Spacer(minLength: 0)
                }
            }
        }

        Panel("Activity", note: w.log.isEmpty ? "Appears once the first session runs." : "Most recent first.") {
            if w.log.isEmpty { Text("Nothing yet.").foregroundStyle(Paint.text2) }
            ForEach(numbered(w.log.reversed().prefix(150)), id: \.id) { row in
                let e = row.value
                let what = [e.title, e.detail].compactMap { $0 }.first { !$0.isEmpty } ?? host(e.url)
                let bad = ["refused", "challenge", "error", "ip"].contains(e.kind)
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(timeText(e.t, day: false)).font(.callout).foregroundStyle(Paint.text3).frame(width: 64, alignment: .leading)
                    Text(logLabels[e.kind] ?? capitalized(e.kind)).font(.callout).foregroundStyle(bad ? Paint.warn : Paint.text2).frame(width: 130, alignment: .leading)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(what).lineLimit(1).help(what)
                        if e.title?.isEmpty == false, e.url != nil || e.detail?.isEmpty == false {
                            Text([host(e.url), e.detail ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")).font(.callout).foregroundStyle(Paint.text2).lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
    }

    private func persona(_ w: Warmup) -> String {
        var text = "\(w.timezone) time, \(w.locale)\(w.ip.map { ", exit IP \($0)" } ?? "")."
        if let wpm = w.persona.wpm, wpm > 0 {
            let when = w.persona.chronotype == "evening" ? "in the evening" : w.persona.chronotype == "morning" ? "in the morning" : "during the day"
            text += " Reads about \(Int(wpm.rounded())) words a minute, mostly \(when)."
        }
        return text
    }

    private func tone(_ state: WarmupSession.State) -> Color {
        switch state {
        case .done: Paint.good
        case .running: Paint.accentText
        case .failed: Paint.bad
        case .missed: Paint.text3
        case .pending: Paint.text
        }
    }
}

/// Starts a warm-up for several profiles at once.
struct BulkWarmupSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var profiles: [Profile]
    @State private var days = 5
    @State private var targets: [String] = []
    @State private var busy = false

    private func start() {
        busy = true
        Task {
            do {
                let errors = try await model.api.warmupStart(profiles.map(\.id), days: days, targets: targets)
                let ok = profiles.count - errors.count
                let lines = (ok > 0 ? ["Planned warm-ups for \(plural(ok, "profile"))."] : []) + errors.map { "\(model.name($0.id)): \($0.error)" }
                model.notify(lines.joined(separator: "\n"), error: !errors.isEmpty)
                dismiss()
            } catch {
                model.notify(error.localizedDescription, error: true)
                busy = false
            }
        }
    }

    var body: some View {
        SheetLayout(title: "Warm up \(plural(profiles.count, "profile"))", message: "Each gets its own schedule in its own local time, and uses a license key only while a session runs.", width: 540) {
            WarmupOptions(days: $days, targets: $targets)
            Text(warmupRules).font(.callout).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true)
        } actions: {
            Spacer()
            Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
            Button(busy ? "Planning…" : "Start Warm-ups", action: start).buttonStyle(.primary).keyboardShortcut(.defaultAction).disabled(busy)
        }
    }
}
