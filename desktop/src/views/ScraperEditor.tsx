// Port of MasqUI/ScraperEditor.swift. Scrapers: the list of them, and one scraper's page: what to scrape and how on the
// left, trying it on an open page on the right. A scraper is a flow (see kit/scraper.ts), so its runs, schedules and
// run history are the flows' own.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { filesExist, makeFolder } from "../app/files";
import { fileManager, openFile, revealFile, shortcut, swallowSecondClick } from "../native";
import {
  BackButton, Button, Check, Chip, ChoiceDropdown, ControlSize, Dropdown, EmptyState, Explained, FormPage, Icon, InlineNotice, Input, InputBox,
  Menu, Paint, Panel, Pill, Row, SaveBar, Segmented, Spacer, Switch, TabStrip, TextArea, TopBar, askOpenPaths, useContextMenu,
  type MenuEntry,
} from "../ui";
import { errorText, plural } from "../kit/format";
import { textOf } from "../kit/json";
import {
  flowIsScraper, flowScraper, newScrapeField, scrapeFieldTakes, scrapeOutputAll, scraperAddressCount, scraperCaptures, scraperMaxAddresses, scraperPageFiles,
  scrapeSummary, type ScrapeField, type ScrapeOutput, type ScrapePicked, type ScrapePreview, type ScraperSpec, type ScrapeSummary,
} from "../kit/scraper";
import type { Flow } from "../kit/flowTree";
import type { FlowModel, FlowTab } from "../app/FlowModel";
import { commitEditing } from "../app/AppModel";
import { StepIcon } from "./FlowEditor";
import { RunLog, RunStrip, RunsTab, ScheduleTab } from "./FlowRun";
import { FlowLayout } from "./ProfileEditor";
import "./ScraperEditor.css";
import { ProgressView } from "../ui";

export function formatNames(formats: string[]): string {
  const names = scrapeOutputAll.filter(([k]) => formats.includes(k)).map(([, name]) => name);
  return names.length === 0 ? "CSV" : names.join(", "); // with none ticked, the runner saves CSV
}

// MARK: The list

/** Every scraper, as a table. A click opens one. */
export function ScrapersPage() {
  useStore();
  const flows = useApp().flows;
  const list = flows.scrapers;
  return (
    <div className="se-page">
      <TopBar
        leading={
          <>
            <span className="se-title">Scrapers</span>
            <span className="se-count" aria-label={plural(list.length, "scraper")}>
              {list.length}
            </span>
          </>
        }
        trailing={
          <>
            <Button icon="square.and.arrow.down" title="Add scrapers or flows from a file exported from Masq" onClick={() => void flows.importFlows()}>
              Import…
            </Button>
            <Button kind="primary" icon="plus" onClick={() => flows.createScraper()}>
              New Scraper
            </Button>
          </>
        }
      />
      {!flows.loaded ? (
        <div className="se-center">
          <ProgressView />
        </div>
      ) : list.length === 0 ? (
        <EmptyState
          symbol="tablecells"
          title="Collect data from websites"
          text="Click the things you want on a page (a product's name, price, picture) and Masq collects them from every item, every page and every address you give it, into CSV, Excel, JSON and more. It can also save whole pages, follow a site's links, and run on a schedule in any profile."
        >
          <Button kind="primary" icon="plus" onClick={() => flows.createScraper()}>
            New Scraper
          </Button>
        </EmptyState>
      ) : (
        <div className="se-scroll">
          <div className="se-table">
            <div className="se-head">
              <span className="se-col-name" style={{ paddingLeft: 16 }}>
                Name
              </span>
              <span style={{ width: 110 }}>Addresses</span>
              <span style={{ width: 150 }}>Collects</span>
              <span style={{ width: 170 }}>Saves as</span>
              <span style={{ width: actionsWidth }} />
            </div>
            {list.map((f) => (
              <ScraperRow key={f.id} flow={f} last={f.id === list[list.length - 1]?.id} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const actionsWidth = 178;

function ScraperRow({ flow, last }: { flow: Flow; last: boolean }) {
  const flows = useApp().flows;
  const menu = useContextMenu();
  const spec = flowScraper(flow);
  const count = scraperAddressCount(spec);
  const addresses =
    spec.urls_file.trim() !== "" ? "From a file" : count !== undefined ? (count > scraperMaxAddresses ? "Too many" : plural(count, "address", "addresses")) : "Set by the run";
  const first = spec.urls
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .find((l) => l !== "" && !l.startsWith("#"));
  const actions = (): MenuEntry[] => [
    { label: "Run…", icon: "play", action: () => flows.run(flow.id) },
    { label: "Open", icon: "arrow.right", action: () => flows.select(flow.id) },
    { label: "Show Output Folder", icon: "folder", action: () => revealFolder(spec.output.folder, (t, e) => flows.notify(t, e)) },
    { label: "Export…", icon: "square.and.arrow.up", action: () => void flows.exportFlow(flow.id) },
    { divider: true },
    {
      label: "Delete Scraper…",
      icon: "trash",
      destructive: true,
      action: () => {
        flows.deleting = flow.id;
      },
    },
  ];
  return (
    <div
      className={last ? "se-row" : "se-row se-row-line"}
      onClick={(e) => {
        // Not a click on its buttons, nor one in a menu it opened (React passes those up from the popup).
        if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target) || (e.target as Element).closest?.("button")) return;
        flows.select(flow.id);
        swallowSecondClick();
      }}
      onContextMenu={(e) => menu.open(e, actions)}
    >
      <div className="se-col-name se-row-name">
        <StepIcon symbol="tablecells" group="read" size={30} />
        <div className="se-row-words">
          <span className="se-row-title" title={flow.name || undefined}>{flow.name === "" ? "Untitled scraper" : flow.name}</span>
          <span className="se-row-address" title={first}>{first ?? "No address yet"}</span>
        </div>
      </div>
      <span style={{ width: 110, color: count === 0 ? Paint.text3 : Paint.text }}>{addresses}</span>
      <span style={{ width: 150 }}>{spec.collect === "page" ? "Whole pages" : plural(spec.fields.length, "field")}</span>
      <span className="se-oneline" style={{ width: 170 }} title={formatNames(spec.output.formats)}>
        {formatNames(spec.output.formats)}
      </span>
      <div className="se-row-actions" style={{ width: actionsWidth - 14 }}>
        <Button kind="tinted" small icon="play.fill" title="Choose profiles and run this scraper" aria-label={`Run ${flow.name}`} onClick={() => flows.run(flow.id)}>
          Run
        </Button>
        <Button small title="See and change what it collects" onClick={() => flows.select(flow.id)}>
          Open
        </Button>
        <Menu items={actions} kind="plain" align="end" title="More" aria-label={`More for ${flow.name}`} className="se-more">
          <Icon name="ellipsis" size={13} weight="semibold" />
        </Menu>
      </div>
      {menu.element}
    </div>
  );
}

/** Opens a folder in the file manager, making it first if it isn't there yet (`~` is the home folder). One that
 *  can't be made or opened (a drive unplugged, no permission) is told through `tell`. */
function revealFolder(path: string, tell: (text: string, error: boolean) => void): void {
  void (async () => {
    try {
      await openFile(await makeFolder(path));
    } catch (e) {
      tell(`Couldn't open the folder: ${errorText(e)}`, true);
    }
  })();
}

// MARK: One scraper

export function ScraperEditor() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const busy = flows.activeRun !== undefined;
  const nameField = useRef<HTMLInputElement>(null);
  const focusName = app.focusName;
  useEffect(() => {
    if (!focusName) return;
    app.focusName = false;
    nameField.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusName]);

  const draft = flows.draft;
  const tab: FlowTab = flows.tab === "steps" || flows.tab === "schedule" || flows.tab === "runs" ? flows.tab : "steps";
  const run = flows.shownRun;
  return (
    <div className="se-page">
      <TopBar
        leading={
          <>
            <BackButton title="Scrapers" onClick={() => flows.close()} />
            <Input
              ref={nameField}
              plain
              value={draft?.name ?? ""}
              aria-label="Scraper name"
              prompt="Scraper name"
              className="se-name"
              onChange={(name) =>
                flows.edit((f) => {
                  f.name = name;
                }, "name")
              }
            />
          </>
        }
        trailing={
          <>
            <Button icon="folder" title="Open the folder the files go into" onClick={() => revealFolder(draft ? flowScraper(draft).output.folder : "", (t, e) => flows.notify(t, e))}>
              Output Folder
            </Button>
            <Button kind="primary" icon="play.fill" disabled={busy} title={`Choose profiles and run this scraper (${shortcut("R")})`} onClick={() => flows.openRun()}>
              Run
            </Button>
          </>
        }
      />
      <div className="se-tabs">
        <TabStrip<FlowTab>
          value={tab}
          onChange={(t) => {
            flows.tab = t;
          }}
          items={[
            { value: "steps", label: "Setup", changed: flows.stepsChanged },
            { value: "schedule", label: "Schedule" },
            { value: "runs", label: flows.runs.length === 0 ? "Runs" : `Runs (${flows.runs.length})` },
          ]}
        />
        <Spacer />
      </div>
      {run && (
        <div style={{ padding: "12px 24px 0" }}>
          <RunStrip run={run} />
        </div>
      )}
      {draft && (
        <div className="se-body">
          {flows.tab === "schedule" ? (
            <ScheduleTab key={draft.id} flow={draft} />
          ) : flows.tab === "runs" ? (
            <RunsTab />
          ) : (
            <ScraperSetup spec={flowScraper(draft)} />
          )}
        </div>
      )}
      {(flows.dirty || flows.saveError !== undefined) && (
        <SaveBar text="Unsaved changes" error={flows.saveError} saving={flows.saving} canSave={flows.dirty} onRevert={() => flows.discard()} onSave={() => void flows.save()} />
      )}
    </div>
  );
}

/** The setup on the left, trying it on a page on the right. */
function ScraperSetup({ spec }: { spec: ScraperSpec }) {
  const flows = useApp().flows;
  return (
    <div className="se-setup">
      <div className="se-split">
        <div className="se-form">
          <ScraperForm spec={spec} />
        </div>
        <div className="se-vline" />
        <div className="se-lab" style={{ width: 420 }}>
          <ScrapeLab spec={spec} />
        </div>
      </div>
      {flows.showLog && flows.watching !== undefined && <RunLog />}
    </div>
  );
}

/** A Scraper step's whole setup, over the flow it is in: the same form and page lab as a scraper's own page.
 *  Edits go into the flow's draft at once (undo and the flow's Save bar cover them). */
export function ScraperStepSheet() {
  useStore();
  const flows = useApp().flows;
  useEffect(
    () => () => flows.cancelPick(), // a pick still waiting in the browser would land nowhere
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const spec = flows.scraperSpec;
  return (
    <div className="se-stepsheet">
      <div className="se-stepsheet-head">
        <StepIcon type="scrape" size={26} />
        <div className="se-vstack" style={{ gap: 1 }}>
          <span style={{ fontSize: 15, fontWeight: 600 }}>Scraper step</span>
          <span className="se-callout" style={{ color: Paint.text2 }}>
            Changes go into the flow; save the flow to keep them.
          </span>
        </div>
        <Spacer />
        <Button
          kind="primary"
          keyboardShortcut="cancelAction"
          onClick={() => {
            commitEditing();
            flows.sheet = undefined;
          }}
        >
          Done
        </Button>
      </div>
      <div className="se-hline" />
      {spec ? (
        <div className="se-split">
          <div className="se-form">
            <ScraperForm spec={spec} />
          </div>
          <div className="se-vline" />
          <div className="se-lab" style={{ width: 400 }}>
            <ScrapeLab spec={spec} />
          </div>
        </div>
      ) : (
        <div className="se-split">
          <EmptyState symbol="trash" title="The step is gone" text="It was removed or undone. Press Done." />
        </div>
      )}
    </div>
  );
}

/** An Int shown as text: empty or junk typed in reads as `empty` (Swift's `Binding<Int>.text(empty:)`). */
function intText(v: number, empty = 0): string {
  return v === empty ? "" : String(v);
}
function readInt(text: string, empty = 0): number {
  // The whole number at the start: "1.5" is 1, not 15 (every digit run together), and a minus sign reads as empty.
  const digits = /^\s*(\d+)/.exec(text)?.[1] ?? "";
  const n = digits === "" ? NaN : Number(digits);
  return Number.isSafeInteger(n) ? n : empty;
}

/** Swift's `Binding<[String]>.has(_:)`: whether a list holds an item, and the list with it put in or taken out. */
function toggled(list: string[], item: string, on: boolean): string[] {
  if (on) return list.includes(item) ? list : [...list, item];
  return list.filter((x) => x !== item);
}

/** A field that grows to four lines as it is typed in (`TextField(axis: .vertical).lineLimit(1...4)`). */
function GrowingField({ value, onChange, prompt, label, mono }: { value: string; onChange: (v: string) => void; prompt: string; label: string; mono?: boolean }) {
  const field = useRef<HTMLTextAreaElement>(null);
  // As tall as what is in it, wrapped lines included, up to four lines (18 each); then it scrolls.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(72, Math.max(18, el.scrollHeight))}px`;
  }, [value]);
  return (
    <InputBox className="se-grow">
      <textarea
        ref={field}
        className={mono ? "m-field mono se-growing" : "m-field se-growing"}
        rows={1}
        value={value}
        placeholder={prompt}
        aria-label={label}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        onChange={(e) => onChange(e.target.value)}
      />
    </InputBox>
  );
}

function ScraperForm({ spec }: { spec: ScraperSpec }) {
  useStore();
  const flows = useApp().flows;
  /** A Scraper step in a flow, not a scraper of its own. */
  const inFlow = flows.draft ? !flowIsScraper(flows.draft) : true;
  /** A change to the open scraper's setup. Typing into one field within a moment counts as one undo step. */
  const set = (key: string, change: (s: ScraperSpec) => void) => flows.editScraper(change, key);
  // A step in a flow: the flow's other steps have problems of their own, not shown here.
  const problems = inFlow ? flows.problems.filter((p) => p.step === flows.scraperStepID) : flows.problems;

  // ---- where ----
  const addresses = () => (
    <>
      {inFlow && (
        <Panel title="Start from">
          <Segmented
            aria-label="Start from"
            value={spec.source}
            onChange={(v) => set("source", (s) => void (s.source = v))}
            options={[
              { value: "here", label: "The page open now" },
              { value: "urls", label: "These addresses" },
            ]}
          />
          {spec.source === "here" && (
            <span className="se-callout" style={{ color: Paint.text2 }}>
              Reads the page the flow is on when this step comes, so it can be one reached by signing in or searching. Next pages, each item's page and links across the site go on from there; then the flow carries on from that page.
            </span>
          )}
        </Panel>
      )}
      {(!inFlow || spec.source !== "here") && addressList()}
    </>
  );

  const addressList = () => {
    const count = scraperAddressCount(spec);
    return (
      <Panel title="Addresses" note="One address per line. {1-20} stands for every number from 1 to 20, so example.com/page/{1-20} is twenty pages. Lines starting with # are notes.">
        <TextArea mono minHeight={76} boxStyle={{ maxHeight: 180 }} value={spec.urls} onChange={(v) => set("urls", (s) => void (s.urls = v))} aria-label="Addresses" />
        <Row label={<Explained title="Also take addresses from a file" hint={spec.urls_file === "" ? "A text or CSV file; every web address in it is scraped." : <span className="se-middle" title={spec.urls_file}>{spec.urls_file}</span>} />}>
          {spec.urls_file !== "" && (
            <Button kind="icon" icon="xmark.circle" aria-label="Don't use the file" title="Don't use the file" onClick={() => flows.editScraper((s) => void (s.urls_file = ""))} />
          )}
          <Button
            onClick={() =>
              void askOpenPaths({ types: ["txt", "csv", "tsv"] }).then(
                (paths) => {
                  const path = paths[0];
                  if (path !== undefined) flows.editScraper((s) => void (s.urls_file = path));
                },
                (e) => flows.notify(errorText(e), true),
              )
            }
          >
            {spec.urls_file === "" ? "Choose File…" : "Change…"}
          </Button>
        </Row>
        <Switch checked={spec.split} onChange={(on) => set("split", (s) => void (s.split = on))}>
          <Explained
            title="Share the addresses out between profiles"
            hint={
              count !== undefined && count > 1 && count <= scraperMaxAddresses
                ? `When it runs in several profiles at once, each takes its own part of the ${count} addresses instead of all of them.`
                : "When it runs in several profiles at once, each takes its own part of the list instead of all of it."
            }
          />
        </Switch>
      </Panel>
    );
  };

  // ---- what ----
  const collect = () => (
    <Panel title="What to collect">
      <Segmented
        aria-label="What to collect"
        value={spec.collect}
        onChange={(v) => set("collect", (s) => void (s.collect = v))}
        options={[
          { value: "fields", label: "Things I pick on the page" },
          { value: "page", label: "Whole pages" },
        ]}
      />
      {spec.collect === "fields" ? (
        <>
          <Row className="se-selrow" label={<Explained title="Each item" hint="Something that repeats: a product card, a search result, a table row. Each one becomes a row. Leave empty for one row per page." />}>
            <SelectorBox text={spec.items} onChange={(v) => set("items", (s) => void (s.items = v))} placeholder="Every item, e.g. .product-card" mode="items" />
          </Row>
          <FieldsEditor fields={spec.fields} others={spec.follow.fields} path="fields" within={spec.items} mergeKey="fields" />
        </>
      ) : (
        <div className="se-vstack" style={{ gap: 8 }}>
          <span className="se-callout" style={{ color: Paint.text2 }}>
            Each page becomes a row with:
          </span>
          {scraperCaptures.map(([key, title, hint]) => (
            <Check key={key} wrap checked={spec.page.includes(key)} onChange={(on) => set("page", (s) => void (s.page = toggled(s.page, key, on)))}>
              <Explained title={title} hint={hint} />
            </Check>
          ))}
        </div>
      )}
    </Panel>
  );

  // ---- next pages ----
  const pages = () => (
    <Panel title="More pages" note="How the list goes on past the first page. Masq presses buttons and scrolls with its human-like hands.">
      <Row label="Go on by">
        <ChoiceDropdown
          title="More pages"
          value={spec.next.how}
          onChange={(v) => set("next.how", (s) => void (s.next.how = v))}
          choices={[
            { value: "none", label: "Only the first page" },
            { value: "click", label: "Press Next for the next page" },
            { value: "more", label: "Press Load more on the same page" },
            { value: "scroll", label: "Scroll down as more loads" },
          ]}
          width={260}
        />
      </Row>
      {(spec.next.how === "click" || spec.next.how === "more") && (
        <Row className="se-selrow" label={<Explained title={spec.next.how === "click" ? "The Next button or link" : "The Load more button"} hint="It stops when this is gone, disabled, or pressing it changes nothing." />}>
          <SelectorBox
            text={spec.next.sel}
            onChange={(v) => set("next.sel", (s) => void (s.next.sel = v))}
            placeholder={spec.next.how === "click" ? "a.next, [rel=next]" : "button.load-more"}
            mode="one"
          />
        </Row>
      )}
      {spec.next.how !== "none" && (
        <Row label={spec.next.how === "click" ? "At most this many pages" : "At most this many rounds"}>
          <Input width={80} aria-label="Pages" prompt="20" value={intText(spec.next.max)} onChange={(v) => set("next.max", (s) => void (s.next.max = readInt(v)))} />
        </Row>
      )}
    </Panel>
  );

  // ---- item pages ----
  const details = () => {
    const links = spec.fields.filter((f) => (f.take === "link" || f.take === "attr") && f.name !== "");
    return (
      <Panel title="Each item's own page" note="Open the link in each row and read more from that page (a product's description, a profile's details). The columns are added to the row.">
        <Row label={<Explained title="Open the link in" hint={links.length === 0 ? "Add a field that takes a link address first." : "A field that holds the item's link."} />}>
          <Dropdown
            title="Open"
            value={spec.follow.field}
            onChange={(v) => set("follow.field", (s) => void (s.follow.field = v))}
            current={spec.follow.field === "" ? "Don't open them" : spec.follow.field}
            options={[{ value: "", label: "Don't open them" }, ...links.map((f) => ({ value: f.name, label: f.name }))]}
            width={200}
            disabled={links.length === 0 && spec.follow.field === ""}
          />
        </Row>
        {spec.follow.field !== "" && (
          <>
            <FieldsEditor fields={spec.follow.fields} others={spec.fields} path="follow.fields" within="" mergeKey="follow.fields" detail />
            <Row label={<Explained title="Open at most" hint="Item pages, from the first row. Empty for all of them." />}>
              <Input width={80} aria-label="Most" prompt="All" value={intText(spec.follow.max)} onChange={(v) => set("follow.max", (s) => void (s.follow.max = readInt(v)))} />
            </Row>
            <div className="se-vstack" style={{ gap: 6 }}>
              <span className="se-callout" style={{ color: Paint.text2 }}>
                Also from each item's page
              </span>
              <FlowLayout>
                {scraperCaptures.map(([key, title, hint]) => (
                  <Chip key={key} title={hint} checked={spec.follow.page.includes(key)} onChange={(on) => set("follow.page", (s) => void (s.follow.page = toggled(s.follow.page, key, on)))}>
                    {title}
                  </Chip>
                ))}
              </FlowLayout>
            </div>
          </>
        )}
      </Panel>
    );
  };

  // ---- crawling ----
  const site = () => (
    <Panel title="Follow links across the site">
      <Switch checked={spec.crawl.on} onChange={(on) => set("crawl.on", (s) => void (s.crawl.on = on))}>
        <Explained title="Open the links each page leads to" hint="Every page found is scraped the same way, up to the page limit below." />
      </Switch>
      {spec.crawl.on && (
        <>
          <Row label={<Explained title="How many links deep" hint="1: only the pages the addresses link to. 2: and the pages those link to." />}>
            <Input width={80} aria-label="Depth" prompt="2" value={intText(spec.crawl.depth, 0)} onChange={(v) => set("crawl.depth", (s) => void (s.crawl.depth = readInt(v, 0)))} />
          </Row>
          <Row label={<Explained title="Only links containing" hint="Comma separated. * matches anything; re: starts a regular expression. Empty: every link." />}>
            <Input mono width={260} aria-label="Match" prompt="/blog/, /product/" value={spec.crawl.match} onChange={(v) => set("crawl.match", (s) => void (s.crawl.match = v))} />
          </Row>
          <Row label="Never links containing">
            <Input mono width={260} aria-label="Skip" prompt="/login, /cart, ?sort=" value={spec.crawl.skip} onChange={(v) => set("crawl.skip", (s) => void (s.crawl.skip = v))} />
          </Row>
          <Switch checked={spec.crawl.same_site} onChange={(on) => set("crawl.same_site", (s) => void (s.crawl.same_site = on))}>
            Stay on the same site
          </Switch>
        </>
      )}
    </Panel>
  );

  // ---- where it goes ----
  const output = () => {
    const o = spec.output;
    return (
      <Panel title="Save" note={o.save ? "Files go in the folder below, named from the pattern: {scraper}, {date}, {time} and {profile} are filled in." : undefined}>
        {inFlow && (
          <Switch checked={o.save} onChange={(on) => set("output.save", (s) => void (s.output.save = on))}>
            <Explained title="Also save the rows to files" hint="The rows are always in the step's variable for the steps after it." />
          </Switch>
        )}
        {o.save && files(o)}
        <Row label={<Explained title="Leave out repeats by" hint={'The column (or columns, comma separated) that tells rows apart. "row" compares whole rows. Empty keeps every row.'} />}>
          <Input mono width={200} aria-label="Key" prompt="link" value={spec.dedupe} onChange={(v) => set("dedupe", (s) => void (s.dedupe = v))} />
        </Row>
        <Switch checked={spec.meta} onChange={(on) => set("meta", (s) => void (s.meta = on))}>
          <Explained title="Add the page address and the time" hint="Columns page_url and scraped_at on every row." />
        </Switch>
      </Panel>
    );
  };

  const files = (o: ScrapeOutput) => (
    <>
      <div className="se-vstack" style={{ gap: 6 }}>
        <span className="se-callout" style={{ color: Paint.text2 }}>
          Formats
        </span>
        <FlowLayout>
          {scrapeOutputAll.map(([key, name]) => (
            <Chip key={key} checked={o.formats.includes(key)} onChange={(on) => set("output.formats", (s) => void (s.output.formats = toggled(s.output.formats, key, on)))}>
              {name}
            </Chip>
          ))}
        </FlowLayout>
      </div>
      <Row label={<Explained title="Folder" hint={<span className="se-middle" title={o.folder}>{o.folder}</span>} />}>
        <Button
          onClick={() =>
            void askOpenPaths({ folders: true }).then(
              (paths) => {
                const path = paths[0];
                if (path !== undefined) flows.editScraper((s) => void (s.output.folder = path));
              },
              (e) => flows.notify(errorText(e), true),
            )
          }
        >
          Choose…
        </Button>
        <Button kind="icon" icon="folder" title={`Open it in ${fileManager}`} aria-label="Open the folder" onClick={() => revealFolder(o.folder, (t, e) => flows.notify(t, e))} />
      </Row>
      <Row label="File name">
        <Input width={260} aria-label="File name" prompt="{scraper} {date} {time}" value={o.name} onChange={(v) => set("output.name", (s) => void (s.output.name = v))} />
      </Row>
      <Row
        label={
          <Explained
            title="If a file of that name exists"
            hint={
              o.exists === "add"
                ? "Rows already in the file are kept; with a key below, only rows not seen before are added. Good for checking a site on a schedule. Use a name without {time}."
                : "A new file is numbered, so nothing is ever overwritten."
            }
          />
        }
      >
        <ChoiceDropdown
          title="If the file exists"
          value={o.exists}
          onChange={(v) => set("output.exists", (s) => void (s.output.exists = v))}
          choices={[
            { value: "new", label: "Make a new file" },
            { value: "add", label: "Add the new rows to it" },
            { value: "replace", label: "Replace it" },
          ]}
          width={220}
        />
      </Row>
      <Switch checked={o.images} onChange={(on) => set("output.images", (s) => void (s.output.images = on))}>
        <Explained title="Download the images" hint="Image columns are saved into a folder beside the files, through the profile's proxy, and a column with each file's path is added." />
      </Switch>
      <div className="se-vstack" style={{ gap: 6 }}>
        <span className="se-callout" style={{ color: Paint.text2 }}>
          Also keep each page as
        </span>
        <FlowLayout>
          {scraperPageFiles.map(([key, name]) => (
            <Chip key={key} checked={spec.files.includes(key)} onChange={(on) => set("files", (s) => void (s.files = toggled(s.files, key, on)))}>
              {name}
            </Chip>
          ))}
        </FlowLayout>
      </div>
    </>
  );

  // ---- pace ----
  const limits = () => (
    <Panel title="Pace and limits" note="Pausing between pages, as a person reading would, is gentler on the site and less likely to be blocked.">
      <Row label={<Explained title="Pause between pages" hint="Seconds; 2-5 picks a random time in that range each time. A site's robots.txt can ask for longer." />}>
        <Input width={90} aria-label="Seconds" prompt="2-5" value={spec.pace} onChange={(v) => set("pace", (s) => void (s.pace = v))} />
      </Row>
      <Row className="se-selrow" label={<Explained title="Before reading, wait for" hint="An element that shows the content has loaded." />}>
        <SelectorBox text={spec.wait_for} onChange={(v) => set("wait_for", (s) => void (s.wait_for = v))} placeholder="Optional, e.g. .results" mode="one" />
      </Row>
      <Row label="Then wait a little longer">
        <Input width={90} aria-label="Seconds" prompt="0" value={spec.wait} onChange={(v) => set("wait", (s) => void (s.wait = v))} />
      </Row>
      <Row label="Stop after this many pages">
        <Input width={90} aria-label="Pages" prompt="500" value={intText(spec.max_pages)} onChange={(v) => set("max_pages", (s) => void (s.max_pages = readInt(v)))} />
      </Row>
      <Row label="Stop after this many rows">
        <Input width={90} aria-label="Rows" prompt="No limit" value={intText(spec.max_rows)} onChange={(v) => set("max_rows", (s) => void (s.max_rows = readInt(v)))} />
      </Row>
      <Row
        label={
          <Explained
            title="Tries again, and waits for a page"
            hint="A page that doesn't load (or says it is busy) is tried again that many times, waiting longer each time. Then the seconds a page may take."
          />
        }
      >
        <Input width={60} aria-label="Tries" prompt="0" value={intText(spec.retries)} onChange={(v) => set("retries", (s) => void (s.retries = readInt(v)))} />
        <Input width={60} aria-label="Seconds" prompt="45" value={intText(spec.timeout)} onChange={(v) => set("timeout", (s) => void (s.timeout = readInt(v)))} />
      </Row>
      <Row label={<Explained title="When a page fails" hint="Rows collected before a stop are still saved, as a file marked partial." />}>
        <ChoiceDropdown
          title="When a page fails"
          value={spec.on_error}
          onChange={(v) => set("on_error", (s) => void (s.on_error = v))}
          choices={[
            { value: "skip", label: "Skip it and go on" },
            { value: "stop", label: "Stop the scraper" },
          ]}
          width={200}
        />
      </Row>
      <Switch checked={spec.robots} onChange={(on) => set("robots", (s) => void (s.robots = on))}>
        <Explained title="Follow each site's robots.txt" hint="Pages a site asks scrapers to leave alone are skipped, and its crawl delay is kept." />
      </Switch>
    </Panel>
  );

  return (
    <FormPage width={720}>
      {problems.length > 0 && (
        <div className="se-vstack se-full" style={{ gap: 6 }}>
          {problems.slice(0, 6).map((p, i) => (
            <InlineNotice key={i} tone="caution" text={p.message} className="se-full" />
          ))}
        </div>
      )}
      {addresses()}
      {collect()}
      {spec.collect === "fields" ? pages() : site()}
      {spec.collect === "fields" && (
        <>
          {details()}
          {site()}
        </>
      )}
      {output()}
      {limits()}
    </FormPage>
  );
}

// MARK: Selectors and fields

/** A selector to type, with a button to pick it by clicking in an open browser. `mode`: how a click becomes a
 *  selector (items, field or one). `setsText`: whether a pick writes the selector into the text itself; off when
 *  `onPicked` writes it with the rest at once. */
function SelectorBox({
  text,
  onChange,
  placeholder,
  mode,
  within = "",
  taken = [],
  setsText = true,
  onPicked = () => {},
}: {
  text: string;
  onChange: (v: string) => void;
  placeholder: string;
  mode: string;
  within?: string;
  taken?: string[];
  setsText?: boolean;
  onPicked?: (got: ScrapePicked) => void;
}) {
  useStore();
  const app = useApp();
  const flows = app.flows;

  const pick = (flows: FlowModel) => {
    const id = (flows.pickers.find((p) => p.id === flows.lookProfile?.id) ?? flows.pickers[0])?.id;
    if (id === undefined) return;
    void (async () => {
      const got = await flows.scrapePick(id, mode, within, taken);
      const sel = got?.selector;
      if (!got || sel == null) return;
      if (setsText) onChange(sel);
      onPicked(got);
      if (mode === "items" && got.count != null) app.notify(`${plural(got.count, "item")} like it on the page.`);
      await flows.scrapePreview();
    })();
  };

  return (
    <div className="m-hstack se-selector" style={{ gap: 4 }}>
      <Input mono aria-label="Selector" prompt={placeholder} value={text} onChange={onChange} className="se-selector-field" />
      {flows.picking !== undefined ? (
        <Button kind="icon" icon="xmark.circle" title="Stop picking" aria-label="Stop picking" onClick={() => flows.cancelPick()} />
      ) : (
        <Button
          kind="icon"
          icon="scope"
          disabled={flows.pickers.length === 0}
          title={flows.pickers.length === 0 ? "Open a profile on the page to pick by clicking" : `Pick it by clicking on the page in ${flows.lookProfile?.name ?? "the browser"}`}
          aria-label="Pick on the page"
          onClick={() => pick(flows)}
        />
      )}
    </div>
  );
}

type FieldsPath = "fields" | "follow.fields";
const fieldsAt = (s: ScraperSpec, path: FieldsPath): ScrapeField[] => (path === "fields" ? s.fields : s.follow.fields);
const setFieldsAt = (s: ScraperSpec, path: FieldsPath, v: ScrapeField[]) => {
  if (path === "fields") s.fields = v;
  else s.follow.fields = v;
};

/** A list of fields: a row each, with its clean-up behind a disclosure. `path` says where these fields are in the
 *  setup, so an edit can be made to them as they are now. `others` are the other list's: both make columns of one
 *  row, so a name is used once in the two. */
function FieldsEditor({ fields, others, path, within, mergeKey, detail = false }: { fields: ScrapeField[]; others: ScrapeField[]; path: FieldsPath; within: string; mergeKey: string; detail?: boolean }) {
  const flows = useApp().flows;
  const [open, setOpen] = useState<Set<string>>(new Set());
  const setFields = (v: ScrapeField[]) => flows.editScraper((s) => setFieldsAt(s, path, v), mergeKey);

  const nextName = () => {
    let n = fields.length + 1;
    while ([...fields, ...others].some((f) => f.name === `field_${n}`)) n += 1;
    return `field_${n}`;
  };

  return (
    <div className="se-vstack se-full" style={{ gap: 8 }}>
      <div className="m-hstack se-full">
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{detail ? "From each item's page" : "Fields"}</span>
        <Spacer />
        <span className="se-callout" style={{ color: Paint.text3 }}>
          {detail ? "Selectors on the item's page" : within === "" ? "Selectors on the page" : "Selectors inside each item"}
        </span>
      </div>
      {fields.length === 0 && (
        <span className="se-callout" style={{ color: Paint.text2 }}>
          {detail ? "Add the things to read from each item's page." : "Add a field for each thing you want, or press Find Items on the right to let Masq suggest them."}
        </span>
      )}
      {fields.map((f) => {
        const id = f.id;
        // One edit of the field as it is now (a pick answers long after this row was drawn).
        const update = (change: (f: ScrapeField) => void) =>
          flows.editScraper((s) => {
            const list = fieldsAt(s, path);
            const i = list.findIndex((x) => x.id === id);
            if (i < 0) return;
            const was = list[i].name;
            change(list[i]);
            // The item-page link follows its field by name: a renamed field takes it along.
            if (path === "fields" && was !== "" && s.follow.field === was) s.follow.field = list[i].name;
          }, mergeKey);
        return (
          <FieldRow
            key={id}
            field={f}
            update={update}
            open={open.has(id)}
            setOpen={(on) => {
              const next = new Set(open);
              if (on) next.add(id);
              else next.delete(id);
              setOpen(next);
            }}
            within={detail ? "" : within}
            taken={[...fields, ...others].map((x) => x.name).filter((n) => n !== f.name)}
            detail={detail}
            remove={() => setFields(fields.filter((x) => x.id !== id))}
          />
        );
      })}
      <Button
        small
        icon="plus"
        onClick={() => {
          const f = newScrapeField(nextName(), "");
          if (detail) f.take = "text";
          setFields([...fields, f]);
        }}
      >
        Add Field
      </Button>
    </div>
  );
}

/** `update` makes one edit to the field as it is now; the row's own fields write through it too. */
function FieldRow({
  field,
  update,
  open,
  setOpen,
  within,
  taken,
  detail,
  remove,
}: {
  field: ScrapeField;
  update: (change: (f: ScrapeField) => void) => void;
  open: boolean;
  setOpen: (on: boolean) => void;
  within: string;
  taken: string[];
  detail: boolean;
  remove: () => void;
}) {
  const take = scrapeFieldTakes.find(([k]) => k === field.take)?.[1] ?? field.take;
  return (
    <div className="se-fieldrow">
      <div className="m-hstack se-fieldrow-main" style={{ gap: 6 }}>
        <Button kind="plain" className="se-disclose" title={open ? "Hide the clean-up" : "Clean up the value"} aria-label="Clean-up" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? "chevron.down" : "chevron.right"} size={10} weight="semibold" />
        </Button>
        <Input width={120} aria-label="Name" prompt="Column name" value={field.name} onChange={(v) => update((f) => void (f.name = v))} />
        <SelectorBox
          text={field.sel}
          onChange={(v) => update((f) => void (f.sel = v))}
          placeholder={within === "" ? "CSS or XPath" : "Inside the item; empty for the item"}
          mode={within === "" || detail ? "one" : "field"}
          within={within}
          taken={taken}
          setsText={false}
          onPicked={(got) =>
            // Selector, name and kind in one edit, onto the field as it is now.
            update((f) => {
              if (got.selector != null) f.sel = got.selector;
              if (f.name.startsWith("field_") && got.name != null && got.name !== "") f.name = got.name;
              if (got.take != null && f.take === "text") f.take = got.take;
            })
          }
        />
        <Dropdown
          title="Take"
          value={field.take}
          onChange={(v) => update((f) => void (f.take = v))}
          current={take}
          options={scrapeFieldTakes.map(([value, label]) => ({ value, label }))}
          width={128}
        />
        <Button kind="icon" icon="minus.circle" title="Remove this field" aria-label={`Remove ${field.name}`} onClick={remove} />
      </div>
      {field.take === "attr" && (
        <div className="m-hstack" style={{ gap: 6 }}>
          <span style={{ width: 14, flex: "none" }} />
          <Input mono width={220} aria-label="Attribute" prompt="Attribute, e.g. data-id" value={field.attr} onChange={(v) => update((f) => void (f.attr = v))} />
        </div>
      )}
      {open && (
        <div className="se-vstack se-full" style={{ gap: 8, paddingLeft: 20 }}>
          <div className="m-hstack" style={{ gap: 14 }}>
            <Check checked={field.number} onChange={(on) => update((f) => void (f.number = on))} title="$1,299.99 becomes 1299.99; any country's separators">
              Read as a number
            </Check>
            <Check checked={field.all} onChange={(on) => update((f) => void (f.all = on))} title="All the elements it finds, not just the first">
              Every match, as a list
            </Check>
            <Check checked={field.required} onChange={(on) => update((f) => void (f.required = on))} title="Rows where this is empty are skipped (ads, placeholders)">
              Leave out rows without it
            </Check>
          </div>
          <div className="m-hstack se-full" style={{ gap: 6 }}>
            <Input mono className="se-grow" aria-label="Keep only" prompt={"Keep only a pattern, e.g. SKU-(\\d+)"} value={field.regex} onChange={(v) => update((f) => void (f.regex = v))} />
            <Input width={130} aria-label="When empty" prompt="When empty" value={field.default} onChange={(v) => update((f) => void (f.default = v))} />
          </div>
          <div className="se-full">
            <GrowingField mono label="Replace" prompt="Replace: one per line, as  old => new" value={field.replace} onChange={(v) => update((f) => void (f.replace = v))} />
          </div>
        </div>
      )}
    </div>
  );
}

// MARK: Trying it on a page

function ScrapeLab({ spec }: { spec: ScraperSpec }) {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const open = flows.openProfiles;
  const [last, setLast] = useState<ScrapeSummary | undefined>(undefined);

  const newest = flows.runs[0];
  const taskId = `${newest?.id ?? ""}|${newest?.status ?? ""}`;
  useEffect(() => {
    let live = true;
    const r = flows.runs.find((x) => x.status !== "running");
    if (!r) {
      setLast(undefined);
      return;
    }
    app.api.getRun(r.id).then(
      (run) => {
        if (!live) return;
        let found: ScrapeSummary | undefined;
        for (const item of run.items) {
          found = scrapeSummary(item.outputs?.["scrape"]);
          if (found) break;
        }
        setLast(found);
      },
      () => live && setLast(undefined),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  return (
    <div className="se-labcol">
      <div className="se-vstack" style={{ gap: 10, padding: 16 }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>Try it on a page</span>
        {open.length === 0 ? (
          <span className="se-callout" style={{ color: Paint.text2 }}>
            Open a profile and go to a page you want to scrape. Then you can pick things by clicking them, let Masq find the items, and see the rows before you run it.
          </span>
        ) : (
          <>
            {open.length > 1 ? (
              <Dropdown
                title="Profile"
                value={flows.lookProfile?.id ?? ""}
                onChange={(id) => {
                  flows.lookID = id;
                }}
                current={flows.lookProfile?.name ?? ""}
                options={open.map((p) => ({ value: p.id, label: p.name }))}
                width={240}
              />
            ) : (
              <span className="se-callout se-label" style={{ color: Paint.text2 }}>
                <Icon name="globe" />
                {open[0].name}
              </span>
            )}
            <ControlSize small>
              <div className="m-hstack" style={{ gap: 6 }}>
                <Button icon="wand.and.stars" disabled={flows.looking} title="Looks for things that repeat on the page (cards, results, rows) and the fields inside them" onClick={() => void flows.scrapeDetect()}>
                  Find Items
                </Button>
                <Button icon="eye" disabled={flows.looking} title="Shows what this setup collects from the page in front, without going anywhere" onClick={() => void flows.scrapePreview()}>
                  Preview
                </Button>
                {flows.looking && <ProgressView />}
              </div>
            </ControlSize>
            {flows.detected.length > 1 && (
              <div className="m-hstack se-callout" style={{ gap: 6 }}>
                <span style={{ color: Paint.text2 }}>{`Guess ${flows.detectedAt + 1} of ${flows.detected.length}`}</span>
                <Button kind="textLink" onClick={() => flows.useDetected((flows.detectedAt + 1) % flows.detected.length)}>
                  Try Another
                </Button>
              </div>
            )}
            {flows.picking !== undefined && (
              <InlineNotice tone="info" text="Click it on the page in the browser." className="se-full">
                <Button onClick={() => flows.cancelPick()}>Cancel</Button>
              </InlineNotice>
            )}
          </>
        )}
      </div>
      <div className="se-hline" />
      {flows.preview ? (
        <PreviewTable preview={flows.preview} spec={spec} />
      ) : (
        <div className="se-center se-callout" style={{ color: Paint.text3 }}>
          {open.length === 0 ? "" : "Press Preview to see the rows from the page in front."}
        </div>
      )}
      {last && (
        <>
          <div className="se-hline" />
          <div style={{ padding: 16 }}>
            <ScrapeFiles summary={last} title="Last run" />
          </div>
        </>
      )}
    </div>
  );
}

function PreviewTable({ preview, spec }: { preview: ScrapePreview; spec: ScraperSpec }) {
  const rows = preview.rows;
  const cols = (() => {
    const seen: string[] = spec.collect === "page" ? [] : spec.fields.map((f) => f.name).filter((n) => n !== "");
    for (const r of rows) for (const k of Object.keys(r)) if (!seen.includes(k)) seen.push(k);
    return seen;
  })();
  const kept = preview.kept ?? undefined;
  return (
    <div className="se-preview">
      <div className="se-vstack se-full" style={{ gap: 3 }}>
        {preview.error != null && <InlineNotice tone="error" text={preview.error} className="se-full" />}
        <span className="se-callout" style={{ fontWeight: 500 }}>
          {spec.collect === "page"
            ? "The page as one row"
            : spec.items === ""
              ? "One row for the page"
              : `${plural(preview.items, "item")} on the page${kept !== undefined && kept !== preview.items ? `, ${kept} kept` : ""}`}
        </span>
        <span className="se-callout se-middle se-full" style={{ color: Paint.text2 }} title={preview.url}>
          {preview.title === "" ? preview.url : preview.title}
        </span>
      </div>
      {spec.collect === "fields" && spec.items !== "" && Object.keys(preview.found).length > 0 && (
        <FlowLayout spacing={5} lineSpacing={5}>
          {spec.fields
            .filter((f) => f.name !== "")
            .map((f) => {
              const n = preview.found[f.name] ?? 0;
              return (
                <Pill
                  key={f.id}
                  text={`${f.name} ${n}/${preview.items}`}
                  color={n === 0 ? Paint.bad : n < preview.items ? Paint.warn : Paint.good}
                  fill={n === 0 ? Paint.badSoft : n < preview.items ? Paint.warnSoft : Paint.goodSoft}
                  title={n === 0 ? "Found in none of the items: check its selector" : `Found in ${n} of ${preview.items} items`}
                />
              );
            })}
        </FlowLayout>
      )}
      {rows.length === 0 ? (
        <span className="se-callout" style={{ color: Paint.text3 }}>
          Nothing collected from this page.
        </span>
      ) : (
        <>
          <div className="se-table-scroll">
            <table className="se-ptable">
              <thead>
                <tr>
                  {cols.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    {cols.map((c) => {
                      const t = textOf(r[c]);
                      return (
                        <td key={c} title={t}>
                          <span className="se-cell selectable">{t}</span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length < (kept ?? rows.length) && (
            <span className="se-caption" style={{ color: Paint.text3 }}>{`The first ${rows.length} rows.`}</span>
          )}
        </>
      )}
    </div>
  );
}

/** What a scrape saved, with buttons to open the files. */
export function ScrapeFiles({ summary, title }: { summary: ScrapeSummary; title: string }) {
  const app = useApp();
  const tell = (text: string, error: boolean) => app.notify(text, error);
  // Which of the files are still there: one that was moved or deleted can't be opened.
  const [there, setThere] = useState<boolean[]>([]);
  const files = summary.files.join("\n");
  useEffect(() => {
    let live = true;
    void filesExist(summary.files).then((got) => live && setThere(got));
    return () => {
      live = false;
    };
  }, [files]);
  const showAll = () => {
    // The file manager shows the first file still there selected (Swift selected all of them); with none, the folder.
    const first = summary.files.find((_, i) => there[i]);
    if (first === undefined) {
      revealFolder(summary.folder, tell);
      return;
    }
    revealFile(first).catch(() => revealFolder(summary.folder, tell));
  };
  return (
    <div className="se-vstack se-full" style={{ gap: 6 }}>
      <div className="m-hstack se-full">
        <span className="se-callout" style={{ fontWeight: 600, color: Paint.text2 }}>
          {title}
        </span>
        <Spacer />
        <Button kind="textLink" icon="folder" className="se-callout" onClick={showAll}>
          {`Show in ${fileManager}`}
        </Button>
      </div>
      <span className="se-callout">
        {`${plural(summary.rows, "row")} from ${plural(summary.pages, "page")}${summary.new !== undefined && summary.new !== summary.rows ? `, ${summary.new} new` : ""}${summary.failed > 0 ? `, ${summary.failed} failed` : ""}`}
      </span>
      <FlowLayout>
        {summary.files.map((path, i) => (
          <Button key={path} small icon="doc" title={path} disabled={!there[i]} onClick={() => void openFile(path).catch((e) => tell(`Couldn't open the file: ${errorText(e)}`, true))}>
            {path.split(/[\\/]/).pop() ?? path}
          </Button>
        ))}
      </FlowLayout>
    </div>
  );
}
