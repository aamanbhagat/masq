import Foundation
import Testing
@testable import MasqKit

/// The Scraper action in a flow: every scraper setting as a step, or one value pulled out into a variable.
@Suite struct ScraperStepTests {
    let c = Catalog.shared

    @Test func theActionIsOfferedAndStartsOnThePageTheFlowIsOn() throws {
        let spec = try #require(c.spec("scrape"))
        #expect(spec.hidden != true && spec.label == "Scraper")
        let step = c.newStep("scrape")
        #expect(step.p["mode"]?.string == "rows" && step.p["rows_into"]?.string == "scraped")
        #expect(step.scraperSpec.source == "here" && step.scraperSpec.output.save == false)
        // A scraper made before this, whose step has no source, still scrapes its addresses and saves files.
        let old = try JSONValue.object(["urls": "https://a.test"]).decode(ScraperSpec.self)
        #expect(old.source == "urls" && old.output.save)
    }

    @Test func writingTheSetupKeepsTheStepsOtherSettings() {
        var step = c.newStep("scrape", ["rows_into": "items"])
        var s = step.scraperSpec
        s.items = ".card"
        s.fields = [ScrapeField(name: "title", sel: "h3")]
        step.scraperSpec = s
        #expect(step.p["rows_into"]?.string == "items" && step.p["mode"]?.string == "rows" && step.scraperSpec.items == ".card")
        #expect(c.summarize(step, flowName: { $0 }).map(\.text).joined() == "Scrape the page open now (1 field) into items")
    }

    @Test func eachModeShowsOnlyItsOwnFields() throws {
        let spec = try #require(c.spec("scrape"))
        func shown(_ p: JSONObject) -> Set<String> { Set(spec.fields.filter { c.shows($0, in: spec, p) }.map(\.key)) }
        let rows = shown(["mode": "rows", "source": "here"])
        #expect(rows == ["mode", "source", "rows_into"])
        #expect(shown(["mode": "rows", "source": "urls"]).contains("urls"))
        let code = shown(["mode": "value", "from": "page", "find": "code"])
        #expect(code.isSuperset(of: ["from", "find", "digits", "letters", "near", "which", "look", "reload", "into", "missing"]))
        #expect(!code.contains("target") && !code.contains("pattern") && !code.contains("rows_into") && !code.contains("source"))
        #expect(shown(["mode": "value", "from": "element", "take": "attr"]).isSuperset(of: ["target", "take", "attr"]))
        #expect(!shown(["mode": "value", "from": "var"]).contains("reload"), "text in a variable isn't reloaded")
    }

    @Test func aValueStepSaysWhatItFindsAndWhereItGoes() {
        let step = c.newStep("scrape", ["mode": "value", "find": "code", "into": "otp"])
        #expect(c.summarize(step, flowName: { $0 }).map(\.text).joined() == "Find a code on the page into otp")
        #expect(c.missing(c.newStep("scrape", ["mode": "value"])) == ["Save into variable"])
        #expect(c.missing(c.newStep("scrape")).isEmpty)
    }
}
