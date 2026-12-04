import Foundation

// A scraper is a flow of kind "scraper" with one `scrape` step whose fields hold the whole setup (the runner's
// scrape.py reads them; its `problems` says what each must hold). Here is that setup as a typed value, how a
// flow holds it, and what the browser hands back while it is being set up.

/// Reads a value that may be stored as a number or as text (a flow file written by hand).
private extension KeyedDecodingContainer {
    func loose(_ key: Key, _ fallback: Int) -> Int {
        guard let v = try? decodeIfPresent(JSONValue.self, forKey: key) else { return fallback }
        return v.int ?? Int(v.text.trimmingCharacters(in: .whitespaces)) ?? fallback
    }
    func text(_ key: Key, _ fallback: String = "") -> String {
        guard let v = try? decodeIfPresent(JSONValue.self, forKey: key), !v.isNull else { return fallback }
        return v.text
    }
    func flag(_ key: Key, _ fallback: Bool) -> Bool { (try? decodeIfPresent(Bool.self, forKey: key)) ?? fallback }
}

/// One column: where it is inside an item (or on the page) and what to take from it.
public struct ScrapeField: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    /// A CSS selector, or an XPath starting with / or xpath=. Empty: the item itself.
    public var sel: String
    public var take: String            // text, html, attr, link, image, value, exists, count
    public var attr: String
    /// Every match, as a list, instead of the first.
    public var all: Bool
    public var number: Bool
    public var regex: String
    /// Lines of `this => that`.
    public var replace: String
    public var `default`: String
    /// Rows where this is empty are left out.
    public var required: Bool

    public init(name: String = "", sel: String = "", take: String = "text") {
        id = newStepID(); self.name = name; self.sel = sel; self.take = take
        attr = ""; all = false; number = false; regex = ""; replace = ""; self.default = ""; required = false
    }

    enum CodingKeys: String, CodingKey { case id, name, sel, take, attr, all, number, regex, replace, `default`, required }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.text(.id).isEmpty ? newStepID() : c.text(.id)
        name = c.text(.name); sel = c.text(.sel); take = c.text(.take, "text"); attr = c.text(.attr)
        all = c.flag(.all, false); number = c.flag(.number, false); regex = c.text(.regex); replace = c.text(.replace)
        self.default = c.text(.default); required = c.flag(.required, false)
    }

    public static let takes: [(String, String)] = [
        ("text", "Text"), ("link", "Link address"), ("image", "Image address"), ("attr", "An attribute"), ("html", "HTML"),
        ("value", "Field value"), ("exists", "Whether it is there"), ("count", "How many there are"),
    ]
}

public struct ScrapeNext: Codable, Hashable, Sendable {
    public var how: String             // none, click, more, scroll
    public var sel: String
    public var max: Int
    public init() { how = "none"; sel = ""; max = 20 }
    enum CodingKeys: String, CodingKey { case how, sel, max }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        how = c.text(.how, "none"); sel = c.text(.sel); max = c.loose(.max, 20)
    }
}

/// Open the link in each row and read more from that page.
public struct ScrapeFollow: Codable, Hashable, Sendable {
    public var field: String
    public var fields: [ScrapeField]
    public var page: [String]
    public var max: Int
    public init() { field = ""; fields = []; page = []; max = 0 }
    enum CodingKeys: String, CodingKey { case field, fields, page, max }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        field = c.text(.field); fields = (try? c.decodeIfPresent([ScrapeField].self, forKey: .fields)) ?? []
        page = (try? c.decodeIfPresent([String].self, forKey: .page)) ?? []; max = c.loose(.max, 0)
    }
}

/// Follow links from page to page across a site.
public struct ScrapeCrawl: Codable, Hashable, Sendable {
    public var on: Bool
    public var depth: Int
    public var match: String
    public var skip: String
    public var sameSite: Bool
    public init() { on = false; depth = 2; match = ""; skip = ""; sameSite = true }
    enum CodingKeys: String, CodingKey { case on, depth, match, skip, sameSite = "same_site" }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        on = c.flag(.on, false); depth = c.loose(.depth, 2); match = c.text(.match); skip = c.text(.skip); sameSite = c.flag(.sameSite, true)
    }
}

public struct ScrapeOutput: Codable, Hashable, Sendable {
    public var formats: [String]
    public var folder: String
    public var name: String
    public var exists: String          // new, replace, add
    public var images: Bool
    /// Off: the rows stay in the flow's variable and no file is written (a Scraper step in a flow).
    public var save: Bool
    public init() { formats = ["csv", "xlsx"]; folder = "~/Documents/Masq Scrapes"; name = "{scraper} {date} {time}"; exists = "new"; images = false; save = true }
    enum CodingKeys: String, CodingKey { case formats, folder, name, exists, images, save }
    public init(from decoder: Decoder) throws {
        let d = ScrapeOutput()
        let c = try decoder.container(keyedBy: CodingKeys.self)
        formats = (try? c.decodeIfPresent([String].self, forKey: .formats)) ?? d.formats
        folder = c.text(.folder, d.folder); name = c.text(.name, d.name); exists = c.text(.exists, d.exists); images = c.flag(.images, false)
        save = c.flag(.save, true)
    }

    public static let all: [(String, String)] = [
        ("csv", "CSV"), ("xlsx", "Excel"), ("json", "JSON"), ("jsonl", "JSON Lines"), ("xml", "XML"), ("html", "HTML table"), ("md", "Markdown"), ("sqlite", "SQLite"),
    ]
    public static let readable: Set<String> = ["csv", "xlsx", "json", "jsonl", "xml", "sqlite"]
}

public struct ScraperSpec: Codable, Hashable, Sendable {
    /// "urls": the addresses below. "here": the page a flow has open when its Scraper step comes.
    public var source: String
    public var urls: String
    public var urlsFile: String
    public var collect: String         // fields or page
    public var items: String
    public var fields: [ScrapeField]
    public var page: [String]
    public var files: [String]
    public var next: ScrapeNext
    public var follow: ScrapeFollow
    public var crawl: ScrapeCrawl
    public var waitFor: String
    public var wait: String
    public var pace: String
    public var timeout: Int
    public var maxPages: Int
    public var maxRows: Int
    public var retries: Int
    public var onError: String         // skip or stop
    public var robots: Bool
    public var split: Bool
    public var dedupe: String
    public var meta: Bool
    public var output: ScrapeOutput

    public init() {
        source = "urls"; urls = ""; urlsFile = ""; collect = "fields"; items = ""; fields = []; page = ["meta", "text"]; files = []
        next = ScrapeNext(); follow = ScrapeFollow(); crawl = ScrapeCrawl(); waitFor = ""; wait = ""; pace = "2-5"; timeout = 45
        maxPages = 500; maxRows = 0; retries = 2; onError = "skip"; robots = true; split = false; dedupe = ""; meta = true; output = ScrapeOutput()
    }

    enum CodingKeys: String, CodingKey {
        case source, urls, collect, items, fields, page, files, next, follow, crawl, wait, pace, timeout, retries, robots, split, dedupe, meta, output
        case urlsFile = "urls_file", waitFor = "wait_for", maxPages = "max_pages", maxRows = "max_rows", onError = "on_error"
    }

    public init(from decoder: Decoder) throws {
        let d = ScraperSpec()
        let c = try decoder.container(keyedBy: CodingKeys.self)
        source = c.text(.source) == "here" ? "here" : "urls"; urls = c.text(.urls); urlsFile = c.text(.urlsFile); collect = c.text(.collect, d.collect); items = c.text(.items)
        fields = (try? c.decodeIfPresent([ScrapeField].self, forKey: .fields)) ?? []
        page = (try? c.decodeIfPresent([String].self, forKey: .page)) ?? d.page
        files = (try? c.decodeIfPresent([String].self, forKey: .files)) ?? []
        next = (try? c.decodeIfPresent(ScrapeNext.self, forKey: .next)) ?? d.next
        follow = (try? c.decodeIfPresent(ScrapeFollow.self, forKey: .follow)) ?? d.follow
        crawl = (try? c.decodeIfPresent(ScrapeCrawl.self, forKey: .crawl)) ?? d.crawl
        waitFor = c.text(.waitFor); wait = c.text(.wait); pace = c.text(.pace, d.pace); timeout = c.loose(.timeout, d.timeout)
        maxPages = c.loose(.maxPages, d.maxPages); maxRows = c.loose(.maxRows, 0); retries = c.loose(.retries, d.retries)
        onError = c.text(.onError, d.onError); robots = c.flag(.robots, true); split = c.flag(.split, false); dedupe = c.text(.dedupe)
        meta = c.flag(.meta, true); output = (try? c.decodeIfPresent(ScrapeOutput.self, forKey: .output)) ?? d.output
    }

    /// What the whole page can give, as columns.
    public static let captures: [(String, String, String)] = [
        ("meta", "Title and description", "Title, description, main heading, canonical address, language, author, date, share image"),
        ("text", "Readable text", "The main text, without menus"),
        ("markdown", "Text as Markdown", "Headings, lists, links, tables and images kept"),
        ("headings", "Headings", "Every h1 to h4"),
        ("links", "Links", "Every link with its text, and whether it stays on the site"),
        ("images", "Images", "Every image with its alt text and size"),
        ("tables", "Tables", "Every table; each is also saved as a CSV file"),
        ("jsonld", "Structured data", "JSON-LD the page carries for search engines: products, articles, events"),
        ("contacts", "Emails, phones and social links", "Found in the text and in mailto and tel links"),
    ]
    public static let pageFiles: [(String, String)] = [("screenshot", "A picture of the whole page"), ("html", "The page's HTML"), ("markdown", "Markdown"), ("text", "Plain text")]

    /// How a Scraper step added to a flow starts: on the page the flow has open, keeping the rows in a variable.
    public static var inFlow: ScraperSpec {
        var s = ScraperSpec()
        s.source = "here"
        s.output.save = false
        s.output.formats = ["csv"]
        return s
    }

    /// The fields' names, in order: the columns of the rows.
    public var columns: [String] {
        if collect == "page" { return ["url"] }
        return fields.map(\.name).filter { !$0.isEmpty } + (follow.field.isEmpty ? [] : follow.fields.map(\.name).filter { !$0.isEmpty })
    }

    /// The most start addresses one scraper takes (the runner's own limit).
    public static let maxAddresses = 200_000

    /// The number of start addresses (ranges counted out), or nil when it can't be told before a run. Past
    /// `maxAddresses` it stops counting and says one more than that (the runner refuses so many).
    public var addressCount: Int? {
        if urls.contains("{{") || !urlsFile.trimmingCharacters(in: .whitespaces).isEmpty { return nil }
        let over = Self.maxAddresses + 1
        var n = 0
        for raw in urls.split(whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") { continue }
            var count = 1
            for m in line.matches(of: #/\{(\d+)-(\d+)(?::(\d+))?\}/#) {
                // Numbers too long for an Int are more addresses than can be run.
                guard let a = Int(m.output.1), let b = Int(m.output.2) else { return over }
                let step = Int(m.output.3 ?? "1") ?? 1
                if step < 1 { count = 0; break }      // the runner refuses a step of 0, so this line gives none
                let (span, wrapped) = (b - a).magnitude.quotientAndRemainder(dividingBy: UInt(step)).quotient.addingReportingOverflow(1)
                let (product, overflow) = count.multipliedReportingOverflow(by: Int(clamping: span))
                if wrapped || overflow || product > Self.maxAddresses { return over }
                count = product
            }
            n += count
            if n > Self.maxAddresses { return over }
        }
        return n
    }
}

public extension Flow {
    static let scraperKind = "scraper"
    var isScraper: Bool { kind == Flow.scraperKind }

    /// The setup, read from and written to the flow's one scrape step.
    var scraper: ScraperSpec {
        get { (try? JSONValue.object(steps.first { $0.type == "scrape" }?.p ?? [:]).decode(ScraperSpec.self)) ?? ScraperSpec() }
        set {
            let p = (try? JSONValue(encoding: newValue).object) ?? [:]
            let id = steps.first { $0.type == "scrape" }?.id ?? newStepID()
            steps = [Step(id: id, type: "scrape", p: p)]
        }
    }

    static func newScraper(name: String) -> Flow {
        var f = Flow(name: name)
        f.kind = scraperKind
        f.outputs = ["scrape"]
        f.scraper = ScraperSpec()
        return f
    }
}

public extension Step {
    /// A Scraper step's setup. Written back over the step's other settings (its mode, the variable it fills), which stay.
    var scraperSpec: ScraperSpec {
        get { (try? JSONValue.object(p).decode(ScraperSpec.self)) ?? ScraperSpec() }
        set {
            guard let fresh = (try? JSONValue(encoding: newValue))?.object else { return }
            for (k, v) in fresh.pairs { p[k] = v }
        }
    }
}

// MARK: What the browser hands back while a scraper is set up

public struct ScrapePicked: Decodable, Hashable, Sendable {
    public var selector: String?
    public var count: Int?
    /// For a field: in how many of the items it was found, of `items`.
    public var found: Int?
    public var items: Int?
    public var sample: String?
    public var name: String?
    public var take: String?
    /// "outside": the element isn't inside any of the items.
    public var error: String?
}

public struct ScrapeCandidate: Decodable, Hashable, Sendable {
    public var items: String
    public var count: Int
    public var fields: [ScrapeField]
    public var sample: String?
}

public struct ScrapeDetected: Decodable, Hashable, Sendable {
    public var url: String
    public var title: String
    public var found: [ScrapeCandidate]
}

public struct ScrapePreview: Decodable, Hashable, Sendable {
    public var url: String
    public var title: String
    public var rows: [JSONObject]
    public var items: Int
    /// Rows left after cleaning and required fields.
    public var kept: Int?
    /// For each field, in how many items it found something.
    public var found: [String: Int]
    public var error: String?
}

/// What a finished scrape reports (the `scrape` output of a run).
public struct ScrapeSummary: Hashable, Sendable {
    public var rows: Int
    public var new: Int?
    public var pages: Int
    public var failed: Int
    public var files: [String]
    public var folder: String
    public init?(_ v: JSONValue?) {
        guard let o = v?.object, let rows = o["rows"]?.int else { return nil }
        self.rows = rows
        new = o["new"]?.int
        pages = o["pages"]?.int ?? 0
        failed = o["failed"]?.int ?? 0
        files = o["files"]?.array?.compactMap(\.string) ?? []
        folder = o["folder"]?.string ?? ""
    }
}
