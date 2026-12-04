import Foundation
import Testing
@testable import MasqKit

@Suite struct ScraperTests {
    @Test func aNewScraperIsAFlowWithOneScrapeStep() throws {
        var flow = Flow.newScraper(name: "Shop")
        #expect(flow.isScraper && flow.steps.count == 1 && flow.steps[0].type == "scrape" && flow.outputs == ["scrape"])
        var spec = flow.scraper
        spec.urls = "shop.test/list?page={1-5}\nshop.test/other"
        spec.items = ".card"
        spec.fields = [ScrapeField(name: "title", sel: "h3"), ScrapeField(name: "link", sel: "a", take: "link")]
        spec.follow.field = "link"
        spec.output.formats = ["csv", "jsonl"]
        let id = flow.steps[0].id
        flow.scraper = spec
        #expect(flow.steps.count == 1 && flow.steps[0].id == id, "the step keeps its id")
        #expect(flow.scraper == spec)
        #expect(spec.addressCount == 6)
        #expect(spec.columns == ["title", "link"])

        // What the runner reads: its own key names, through a save and a load.
        let wire = try JSONValue(encoding: flow)
        #expect(wire["kind"]?.string == "scraper")
        let p = wire["steps"]?.array?.first?["p"]
        #expect(p?["follow"]?["field"]?.string == "link" && p?["output"]?["formats"]?.array?.count == 2 && p?["max_pages"]?.int == 500)
        let back = try wire.decode(Flow.self)
        #expect(back == flow && back.scraper == spec)
    }

    @Test func aSetupWrittenByHandStillLoads() throws {
        let p = JSONValue(json: ##"{"urls": "a.test", "max_pages": "40", "next": {"how": "click", "sel": "#next", "max": "7"}, "fields": [{"name": "x", "sel": ".x"}]}"##)!
        var flow = Flow(name: "Hand")
        flow.kind = Flow.scraperKind
        flow.steps = [Step(type: "scrape", p: p.object!)]
        let spec = flow.scraper
        #expect(spec.maxPages == 40 && spec.next.max == 7 && spec.next.how == "click" && spec.fields[0].take == "text" && !spec.fields[0].id.isEmpty)
        #expect(spec.output.formats == ["csv", "xlsx"] && spec.robots && spec.addressCount == 1)
        #expect(ScraperSpec().addressCount == 0)
        var file = spec
        file.urlsFile = "/tmp/list.csv"
        #expect(file.addressCount == nil)
    }

    @Test func aRunsSummaryIsRead() {
        let v = JSONValue(json: #"{"rows": 12, "new": 3, "pages": 2, "failed": 0, "files": ["/a/x.csv"], "folder": "/a"}"#)
        let s = ScrapeSummary(v)
        #expect(s?.rows == 12 && s?.new == 3 && s?.files == ["/a/x.csv"])
        #expect(ScrapeSummary(JSONValue(json: #"{"limit": 4}"#)) == nil)
    }
}
