import SwiftUI

/// What shows while browsers download: on a new Mac's first start, and after a license key is added. It covers the
/// window until they're there, then the app carries on as before.
struct SetupScreen: View {
    @Environment(AppModel.self) private var model
    var setup: FirstSetup

    var body: some View {
        let failed = setup.error != nil
        VStack(spacing: 20) {
            Image(systemName: failed ? "exclamationmark.triangle" : "arrow.down.circle")
                .font(.system(size: 24, weight: .medium))
                .foregroundStyle(failed ? Paint.bad : Paint.accentText)
                .frame(width: 56, height: 56)
                .background(failed ? Paint.badSoft : Paint.accentSoft, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
            VStack(spacing: 6) {
                Text(failed ? "The download stopped" : "Getting Masq ready").font(.system(size: 18, weight: .semibold))
                Text(failed
                     ? "Masq couldn't finish downloading its browsers. Check the internet connection and try again: it carries on where it stopped. Or continue now, and each browser downloads the first time a profile uses it."
                     : "Please wait while Masq downloads the browsers it needs. Each one downloads only once.")
                    .foregroundStyle(Paint.text2).multilineTextAlignment(.center).frame(maxWidth: 440)
            }
            VStack(spacing: 8) {
                Text(stage).font(.system(size: 12, weight: .medium)).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Bar(fraction: fraction, fill: failed ? Paint.bad : Paint.accent)
                HStack {
                    Text(fraction, format: .percent.precision(.fractionLength(0)))
                    Spacer()
                    Text("\(Int(setup.done / 1_000_000)) of \(setup.estimated ? "about " : "")\(Int(setup.total / 1_000_000)) MB")
                }
                .font(.system(size: 12)).monospacedDigit().foregroundStyle(Paint.text2)
            }
            .frame(width: 400)
            if let error = setup.error {
                Text(verbatim: error).font(.system(size: 12)).foregroundStyle(Paint.bad).textSelection(.enabled)
                    .multilineTextAlignment(.center).frame(maxWidth: 440)
                HStack(spacing: 8) {
                    Button("Continue Without") { model.firstSetup = nil }.buttonStyle(.secondary)
                        .help("Use Masq now; each browser downloads the first time a profile uses it")
                    Button("Try Again") { Task { await model.prepare() } }.buttonStyle(.primary)
                        .help("Carry on downloading where it stopped")
                }
            }
        }
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // Dragging it moves the window, as a title bar would, and nothing behind it takes a click.
        .background { ZStack { Paint.canvas; WindowDrag() } }
        .ignoresSafeArea()   // over the title bar's strip too
    }

    private var fraction: Double { setup.total > 0 ? min(setup.done / setup.total, 1) : 0 }

    private var stage: String {
        if setup.error != nil { return "Stopped" }
        if setup.done >= setup.total { return "Checking and unpacking" }
        return setup.labels.isEmpty ? "Downloading" : "Downloading " + setup.labels.formatted(.list(type: .and))
    }
}

/// A progress bar in the app's colours (the system one turns grey whenever the window isn't in front).
private struct Bar: View {
    var fraction: Double
    var fill: Color

    var body: some View {
        Capsule().fill(Paint.line)
            .overlay(alignment: .leading) {
                GeometryReader { g in Capsule().fill(fill).frame(width: max(g.size.width * fraction, 6)) }
            }
            .frame(height: 6)
            .animation(.easeOut(duration: 0.4), value: fraction)
            .accessibilityElement()
            .accessibilityLabel("Download progress")
            .accessibilityValue(Text("\(Int(fraction * 100)) percent"))
    }
}
