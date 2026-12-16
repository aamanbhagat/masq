// The AI flow maker's chat, beside the flow editor (in place of the actions and step settings). What Claude says and
// does shows as it happens: its words, each tool it uses, the steps it changed (marked in the list too), questions
// and "may I?" cards. Its changes wait for Save like any edit. See app/AiModel.ts.
import { Fragment, useEffect, useRef, type ReactNode } from "react";
import type { ChatItem } from "../app/AiModel";
import { dollars } from "../kit/aiFlow";
import { flowMakerChoice, flowMakerChoices } from "../kit/aiConnections";
import { useStore } from "../store";
import { Button, Dropdown, Icon, InlineNotice, Menu, ProgressView, Spacer, TextArea } from "../ui";
import { useApp } from "./context";
import { openSettingsAt } from "./SettingsView";
import "./FlowAI.css";

/** Ideas shown in an empty chat: a click puts one in the box to change. */
const IDEAS = [
  "Open google.com, search for a phrase I give, and save the first 10 result titles and links.",
  "Sign in to a site with this profile's saved login, then check the inbox for a new code.",
  "Make this flow sturdier: retries, waits for elements, and a pause if a bot check shows.",
  "Explain what this flow does, step by step.",
];

// MARK: Short Markdown, for Claude's words

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0, n = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    out.push(t.startsWith("**") ? <strong key={`${key}-${n++}`}>{t.slice(2, -2)}</strong> : <code key={`${key}-${n++}`}>{t.slice(1, -1)}</code>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Paragraphs, lists, headings and code blocks; nothing is read as HTML. */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.split("\n");
  let list: { ordered: boolean; items: string[] } | undefined;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length > 0) blocks.push(<p key={`p${blocks.length}`}>{inline(para.join(" "), `p${blocks.length}`)}</p>);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, i) => <li key={i}>{inline(it, `l${blocks.length}-${i}`)}</li>);
    blocks.push(list.ordered ? <ol key={`o${blocks.length}`}>{items}</ol> : <ul key={`u${blocks.length}`}>{items}</ul>);
    list = undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      flushPara();
      flushList();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith("```"); i++) code.push(lines[i]);
      blocks.push(<pre key={`c${blocks.length}`} className="mono selectable">{code.join("\n")}</pre>);
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line), num = /^\s*\d+[.)]\s+(.*)$/.exec(line), head = /^\s*#{1,4}\s+(.*)$/.exec(line);
    if (bullet || num) {
      flushPara();
      const ordered = num !== null;
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? num)![1]);
    } else if (head) {
      flushPara();
      flushList();
      blocks.push(<h4 key={`h${blocks.length}`}>{inline(head[1], `h${blocks.length}`)}</h4>);
    } else if (line.trim() === "") {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return <div className="ai-md selectable">{blocks}</div>;
}

// MARK: The panel

export function FlowAI() {
  useStore();
  const app = useApp();
  const flows = app.flows;
  const ai = flows.ai;
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const saved = app.settingsSaved;
  const engine = saved ? flowMakerChoice(saved, ai.engine) : (ai.engine ?? "claude");
  const engines = saved ? flowMakerChoices(saved) : [{ id: "claude", label: "Claude" }];
  const keyMissing = saved !== undefined && engine === "claude" && saved.claude_api_key === "";

  useEffect(() => {
    if (!app.settingsSaved) void app.loadSettings();
  }, [app]);
  const last = ai.items[ai.items.length - 1];
  const growing = last && (last.kind === "text" || last.kind === "note") ? last.text.length : 0;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [ai.items.length, growing, ai.busy]);
  useEffect(() => {
    if (!ai.busy || ai.waiting) box.current?.focus();
  }, [ai.busy, ai.waiting]);

  const question = ai.waiting ? ai.items.find((i) => i.id === ai.waiting?.item && i.kind === "question") : undefined;
  const send = () => {
    if (question) {
      const text = ai.input.trim();
      if (text === "") return;
      ai.input = "";
      ai.answer(question.id, text);
    } else void ai.send();
  };

  const profiles = app.profiles;
  const chosen = profiles.find((p) => p.id === ai.profileId);
  const openNow = (id: string) => app.statuses[id]?.status === "running";

  return (
    <div className="ai-panel">
      <div className="ai-head">
        <Icon name="wand.and.stars" size={15} weight="semibold" className="ai-head-icon" />
        <span className="ai-head-title">AI</span>
        {ai.spent > 0 && <span className="ai-cost" title={`What this chat has cost so far with ${ai.modelName}, at its prices`}>{dollars(ai.spent)}</span>}
        <Spacer />
        <Menu
          kind="plain"
          icon="ellipsis"
          title="More"
          aria-label="More"
          align="end"
          items={() => [
            { label: "New Chat", icon: "plus", action: () => ai.reset() },
            { label: "AI Settings…", icon: "gearshape", action: () => openAISettings(app) },
          ]}
        />
        <Button kind="icon" icon="xmark" title="Close the AI" aria-label="Close the AI" onClick={() => (ai.open = false)} />
      </div>
      <div className="ai-browser">
        <span className="fe-callout fe-text2">Browser</span>
        <Dropdown
          title="Browser the AI uses"
          small
          value={ai.profileId ?? ""}
          current={chosen ? `${chosen.name}${openNow(chosen.id) ? "" : " (closed)"}` : "Ask me when needed"}
          help="The profile whose browser the AI looks at and tries steps in"
          onChange={(v) => (ai.profileId = v === "" ? undefined : v)}
          options={[
            { value: "", label: "Ask me when needed" },
            ...(profiles.length > 0 ? [{ divider: true as const }] : []),
            ...profiles.map((p) => ({ value: p.id, label: `${p.name}${openNow(p.id) ? " (open)" : ""}` })),
          ]}
        />
      </div>
      <div className="ai-browser">
        <span className="fe-callout fe-text2">AI</span>
        <Dropdown
          title="AI that builds the flow"
          small
          value={engine}
          current={engines.find((e) => e.id === engine)?.label ?? "Claude"}
          help="Claude makes the best flows. A model on this computer (Ollama, LM Studio) is free and private, but slower and makes more mistakes. Changing it starts a new chat."
          disabled={ai.busy}
          onChange={(v) => ai.choose(v)}
          options={engines.map((e) => ({ value: e.id, label: e.label }))}
        />
      </div>
      <div className="ai-scroll">
        {ai.items.length === 0 ? (
          <div className="ai-empty">
            <div className="ai-empty-title">Describe what to automate</div>
            <div className="fe-callout fe-text2">
              The AI builds the steps, looks at the real page in a profile's browser, tries them and fixes what fails. It can also change, explain or repair the flow you have open, and make sub-flows. Nothing is saved until you press Save.
            </div>
            {keyMissing && (
              <InlineNotice tone="caution" text="Add your Claude API key first, or choose another AI above.">
                <Button onClick={() => openAISettings(app)}>Open AI Settings</Button>
              </InlineNotice>
            )}
            <div className="ai-ideas">
              {IDEAS.map((idea) => (
                <button key={idea} type="button" className="ai-idea" onClick={() => { ai.input = idea; box.current?.focus(); }}>
                  {idea}
                </button>
              ))}
            </div>
          </div>
        ) : (
          ai.items.map((item) => <Fragment key={item.id}><ChatRow item={item} /></Fragment>)
        )}
        {ai.busy && !ai.waiting && !ai.paused && (
          <div className="ai-working">
            <ProgressView size={12} label="Working" />
            <span className="fe-callout fe-text3">Working…</span>
          </div>
        )}
        <div ref={end} />
      </div>
      {ai.paused && (
        <div className="ai-paused">
          <Icon name="pause.fill" size={11} />
          <span className="fe-callout">The try is paused in the browser. Deal with what shows there, then:</span>
          <Button small kind="tinted" onClick={() => ai.resume()}>Resume</Button>
        </div>
      )}
      <div className="ai-compose">
        <TextArea
          ref={box}
          value={ai.input}
          onChange={(v) => (ai.input = v)}
          minHeight={58}
          aria-label={question ? "Your answer" : "Message to the AI"}
          placeholder={question ? "Type your answer…" : ai.items.length === 0 ? "What should this flow do?" : "Ask for a change, or say what went wrong…"}
          disabled={ai.busy && !question}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="ai-compose-bar">
          <span className="fe-callout fe-text3">{question ? "Answering the question above" : "Return sends, Shift-Return makes a new line"}</span>
          <Spacer />
          {ai.busy ? (
            <>
              {question && (
                <Button small kind="primary" icon="paperplane" disabled={ai.input.trim() === ""} onClick={send}>
                  Answer
                </Button>
              )}
              <Button small icon="stop.fill" onClick={() => ai.stop()} title="Stop the AI">
                Stop
              </Button>
            </>
          ) : (
            <Button small kind="primary" icon="paperplane" disabled={ai.input.trim() === "" || !flows.draft} onClick={send}>
              Send
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function openAISettings(app: ReturnType<typeof useApp>): void {
  openSettingsAt("ai");
  app.show({ kind: "settings" });
}

function ChatRow({ item }: { item: ChatItem }) {
  const app = useApp();
  const flows = app.flows;
  const ai = flows.ai;
  switch (item.kind) {
    case "user":
      return <div className="ai-user selectable">{item.text}</div>;
    case "text":
      return (
        <div className="ai-text">
          <Markdown text={item.text} />
        </div>
      );
    case "note":
      return <div className="ai-note fe-callout">{item.text}</div>;
    case "tool": {
      const icon = item.state === "ok" ? "checkmark.circle.fill" : item.state === "error" ? "xmark.circle.fill" : item.state === "waiting" ? "pause.fill" : undefined;
      return (
        <div className={`ai-tool ai-tool-${item.state}`}>
          <span className="ai-tool-mark">{icon ? <Icon name={icon} size={12} /> : <ProgressView size={11} label="Working" />}</span>
          <span className="ai-tool-words">
            <span className="fe-callout">{item.label}</span>
            {item.detail !== undefined && item.detail !== "" && <span className="fe-callout fe-text3 ai-tool-detail">{item.detail}</span>}
          </span>
        </div>
      );
    }
    case "change": {
      const parts = [item.added > 0 ? `${item.added} added` : "", item.changed > 0 ? `${item.changed} changed` : "", item.removed > 0 ? `${item.removed} removed` : ""].filter((x) => x !== "");
      const here = item.flowId === flows.draft?.id;
      const first = item.marks.find((id) => flows.aiMarks.has(id));
      return (
        <div className="ai-change">
          <Icon name="wand.and.stars" size={12} />
          <span className="ai-change-words">
            <span className="fe-callout">{item.summary}</span>
            <span className="fe-callout fe-text3">
              {[here ? "" : item.flowName, parts.length > 0 ? parts.join(", ") : "Flow settings"].filter((x) => x !== "").join(" · ")}
            </span>
          </span>
          {here && first !== undefined && (
            <Button small kind="textLink" onClick={() => { flows.tab = "steps"; flows.jump(first); }}>
              Show
            </Button>
          )}
        </div>
      );
    }
    case "question": {
      const open = ai.waiting?.item === item.id;
      return (
        <div className="ai-card">
          <Markdown text={item.question} />
          {item.answer !== undefined ? (
            <div className="ai-user ai-answer">{item.answer}</div>
          ) : item.stopped === true ? (
            <div className="fe-callout fe-text3">Stopped before you answered.</div>
          ) : (
            open &&
            item.options.length > 0 && (
              <div className="ai-options">
                {item.options.map((o) => (
                  <Button key={o} small onClick={() => ai.answer(item.id, o)}>
                    {o}
                  </Button>
                ))}
              </div>
            )
          )}
        </div>
      );
    }
    case "approval": {
      const open = ai.waiting?.item === item.id;
      return (
        <div className="ai-card ai-approval">
          <div className="ai-card-title">{item.title}</div>
          <div className="fe-callout fe-text2">{item.detail}</div>
          {item.answer !== undefined ? (
            <div className="fe-callout fe-text3">{item.answer === "no" ? "You said no." : item.answer === "always" ? "Allowed for this chat." : "Allowed."}</div>
          ) : item.stopped === true ? (
            <div className="fe-callout fe-text3">Stopped before you answered.</div>
          ) : (
            open && (
              <div className="ai-options">
                <Button small kind="primary" onClick={() => ai.approve(item.id, "yes")}>Allow</Button>
                <Button small onClick={() => ai.approve(item.id, "always")} title="Don't ask again in this chat">Allow for This Chat</Button>
                <Button small onClick={() => ai.approve(item.id, "no")}>Don't</Button>
              </div>
            )
          )}
        </div>
      );
    }
    case "error":
      return (
        <InlineNotice tone="error" text={item.text}>
          {item.action === "settings" && <Button onClick={() => openAISettings(app)}>Open AI Settings</Button>}
          {item.action === "budget" && !ai.busy && <Button onClick={() => ai.keepGoing()}>Keep Going</Button>}
          {item.action === "retry" && !ai.busy && <Button onClick={() => void ai.send("Go on.")}>Go On</Button>}
        </InlineNotice>
      );
    case "refused":
      return <InlineNotice tone="caution" text={item.text} />;
  }
}
