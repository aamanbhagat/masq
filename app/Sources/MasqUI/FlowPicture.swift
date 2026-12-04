import AppKit
import MasqKit
import SwiftUI

/// Pictures come as base64 text in a step; decoding one on every redraw would be wasted work.
@MainActor private let decoded = NSCache<NSString, NSImage>()
@MainActor func pictureImage(_ base64: String?) -> NSImage? {
    guard let base64, !base64.isEmpty else { return nil }
    if let hit = decoded.object(forKey: base64 as NSString) { return hit }
    guard let data = Data(base64Encoded: base64), let image = NSImage(data: data) else { return nil }
    decoded.setObject(image, forKey: base64 as NSString)
    return image
}

/// A step's picture: taken by clicking the element in an open browser or chosen from a file; where to press on it;
/// how closely the page must match; and, when several places look alike, which one a run uses.
struct PictureEditor: View {
    @Environment(AppModel.self) private var model
    @Binding var value: JSONValue?
    var onRemove: (() -> Void)?
    @State private var tested: ElementTest?
    @State private var testing = false

    var body: some View {
        let flows = model.flows
        let pic = StepPicture(value)
        let set: ((inout StepPicture) -> Void) -> Void = { change in var p = pic; change(&p); value = p.json }
        VStack(alignment: .leading, spacing: 8) {
            if pic.isEmpty {
                Text("No picture yet. Take one by clicking the element in an open browser, or choose a screenshot of it.")
                    .font(.callout).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true)
            } else {
                PressPoint(picture: pic) { at in set { $0.point = at } }
                HStack(spacing: 8) {
                    Text(pic.point == nil ? "Presses near the middle. Click the picture to choose the spot." : "Presses where the cross is.")
                        .font(.caption).foregroundStyle(Paint.text2).fixedSize(horizontal: false, vertical: true)
                    if pic.point != nil { Button("Use the Middle") { set { $0.point = nil } }.buttonStyle(.textLink).font(.caption) }
                }
            }
            FlowLayout(spacing: 10, lineSpacing: 4) {
                take(flows, pic, set)
                Button(pic.isEmpty ? "Choose File…" : "Choose Another File…") {
                    guard let path = askOpenPaths(types: ["png", "jpg", "jpeg", "heic", "tiff", "gif", "bmp", "webp"]).first else { return }
                    do { let got = try StepPicture.from(file: URL(fileURLWithPath: path)); set { $0.replace(with: got) } }
                    catch { flows.notify(error.localizedDescription, error: true) }
                }
                if !pic.isEmpty { test(flows, pic) }
                if let onRemove { Button("Remove Picture", action: onRemove) }
            }
            .buttonStyle(.textLink).font(.callout)
            if !pic.isEmpty {
                HStack(spacing: 8) {
                    ChoiceDropdown("Must match", selection: Binding(get: { pic.match }, set: { m in set { $0.match = m } }),
                                   choices: StepPicture.matches.map { Choice($0.value, $0.label) }, width: 128)
                        .help("How alike the page must look. Roughly also finds it when the page draws it a little differently (another size of text, a hover colour).")
                    Text("If several look alike, use number").font(.callout).foregroundStyle(Paint.text2)
                    TextField("Number", text: Binding(get: { pic.nth.map(String.init) ?? "" }, set: { t in set { $0.nth = Int(t.filter(\.isNumber)) } }), prompt: Text("1"))
                        .labelsHidden().frame(width: 44)
                }
            }
            if let tested {
                TestVerdict(test: tested)
                MatchChooser(test: tested) { n in set { $0.nth = n }; self.tested?.chosen = n }
            }
        }
        .onChange(of: pic.png) { tested = nil }
    }

    private func look(_ flows: FlowModel, _ pic: StepPicture, in id: String) async {
        testing = true
        tested = await flows.testElement(["by": [["image": pic.json]]], in: id)
        testing = false
    }

    /// Taking the picture by clicking the element in an open browser; then it is looked for on that page at once,
    /// so several look-alikes are found (and the choice of which one asked for) before any run.
    @ViewBuilder private func take(_ flows: FlowModel, _ pic: StepPicture, _ set: @escaping ((inout StepPicture) -> Void) -> Void) -> some View {
        let open = flows.pickers
        let choose: (String) -> Void = { id in
            Task {
                guard let got = await flows.pickElement(in: id, image: true) else { return }
                var next = pic
                next.replace(with: got)
                value = next.json
                await look(flows, next, in: id)
            }
        }
        let label = pic.isEmpty ? "Take in" : "Take Again in"
        if flows.picking != nil {
            HStack(spacing: 5) {
                ProgressView().controlSize(.small)
                Text("Click the element in the browser…")
                Button("Cancel") { flows.cancelPick() }
            }
        } else if open.count == 1 {
            Button("\(label) \(open[0].name)", systemImage: "camera.viewfinder") { choose(open[0].id) }
                .help("Click the element in \(open[0].name)'s window; Masq keeps a picture of it as the page shows it now.")
        } else if open.count > 1 {
            Menu {
                ForEach(open) { p in Button(p.name) { choose(p.id) } }
            } label: {
                Label("\(label) a Browser", systemImage: "camera.viewfinder").foregroundStyle(Paint.accentText).contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        } else {
            Text("Open a profile to take it by clicking").foregroundStyle(Paint.text3)
                .help("Open a Chromium-based profile and go to the page; then click the element there and Masq keeps its picture.")
        }
    }

    @ViewBuilder private func test(_ flows: FlowModel, _ pic: StepPicture) -> some View {
        let open = flows.openProfiles
        if testing {
            ProgressView().controlSize(.small)
        } else if open.count == 1 {
            Button("Find in \(open[0].name)", systemImage: "checkmark.circle") { Task { await look(flows, pic, in: open[0].id) } }
                .help("Looks for the picture in \(open[0].name)'s window and shows every place that matches. Nothing is clicked.")
        } else if open.count > 1 {
            Menu {
                ForEach(open) { p in Button(p.name) { Task { await look(flows, pic, in: p.id) } } }
            } label: {
                Label("Find in a Browser", systemImage: "checkmark.circle").foregroundStyle(Paint.accentText).contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        }
    }
}

/// The picture, drawn as the page shows it (shrunk to fit), with a cross where a press lands. Clicking moves the cross.
private struct PressPoint: View {
    var picture: StepPicture
    var choose: (CGPoint) -> Void

    var body: some View {
        let size = picture.size
        let fit = size.width > 0 && size.height > 0 ? min(1, 300 / size.width, 150 / size.height) * (max(size.width, size.height) < 40 ? 2 : 1) : 1
        let shown = CGSize(width: max(8, size.width * fit), height: max(8, size.height * fit))
        ZStack(alignment: .topLeading) {
            if let image = pictureImage(picture.object["png"]?.string) {
                Image(nsImage: image).resizable().interpolation(.high).frame(width: shown.width, height: shown.height)
            }
            if let at = picture.point {
                ZStack {
                    Cross().stroke(.white, lineWidth: 4)
                    Cross().stroke(Paint.accent, lineWidth: 2)
                }
                .frame(width: 17, height: 17)
                    .position(x: at.x * shown.width, y: at.y * shown.height)
            }
        }
        .frame(width: shown.width, height: shown.height)
        .overlay(RoundedRectangle(cornerRadius: 3).stroke(Paint.lineStrong))
        .contentShape(Rectangle())
        .onTapGesture(coordinateSpace: .local) { loc in choose(CGPoint(x: loc.x / shown.width, y: loc.y / shown.height)) }
        .help("Click where a press should land on it")
        .accessibilityLabel("The step's picture")
    }
}

private struct Cross: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: r.midX, y: r.minY)); p.addLine(to: CGPoint(x: r.midX, y: r.maxY))
        p.move(to: CGPoint(x: r.minX, y: r.midY)); p.addLine(to: CGPoint(x: r.maxX, y: r.midY))
        return p
    }
}

/// What a Test or Find found, in a sentence.
struct TestVerdict: View {
    var test: ElementTest
    var body: some View {
        let verdict = test.verdict
        Label(verdict.text, systemImage: verdict.level == .good ? "checkmark.circle.fill" : verdict.level == .bad ? "xmark.circle.fill" : "exclamationmark.circle.fill")
            .font(.callout).foregroundStyle(verdict.level == .good ? Paint.good : verdict.level == .bad ? Paint.bad : Paint.warn)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The window as the picture was looked for in it, every match outlined and numbered in reading order. With more
/// than one, clicking a match makes it the one a run uses.
struct MatchChooser: View {
    var test: ElementTest
    var choose: (Int) -> Void

    var body: some View {
        if test.picture == true, let image = pictureImage(test.shot), let view = test.view, view.count == 2, view[0] > 0 {
            let boxes = test.boxes ?? []
            let width = min(300.0, view[0]), k = width / view[0]
            let chosen = test.chosen ?? 1
            VStack(alignment: .leading, spacing: 4) {
                ZStack(alignment: .topLeading) {
                    Image(nsImage: image).resizable().interpolation(.medium).frame(width: width, height: view[1] * k)
                    ForEach(Array(boxes.enumerated()), id: \.offset) { i, b in
                        let on = i + 1 == chosen
                        let frame = CGRect(x: b[0] * k, y: b[1] * k, width: max(6, b[2] * k), height: max(6, b[3] * k))
                        Button { choose(i + 1) } label: {
                            RoundedRectangle(cornerRadius: 2).fill(on ? Paint.accent.opacity(0.28) : .clear)
                                .overlay(RoundedRectangle(cornerRadius: 2).stroke(on ? Paint.accent : Paint.warn, lineWidth: on ? 2 : 1.5))
                                .overlay(alignment: .topLeading) {
                                    Text(verbatim: "\(i + 1)").font(.system(size: 9, weight: .bold)).foregroundStyle(.white)
                                        .padding(.horizontal, 3).background(on ? Paint.accent : Paint.warn, in: RoundedRectangle(cornerRadius: 2))
                                        .offset(x: -2, y: -11).fixedSize()
                                }
                                .frame(width: frame.width, height: frame.height).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).position(x: frame.midX, y: frame.midY)
                        .help(boxes.count > 1 ? "Use number \(i + 1)" : "The place that matches").accessibilityLabel("Match number \(i + 1)\(on ? ", chosen" : "")")
                    }
                }
                .frame(width: width, height: view[1] * k).clipShape(RoundedRectangle(cornerRadius: 4))
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(Paint.line))
                if boxes.count > 1 {
                    Text("Numbered in reading order: rows from the top, left to right in a row.").font(.caption).foregroundStyle(Paint.text3)
                }
            }
        }
    }
}
