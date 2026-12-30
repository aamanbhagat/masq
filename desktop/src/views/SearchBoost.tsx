// Automations → Search Traffic: campaign list, two-column setup workbench (v2), and built-in Analytics tab.
// Each campaign is a Masq Flow (kind "search_boost"; see kit/searchBoost.ts), so runs, schedules,
// live logs, Run Plans, MCP and .masqflow.json export/import all work natively.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { readTextFile } from "../app/files";
import { plural } from "../kit/format";
import { shortcut } from "../native";
import type { Flow } from "../kit/flowTree";
import type { FlowTab } from "../app/FlowModel";
import {
  actionModeLabel, afterRunSummary, canRunSearchBoost, checkSearchBoost, clearDataChoices, clickPolicyLabel,
  dedupeKeywordsText, estimateRunMinutes, flowSearchBoost, isValidDomain, normalizeDomain, normalizeTargetPattern,
  parseKeywordsText, proxyFailPolicyLabel, proxyModeLabel, searchBoostPresets, searchEngineLabel,
  serpFeatureChoices, setFlowSearchBoost, type ClickPolicy, type EngineStickiness, type KeywordSourceMode,
  type LogFormat, type OtherSitesMode, type ProxyFailPolicy, type ProxyRotationMode, type ResultPickMode,
  type SearchActionMode, type SearchBoostSpec, type SearchEngineMode, type SerpFeature,
} from "../kit/searchBoost";
import {
  exportRowsToCsv, importGscQueriesCsv, parseKeywordsFile, parseSearchLogText, summarizeSearchLog,
  type SearchLogRow,
} from "../kit/searchBoostKeywords";
import type { ClearCategory } from "../kit/models";
import {
  BackButton, Button, EmptyState, Explained, Icon, Input, Knob, Menu, Paint, Panel, Pill, ProgressView, Row, SaveBar,
  Segmented, Spacer, TabStrip, TextArea, TopBar, askOpenPaths, useContextMenu, type MenuEntry,
} from "../ui";
import { StepIcon } from "./FlowEditor";
import { NumberField, RunStrip, RunsTab, ScheduleTab } from "./FlowRun";
import { SearchBoostAI } from "./SearchBoostAI";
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
          text="Give Masq a target website and a list of keywords (typed, CSV/TSV, or imported from Google Search Console). It handles regional routing, strict organic click verification, proxy health gating, multi-locale bot checks, and locked CSV/JSONL analytics."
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
        : spec.keyword_sync_url.trim()
          ? "Sync URL"
          : "No file"
      : kwCount === 0
        ? spec.keyword_sync_url.trim()
          ? "Sync URL"
          : "None yet"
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
  const [aiOpen, setAiOpen] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const focusName = app.focusName;
  useEffect(() => {
    if (!focusName) return;
    app.focusName = false;
    nameField.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusName]);

  const draft = flows.draft;
  const tab: FlowTab =
    flows.tab === "steps" || flows.tab === "schedule" || flows.tab === "runs" || flows.tab === "health"
      ? flows.tab
      : "steps";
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
              kind={aiOpen ? "tinted" : "secondary"}
              icon="wand.and.stars"
              disabled={!draft}
              title="Ask AI follow-up questions to configure the best campaign settings using any model from Settings → AI (Claude, APIs, local Ollama/LM Studio, or MCP)"
              onClick={() => setAiOpen((v) => !v)}
            >
              Ask AI
            </Button>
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
            { value: "health", label: "Analytics" },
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
        <div className="sb-editor-shell">
          <div className="sb-body">
            {tab === "schedule" ? (
              <ScheduleTab key={draft.id} flow={draft} />
            ) : tab === "runs" ? (
              <RunsTab />
            ) : tab === "health" ? (
              <SearchBoostAnalytics flowId={draft.id} spec={spec} campaignName={draft.name || "campaign"} />
            ) : (
              <SearchBoostSetup spec={spec} onRun={() => flows.openRun()} busy={busy} />
            )}
          </div>
          {aiOpen && (
            <SearchBoostAI
              flowId={draft.id}
              campaignName={draft.name || "campaign"}
              spec={spec}
              onApply={(patch, newName) => {
                flows.edit((f) => {
                  if (newName && newName.trim()) f.name = newName.trim();
                  setFlowSearchBoost(f, { ...flowSearchBoost(f), ...patch });
                });
              }}
              onClose={() => setAiOpen(false)}
            />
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

// MARK: Browser file download helper

function downloadText(filename: string, contents: string, mime = "text/plain;charset=utf-8"): void {
  const blob = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// MARK: Setup split workbench

function SearchBoostSetup({ spec, onRun, busy }: { spec: SearchBoostSpec; onRun: () => void; busy: boolean }) {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const gscInputRef = useRef<HTMLInputElement>(null);
  const [filePreview, setFilePreview] = useState<{ path: string; words: string[]; error?: string }>();
  const [gscStatus, setGscStatus] = useState<string>("");

  useEffect(() => {
    const path = spec.keywords_file.trim();
    if (spec.keyword_source !== "file" || !path) {
      setFilePreview(undefined);
      return;
    }
    let alive = true;
    readTextFile(path).then(
      (txt) => {
        if (alive) setFilePreview({ path, words: parseKeywordsFile(path, txt) });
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
    const paths = await askOpenPaths({ types: ["txt", "csv", "tsv"] });
    if (paths[0]) update({ keywords_file: paths[0], keyword_source: "file" });
  };

  const pickNaturalFile = async () => {
    const paths = await askOpenPaths({ types: ["txt"] });
    if (paths[0]) update({ natural_queries_file: paths[0] });
  };

  const handleGscFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const txt = await file.text();
      const opps = importGscQueriesCsv(txt, { minImpressions: 10, maxCtr: 0.1, maxPosition: 40, limit: 100 });
      if (opps.length === 0) {
        setGscStatus("No matching queries found (need Query + Impressions columns).");
        return;
      }
      const existing = parseKeywordsText(spec.keywords);
      const merged = dedupeKeywordsText([...existing, ...opps.map((o) => o.query)].join("\n"));
      update({ keyword_source: "inline", keywords: merged });
      setGscStatus(`Imported ${opps.length} high-impression, low-CTR quer${opps.length === 1 ? "y" : "ies"} from ${file.name}.`);
    } catch (e) {
      setGscStatus(`Could not parse GSC CSV: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const cleanTarget = normalizeTargetPattern(spec.target_domain);
  const cleanHost = cleanTarget.display;
  const inlineWords = parseKeywordsText(spec.keywords);
  const previewWords = spec.keyword_source === "file" ? (filePreview?.words ?? []) : inlineWords;
  const estimate = estimateRunMinutes(spec, spec.keyword_source === "file" ? filePreview?.words.length : undefined);
  const checks = checkSearchBoost(spec, app.proxyPool.length);
  const ready = canRunSearchBoost(spec);

  const toggleFeature = (key: SerpFeature) => {
    const has = spec.serp_features.includes(key);
    if (has && spec.serp_features.length === 1) return;
    const next = has ? spec.serp_features.filter((f) => f !== key) : [...spec.serp_features, key];
    update({ serp_features: next });
  };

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
              <Row label={<Explained title="Search engine" hint="Choose Google & Bing, a single engine, or all 5 supported engines." />}>
                <Segmented<SearchEngineMode>
                  aria-label="Search engine"
                  value={spec.search_engine}
                  onChange={(v) => update({ search_engine: v })}
                  options={[
                    { value: "both", label: "G + Bing" },
                    { value: "google", label: "Google" },
                    { value: "bing", label: "Bing" },
                    { value: "duckduckgo", label: "DDG" },
                    { value: "yahoo", label: "Yahoo" },
                    { value: "brave", label: "Brave" },
                    { value: "all", label: "All 5" },
                  ]}
                />
              </Row>
              {(spec.search_engine === "both" || spec.search_engine === "all") && (
                <Row label={<Explained title="Engine stickiness" hint="Session keeps one engine per round instead of switching mid-session." />}>
                  <Segmented<EngineStickiness>
                    aria-label="Engine stickiness"
                    value={spec.engine_stickiness}
                    onChange={(v) => update({ engine_stickiness: v })}
                    options={[
                      { value: "session", label: "Per session" },
                      { value: "per_keyword", label: "Per keyword" },
                    ]}
                  />
                </Row>
              )}
              {spec.search_engine === "both" && (
                <Row label={<Explained title="Google share (%)" hint="Remainder goes to Bing (e.g. 80 = 80% Google / 20% Bing)." />}>
                  <span className="sb-inline">
                    <NumberField
                      value={spec.engine_google_pct}
                      min={0}
                      max={100}
                      width={64}
                      label="Google share percentage"
                      onChange={(n) => update({ engine_google_pct: n })}
                    />
                    <span className="sb-unit">% Google / {100 - spec.engine_google_pct}% Bing</span>
                  </span>
                </Row>
              )}
              <Row label={<Explained title="Regional engine domain" hint="Routes Google/Bing to the matching country domain & gl/hl params for your proxy country." />}>
                <Knob
                  checked={spec.localize_engine}
                  aria-label="Regional engine domain"
                  onChange={(on) => update({ localize_engine: on })}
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
              {spec.action_mode === "click_and_browse" && (
                <>
                  <Row label={<Explained title="Click integrity policy" hint="Strict human uses only real pointer clicks and never strips Referer with direct URL fallbacks." />}>
                    <Segmented<ClickPolicy>
                      aria-label="Click integrity policy"
                      value={spec.click_policy}
                      onChange={(v) => update({ click_policy: v })}
                      options={[
                        { value: "strict_human", label: "Strict human" },
                        { value: "allow_js_fallback", label: "Allow JS" },
                        { value: "allow_direct_fallback", label: "Allow direct" },
                      ]}
                    />
                  </Row>
                  <Row label={<Explained title="Verify Referer header" hint="Checks document.referrer after landing and records referer_ok in logs." />}>
                    <Knob
                      checked={spec.verify_referrer}
                      aria-label="Verify Referer header"
                      onChange={(on) => update({ verify_referrer: on })}
                    />
                  </Row>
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
                </>
              )}
              <div className="sb-clear-block">
                <div className="sb-clear-head">
                  <Explained title="Target SERP features" hint="Select which search result types are eligible to be matched and clicked." />
                </div>
                <div className="sb-clear-chips" role="group" aria-label="Target SERP features">
                  {serpFeatureChoices.map((feat) => {
                    const active = spec.serp_features.includes(feat.key);
                    return (
                      <button
                        key={feat.key}
                        type="button"
                        aria-pressed={active}
                        className={`sb-clear-chip${active ? " sb-clear-chip-on" : ""}`}
                        onClick={() => toggleFeature(feat.key)}
                      >
                        {active && <Icon name="checkmark.circle.fill" size={12} />}
                        <span>{feat.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <Row label={<Explained title="Result pages to check" hint="Scrolls each page; handles pagination across all supported engines." />}>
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
                    placeholder={"One keyword per line (commas preserved in multi-line lists)\n# Lines starting with # are skipped"}
                    onChange={(v) => update({ keywords: v }, "keywords")}
                  />
                  <div className="sb-kw-foot">
                    <span>{inlineWords.length === 0 ? "No keywords entered yet" : plural(inlineWords.length, "keyword")}</span>
                    <div className="sb-gsc-bar">
                      <input
                        ref={gscInputRef}
                        type="file"
                        accept=".csv,.tsv"
                        style={{ display: "none" }}
                        onChange={(e) => {
                          void handleGscFile(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                      <Button small icon="square.and.arrow.down" onClick={() => gscInputRef.current?.click()}>
                        Import GSC CSV
                      </Button>
                      <Button
                        small
                        disabled={inlineWords.length < 2}
                        onClick={() => update({ keywords: dedupeKeywordsText(spec.keywords) })}
                      >
                        Remove duplicates
                      </Button>
                    </div>
                  </div>
                  {gscStatus && <div className="sb-estimate-sub">{gscStatus}</div>}
                </div>
              ) : (
                <div className="sb-kw-block">
                  <div className="sb-file-row">
                    <Input
                      value={spec.keywords_file}
                      prompt="~/Downloads/keywords.txt, .csv or .tsv"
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
                      <span>{plural(filePreview.words.length, "keyword")} found in file (RFC 4180 parsed)</span>
                    ) : (
                      <span>Supports .txt, .csv, or .tsv with quoted commas & rich columns (keyword, target_url, weight, enabled).</span>
                    )}
                  </div>
                </div>
              )}
              <Row label={<Explained title="Live keyword sync URL" hint="Optional HTTPS CSV endpoint to keep keyword lists up to date between rounds." />}>
                <Input
                  value={spec.keyword_sync_url}
                  prompt="https://.../keywords.csv"
                  width={260}
                  mono
                  aria-label="Live keyword sync URL"
                  onChange={(v) => update({ keyword_sync_url: v }, "keyword_sync_url")}
                />
              </Row>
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
              <Row label={<Explained title="Max clicks per keyword" hint="Optional daily click cap per keyword (0 = unlimited). Enforced via SQLite across all profiles." />}>
                <span className="sb-inline">
                  <NumberField
                    value={spec.max_clicks_per_keyword}
                    min={0}
                    max={1000}
                    width={74}
                    label="Max clicks per keyword"
                    onChange={(n) => update({ max_clicks_per_keyword: n })}
                  />
                  <span className="sb-unit">{spec.max_clicks_per_keyword === 0 ? "(unlimited)" : "clicks"}</span>
                </span>
              </Row>
              <Row label={<Explained title="Daily click budget" hint="Campaign-wide verified click limit per day across all profiles (0 = unlimited). Switches to impressions once hit." />}>
                <span className="sb-inline">
                  <NumberField
                    value={spec.daily_click_budget}
                    min={0}
                    max={50000}
                    width={74}
                    label="Daily click budget"
                    onChange={(n) => update({ daily_click_budget: n })}
                  />
                  <span className="sb-unit">{spec.daily_click_budget === 0 ? "(unlimited)" : "clicks / day"}</span>
                </span>
              </Row>
              {spec.daily_click_budget > 0 && (
                <Row label={<Explained title="Daily volume ramp (%)" hint="Optional ramp step per campaign day (e.g. 25 = 25% Day 1 → 50% Day 2 → 100% Day 4; 0 = full budget immediately)." />}>
                  <span className="sb-inline">
                    <NumberField
                      value={spec.ramp_daily_pct}
                      min={0}
                      max={100}
                      width={74}
                      label="Daily volume ramp percent"
                      onChange={(n) => update({ ramp_daily_pct: n })}
                    />
                    <span className="sb-unit">{spec.ramp_daily_pct === 0 ? "(off)" : "% / day"}</span>
                  </span>
                </Row>
              )}
              <Row label={<Explained title="Shared parallel queue" hint="Uses Masq's SQLite claim/lease queue so parallel profiles split keywords with zero duplicates and recover automatically after crashes." />}>
                <Knob
                  checked={spec.use_shared_queue}
                  aria-label="Shared parallel queue"
                  onChange={(on) => update({ use_shared_queue: on })}
                />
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
                  <Row label={<Explained title="If both rotations fail" hint="Pause & alert or Stop prevents searching on a dead or flagged proxy." />}>
                    <Segmented<ProxyFailPolicy>
                      aria-label="If both rotations fail"
                      value={spec.proxy_fail_policy}
                      onChange={(v) => update({ proxy_fail_policy: v })}
                      options={[
                        { value: "pause_and_alert", label: "Pause" },
                        { value: "stop", label: "Stop" },
                        { value: "skip_keyword", label: "Skip kw" },
                        { value: "allow_fallback", label: "Continue" },
                      ]}
                    />
                  </Row>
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
                  <Row label={<Explained title="Verify exit IP changed" hint="Check exit IP after rotation before sending the next query." />}>
                    <Knob
                      checked={spec.verify_ip_change}
                      aria-label="Verify exit IP changed"
                      onChange={(on) => update({ verify_ip_change: on })}
                    />
                  </Row>
                  <Row label={<Explained title="New fingerprint on rotate" hint="Queues a fresh fingerprint seed before the browser reopens." />}>
                    <Knob
                      checked={spec.rotate_fingerprint}
                      aria-label="New fingerprint on rotate"
                      onChange={(on) => update({ rotate_fingerprint: on })}
                    />
                  </Row>
                  {spec.rotate_fingerprint && (
                    <Row label={<Explained title="Clear cookies on seed rotate" hint="Prevents sending existing Google/Bing cookies with a brand-new hardware fingerprint." />}>
                      <Knob
                        checked={spec.clear_on_seed_rotate}
                        aria-label="Clear cookies on seed rotate"
                        onChange={(on) => update({ clear_on_seed_rotate: on })}
                      />
                    </Row>
                  )}
                  <Row label={<Explained title="Country filter" hint="Optional 2-letter code for pool picks & regional search routing (e.g. US, IN, GB, DE)." />}>
                    <Input
                      value={spec.proxy_country}
                      prompt="Any"
                      width={76}
                      mono
                      aria-label="Proxy country filter"
                      onChange={(v) => update({ proxy_country: v.toUpperCase().slice(0, 2) }, "proxy_country")}
                    />
                  </Row>
                  <Row label={<Explained title="Cooldown after block" hint="Minutes to quarantine a proxy after hitting a bot check." />}>
                    <span className="sb-inline">
                      <NumberField
                        value={spec.proxy_cooldown_min}
                        min={0}
                        max={1440}
                        width={74}
                        label="Proxy cooldown minutes"
                        onChange={(n) => update({ proxy_cooldown_min: n })}
                      />
                      <span className="sb-unit">min</span>
                    </span>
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
              <span className="sb-section-hint">Uses 60+ locale-aware everyday queries</span>
            </div>
            <Panel>
              {spec.action_mode === "click_and_browse" && (
                <>
                  <Row label={<Explained title="Click other sites too" hint="Visits non-target, non-ad organic results (without skipping third-party reviews that mention your brand)." />}>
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
                      <Row label={<Explained title="When to visit other sites" hint="Before target ends each keyword on your site." />}>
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
                  <Row label={<Explained title="Target scroll depth" hint="Percentage range to scroll on the landing page." />}>
                    <span className="sb-inline">
                      <Input
                        value={spec.target_scroll_pct}
                        prompt="50-90"
                        width={96}
                        aria-label="Target scroll depth"
                        onChange={(v) => update({ target_scroll_pct: v }, "target_scroll_pct")}
                      />
                      <span className="sb-unit">%</span>
                    </span>
                  </Row>
                  <Row label={<Explained title="Internal page hops" hint="Number of internal links to explore after landing." />}>
                    <span className="sb-inline">
                      <Input
                        value={spec.target_internal_pages}
                        prompt="0-2"
                        width={96}
                        aria-label="Internal page hops"
                        onChange={(v) => update({ target_internal_pages: v }, "target_internal_pages")}
                      />
                      <span className="sb-unit">pages</span>
                    </span>
                  </Row>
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
              <Row label={<Explained title="Mix in everyday searches" hint="Inserts an unrelated natural search from the localized library during each round." />}>
                <Knob
                  checked={spec.mix_natural_queries}
                  aria-label="Mix in everyday searches"
                  onChange={(on) => update({ mix_natural_queries: on })}
                />
              </Row>
              {(spec.mix_natural_queries || spec.warmup_before_search) && (
                <Row label={<Explained title="Custom everyday queries file" hint="Optional .txt file (one query per line, # comments ignored). Overrides built-in filler queries when non-empty." />}>
                  <div className="sb-file-row" style={{ width: 300 }}>
                    <Input
                      value={spec.natural_queries_file}
                      prompt="Built-in localized pool"
                      mono
                      aria-label="Custom everyday queries file"
                      style={{ flex: 1 }}
                      onChange={(v) => update({ natural_queries_file: v }, "natural_queries_file")}
                    />
                    <Button small icon="folder" onClick={() => void pickNaturalFile()}>
                      Choose…
                    </Button>
                  </div>
                </Row>
              )}
              <Row label={<Explained title="Reuse SERP search bar" hint="Prefer continuing searches from the current SERP search box when available." />}>
                <Knob
                  checked={spec.allow_serp_bar_reuse}
                  aria-label="Reuse SERP search bar"
                  onChange={(on) => update({ allow_serp_bar_reuse: on })}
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
              <span className="sb-section-title">Pacing, resilience & reporting</span>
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
              <Row label={<Explained title="Active hours window" hint="Optional local time window, e.g. 08:00-22:00 (leave empty for any hour)." />}>
                <Input
                  value={spec.active_hours}
                  prompt="08:00-22:00"
                  width={120}
                  mono
                  aria-label="Active hours window"
                  onChange={(v) => update({ active_hours: v }, "active_hours")}
                />
              </Row>
              <Row label={<Explained title="Retries on CAPTCHA / error" hint="Multi-locale detection covers EN/HI/ES/FR/DE/PT/JA/ZH/RU/AR plus Enterprise reCAPTCHA & hCaptcha." />}>
                <NumberField
                  value={spec.max_retries}
                  min={0}
                  max={5}
                  width={64}
                  label="Max retries"
                  onChange={(n) => update({ max_retries: n })}
                />
              </Row>
              <Row label={<Explained title="Exponential backoff base" hint="Seconds before first retry (doubles per attempt with random jitter, max 300s)." />}>
                <span className="sb-inline">
                  <NumberField
                    value={spec.backoff_base_sec}
                    min={0}
                    max={120}
                    width={64}
                    label="Backoff base seconds"
                    onChange={(n) => update({ backoff_base_sec: n })}
                  />
                  <span className="sb-unit">sec</span>
                </span>
              </Row>
              <Row label={<Explained title="Circuit breaker" hint="Stop run automatically after this many consecutive bot checks (0 = off)." />}>
                <span className="sb-inline">
                  <NumberField
                    value={spec.breaker_max_blocks}
                    min={0}
                    max={50}
                    width={64}
                    label="Circuit breaker block limit"
                    onChange={(n) => update({ breaker_max_blocks: n })}
                  />
                  <span className="sb-unit">{spec.breaker_max_blocks === 0 ? "(off)" : "blocks"}</span>
                </span>
              </Row>
              <Row label={<Explained title="Log file path" hint="File-locked atomic writer prevents corruption across parallel profiles." />}>
                <Input
                  value={spec.log_csv_path}
                  prompt="~/Downloads/search-traffic-log.csv"
                  width={300}
                  mono
                  aria-label="Log file path"
                  onChange={(v) => update({ log_csv_path: v }, "log_csv_path")}
                />
              </Row>
              <Row label={<Explained title="Log format" hint="Records run_id, organic_rank, visual_position, serp_feature, click_method, referer_ok, and duration." />}>
                <Segmented<LogFormat>
                  aria-label="Log format"
                  value={spec.log_format}
                  onChange={(v) => update({ log_format: v })}
                  options={[
                    { value: "csv", label: "CSV" },
                    { value: "jsonl", label: "JSONL" },
                    { value: "both", label: "Both" },
                  ]}
                />
              </Row>
              {spec.log_csv_path.trim() !== "" && (
                <Row label={<Explained title="Separate log per profile" hint="Creates one file per profile id alongside the locked shared writer." />}>
                  <Knob
                    checked={spec.csv_per_profile}
                    aria-label="Separate log per profile"
                    onChange={(on) => update({ csv_per_profile: on })}
                  />
                </Row>
              )}
              <Row label={<Explained title="Screenshot on block / fail" hint="Save diagnostic screenshot when a challenge or click failure happens." />}>
                <Knob
                  checked={spec.screenshot_on_issue}
                  aria-label="Screenshot on block / fail"
                  onChange={(on) => update({ screenshot_on_issue: on })}
                />
              </Row>
              <Row label={<Explained title="Telegram alerts" hint="Send start, circuit-breaker, and completion updates via Masq's Telegram integration." />}>
                <Knob
                  checked={spec.notify_telegram}
                  aria-label="Telegram alerts"
                  onChange={(on) => update({ notify_telegram: on })}
                />
              </Row>
              <Row label={<Explained title="Completion webhook URL" hint="Optional Slack, Discord, or JSON webhook for run summaries & alerts." />}>
                <Input
                  value={spec.webhook_url}
                  prompt="https://hooks.example.com/..."
                  width={260}
                  mono
                  aria-label="Completion webhook URL"
                  onChange={(v) => update({ webhook_url: v }, "webhook_url")}
                />
              </Row>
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
                <Row label={<Explained title="Also reset after the final round" hint="Logs completion first, then closes the browser clean." />}>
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

      {/* Right rail: live Campaign Blueprint & Pre-Flight Checks */}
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
                    : "Choose a .txt, .csv or .tsv file"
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
                    : `Fail: ${proxyFailPolicyLabel(spec.proxy_fail_policy)}${spec.rotate_fingerprint ? " + seed" : ""}`}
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
                {spec.localize_engine && spec.proxy_country ? `${spec.proxy_country} regional • ` : ""}
                {spec.engine_stickiness === "session" ? "sticky" : "per kw"} • {plural(spec.max_pages, "page")}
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
                  ? `${clickPolicyLabel(spec.click_policy)} • ${spec.browse_seconds.trim() || "45-90"}s`
                  : `Scroll result into view, pause ${spec.keyword_pause.trim() || "8-18"}s`}
              </div>
            </div>
          </li>
          <li className="sb-route-step">
            <span className="sb-route-dot">
              <Icon name="checkmark.shield" size={11} weight="semibold" />
            </span>
            <div>
              <div className="sb-route-label">Log & protect</div>
              <div className="sb-route-detail">
                {spec.breaker_max_blocks > 0 ? `Breaker @${spec.breaker_max_blocks}` : "Breaker off"} • {spec.log_format.toUpperCase()}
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
            <span>Pre-flight checks</span>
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

// MARK: Analytics & Rank Tracker tab

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function SearchBoostAnalytics({ flowId, spec, campaignName }: { flowId: string; spec: SearchBoostSpec; campaignName: string }) {
  const app = useApp();
  const fileRef = useRef<HTMLInputElement>(null);
  const [rawText, setRawText] = useState("");
  const [sourceLabel, setSourceLabel] = useState("No log loaded yet");
  const [loadErr, setLoadErr] = useState<string>();
  const [filterText, setFilterText] = useState("");
  const [liveCount, setLiveCount] = useState(0);
  const [dbProxyHealth, setDbProxyHealth] = useState<{ proxy: string; until_ts: number; cooling: boolean; reason: string; blocks: number; updated_at: number }[]>([]);
  const eventsVersion = app.searchEventsVersion;

  const loadFromDb = async (silent = false) => {
    try {
      const [events, health] = await Promise.all([
        app.api.listSearchEvents(flowId, 2000),
        app.api.listSearchProxyHealth().catch(() => []),
      ]);
      setLiveCount(events.length);
      setDbProxyHealth(health);
      if (events.length > 0) {
        setRawText(JSON.stringify(events));
        setSourceLabel(`Live DB (${events.length} event${events.length === 1 ? "" : "s"} across all profiles)`);
        setLoadErr(undefined);
      } else if (!silent) {
        setRawText("");
        setSourceLabel("Live DB (no events yet)");
        setLoadErr(undefined);
      }
    } catch (e) {
      if (!silent) setLoadErr(`Could not load live DB events: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const clearDbEvents = async () => {
    try {
      await app.api.clearSearchEvents(flowId);
      setLiveCount(0);
      setRawText("");
      setSourceLabel("Live DB cleared");
      setLoadErr(undefined);
    } catch (e) {
      setLoadErr(`Could not clear live DB events: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  useEffect(() => {
    void loadFromDb(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flowId, eventsVersion]);

  const loadFromPath = async () => {
    const raw = spec.log_csv_path.trim();
    if (!raw) {
      setLoadErr("Set a log file path in Setup first.");
      return;
    }
    const stem = raw.replace(/\.(?:csv|jsonl?)$/i, "");
    const primary = spec.log_format === "jsonl" ? `${stem}.jsonl` : `${stem}.csv`;
    const candidates = primary === raw ? [raw] : [primary, raw];
    let lastError: unknown;
    for (const p of candidates) {
      try {
        const txt = await readTextFile(p);
        setRawText(txt);
        setSourceLabel(p);
        setLoadErr(undefined);
        return;
      } catch (e) {
        lastError = e;
      }
    }
    const hint = spec.csv_per_profile
      ? ` (Separate log per profile is on — pick the profile's ${stem}-<profile_id>.${spec.log_format === "jsonl" ? "jsonl" : "csv"} file with Open Log.)`
      : "";
    setLoadErr(`Could not read ${primary}: ${lastError instanceof Error ? lastError.message : String(lastError)}${hint}`);
  };

  const handleUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    try {
      if (files.length === 1) {
        const txt = await files[0].text();
        setRawText(txt);
        setSourceLabel(files[0].name);
        setLoadErr(undefined);
        return;
      }
      const parts = await Promise.all(files.map((f) => f.text()));
      const merged = parts.flatMap((txt) => parseSearchLogText(txt));
      setRawText(JSON.stringify(merged));
      setSourceLabel(`${files.length} files merged (${merged.length} rows)`);
      setLoadErr(undefined);
    } catch (e) {
      setLoadErr(`Could not read log files: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const allRows: SearchLogRow[] = useMemo(() => parseSearchLogText(rawText), [rawText]);
  const rows = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return allRows;
    return allRows.filter((r) =>
      r.keyword.toLowerCase().includes(q) ||
      r.engine.toLowerCase().includes(q) ||
      r.proxy.toLowerCase().includes(q) ||
      r.profile.toLowerCase().includes(q) ||
      r.status.toLowerCase().includes(q),
    );
  }, [allRows, filterText]);

  const summary = useMemo(() => summarizeSearchLog(rows), [rows]);
  const safeBase = campaignName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "search-report";

  return (
    <div className="sb-analytics">
      <div className="sb-analytics-bar">
        <div className="sb-analytics-actions">
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".csv,.jsonl,.json,.txt"
            style={{ display: "none" }}
            onChange={(e) => {
              void handleUpload(e.target.files);
              e.target.value = "";
            }}
          />
          <Button icon="arrow.clockwise" onClick={() => void loadFromDb(false)}>
            Live DB{liveCount > 0 ? ` (${liveCount})` : ""}
          </Button>
          <Button icon="square.and.arrow.down" onClick={() => fileRef.current?.click()}>
            Open Log(s)…
          </Button>
          <Button icon="doc.text" disabled={!spec.log_csv_path.trim()} onClick={() => void loadFromPath()}>
            Read Configured Log
          </Button>
          {liveCount > 0 && (
            <Button small onClick={() => void clearDbEvents()}>
              Clear DB
            </Button>
          )}
          <span className="sb-unit">{sourceLabel}</span>
        </div>
        <div className="sb-analytics-actions">
          <Input
            value={filterText}
            prompt="Filter keyword, profile, engine, proxy…"
            width={230}
            aria-label="Filter analytics rows"
            onChange={setFilterText}
          />
          <Button
            small
            icon="square.and.arrow.up"
            disabled={rows.length === 0}
            onClick={() => downloadText(`${safeBase}-filtered.csv`, exportRowsToCsv(rows), "text/csv;charset=utf-8")}
          >
            Export CSV
          </Button>
          <Button
            small
            icon="doc.text"
            disabled={rows.length === 0}
            onClick={() => downloadText(`${safeBase}-summary.json`, JSON.stringify({ summary, rows }, null, 2), "application/json;charset=utf-8")}
          >
            Export JSON
          </Button>
        </div>
      </div>

      {loadErr && <div className="sb-note-banner" style={{ color: Paint.warn }}>{loadErr}</div>}

      {allRows.length === 0 ? (
        <div className="sb-card" style={{ padding: 28 }}>
          <EmptyState
            symbol="magnifyingglass"
            title="Inspect CTR, click integrity & rank trends"
            text="Open a campaign CSV or JSONL log file (or click Read Configured Log after a run). You'll see true organic clicks vs fallback clicks, verified Referer rates, keyword rank trends, and engine/proxy health."
          >
            <Button kind="primary" icon="square.and.arrow.down" onClick={() => fileRef.current?.click()}>
              Open Log File…
            </Button>
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="sb-analytics-kpis">
            <div className="sb-kpi">
              <span className="sb-kpi-label">Organic CTR</span>
              <span className="sb-kpi-val">{pct(summary.organicCtr)}</span>
              <span className="sb-kpi-sub">{summary.organicClicks} organic / {summary.impressions} imp.</span>
            </div>
            <div className="sb-kpi">
              <span className="sb-kpi-label">Fallback Clicks</span>
              <span className="sb-kpi-val">{summary.jsFallbackClicks + summary.directFallbackClicks}</span>
              <span className="sb-kpi-sub">JS: {summary.jsFallbackClicks} • Direct: {summary.directFallbackClicks}</span>
            </div>
            <div className="sb-kpi">
              <span className="sb-kpi-label">Avg Organic Rank</span>
              <span className="sb-kpi-val">{summary.avgRank > 0 ? `#${summary.avgRank}` : "—"}</span>
              <span className="sb-kpi-sub">Referer OK: {summary.refererOkCount} / {summary.organicClicks + summary.jsFallbackClicks + summary.directFallbackClicks}</span>
            </div>
            <div className="sb-kpi">
              <span className="sb-kpi-label">Block / Fail Rate</span>
              <span className="sb-kpi-val">{pct(summary.blockRate)}</span>
              <span className="sb-kpi-sub">{summary.captchaBlocks} blocks • {summary.clickFailures} click fails • {summary.errors} errors</span>
            </div>
          </div>

          <div className="sb-card">
            <div className="sb-card-head">
              <span>Rank Distribution</span>
              <span className="sb-rail-meta">{plural(summary.foundCount, "match", "matches")}</span>
            </div>
            <table className="sb-atable">
              <tbody>
                {[
                  { label: "#1", count: summary.rankBuckets.top1 },
                  { label: "#2–3", count: summary.rankBuckets.top3 },
                  { label: "#4–10", count: summary.rankBuckets.top10 },
                  { label: "#11+", count: summary.rankBuckets.deep },
                  { label: "Not found", count: summary.rankBuckets.unranked },
                ].map((b) => {
                  const total = Math.max(1, summary.foundCount + summary.rankBuckets.unranked);
                  const share = b.count / total;
                  return (
                    <tr key={b.label}>
                      <td style={{ width: 96 }}>{b.label}</td>
                      <td>
                        <span className="sb-rank-bar-wrap">
                          <span className="sb-rank-bar" style={{ width: 160 }}>
                            <span className="sb-rank-fill" style={{ width: `${Math.round(share * 100)}%` }} />
                          </span>
                          {b.count} ({pct(share)})
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <RankTrendCard rows={rows} />

          <div className="sb-card">
            <div className="sb-card-head">
              <span>Keyword Rank Tracker</span>
              <span className="sb-rail-meta">{plural(summary.keywords.length, "keyword")}</span>
            </div>
            <table className="sb-atable">
              <thead>
                <tr>
                  <th>Keyword</th>
                  <th>Engine</th>
                  <th>Searches</th>
                  <th>Organic</th>
                  <th>Fallback</th>
                  <th>Best</th>
                  <th>Latest</th>
                  <th>Avg Rank</th>
                </tr>
              </thead>
              <tbody>
                {summary.keywords.slice(0, 50).map((k) => (
                  <tr key={`${k.keyword}-${k.engine}`}>
                    <td className="sb-atable-mono" title={k.keyword}>{k.keyword}</td>
                    <td>{k.engine}</td>
                    <td>{k.searches}</td>
                    <td>{k.organicClicks}</td>
                    <td>{k.fallbackClicks}</td>
                    <td>{k.bestRank > 0 ? `#${k.bestRank}` : "—"}</td>
                    <td>{k.latestRank > 0 ? `#${k.latestRank}` : "—"}</td>
                    <td>
                      {k.avgRank > 0 ? (
                        <span className="sb-rank-bar-wrap">
                          <span className="sb-rank-bar">
                            <span className="sb-rank-fill" style={{ width: `${Math.max(8, Math.min(100, (1 - (k.avgRank - 1) / 30) * 100))}%` }} />
                          </span>
                          #{k.avgRank}
                        </span>
                      ) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="sb-analytics-grid">
            <div className="sb-card">
              <div className="sb-card-head">
                <span>Engine Breakdown</span>
                <span className="sb-rail-meta">{plural(summary.engines.length, "engine")}</span>
              </div>
              <table className="sb-atable">
                <thead>
                  <tr>
                    <th>Engine</th>
                    <th>Runs</th>
                    <th>Organic</th>
                    <th>Block %</th>
                    <th>Success %</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.engines.map((e) => (
                    <tr key={e.key}>
                      <td>{e.key}</td>
                      <td>{e.searches}</td>
                      <td>{e.organicClicks}</td>
                      <td>{pct(e.blockRate)}</td>
                      <td>{pct(e.successRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="sb-card">
              <div className="sb-card-head">
                <span>Proxy Health</span>
                <span className="sb-rail-meta">{plural(summary.proxies.length, "proxy", "proxies")}</span>
              </div>
              <table className="sb-atable">
                <thead>
                  <tr>
                    <th>Proxy</th>
                    <th>Runs</th>
                    <th>Organic</th>
                    <th>Block %</th>
                    <th>Success %</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.proxies.slice(0, 20).map((p) => (
                    <tr key={p.key}>
                      <td className="sb-atable-mono" title={p.key}>{p.key}</td>
                      <td>{p.searches}</td>
                      <td>{p.organicClicks}</td>
                      <td>{pct(p.blockRate)}</td>
                      <td>{pct(p.successRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="sb-card">
            <div className="sb-card-head">
              <span>SERP Feature Breakdown</span>
              <span className="sb-rail-meta">{plural(summary.features.length, "feature")}</span>
            </div>
            <table className="sb-atable">
              <thead>
                <tr>
                  <th>Feature</th>
                  <th>Matches</th>
                  <th>Organic Clicks</th>
                  <th>Fallback Clicks</th>
                </tr>
              </thead>
              <tbody>
                {summary.features.map((f) => (
                  <tr key={f.key}>
                    <td>{f.key}</td>
                    <td>{f.impressions}</td>
                    <td>{f.organicClicks}</td>
                    <td>{f.fallbackClicks}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {dbProxyHealth.length > 0 && (
            <div className="sb-card">
              <div className="sb-card-head">
                <span>Persistent Proxy Cooldowns & Blocks (SQLite)</span>
                <span className="sb-rail-meta">{plural(dbProxyHealth.length, "proxy", "proxies")}</span>
              </div>
              <table className="sb-atable">
                <thead>
                  <tr>
                    <th>Proxy</th>
                    <th>Blocks</th>
                    <th>Last Reason</th>
                    <th>State</th>
                  </tr>
                </thead>
                <tbody>
                  {dbProxyHealth.slice(0, 20).map((ph) => (
                    <tr key={ph.proxy}>
                      <td className="sb-atable-mono" title={ph.proxy}>{ph.proxy}</td>
                      <td>{ph.blocks}</td>
                      <td>{ph.reason || "—"}</td>
                      <td>{ph.cooling ? "Cooling down" : "Ready"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function RankTrendCard({ rows }: { rows: SearchLogRow[] }) {
  const ranked = useMemo(
    () =>
      rows
        .filter((r) => r.found && r.organic_rank > 0)
        .slice()
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
        .slice(-60),
    [rows],
  );
  if (ranked.length < 2) return null;
  const w = 680;
  const h = 110;
  const padX = 28;
  const padY = 14;
  const maxRank = Math.max(10, ...ranked.map((r) => r.organic_rank));
  const points = ranked
    .map((r, i) => {
      const x = padX + (i / Math.max(1, ranked.length - 1)) * (w - padX * 2);
      const y = padY + ((r.organic_rank - 1) / Math.max(1, maxRank - 1)) * (h - padY * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <div className="sb-card">
      <div className="sb-card-head">
        <span>Organic Rank Trend (higher = better)</span>
        <span className="sb-rail-meta">last {ranked.length} matches</span>
      </div>
      <div className="sb-trend-wrap">
        <svg viewBox={`0 0 ${w} ${h}`} className="sb-trend-svg" role="img" aria-label="Organic rank trend over time">
          <line x1={padX} y1={padY} x2={w - padX} y2={padY} className="sb-trend-grid" />
          <line x1={padX} y1={h / 2} x2={w - padX} y2={h / 2} className="sb-trend-grid" />
          <line x1={padX} y1={h - padY} x2={w - padX} y2={h - padY} className="sb-trend-grid" />
          <text x={4} y={padY + 4} className="sb-trend-axis">#1</text>
          <text x={4} y={h - padY + 4} className="sb-trend-axis">#{maxRank}</text>
          <polyline fill="none" points={points} className="sb-trend-line" />
        </svg>
      </div>
    </div>
  );
}
