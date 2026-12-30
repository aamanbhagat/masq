// Interactive AI Advisor side panel inside Search Traffic: interviews the user with follow-up questions
// (quick-pick options + free text) and configures the best SearchBoostSpec settings on their behalf.
// Works with ALL AI options in Settings → AI: Claude API, OpenAI/Gemini/Grok/DeepSeek/Mistral/Groq/OpenRouter/
// Custom APIs, local Ollama/LM Studio models (with strict local-only privacy), backup chains, and MCP (Claude chat).
import { useEffect, useRef, useState } from "react";
import { dollars } from "../kit/aiFlow";
import { errorText } from "../kit/format";
import { type JSONObject } from "../kit/json";
import {
  advisorAiChoices,
  buildAdvisorPrompt,
  buildMcpPrompt,
  diffSearchBoostSpec,
  parseAdvisorReply,
  resolveAdvisorEngine,
  SEARCH_ADVISOR_SCHEMA,
  SEARCH_ADVISOR_SYSTEM,
  type AdvisorDiffRow,
  type AdvisorQuestion,
  type AdvisorTurn,
} from "../kit/searchBoostAI";
import type { SearchBoostSpec } from "../kit/searchBoost";
import { useStore } from "../store";
import { Button, Dropdown, Icon, InlineNotice, ProgressView, Spacer, Switch, TextArea } from "../ui";
import { useApp } from "./context";
import { openSettingsAt } from "./SettingsView";
import "./SearchBoostAI.css";

const STARTERS = [
  "Boost organic CTR safely for my established blog on Google & Bing.",
  "Warm up a brand-new domain with impressions only and natural filler searches.",
  "Set up a Local SEO campaign with regional proxies, GSC keywords, and daytime hours.",
  "Run 10 profiles in parallel with mobile IP rotation, daily click budget, and ramp-up.",
];

type PanelItem =
  | { kind: "user"; id: string; text: string }
  | { kind: "questions"; id: string; summary: string; questions: AdvisorQuestion[]; warnings: string[]; answered?: boolean }
  | {
      kind: "configure";
      id: string;
      summary: string;
      campaignName?: string;
      patch: Partial<SearchBoostSpec>;
      prevSpec: SearchBoostSpec;
      prevName: string;
      diff: AdvisorDiffRow[];
      rationale: string[];
      warnings: string[];
      applied: boolean;
      undone?: boolean;
      via: string;
    }
  | { kind: "error"; id: string; text: string; openSettings?: boolean };

const makeId = () => crypto.randomUUID();

export function SearchBoostAI({
  flowId,
  campaignName,
  spec,
  onApply,
  onClose,
}: {
  flowId: string;
  campaignName: string;
  spec: SearchBoostSpec;
  onApply: (patch: Partial<SearchBoostSpec>, newName?: string) => void;
  onClose: () => void;
}) {
  useStore();
  const app = useApp();
  const saved = app.settingsSaved;
  const [choice, setChoice] = useState("");
  const [autoApply, setAutoApply] = useState(true);
  const [items, setItems] = useState<PanelItem[]>([]);
  const [turns, setTurns] = useState<AdvisorTurn[]>([]);
  const [input, setInput] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [spent, setSpent] = useState(0);
  const [mcpPrompt, setMcpPrompt] = useState("");
  const [mcpPaste, setMcpPaste] = useState("");
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!app.settingsSaved) void app.loadSettings();
  }, [app]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [items.length, busy, mcpPrompt]);

  const choices = advisorAiChoices(saved);
  const resolved = resolveAdvisorEngine(saved, choice);
  const currentChoiceLabel = choices.find((c) => c.id === choice)?.label ?? resolved.label;

  const pushReply = (rawText: string, rawValue: unknown, via: string, usedSpec: SearchBoostSpec, usedName: string) => {
    const parsed = parseAdvisorReply(rawText, rawValue);
    if (parsed.mode === "questions") {
      setTurns((t) => [...t, { role: "assistant", content: JSON.stringify({ mode: "questions", summary: parsed.summary, questions: parsed.questions }) }]);
      setAnswers({});
      setItems((list) => [...list, { kind: "questions", id: makeId(), summary: parsed.summary, questions: parsed.questions, warnings: parsed.warnings }]);
      return;
    }
    const diff = diffSearchBoostSpec(usedSpec, parsed.patch, usedName, parsed.campaign_name);
    const shouldApply = autoApply && diff.length > 0;
    if (shouldApply) onApply(parsed.patch, parsed.campaign_name);
    setTurns((t) => [...t, { role: "assistant", content: `${parsed.summary}\nApplied patch keys: ${Object.keys(parsed.patch).join(", ")}` }]);
    setItems((list) => [
      ...list,
      {
        kind: "configure",
        id: makeId(),
        summary: parsed.summary,
        campaignName: parsed.campaign_name,
        patch: parsed.patch,
        prevSpec: structuredClone(usedSpec),
        prevName: usedName,
        diff,
        rationale: parsed.rationale,
        warnings: parsed.warnings,
        applied: shouldApply,
        via,
      },
    ]);
  };

  const ask = async (userText: string, forceConfigure = false) => {
    const clean = userText.trim();
    if (!clean && !forceConfigure) return;
    if (clean) {
      setItems((list) => [...list.map((it) => (it.kind === "questions" ? { ...it, answered: true } : it)), { kind: "user", id: makeId(), text: clean }]);
    } else {
      setItems((list) => list.map((it) => (it.kind === "questions" ? { ...it, answered: true } : it)));
    }
    const nextTurns: AdvisorTurn[] = clean ? [...turns, { role: "user", content: clean }] : [...turns];
    setTurns(nextTurns);
    setInput("");

    if (resolved.isMcp) {
      setMcpPrompt(buildMcpPrompt(spec, campaignName, nextTurns, app.proxyPool.length, forceConfigure, flowId));
      setCopied(false);
      return;
    }
    if (resolved.missingReason) {
      setItems((list) => [...list, { kind: "error", id: makeId(), text: resolved.missingReason!, openSettings: true }]);
      return;
    }

    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    setMcpPrompt("");
    const snapSpec = structuredClone(spec);
    const snapName = campaignName;
    try {
      const stopped = new Promise<never>((_, reject) => {
        ac.signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true });
      });
      const prompt = buildAdvisorPrompt(snapSpec, snapName, nextTurns, app.proxyPool.length, forceConfigure);
      const res = await Promise.race([
        stopped,
        app.api.aiAsk({
          job: "ask",
          connection_ids: resolved.connectionIds,
          system: SEARCH_ADVISOR_SYSTEM,
          prompt,
          schema: SEARCH_ADVISOR_SCHEMA as JSONObject,
          max_tokens: 4000,
        }),
      ]);
      if (typeof res.cost === "number" && res.cost > 0) setSpent((s) => s + res.cost!);
      const via = res.model ? `${resolved.label} · ${res.model}` : res.provider || resolved.label;
      pushReply(res.text ?? "", res.value, via, snapSpec, snapName);
    } catch (e) {
      if (!ac.signal.aborted) {
        setItems((list) => [...list, { kind: "error", id: makeId(), text: `${resolved.label}: ${errorText(e)}`, openSettings: true }]);
      }
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setBusy(false);
    }
  };

  const submitFollowUps = (item: Extract<PanelItem, { kind: "questions" }>, skip = false) => {
    if (skip) {
      void ask("Please use your best judgment for anything unanswered and configure now.", true);
      return;
    }
    const lines = item.questions
      .map((q) => {
        const a = (answers[q.id] ?? "").trim();
        return a ? `- ${q.question}\n  Answer: ${a}` : "";
      })
      .filter(Boolean);
    if (lines.length === 0) {
      void ask("Configure now using safe defaults for the unanswered questions.", true);
      return;
    }
    void ask(lines.join("\n"));
  };

  const applyMcpReply = () => {
    if (!mcpPaste.trim()) return;
    try {
      pushReply(mcpPaste, undefined, "Claude chat (MCP)", structuredClone(spec), campaignName);
      setMcpPaste("");
      setMcpPrompt("");
    } catch (e) {
      setItems((list) => [...list, { kind: "error", id: makeId(), text: errorText(e) }]);
    }
  };

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(mcpPrompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const undoCard = (item: Extract<PanelItem, { kind: "configure" }>) => {
    onApply(item.prevSpec, item.prevName);
    setItems((list) => list.map((it) => (it.id === item.id && it.kind === "configure" ? { ...it, applied: false, undone: true } : it)));
  };

  const applyCard = (item: Extract<PanelItem, { kind: "configure" }>) => {
    onApply(item.patch, item.campaignName);
    setItems((list) => list.map((it) => (it.id === item.id && it.kind === "configure" ? { ...it, applied: true, undone: false } : it)));
  };

  const reset = () => {
    abortRef.current?.abort();
    setItems([]);
    setTurns([]);
    setAnswers({});
    setMcpPrompt("");
    setMcpPaste("");
    setInput("");
    setSpent(0);
  };

  const lastQuestions = [...items].reverse().find((it): it is Extract<PanelItem, { kind: "questions" }> => it.kind === "questions" && !it.answered);

  return (
    <aside className="sb-ai-pane" aria-label="Search Traffic AI Advisor">
      <div className="sb-ai-head">
        <Icon name="wand.and.stars" size={14} className="ai-head-icon" />
        <span className="sb-ai-head-title">AI Advisor</span>
        {spent > 0 && <span className="sb-ai-badge">{dollars(spent)}</span>}
        <Spacer />
        {items.length > 0 && (
          <Button kind="ghost" small icon="trash" title="Clear conversation" onClick={reset} />
        )}
        <Button kind="ghost" small icon="xmark" title="Close AI Advisor" onClick={onClose} />
      </div>

      <div className="sb-ai-controls">
        <div className="sb-ai-row">
          <span className="sb-ai-row-label">AI</span>
          <Dropdown
            title="AI model"
            value={choice}
            onChange={(v) => {
              setChoice(v);
              setMcpPrompt("");
            }}
            current={currentChoiceLabel}
            options={choices.map((c) => ({ value: c.id, label: c.label }))}
          />
          <Button kind="ghost" small icon="slider.horizontal.3" title="Open Settings → AI" onClick={() => openSettingsAt("ai")} />
        </div>
        <div className="sb-ai-auto">
          <Switch checked={autoApply} onChange={setAutoApply}>
            Apply recommended settings to draft automatically
          </Switch>
        </div>
      </div>

      <div className="sb-ai-scroll">
        {items.length === 0 && !mcpPrompt && (
          <div className="sb-ai-empty">
            <div className="sb-ai-empty-title">Describe your goal & requirements</div>
            <div className="sb-ai-empty-text">
              I&apos;ll ask a few quick follow-up questions (region, domain age, proxies, scale, risk) and configure the best campaign settings on your behalf — using Claude, any API, local Ollama/LM Studio, or MCP from Settings → AI.
            </div>
            <div className="sb-ai-starters">
              {STARTERS.map((s) => (
                <button key={s} type="button" className="sb-ai-starter" onClick={() => setInput(s)}>
                  {s}
                </button>
              ))}
            </div>
            {resolved.missingReason && !resolved.isMcp && (
              <InlineNotice tone="caution" text={resolved.missingReason}>
                <Button small onClick={() => openSettingsAt("ai")}>Settings → AI</Button>
              </InlineNotice>
            )}
          </div>
        )}

        {items.map((item) => {
          if (item.kind === "user") {
            return (
              <div key={item.id} className="sb-ai-msg-user">
                {item.text}
              </div>
            );
          }
          if (item.kind === "error") {
            return (
              <InlineNotice key={item.id} tone="error" text={item.text}>
                {item.openSettings && (
                  <Button small onClick={() => openSettingsAt("ai")}>Settings → AI</Button>
                )}
              </InlineNotice>
            );
          }
          if (item.kind === "questions") {
            return (
              <div key={item.id} className="sb-ai-msg-ai">
                <div>{item.summary}</div>
                {item.questions.map((q) => (
                  <div key={q.id} className="sb-ai-qcard">
                    <div className="sb-ai-qtext">{q.question}</div>
                    {q.why && <div className="sb-ai-qwhy">{q.why}</div>}
                    {q.options.length > 0 && (
                      <div className="sb-ai-opts">
                        {q.options.map((opt) => {
                          const active = answers[q.id] === opt;
                          return (
                            <button
                              key={opt}
                              type="button"
                              disabled={item.answered || busy}
                              className={active ? "sb-ai-opt sb-ai-opt-active" : "sb-ai-opt"}
                              onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {!item.answered && (
                      <input
                        className="sb-ai-qinput"
                        placeholder="Or type your own answer…"
                        value={answers[q.id] ?? ""}
                        onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                      />
                    )}
                  </div>
                ))}
                {!item.answered && (
                  <div className="sb-ai-actions">
                    <Button kind="primary" small disabled={busy} onClick={() => submitFollowUps(item, false)}>
                      Send answers
                    </Button>
                    <Button kind="secondary" small disabled={busy} onClick={() => submitFollowUps(item, true)}>
                      Skip & configure now
                    </Button>
                  </div>
                )}
              </div>
            );
          }
          return (
            <div key={item.id} className="sb-ai-msg-ai">
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Icon name="checkmark.circle.fill" size={14} style={{ color: "var(--good)" }} />
                <strong>{item.applied ? "Applied to draft" : item.undone ? "Reverted" : "Recommended settings"}</strong>
                <Spacer />
                <span className="sb-ai-badge">{item.via}</span>
              </div>
              <div>{item.summary}</div>
              {item.diff.length > 0 && (
                <table className="sb-ai-diff">
                  <thead>
                    <tr>
                      <th>Setting</th>
                      <th>Before</th>
                      <th>After</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.diff.map((row) => (
                      <tr key={row.field}>
                        <td>{row.label}</td>
                        <td className="sb-ai-diff-from">{row.from}</td>
                        <td className="sb-ai-diff-to">{row.to}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {item.rationale.length > 0 && (
                <ul className="sb-ai-list">
                  {item.rationale.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              )}
              {item.warnings.map((w, i) => (
                <InlineNotice key={i} tone="caution" text={w} />
              ))}
              {item.diff.length > 0 && (
                <div className="sb-ai-actions">
                  {item.applied ? (
                    <Button kind="secondary" small onClick={() => undoCard(item)}>
                      Undo these changes
                    </Button>
                  ) : (
                    <Button kind="primary" small onClick={() => applyCard(item)}>
                      Apply to draft
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {mcpPrompt && (
          <div className="sb-ai-mcp">
            <div className="sb-ai-mcp-note">
              <strong>Claude chat (MCP) mode:</strong> copy this prompt into Claude Desktop / your MCP model (it can call <code>masq_save_search_campaign</code> directly, or reply with JSON to paste below).
            </div>
            <div className="sb-ai-actions">
              <Button kind="primary" small icon="doc.on.doc" onClick={() => void copyPrompt()}>
                {copied ? "Copied!" : "Copy prompt"}
              </Button>
            </div>
            <TextArea
              value={mcpPaste}
              onChange={setMcpPaste}
              rows={4}
              placeholder="Paste the MCP model's JSON reply here…"
            />
            <div className="sb-ai-actions">
              <Button kind="secondary" small disabled={!mcpPaste.trim()} onClick={applyMcpReply}>
                Import AI reply
              </Button>
            </div>
          </div>
        )}

        {busy && (
          <div className="sb-ai-working">
            <ProgressView size={14} />
            <span>Asking {resolved.label}…</span>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <div className="sb-ai-composer">
        <TextArea
          value={input}
          onChange={setInput}
          rows={2}
          placeholder={
            lastQuestions
              ? "Add extra requirements, or answer above…"
              : "Tell me your domain, goal, region, proxies, and scale…"
          }
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!busy) void ask(input);
            }
          }}
        />
        <div className="sb-ai-composer-bar">
          {resolved.isLocal && <span className="sb-ai-badge">Local only</span>}
          {resolved.isMcp && <span className="sb-ai-badge">MCP</span>}
          <Spacer />
          {busy ? (
            <Button kind="secondary" small icon="stop.fill" onClick={() => abortRef.current?.abort()}>
              Stop
            </Button>
          ) : (
            <>
              <Button
                kind="secondary"
                small
                disabled={!input.trim() && turns.length === 0}
                onClick={() => void ask(input, true)}
              >
                Configure now
              </Button>
              <Button kind="primary" small icon="paperplane" disabled={!input.trim()} onClick={() => void ask(input)}>
                Send
              </Button>
            </>
          )}
        </div>
      </div>
    </aside>
  );
}
