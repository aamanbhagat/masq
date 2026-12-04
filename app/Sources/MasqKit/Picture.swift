// A step's picture: how an element looks, for finding it on the screen when the page can't name it
// (runner/picture.py does the looking; this is the same JSON from the app's side).
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

public struct StepPicture: Hashable, Sendable {
    /// Largest side, in CSS pixels, the runner takes (a bigger picture is a section of the page, not an element).
    public static let maxSide = 800.0
    public static let matches: [(value: String, label: String)] = [("close", "Very closely"), ("normal", "Closely"), ("loose", "Roughly")]

    public var object: JSONObject
    public init(_ value: JSONValue? = nil) { object = value?.object ?? [:] }
    public var json: JSONValue { .object(object) }

    public var isEmpty: Bool { (object["png"]?.string ?? "").isEmpty }
    public var png: Data? { object["png"]?.string.flatMap { Data(base64Encoded: $0) } }
    /// Its size in CSS pixels, as the page shows it.
    public var size: CGSize { CGSize(width: object["w"]?.number ?? 0, height: object["h"]?.number ?? 0) }
    /// Where to press, as fractions of the picture from its top-left corner; nil means anywhere near the middle.
    public var point: CGPoint? {
        get {
            guard let a = object["point"]?.array, a.count == 2, let x = a[0].number, let y = a[1].number else { return nil }
            return CGPoint(x: x, y: y)
        }
        set {
            object["point"] = newValue.map { p in
                let r = { (v: CGFloat) in JSONValue.double((min(1, max(0, Double(v))) * 1000).rounded() / 1000) }
                return .array([r(p.x), r(p.y)])
            }
        }
    }
    /// Which of several look-alikes a run uses, from 1 in reading order; nil means the first.
    public var nth: Int? {
        get { object["nth"]?.int ?? Int(object["nth"].text) }
        set { object["nth"] = newValue.flatMap { $0 > 1 ? .int($0) : nil } }
    }
    public var match: String {
        get { object["match"]?.string ?? "normal" }
        set { object["match"] = newValue == "normal" ? nil : .string(newValue) }
    }

    /// A new picture drops the old one's press point and look-alike number (they were about the old picture) and
    /// keeps how closely to match.
    public mutating func replace(with taken: JSONValue) {
        let keep = match
        object = taken.object ?? [:]
        match = keep
    }

    public enum Problem: LocalizedError {
        case unreadable, tooSmall, tooBig(Int, Int)
        public var errorDescription: String? {
            switch self {
            case .unreadable: return "That file isn't a picture Masq can read. Use a PNG or JPEG screenshot."
            case .tooSmall: return "That picture is too small to look for (under 4 pixels)."
            case .tooBig(let w, let h): return "That picture is \(w) × \(h) pixels on the page; use one at most \(Int(StepPicture.maxSide)) on each side, cropped to just the element."
            }
        }
    }

    /// A picture file as a step's picture: re-saved as PNG, with its scale read from the file's own resolution
    /// (a Mac screenshot is 144 dpi, two pixels per point), so it is looked for at the size the page shows it.
    public static func from(file url: URL) throws -> JSONValue {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw Problem.unreadable }
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:]
        let dpi = (props[kCGImagePropertyDPIWidth] as? Double).flatMap { $0 > 0 ? $0 : nil } ?? 72
        // 72 dpi is one pixel per point on a Mac, 144 two. 96 dpi is what Windows writes for its ordinary 100% screen:
        // one pixel per point too, not 1.33.
        let scale = abs(dpi - 96) < 1 ? 1 : max(1, (dpi / 72 * 100).rounded() / 100)
        let w = (Double(image.width) / scale).rounded(), h = (Double(image.height) / scale).rounded()
        if w < 4 || h < 4 { throw Problem.tooSmall }
        if max(w, h) > maxSide { throw Problem.tooBig(Int(w), Int(h)) }
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { throw Problem.unreadable }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { throw Problem.unreadable }
        return ["png": .string((data as Data).base64EncodedString()), "scale": .double(scale), "w": .int(Int(w)), "h": .int(Int(h))]
    }
}
