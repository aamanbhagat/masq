import Foundation

/// `3 profiles`, `1 profile`.
public func plural(_ n: Int, _ one: String, _ many: String? = nil) -> String {
    "\(n) \(n == 1 ? one : (many ?? one + "s"))"
}

// MARK: Proxies

/// A proxy address without its login: the kind of proxy and where it is.
public func proxyLabel(_ proxy: String) -> (scheme: String, host: String)? {
    let p = proxy.trimmed
    if p.isEmpty { return nil }
    if let u = URLComponents(string: p.contains("://") ? p : "http://" + p), let host = u.host, !host.isEmpty {
        return ((u.scheme ?? "http").uppercased(), u.port.map { "\(host):\($0)" } ?? host)
    }
    return ("Proxy", p.split(separator: "@").last.map(String.init) ?? p)
}

/// Where a sticky-session proxy login names its session (Oxylabs `sessid-…`, others `session-…`): the range of
/// the session ID within `proxy`. Only the user name is searched.
private func sessionRange(_ proxy: String) -> Range<String.Index>? {
    let from = proxy.range(of: "://")?.upperBound ?? proxy.startIndex
    guard let at = proxy.lastIndex(of: "@"), at > from else { return nil }
    let login = proxy[from..<at]
    let user = login.prefix { $0 != ":" }
    guard let m = try? #/(?:^|[-_])(?:sessid|session|sid)[-_]([A-Za-z0-9]+)/#.ignoresCase().firstMatch(in: user) else { return nil }
    return m.output.1.startIndex..<m.output.1.endIndex
}

public func hasProxySession(_ proxy: String) -> Bool { sessionRange(proxy.trimmed) != nil }

/// The same proxy with a fresh session ID of the same length and kind, so the provider gives it a new exit.
public func withNewProxySession(_ proxy: String) -> String {
    var p = proxy.trimmed
    guard let range = sessionRange(p) else { return proxy }
    let old = p[range]
    let digits = old.allSatisfy(\.isNumber)
    let chars = Array(digits ? "0123456789" : "abcdefghijklmnopqrstuvwxyz0123456789")
    var id = (0..<old.count).map { _ in chars.randomElement()! }
    if digits, id.first == "0" { id[0] = "1" }
    p.replaceSubrange(range, with: String(id))
    return p
}

// MARK: Dates

private let isoFractional: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
}()
private let isoPlain = ISO8601DateFormatter()

/// A date the core sent (RFC 3339, with or without fractions of a second).
public func parseDate(_ iso: String?) -> Date? {
    guard let iso else { return nil }
    return isoFractional.date(from: iso) ?? isoPlain.date(from: iso)
}

public func isoString(_ date: Date) -> String { isoPlain.string(from: date) }

/// `just now`, `5 minutes ago`, `2 days ago`.
public func timeAgo(_ iso: String?, now: Date = Date()) -> String? {
    guard let then = parseDate(iso) else { return nil }
    let s = now.timeIntervalSince(then)
    if s < 60 { return "just now" }
    let units: [(Double, String)] = [(60, "minute"), (3600, "hour"), (86400, "day"), (604800, "week"), (2629800, "month"), (31557600, "year")]
    let (div, name) = units.last { s >= $0.0 } ?? units[0]
    return "\(plural(Int(s / div), name)) ago"
}

// MARK: License keys

/// `cb_1097…8ebb`, the same masking the core uses.
public func maskKey(_ key: String) -> String {
    key.count <= 12 ? String(repeating: "•", count: max(4, key.count)) : "\(key.prefix(7))…\(key.suffix(4))"
}

public struct KeyUsage: Hashable, Sendable {
    public var total: Int
    public var valid: Int
    /// How many browsers the valid keys admit at once (Clearcote plans admit several per key).
    public var capacity: Int
    public var used: Int
    public var free: Int { max(0, capacity - used) }
}

/// CloakBrowser keys: how many are usable and how many browsers hold one right now.
public func keyUsage(_ info: RuntimeInfo?, statuses: [String: StatusInfo]) -> KeyUsage? {
    guard let licenses = info?.licenses else { return nil }
    let valid = licenses.filter { $0.valid != false }.count      // a key that couldn't be checked stays usable, as in the core
    // Clearcote browsers hold Clearcote keys, which have their own pool.
    let used = statuses.values.filter { $0.status.isActive && $0.licenseKey.map { !$0.hasPrefix("cc_lic") } == true }.count
    return KeyUsage(total: licenses.count, valid: valid, capacity: valid, used: used)
}

/// Clearcote seats: what the valid keys admit, less the Clearcote profiles open here.
public func clearcoteUsage(_ info: RuntimeInfo?, statuses: [String: StatusInfo], profiles: [Profile]) -> KeyUsage? {
    guard let licenses = info?.clearcoteLicenses else { return nil }
    let valid = licenses.filter { $0.valid != false }
    let capacity = valid.reduce(0) { $0 + ($1.limit ?? ($1.valid == true ? 1000 : 1)) }
    let ids = Set(profiles.filter { $0.engine == .clearcote }.map(\.id))
    let used = statuses.values.filter { ids.contains($0.id) && $0.status.isActive }.count
    return KeyUsage(total: licenses.count, valid: valid.count, capacity: capacity, used: used)
}

// MARK: Browser updates

/// What the update check at start did, as lines for a notice: updates installed, and checks that failed.
public func updateNotice(_ updates: JSONValue) -> (text: String, isError: Bool)? {
    if let error = updates["error"]?.string { return ("Couldn't check for browser updates: \(error)", true) }
    let items = [("CloakBrowser wrapper", "cloak_wrapper"), ("Clearcote SDK", "clearcote_sdk")] + Engine.allCases.map { ($0.name, $0.rawValue) }
    var done: [String] = [], failed: [String] = []
    for (name, key) in items {
        guard let u = updates[key] else { continue }
        if u["status"]?.string == "updated" { done.append("\(name) updated to \(u["version"].text).") }
        if u["status"]?.string == "failed" { failed.append("\(name): \(u["message"].text)") }
    }
    if done.isEmpty && failed.isEmpty { return nil }
    return ((done + failed).joined(separator: "\n"), !failed.isEmpty)
}

// MARK: Tables and schedules

/// Splits pasted spreadsheet or CSV text into rows of cells.
public func parseTable(_ text: String) -> [[String]] {
    let sep: Character = text.contains("\t") ? "\t" : ","
    var rows: [[String]] = [], row: [String] = [], cell = "", quoted = false
    let chars = Array(text)
    func endRow() {
        row.append(cell); cell = ""
        if row.contains(where: { !$0.trimmed.isEmpty }) { rows.append(row) }
        row = []
    }
    var i = 0
    while i < chars.count {
        let c = chars[i]
        if quoted {
            if c == "\"", i + 1 < chars.count, chars[i + 1] == "\"" { cell.append("\""); i += 1 }
            else if c == "\"" { quoted = false }
            else { cell.append(c) }
        } else if c == "\"", cell.isEmpty { quoted = true }
        else if c == sep { row.append(cell); cell = "" }
        else if c == "\n" || c == "\r" || c == "\r\n" { endRow() }
        else { cell.append(c) }
        i += 1
    }
    endRow()
    return rows
}

public let weekdayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

/// A day and time the way this Mac shows them: `Tue, Dec 1 at 9:00 AM`.
public func whenText(_ iso: String?) -> String? {
    parseDate(iso)?.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().hour().minute())
}

public func ruleText(_ rule: Rule) -> String {
    switch rule {
    case .once(let at): "Once, \(whenText(at) ?? at)"
    case .every(let minutes): "Every \(minutes >= 120 && minutes % 60 == 0 ? "\(minutes / 60) hours" : plural(minutes, "minute"))"
    case .daily(let time, let days): "\(days.isEmpty || days.count == 7 ? "Every day" : days.map { weekdayNames[$0 % 7] }.joined(separator: ", ")) at \(time)"
    }
}
