// Automations → Search Traffic: campaign list and two-column setup workbench.
// Each campaign is a Masq Flow (kind "search_boost"; see kit/searchBoost.ts), so runs, schedules,
// live logs, Run Plans, MCP and .masqflow.json export/import all work natively.
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { readTextFile } from "../app/files";
import { plural } from "../kit/format";
import { shortcut } from "../native";
import type { Flow } from "../kit/flowTree";
import type { FlowTab } from "../app/FlowModel";
import {
  actionModeLabel, afterRunSummary, canRunSearchBoost, checkSearchBoost, clearDataChoices, dedupeKeywordsText,
  estimateRunMinutes, flowSearchBoost, isValidDomain, normalizeDomain, normalizeTargetPattern, parseKeywordsText, proxyModeLabel,
  searchBoostPresets, searchEngineLabel, setFlowSearchBoost, type KeywordSourceMode, type OtherSitesMode, type ProxyRotationMode,
  type ResultPickMode, type SearchActionMode, type SearchBoostSpec, type SearchEngineMode,
} from "../kit/searchBoost";
import type { ClearCategory } from "../kit/models";
import {
  BackButton, Button, EmptyState, Explained, Icon, Input, Knob, Menu, Paint, Panel, Pill, ProgressView, Row, SaveBar,
  Segmented, Spacer, TabStrip, TextArea, TopBar, askOpenPaths, useContextMenu, type MenuEntry,
} from "../ui";
import { StepIcon } from "./FlowEditor";
import { NumberField, RunStrip, RunsTab, ScheduleTab } from "./FlowRun";
import "./SearchBoost.css";

// MARK: Campaigns list

const actionsWidth = 178;

export function SearchBoostPage() {
  useStore();
  const flows = useApp().flows;
  const list = flows.searchBoosts;
  return (
    <div className="sb-page">
      <TopBar
        leading={
          <>
            <span className="sb-title">Search Traffic</span>
            <span className="sb-count" aria-label={plural(list.length, "campaign")}>
              {list.length}
            </span>
          </>
        }
        trailing={
          <>
            <Button icon="square.and.arrow.down" title="Import campaigns or flows from a Masq file" onClick={() => void flows.importFlows()}>
              Import…
            </Button>
            <Button kind="primary" icon="plus" onClick={() => flows.createSearchBoost()}>
              New Campaign
            </Button>
          </>
        }
      />
      {!flows.loaded ? (
        <div className="sb-center">
          <ProgressView />
        </div>
      ) : list.length === 0 ? (
        <EmptyState
          symbol="magnifyingglass"
          title="Grow search impressions and clicks"
          text="Give Masq a target website and a list of keywords (typed or from a .txt / .csv file). It rotates proxies, searches Google and Bing like a person, scrolls results, optionally clicks through and browses, and logs every run to CSV."
        >
          <div className="sb-empty-actions">
            <Button kind="primary" icon="plus" onClick={() => flows.createSearchBoost()}>
              New Campaign
            </Button>
            <div className="sb-empty-presets">
              {searchBoostPresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="sb-preset-card"
                  onClick={() => flows.createSearchBoost(preset.patch, preset.name)}
                >
                  <span className="sb-preset-icon">
                    <Icon name={preset.symbol} size={14} weight="semibold" />
                  </span>
                  <span className="sb-preset-name">{preset.name}</span>
                  <span className="sb-preset-tagline">{preset.tagline}</span>
                </button>
              ))}
            </div>
          </div>
        </EmptyState>
      ) : (
        <div className="sb-scroll">
          <div className="sb-table">
            <div className="sb-head">
              <span className="sb-col-name" style={{ paddingLeft: 16 }}>
                Campaign
              </span>
              <span style={{ width: 110 }}>Keywords</span>
              <span style={{ width: 120 }}>Engines</span>
              <span style={{ width: 130 }}>Behavior</span>
              <span style={{ width: 110 }}>Proxy</span>
              <span style={{ width: actionsWidth }} />
            </div>
            {list.map((f) => (
              <SearchBoostRow key={f.id} flow={f} last={f.id === list[list.length - 1]?.id} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function SearchBoostRow({ flow, last }: { flow: Flow; last: boolean }) {
  const flows = useApp().flows;
  const menu = useContextMenu();
  const spec = flowSearchBoost(flow);
  const host = normalizeDomain(spec.target_domain) || "No target domain";
  const kwCount = parseKeywordsText(spec.keywords).length;
  const kwText =
    spec.keyword_source === "file"
      ? spec.keywords_file.trim()
        ? spec.keywords_file.split(/[\\/]/).pop() ?? "From file"
        : "No file"
      : kwCount === 0
        ? "None yet"
        : plural(kwCount, "keyword");
  const actions = (): MenuEntry[] => [
    { label: "Run…", icon: "play", action: () => flows.run(flow.id) },
    { label: "Open", icon: "arrow.right", action: () => flows.select(flow.id) },
    { label: "Open as Flow", icon: "arrow.triangle.branch", action: () => flows.duplicateAsFlow(flow.id) },
    { label: "Export…", icon: "square.and.arrow.up", action: () => void flows.exportFlow(flow.id) },
    { divider: true },
    {
      label: "Delete Campaign…",
      icon: "trash",
      destructive: true,
      action: () => {
        flows.deleting = flow.id;
      },
    },
  ];
  return (
    <div
      className={last ? "sb-row" : "sb-row sb-row-line"}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        flows.select(flow.id);
      }}
      onContextMenu={(e) => menu.open(e, actions())}
    >
      <span className="sb-col-name sb-row-name">
        <StepIcon symbol="magnifyingglass" group="browser" size={28} />
        <span className="sb-row-words">
          <span className="sb-row-title">{flow.name || "Untitled campaign"}</span>
          <span className="sb-row-sub">{host}</span>
        </span>
      </span>
      <span className="sb-row-cell" style={{ width: 110 }} title={kwText}>
        {kwText}
      </span>
      <span className="sb-row-cell" style={{ width: 120 }}>
        {searchEngineLabel(spec.search_engine)}
      </span>
      <span className="sb-row-cell" style={{ width: 130 }}>
        <Pill
          text={actionModeLabel(spec.action_mode)}
          color={spec.action_mode === "click_and_browse" ? Paint.accentText : Paint.text2}
          fill={spec.action_mode === "click_and_browse" ? Paint.accentSoft : Paint.hover}
        />
      </span>
      <span className="sb-row-cell" style={{ width: 110 }}>
        {proxyModeLabel(spec.proxy_mode)}
      </span>
      <div className="sb-row-actions" style={{ width: actionsWidth }}>
        <Button kind="tinted" small icon="play.fill" title="Choose profiles and run this campaign" aria-label={`Run ${flow.name}`} onClick={() => flows.run(flow.id)}>
          Run
        </Button>
        <Button small onClick={() => flows.select(flow.id)}>
          Open
        </Button>
        <Menu items={actions} kind="plain" align="end" title="More" aria-label={`More for ${flow.name}`}>
          <Icon name="ellipsis" size={13} weight="semibold" />
        </Menu>
      </div>
      {menu.element}
    </div>
  );
}

// MARK: One campaign editor

export function SearchBoostEditor() {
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
  const spec = draft ? flowSearchBoost(draft) : undefined;
  const ready = spec ? canRunSearchBoost(spec) : false;

  return (
    <div className="sb-page">
      <TopBar
        leading={
          <>
            <BackButton title="Search Traffic" onClick={() => flows.close()} />
            <Input
              ref={nameField}
              plain
              value={draft?.name ?? ""}
              aria-label="Campaign name"
              prompt="Campaign name"
              className="sb-name"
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
            <Button
              icon="arrow.triangle.branch"
              disabled={!draft}
              title="Copy this campaign into Flows to inspect or customize individual steps"
              onClick={() => draft && flows.duplicateAsFlow(draft.id)}
            >
              Open as Flow
            </Button>
            <Button
              kind="primary"
              icon="play.fill"
              disabled={busy || !ready}
              title={!ready ? "Add a target domain and keywords first" : `Choose profiles and run this campaign (${shortcut("R")})`}
              onClick={() => flows.openRun()}
            >
              Run
            </Button>
          </>
        }
      />
      <div className="sb-tabs">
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
      {draft && spec && (
        <div className="sb-body">
          {flows.tab === "schedule" ? (
            <ScheduleTab key={draft.id} flow={draft} />
          ) : flows.tab === "runs" ? (
            <RunsTab />
          ) : (
            <SearchBoostSetup spec={spec} onRun={() => flows.openRun()} busy={busy} />
          )}
        </div>
      )}
      {(flows.dirty || flows.saveError !== undefined) && (
        <SaveBar
          text="Unsaved changes"
          error={flows.saveError}
          saving={flows.saving}
          canSave={flows.dirty}
          onRevert={() => flows.discard()}
          onSave={() => void flows.save()}
        />
      )}
    </div>
  );
}

// MARK: Setup split workbench

function parseFileKeywords(path: string, contents: string): string[] {
  const isCsv = path.trim().toLowerCase().endsWith(".csv");
  const lines = contents.split(/\r\n|\n|\r/).map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
  if (!isCsv || lines.length === 0) return lines;
  const header = lines[0].split(",").map((c) => c.replace(/^"|"$/g, "").trim().toLowerCase());
  const idx = ["keyword", "keywords", "query", "term"].map((k) => header.indexOf(k)).find((i) => i >= 0) ?? 0;
  return lines
    .slice(1)
    .map((row) => (row.split(",")[idx] ?? "").replace(/^"|"$/g, "").trim())
    .filter((x) => x !== "");
}

function SearchBoostSetup({ spec, onRun, busy }: { spec: SearchBoostSpec; onRun: () => void; busy: boolean }) {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const [filePreview, setFilePreview] = useState<{ path: string; words: string[]; error?: string }>();

  useEffect(() => {
    const path = spec.keywords_file.trim();
    if (spec.keyword_source !== "file" || !path) {
      setFilePreview(undefined);
      return;
    }
    let alive = true;
    readTextFile(path).then(
      (txt) => {
        if (alive) setFilePreview({ path, words: parseFileKeywords(path, txt) });
      },
      (e) => {
        if (alive) setFilePreview({ path, words: [], error: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      alive = false;
    };
  }, [spec.keyword_source, spec.keywords_file]);

  const update = (patch: Partial<SearchBoostSpec>, group?: string) => {
    flows.edit((f) => {
      setFlowSearchBoost(f, { ...flowSearchBoost(f), ...patch });
    }, group);
  };

  const pickFile = async () => {
    const paths = await askOpenPaths({ types: ["txt", "csv"] });
    if (paths[0]) update({ keywords_file: paths[0], keyword_source: "file" });
  };

  const cleanTarget = normalizeTargetPattern(spec.target_domain);
  const cleanHost = cleanTarget.display;
  const inlineWords = parseKeywordsText(spec.keywords);
  const previewWords = spec.keyword_source === "file" ? (filePreview?.words ?? []) : inlineWords;
  const estimate = estimateRunMinutes(spec, spec.keyword_source === "file" ? filePreview?.words.length : undefined);
  const checks = checkSearchBoost(spec, app.proxyPool.length);
  const ready = canRunSearchBoost(spec);

  return (
    <div className="sb-split">
      <div className="sb-form-scroll">
        <div className="sb-form">
          <div className="sb-presets-bar">
            <span className="sb-presets-label">Presets:</span>
            {searchBoostPresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="sb-preset-btn"
                title={preset.tagline}
                onClick={() => update(preset.patch)}
              >
                <Icon name={preset.symbol} size={12} weight="semibold" />
                <span>{preset.name}</span>
              </button>
            ))}
          </div>

          <section className="sb-section">
            <div className="sb-section-head">
              <span className="sb-section-title">Target & search</span>
              {cleanHost && (
                <span className={`sb-domain-preview${isValidDomain(spec.target_domain) ? "" : " sb-domain-preview-warn"}`}>
                  {isValidDomain(spec.target_domain) ? `Matches ${cleanHost}` : `Check: ${cleanHost}`}
                </span>
              )}
            </div>
            <Panel>
              <Row label={<Explained title="Target website or pattern" hint="Supports example.com, example.com/*, example.com/blog/*, or *.example.com/docs/*" />}>
                <Input
                  value={spec.target_domain}
                  prompt="example.com or example.com/blog/*"
                  width={260}
                  mono
                  aria-label="Target website or pattern"
                  onChange={(v) => update({ target_domain: v }, "target_domain")}
                />
              </Row>
              {spec.action_mode === "click_and_browse" && (
                <Row label={<Explained title="When multiple pages match" hint="Randomly selects any matching page from your target site on that result page." />}>
                  <Segmented<ResultPickMode>
                    aria-label="When multiple pages match"
                    value={spec.result_pick}
                    onChange={(v) => update({ result_pick: v })}
                    options={[
                      { value: "random", label: "Random page" },
                      { value: "first", label: "First match" },
                    ]}
                  />
                </Row>
              )}
              <Row label={<Explained title="Search engine" hint="Both picks Google or Bing at random per keyword." />}>
                <Segmented<SearchEngineMode>
                  aria-label="Search engine"
                  value={spec.search_engine}
                  onChange={(v) => update({ search_engine: v })}
                  options={[
                    { value: "both", label: "Both" },
                    { value: "google", label: "Google" },
                    { value: "bing", label: "Bing" },
                  ]}
                />
              </Row>
              <Row label={<Explained title="After finding target" hint="Click & browse opens the result and acts like a visitor." />}>
                <Segmented<SearchActionMode>
                  aria-label="After finding target"
                  value={spec.action_mode}
                  onChange={(v) => update({ action_mode: v })}
                  options={[
                    { value: "click_and_browse", label: "Click & browse" },
                    { value: "impression_only", label: "Impressions only" },
                  ]}
                />
              </Row>
              <Row label={<Explained title="Result pages to check" hint="Scrolls each page; handles Google Next & More results." />}>
                <span className="sb-inline">
                  <NumberField
                    value={spec.max_pages}
                    min={1}
                    max={10}
                    width={64}
                    label="Max result pages"
                    onChange={(n) => update({ max_pages: n })}
                  />
                  <span className="sb-unit">{spec.max_pages === 1 ? "page" : "pages"}</span>
                </span>
              </Row>
            </Panel>
          </section>

          <section className="sb-section">
            <div className="sb-section-head">
              <span className="sb-section-title">Keywords</span>
              <Segmented<KeywordSourceMode>
                aria-label="Keyword source"
                value={spec.keyword_source}
                onChange={(v) => update({ keyword_source: v })}
                options={[
                  { value: "inline", label: "Type list" },
                  { value: "file", label: "From file" },
                ]}
              />
            </div>
            <Panel>
              {spec.keyword_source === "inline" ? (
                <div className="sb-kw-block">
                  <TextArea
                    value={spec.keywords}
                    height={118}
                    aria-label="Keywords"
                    placeholder={"One keyword per line, or separated by commas\n# Lines starting with # are skipped"}
                    onChange={(v) => update({ keywords: v }, "keywords")}
                  />
                  <div className="sb-kw-foot">
                    <span>{inlineWords.length === 0 ? "No keywords entered yet" : plural(inlineWords.length, "keyword")}</span>
                    <Button
                      small
                      disabled={inlineWords.length < 2}
                      onClick={() => update({ keywords: dedupeKeywordsText(spec.keywords) })}
                    >
                      Remove duplicates
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="sb-kw-block">
                  <div className="sb-file-row">
                    <Input
                      value={spec.keywords_file}
                      prompt="~/Downloads/keywords.txt or .csv"
                      mono
                      aria-label="Keywords file path"
                      style={{ flex: 1 }}
                      onChange={(v) => update({ keywords_file: v }, "keywords_file")}
                    />
                    <Button icon="folder" onClick={() => void pickFile()}>
                      Choose…
                    </Button>
                  </div>
                  <div className="sb-kw-foot">
                    {filePreview?.error ? (
                      <span style={{ color: Paint.warn }}>Preview unavailable: {filePreview.error}</span>
                    ) : filePreview && filePreview.path === spec.keywords_file.trim() ? (
                      <span>{plural(filePreview.words.length, "keyword")} found in file</span>
                    ) : (
                      <span>Supports .txt (one per line) or .csv (keyword/query/term column or column 1).</span>
                    )}
                  </div>
                </div>
              )}
              <Row label={<Explained title="Shuffle keywords" hint="Randomizes order on each profile run." />}>
                <Knob
                  checked={spec.shuffle_keywords}
                  aria-label="Shuffle keywords"
                  onChange={(on) => update({ shuffle_keywords: on })}
                />
              </Row>
              <Row label={<Explained title="Limit per run" hint="0 runs every keyword in the list." />}>
                <span className="sb-inline">
                  <NumberField
                    value={spec.max_keywords}
                    min={0}
                    max={10000}
                    width={74}
                    label="Max keywords per run"
                    onChange={(n) => update({ max_keywords: n })}
                  />
                  <span className="sb-unit">{spec.max_keywords === 0 ? "(all)" : "keywords"}</span>
                </span>
              </Row>
            </Panel>
          </section>

          <section className="sb-section">
            <div className="sb-section-head">
              <span className="sb-section-title">Proxy & identity</span>
              <span className="sb-section-hint">{app.proxyPool.length === 0 ? "No pool proxies yet" : `${plural(app.proxyPool.length, "proxy", "proxies")} in pool`}</span>
            </div>
            <Panel>
              <Row label={<Explained title="Connection / proxy" hint="Pool & IP modes fall back to each other. Direct removes any proxy and uses your own IP." />}>
                <Segmented<ProxyRotationMode>
                  aria-label="Connection / proxy"
                  value={spec.proxy_mode}
                  onChange={(v) => update(v === "direct" ? { proxy_mode: v, after_run_proxy: false } : { proxy_mode: v })}
                  options={[
                    { value: "pool", label: "Pool" },
                    { value: "ip", label: "Rotate IP" },
                    { value: "keep", label: "Keep" },
                    { value: "direct", label: "Direct" },
                  ]}
                />
              </Row>
              {spec.proxy_mode !== "keep" && spec.proxy_mode !== "direct" && (
                <>
                  <Row label={<Explained title="Rotate before first keyword" hint="Off: starts searching immediately in the opened browser without closing and relaunching it first." />}>
                    <Knob
                      checked={spec.rotate_on_start}
                      aria-label="Rotate before first keyword"
                      onChange={(on) => update({ rotate_on_start: on })}
                    />
                  </Row>
                  <Row label={<Explained title="Rotate before each keyword" hint="Turn off to keep the same proxy across keywords (still rotates on CAPTCHA/error)." />}>
                    <Knob
                      checked={spec.rotate_per_keyword}
                      aria-label="Rotate before each keyword"
                      onChange={(on) => update({ rotate_per_keyword: on })}
                    />
                  </Row>
                  <Row label={<Explained title="New fingerprint on rotate" hint="Queues a fresh fingerprint seed before the browser reopens." />}>
                    <Knob
                      checked={spec.rotate_fingerprint}
                      aria-label="New fingerprint on rotate"
                      onChange={(on) => update({ rotate_fingerprint: on })}
                    />
                  </Row>
                  <Row label={<Explained title="Country filter" hint="Optional 2-letter code for pool picks (e.g. US, IN, GB)." />}>
                    <Input
                      value={spec.proxy_country}
                      prompt="Any"
                      width={76}
                      mono
                      aria-label="Proxy country filter"
                      onChange={(v) => update({ proxy_country: v.toUpperCase().slice(0, 2) }, "proxy_country")}
                    />
                  </Row>
                  <Row label={<Explained title="Unused pool proxies only" hint="Leave off for small pools or when reusing proxies across profiles." />}>
                    <Knob
                      checked={spec.proxy_unused}
                      aria-label="Unused pool proxies only"
                      onChange={(on) => update({ proxy_unused: on })}
                    />
                  </Row>
                  <Row label={<Explained title="Checked proxies only" hint="Only picks pool proxies that passed their last check." />}>
                    <Knob
                      checked={spec.proxy_working}
                      aria-label="Checked proxies only"
                      onChange={(on) => update({ proxy_working: on })}
                    />
                  </Row>
                </>
              )}
            </Panel>
          </section>

          <section className="sb-section">
            <div className="sb-section-head">
              <span className="sb-section-title">Human behavior</span>
              <span className="sb-section-hint">Makes each session look organic</span>
            </div>
            <Panel>
              {spec.action_mode === "click_and_browse" && (
                <>
                  <Row label={<Explained title="Click other sites too" hint="Visits non-target, non-ad organic results so Google sees realistic comparison behavior." />}>
                    <span className="sb-inline">
                      <NumberField
                        value={spec.other_sites_count}
                        min={0}
                        max={3}
                        width={64}
                        label="Other sites per keyword"
                        onChange={(n) => update({ other_sites_count: n })}
                      />
                      <span className="sb-unit">{spec.other_sites_count === 0 ? "off" : spec.other_sites_count === 1 ? "site / kw" : "sites / kw"}</span>
                    </span>
                  </Row>
                  {spec.other_sites_count > 0 && (
                    <>
                      <Row label={<Explained title="When to visit other sites" hint="Before target ends each keyword on your site (stronger last-click signal)." />}>
                        <Segmented<OtherSitesMode>
                          aria-label="When to visit other sites"
                          value={spec.other_sites_mode}
                          onChange={(v) => update({ other_sites_mode: v })}
                          options={[
                            { value: "before_target", label: "Before target" },
                            { value: "random", label: "Random" },
                            { value: "only_if_missing", label: "If missing" },
                          ]}
                        />
                      </Row>
                      <Row label={<Explained title="Skim time on other sites" hint="Shorter visit on competitors before returning to the results page." />}>
                        <span className="sb-inline">
                          <Input
                            value={spec.other_sites_seconds}
                            prompt="8-22"
                            width={96}
                            aria-label="Other sites skim duration"
                            onChange={(v) => update({ other_sites_seconds: v }, "other_sites_seconds")}
                          />
                          <span className="sb-unit">sec</span>
                        </span>
                      </Row>
                    </>
                  )}
                </>
              )}
              <Row label={<Explained title="Pre-search warm-up" hint="Runs one unrelated everyday search first (re-runs after clearing history/cookies)." />}>
                <Knob
                  checked={spec.warmup_before_search}
                  aria-label="Pre-search warm-up"
                  onChange={(on) => update({ warmup_before_search: on })}
                />
              </Row>
              {spec.warmup_before_search && spec.action_mode === "click_and_browse" && (
                <Row label={<Explained title="Warm-up skim time" hint="Seconds to browse a neutral organic result during warm-up." />}>
                  <span className="sb-inline">
                    <Input
                      value={spec.warmup_seconds}
                      prompt="12-25"
                      width={96}
                      aria-label="Warm-up skim duration"
                      onChange={(v) => update({ warmup_seconds: v }, "warmup_seconds")}
                    />
                    <span className="sb-unit">sec</span>
                  </span>
                </Row>
              )}
              <Row label={<Explained title="Mix in everyday searches" hint="Inserts an unrelated natural search during each round (not logged to your target CSV)." />}>
                <Knob
                  checked={spec.mix_natural_queries}
                  aria-label="Mix in everyday searches"
                  onChange={(on) => update({ mix_natural_queries: on })}
                />
              </Row>
              <Row label={<Explained title="Hover & read before clicking" hint="Drifts the mouse over snippets and pauses briefly before clicking results." />}>
                <Knob
                  checked={spec.read_before_click}
                  aria-label="Hover & read before clicking"
                  onChange={(on) => update({ read_before_click: on })}
                />
              </Row>
              {spec.action_mode === "click_and_browse" && (
                <Row label={<Explained title="Vary browsing style" hint="Alternates between deep reading with text selection, link exploring, and quick clicking." />}>
                  <Knob
                    checked={spec.vary_browse_style}
                    aria-label="Vary browsing style"
                    onChange={(on) => update({ vary_browse_style: on })}
                  />
                </Row>
              )}
            </Panel>
          </section>

          <section className="sb-section">
            <div className="sb-section-head">
              <span className="sb-section-title">Pacing, CAPTCHA & reporting</span>
            </div>
            <Panel>
              {spec.action_mode === "click_and_browse" && (
                <Row label={<Explained title="Time on target site" hint="Seconds or a random range like 45-90." />}>
                  <span className="sb-inline">
                    <Input
                      value={spec.browse_seconds}
                      prompt="45-90"
                      width={96}
                      aria-label="Browse duration"
                      onChange={(v) => update({ browse_seconds: v }, "browse_seconds")}
                    />
                    <span className="sb-unit">sec</span>
                  </span>
                </Row>
              )}
              <Row label={<Explained title="Pause between keywords" hint="Seconds or a random range like 8-18." />}>
                <span className="sb-inline">
                  <Input
                    value={spec.keyword_pause}
                    prompt="8-18"
                    width={96}
                    aria-label="Pause between keywords"
                    onChange={(v) => update({ keyword_pause: v }, "keyword_pause")}
                  />
                  <span className="sb-unit">sec</span>
                </span>
              </Row>
              <Row label={<Explained title="Retries on CAPTCHA / error" hint="Tries Masq's solver first, then rotates proxy and retries." />}>
                <NumberField
                  value={spec.max_retries}
                  min={0}
                  max={5}
                  width={64}
                  label="Max retries"
                  onChange={(n) => update({ max_retries: n })}
                />
              </Row>
              <Row label={<Explained title="CSV log file" hint="Leave empty to log inside Masq's run history only." />}>
                <Input
                  value={spec.log_csv_path}
                  prompt="~/Downloads/search-traffic-log.csv"
                  width={260}
                  mono
                  aria-label="CSV log file"
                  onChange={(v) => update({ log_csv_path: v }, "log_csv_path")}
                />
              </Row>
              {spec.log_csv_path.trim() !== "" && (
                <Row label={<Explained title="Separate CSV per profile" hint="Prevents header conflicts when running profiles in parallel." />}>
                  <Knob
                    checked={spec.csv_per_profile}
                    aria-label="Separate CSV per profile"
                    onChange={(on) => update({ csv_per_profile: on })}
                  />
                </Row>
              )}
            </Panel>
          </section>

          <section className="sb-section">
            <div className="sb-section-head">
              <span className="sb-section-title">Loop & after each run</span>
              <span className="sb-section-hint">
                {spec.loop_runs === 0 ? "Runs until stopped" : spec.loop_runs === 1 ? "Single round" : `${spec.loop_runs} rounds`}
              </span>
            </div>
            <Panel>
              <Row label={<Explained title="Repeat campaign" hint="Run once, repeat a set number of rounds, or loop until stopped." />}>
                <Segmented<"once" | "repeat" | "forever">
                  aria-label="Repeat campaign"
                  value={spec.loop_runs === 0 ? "forever" : spec.loop_runs === 1 ? "once" : "repeat"}
                  onChange={(mode) => {
                    if (mode === "once") update({ loop_runs: 1 });
                    else if (mode === "forever") update({ loop_runs: 0 });
                    else update({ loop_runs: spec.loop_runs > 1 ? spec.loop_runs : 3 });
                  }}
                  options={[
                    { value: "once", label: "Once" },
                    { value: "repeat", label: "Repeat" },
                    { value: "forever", label: "Until stopped" },
                  ]}
                />
              </Row>
              {spec.loop_runs > 1 && (
                <Row label={<Explained title="Number of rounds" hint="Each round reshuffles keywords when Shuffle is on." />}>
                  <span className="sb-inline">
                    <NumberField
                      value={spec.loop_runs}
                      min={2}
                      max={1000}
                      width={74}
                      label="Number of rounds"
                      onChange={(n) => update({ loop_runs: n })}
                    />
                    <span className="sb-unit">rounds</span>
                  </span>
                </Row>
              )}
              {spec.loop_runs !== 1 && (
                <Row label={<Explained title="Pause between rounds" hint="Seconds or a random range like 15-30." />}>
                  <span className="sb-inline">
                    <Input
                      value={spec.loop_pause}
                      prompt="15-30"
                      width={96}
                      aria-label="Pause between rounds"
                      onChange={(v) => update({ loop_pause: v }, "loop_pause")}
                    />
                    <span className="sb-unit">sec</span>
                  </span>
                </Row>
              )}
              {spec.proxy_mode !== "direct" && (
                <Row label={<Explained title="Change proxy after each round" hint="Uses your Proxy rotation mode (or pool fallback when Keep is selected)." />}>
                  <Knob
                    checked={spec.after_run_proxy}
                    aria-label="Change proxy after each round"
                    onChange={(on) => update({ after_run_proxy: on })}
                  />
                </Row>
              )}
              <Row label={<Explained title="New fingerprint seed after each round" hint="Gives the profile a new device seed before the next round." />}>
                <Knob
                  checked={spec.after_run_seed}
                  aria-label="New fingerprint seed after each round"
                  onChange={(on) => update({ after_run_seed: on })}
                />
              </Row>
              <div className="sb-clear-block">
                <div className="sb-clear-head">
                  <Explained title="Clear profile data after each round" hint="Closes the browser briefly so SQLite files and caches are unlocked, clears them, then reopens." />
                </div>
                <div className="sb-clear-chips" role="group" aria-label="Clear profile data categories">
                  {clearDataChoices.map((c) => {
                    const isAll = c.key === "everything";
                    const active = spec.after_run_clear.includes(c.key);
                    const toggle = () => {
                      let next: ClearCategory[];
                      if (isAll) {
                        next = active ? [] : ["everything"];
                      } else {
                        const base: ClearCategory[] = spec.after_run_clear.filter((x) => x !== "everything");
                        next = base.includes(c.key) ? base.filter((x) => x !== c.key) : [...base, c.key];
                      }
                      update({ after_run_clear: next });
                    };
                    return (
                      <button
                        key={c.key}
                        type="button"
                        aria-pressed={active}
                        className={`sb-clear-chip${isAll ? " sb-clear-chip-danger" : ""}${active ? " sb-clear-chip-on" : ""}`}
                        onClick={toggle}
                      >
                        {active && <Icon name="checkmark.circle.fill" size={12} />}
                        <span>{c.label}</span>
                      </button>
                    );
                  })}
                </div>
                {spec.after_run_clear.includes("everything") && (
                  <div className="sb-clear-warn">
                    Everything wipes cookies, logins, history, cache, and site storage after each round. The profile's fingerprint seed file stays.
                  </div>
                )}
              </div>
              {(spec.after_run_proxy || spec.after_run_seed || spec.after_run_clear.length > 0) && (
                <Row label={<Explained title="Also reset after the final round" hint="If clearing data, the final round leaves the browser closed and clean." />}>
                  <Knob
                    checked={spec.clear_after_final}
                    aria-label="Also reset after the final round"
                    onChange={(on) => update({ clear_after_final: on })}
                  />
                </Row>
              )}
            </Panel>
          </section>
        </div>
      </div>

      {/* Right rail: live Campaign Blueprint & Readiness */}
      <aside className="sb-rail" aria-label="Campaign blueprint">
        <div className="sb-rail-head">
          <span className="sb-rail-title">Campaign blueprint</span>
          <span className="sb-rail-meta">{spec.max_retries > 0 ? `${spec.max_retries} retries` : "no retries"}</span>
        </div>

        <ol className="sb-route">
          <li className="sb-route-step">
            <span className="sb-route-dot sb-route-dot-accent">
              <Icon name="doc.text" size={11} weight="semibold" />
            </span>
            <div>
              <div className="sb-route-label">Load keywords</div>
              <div className="sb-route-detail">
                {spec.keyword_source === "file"
                  ? spec.keywords_file.trim()
                    ? `${spec.keywords_file.split(/[\\/]/).pop()}${spec.shuffle_keywords ? " (shuffled)" : ""}`
                    : "Choose a .txt or .csv file"
                  : `${plural(inlineWords.length, "keyword")}${spec.shuffle_keywords ? " (shuffled)" : ""}`}
              </div>
            </div>
          </li>
          <li className="sb-route-step">
            <span className="sb-route-dot">
              <Icon name="network" size={11} weight="semibold" />
            </span>
            <div>
              <div className="sb-route-label">{proxyModeLabel(spec.proxy_mode)}</div>
              <div className="sb-route-detail">
                {spec.proxy_mode === "direct"
                  ? "No proxy (uses your direct connection)"
                  : spec.proxy_mode === "keep"
                    ? "Uses each profile's assigned proxy"
                    : `${spec.rotate_per_keyword ? "Every keyword" : spec.rotate_on_start ? "On start & block" : "On CAPTCHA / error"}${spec.rotate_fingerprint ? " + new seed" : ""}`}
              </div>
            </div>
          </li>
          <li className="sb-route-step">
            <span className="sb-route-dot sb-route-dot-accent">
              <Icon name="magnifyingglass" size={11} weight="semibold" />
            </span>
            <div>
              <div className="sb-route-label">{searchEngineLabel(spec.search_engine)}</div>
              <div className="sb-route-detail">
                {spec.warmup_before_search ? "Warm-up, then " : "Scroll & "}
                check up to {plural(spec.max_pages, "page")}
                {spec.mix_natural_queries ? " + natural query" : ""}
              </div>
            </div>
          </li>
          <li className="sb-route-step">
            <span className={`sb-route-dot${spec.action_mode === "click_and_browse" ? " sb-route-dot-good" : ""}`}>
              <Icon name={spec.action_mode === "click_and_browse" ? "cursorarrow.click" : "globe"} size={11} weight="semibold" />
            </span>
            <div>
              <div className="sb-route-label">
                {spec.action_mode === "click_and_browse" ? `Click ${cleanHost || "target"}` : "Impression only"}
              </div>
              <div className="sb-route-detail">
                {spec.action_mode === "click_and_browse"
                  ? `${spec.other_sites_count > 0 ? `${spec.other_sites_count} other (${spec.other_sites_seconds.trim() || "8-22"}s), ` : ""}target ${spec.browse_seconds.trim() || "45-90"}s, pause ${spec.keyword_pause.trim() || "8-18"}s`
                  : `Scroll result into view, pause ${spec.keyword_pause.trim() || "8-18"}s`}
              </div>
            </div>
          </li>
          <li className="sb-route-step">
            <span className="sb-route-dot">
              <Icon name="checkmark.shield" size={11} weight="semibold" />
            </span>
            <div>
              <div className="sb-route-label">Log & recover</div>
              <div className="sb-route-detail">
                {spec.log_csv_path.trim() ? (spec.csv_per_profile ? "CSV per profile" : "Append shared CSV") : "Masq run log only"}
              </div>
            </div>
          </li>
          <li className="sb-route-step">
            <span className={`sb-route-dot${spec.loop_runs !== 1 || afterRunSummary(spec) ? " sb-route-dot-accent" : ""}`}>
              <Icon name="arrow.triangle.2.circlepath" size={11} weight="semibold" />
            </span>
            <div>
              <div className="sb-route-label">
                {spec.loop_runs === 0 ? "Loop until stopped" : spec.loop_runs > 1 ? `Repeat ${spec.loop_runs} rounds` : "After run"}
              </div>
              <div className="sb-route-detail">
                {afterRunSummary(spec) || (spec.loop_runs !== 1 ? `Pause ${spec.loop_pause.trim() || "15-30"}s between rounds` : "No reset configured")}
              </div>
            </div>
          </li>
        </ol>

        <div className="sb-rail-card">
          <div className="sb-rail-subhead">
            <span>{estimate?.perRound ? "Est. time / round" : "Estimated time / profile"}</span>
          </div>
          {estimate ? (
            <>
              <div className="sb-estimate-val">
                {estimate.min === estimate.max ? `~${estimate.min} min` : `~${estimate.min}–${estimate.max} min`}
              </div>
              <div className="sb-estimate-sub">
                {estimate.perRound
                  ? `${plural(estimate.count, "keyword")} each round (loops until stopped)`
                  : `${plural(estimate.count, "keyword")} × ${plural(estimate.rounds, "round")} (before retries)`}
              </div>
            </>
          ) : (
            <div className="sb-estimate-sub">Add keywords to estimate run length.</div>
          )}
        </div>

        {previewWords.length > 0 && (
          <div className="sb-rail-card">
            <div className="sb-rail-subhead">
              <span>Keyword preview</span>
              <span className="sb-rail-meta">{previewWords.length}</span>
            </div>
            <div className="sb-chips">
              {previewWords.slice(0, 8).map((kw, i) => (
                <span key={`${kw}-${i}`} className="sb-kw-chip" title={kw}>
                  {kw}
                </span>
              ))}
              {previewWords.length > 8 && (
                <span className="sb-kw-chip sb-kw-chip-more">+{previewWords.length - 8} more</span>
              )}
            </div>
          </div>
        )}

        <div className="sb-rail-card">
          <div className="sb-rail-subhead">
            <span>Readiness</span>
          </div>
          <ul className="sb-checks">
            {checks.map((c, i) => (
              <li key={i} className="sb-check">
                <span
                  className="sb-check-icon"
                  style={{ color: c.level === "ok" ? Paint.good : c.level === "warn" ? Paint.warn : Paint.bad }}
                >
                  <Icon
                    name={c.level === "ok" ? "checkmark.circle.fill" : "exclamationmark.triangle.fill"}
                    size={13}
                  />
                </span>
                <span>{c.text}</span>
              </li>
            ))}
          </ul>
        </div>

        <Button kind="primary" icon="play.fill" disabled={busy || !ready} onClick={onRun}>
          Run Campaign
        </Button>
      </aside>
    </div>
  );
}
