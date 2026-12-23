// Settings → AI's other AIs (ChatGPT, Gemini, Grok, … or one on this computer), which AI does each job and the
// backup order; and Settings → Sign up. Like the rest of Settings, every change here waits for Save; only Test and
// the model list ask anything at once (with the connection as it is on the page). See docs/dev/signup-engine.md §1.
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { errorText, isoString } from "../kit/format";
import {
  aiChoices, aiProviders, changeConnection, chatChoice, connectionProblem, flowMakerChoice, flowMakerChoices, headersFromText, headersText, jobChoice, moveBackup, newConnection, ollamaSummary, providerInfo, removeConnection,
  testedAs, testSummary, type AiChoice,
} from "../kit/aiConnections";
import type { AiConnection, AiJobs, AiTestResult, AppSettings, OllamaState, SignupSettings, SignupWords } from "../kit/models";
import {
  Button, Disabled, Dropdown, Explained, InlineNotice, Input, InputBox, Menu, Panel, PanelRow, Paint, Pill, ProgressView, Row, Segmented, Spacer, StackedField, Switch, TextArea,
} from "../ui";
import { NumberField } from "./SettingsView";

/** A US-dollar amount: what is typed counts once it is a number of 0 or more; empty is 0 (shown as `zero`). */
function MoneyField({ value, onChange, label, zero, width = 100 }: { value: number; onChange: (n: number) => void; label: string; zero: string; width?: number }) {
  const shown = (n: number) => (n === 0 ? "" : String(n));
  const read = (t: string) => (t.trim() === "" ? 0 : Number(t.trim().replace(/^\$/, "")));
  const [text, setText] = useState(shown(value));
  // Follows a change from elsewhere (Revert, a load), but not one this field made while it is typed.
  useEffect(() => setText((t) => (Math.round(read(t) * 10000) / 10000 === value ? t : shown(value))), [value]);
  return (
    <InputBox width={width}>
      <span className="m-field-unit" aria-hidden="true">
        $
      </span>
      <Input
        plain
        aria-label={label}
        value={text}
        prompt={zero}
        onChange={(t) => {
          setText(t);
          const n = read(t);
          if (Number.isFinite(n) && n >= 0) onChange(Math.round(n * 10000) / 10000);
        }}
        onBlur={() => setText(shown(value))}
      />
    </InputBox>
  );
}

// MARK: Other AIs

export function OtherAISettings({ settings }: { settings: AppSettings }) {
  useStore();
  const choices = aiChoices(settings);
  const add = (provider: AiConnection["provider"]) => {
    settings.ai_connections = [...settings.ai_connections, newConnection(provider, settings.ai_connections)];
  };
  return (
    <>
      <Panel
        title="Other AIs"
        note="Use another AI for sign-ups, Ask AI steps, persona packs and the AI flow maker: ChatGPT, Gemini, Grok and others with your own key, or a model running on this computer. Each key stays on this computer and is sent only to its own AI, billed to your account there."
      >
        {settings.ai_connections.length === 0 && <div className="sa-empty">None yet. Claude does every job.</div>}
        <PanelRow>
          <Menu
            kind="secondary"
            icon="plus"
            aria-label="Add an AI"
            items={aiProviders.map((p) => ({ label: p.name, action: () => add(p.id) }))}
          >
            Add an AI
          </Menu>
        </PanelRow>
      </Panel>
      {settings.ai_connections.map((c) => (
        <ConnectionPanel key={c.id} settings={settings} connection={c} />
      ))}
      {settings.ai_connections.some((c) => c.provider === "ollama") && <OllamaPanel />}
      <JobsPanel settings={settings} choices={choices} />
      <BackupPanel settings={settings} choices={choices} />
    </>
  );
}

function ConnectionPanel({ settings, connection: c }: { settings: AppSettings; connection: AiConnection }) {
  useStore();
  const app = useApp();
  const p = providerInfo(c.provider);
  const custom = c.provider === "custom";
  const editableAddress = custom || p?.local === true;
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<string[] | undefined>(undefined);
  const [listing, setListing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<AiTestResult | undefined>(undefined);
  const [headerText, setHeaderText] = useState(headersText(c.headers));
  const [badHeaders, setBadHeaders] = useState<string[]>([]);
  // Follows Revert (or a load) that changes the headers under the field.
  useEffect(() => {
    setHeaderText((t) => (headersText(headersFromText(t).headers) === headersText(c.headers) ? t : headersText(c.headers)));
  }, [c.headers]);
  const problem = connectionProblem(c);
  const canAsk = /^https?:\/\/\S+/i.test(c.base_url.trim()) && (!p?.needs_key || c.key.trim() !== "");

  const listModels = () => {
    if (listing) return;
    setListing(true);
    app.api.aiModelList(c).then(
      (m) => {
        setModels(m);
        if (m.length === 0) app.notify(`${c.name || "This AI"} didn't list any models. Type the model's name.`, true);
      },
      (e: unknown) => app.notify(`Couldn't get the list of models: ${errorText(e)}`, true),
    ).finally(() => setListing(false));
  };
  // The connection as the page has it now: Save and Revert put a fresh copy of the settings under this panel.
  const latest = useRef(c);
  latest.current = c;
  /** A change to what Test asks: what it said last is about something else. */
  const change = (f: (c: AiConnection) => void) => {
    changeConnection(c, f);
    setResult(undefined);
  };
  const test = () => {
    setTesting(true);
    setResult(undefined);
    const asked = testedAs(c), key = c.key;
    app.api.aiTest(c).then(
      (r) => {
        const c = latest.current;
        if (testedAs(c) !== asked || c.key !== key) return; // changed meanwhile: it isn't about this one
        setResult(r);
        if (r.models && r.models.length > 0) setModels(r.models);
        if (r.ok) {
          // What Test found is kept with the connection (it is saved with the rest).
          c.json_mode = r.json_mode ?? "";
          c.vision = r.vision === true;
          c.tested_at = isoString(new Date());
        }
      },
      (e: unknown) => setResult({ ok: false, error: errorText(e) }),
    ).finally(() => setTesting(false));
  };
  const remove = () => removeConnection(settings, c.id);
  const tested = c.tested_at !== "";

  return (
    <Panel
      title={c.name.trim() || p?.name || "AI"}
      note={
        <span className="sa-conn-note">
          <span>{p?.name ?? "Unknown AI"}</span>
          {tested ? (
            <Pill text={c.vision ? "Tested · reads pictures" : "Tested"} color={Paint.good} fill={Paint.goodSoft} />
          ) : (
            <Pill text="Not tested" />
          )}
        </span>
      }
    >
      <Row label="Name">
        <Input value={c.name} onChange={(v) => (c.name = v)} aria-label={`Name of ${c.name || "this AI"}`} width={240} />
      </Row>
      {editableAddress ? (
        <StackedField title="Address" hint={custom ? "The API's base address, as its maker gives it (ending in /v1 for most)." : "Where it answers on this computer. Change it only if you moved its port."}>
          <Input value={c.base_url} onChange={(v) => change((c) => void (c.base_url = v.trim()))} mono prompt="https://api.example.com/v1" aria-label="Address" />
        </StackedField>
      ) : (
        <Row label="Address">
          <span className="sa-address mono selectable" title={c.base_url}>
            {c.base_url}
          </span>
        </Row>
      )}
      {custom && (
        <Row label={<Explained title="Speaks like" hint="Most gateways and local servers speak like OpenAI." />}>
          <Segmented<AiConnection["style"]>
            aria-label="Speaks like"
            value={c.style}
            onChange={(v) => change((c) => void (c.style = v))}
            width={300}
            options={[
              { value: "openai", label: "OpenAI-compatible" },
              { value: "anthropic", label: "Anthropic-compatible" },
            ]}
          />
        </Row>
      )}
      <PanelRow className="sa-keyrow">
        <span className="sa-keylabel">API key</span>
        <Input
          value={c.key}
          onChange={(v) => change((c) => void (c.key = v.trim()))}
          mono
          plain
          type={showKey || c.key === "" ? "text" : "password"}
          prompt={p?.needs_key ? `Paste the key from ${p.key_place}` : "Not needed (paste one if yours asks)"}
          aria-label={`API key for ${c.name || "this AI"}`}
          style={{ flex: "1 1 auto", minWidth: 0 }}
        />
        {c.key !== "" && (
          <Button kind="textLink" onClick={() => setShowKey(!showKey)}>
            {showKey ? "Hide" : "Show"}
          </Button>
        )}
      </PanelRow>
      <Row label={<Explained title="Model" hint={models ? `${models.length} listed by ${p?.name.replace(/\s*\(.*\)$/, "") ?? "it"}. Or type one.` : "Type its name, or get the list."} />}>
        <Input value={c.model} onChange={(v) => change((c) => void (c.model = v.trim()))} mono prompt="Model name" aria-label={`Model for ${c.name || "this AI"}`} width={220} />
        <Menu
          kind="secondary"
          small
          icon={listing ? undefined : "chevron.down"}
          disabled={!canAsk || listing}
          title={canAsk ? "Choose from the models it lists" : "Add its key first"}
          aria-label="Choose a model from the list"
          items={() =>
            models && models.length > 0
              ? [...models.map((m) => ({ label: m, checked: m === c.model, action: () => change((c) => void (c.model = m)) })), { divider: true as const }, { label: "Get the List Again", action: listModels }]
              : [{ label: "Get the List", action: listModels }]
          }
        >
          {listing ? "Listing…" : "List"}
        </Menu>
      </Row>
      <Row label={<Explained title="Price per million tokens" hint="Optional, in US dollars: for the spend cap. Empty: not counted." />}>
        <span className="sa-price-label">In</span>
        <MoneyField value={c.price_in} onChange={(n) => (c.price_in = n)} label="Price in, per million input tokens" zero="—" width={84} />
        <span className="sa-price-label">Out</span>
        <MoneyField value={c.price_out} onChange={(n) => (c.price_out = n)} label="Price out, per million output tokens" zero="—" width={84} />
      </Row>
      {custom && (
        <StackedField
          title="Extra headers"
          hint="One per line, as Name: value. For gateways that want their own header."
          error={badHeaders.length > 0 ? `Not a header: ${badHeaders[0]}` : undefined}
        >
          <TextArea
            value={headerText}
            onChange={(t) => {
              setHeaderText(t);
              const got = headersFromText(t);
              setBadHeaders(got.bad);
              c.headers = got.headers;
            }}
            mono
            height={64}
            placeholder="HTTP-Referer: https://example.com"
            aria-label="Extra headers"
          />
        </StackedField>
      )}
      {problem !== undefined && <div className="sa-problem">{problem}</div>}
      {result && <InlineNotice tone={result.ok ? "success" : "error"} title={result.ok ? "It works." : "It didn't work."} text={testSummary(result)} />}
      <PanelRow className="sa-actions">
        <Button icon="checkmark.shield" onClick={test} disabled={testing || problem !== undefined} title={problem ?? "Asks it one short question: does it answer, in JSON, and does it read pictures"}>
          {testing ? "Testing…" : "Test"}
        </Button>
        {testing && <ProgressView size={12} label="Testing" />}
        <Spacer />
        <Button destructive icon="trash" onClick={remove}>
          Remove
        </Button>
      </PanelRow>
    </Panel>
  );
}

/** Ollama on this computer, on or off at once (a running program, like a profile: no Save). Looked at again every
 *  15 seconds while it shows, so a model Ollama has freed drops off the line. */
function OllamaPanel() {
  const app = useApp();
  const [st, setSt] = useState<OllamaState | undefined>(undefined);
  const [busy, setBusy] = useState<"on" | "off" | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const look = () => app.api.ollamaState().then((v) => live && setSt(v), () => {});
    void look();
    const t = setInterval(look, 15000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [app]);
  const turn = (on: boolean) => {
    setBusy(on ? "on" : "off");
    app.api.ollamaSet(on).then(
      (v) => setSt(v),
      (e: unknown) => {
        app.notify(`Couldn't turn Ollama ${on ? "on" : "off"}: ${errorText(e)}`, true);
        void app.api.ollamaState().then(setSt, () => {});
      },
    ).finally(() => setBusy(undefined));
  };
  const on = busy ? busy === "on" : st?.on === true;
  return (
    <Panel
      title="Ollama on this computer"
      note={
        <span className="sa-conn-note">
          <span>{st?.version ? `Version ${st.version}` : "The program your Ollama AIs run in"}</span>
          {st && !st.remote && st.installed && (busy ? <Pill text={busy === "on" ? "Starting…" : "Stopping…"} /> : st.on ? <Pill text="On" color={Paint.good} fill={Paint.goodSoft} /> : <Pill text="Off" />)}
        </span>
      }
    >
      <Switch checked={on} onChange={turn} disabled={!st || busy !== undefined || st.remote === true || !st.installed} title={busy ? undefined : "Takes effect at once: no Save needed"}>
        <Explained title="On" hint={st ? ollamaSummary(st) : "Looking…"} />
      </Switch>
    </Panel>
  );
}

const jobRows: { job: keyof AiJobs; title: string; hint: string }[] = [
  { job: "signup", title: "Sign up", hint: "Reads a screen the rules don't know, and helps when a sign-up gets stuck. Pictures help: choose one that reads them." },
  { job: "ask", title: "Ask AI step", hint: "The Ask AI step in flows." },
  { job: "persona", title: "Persona packs", hint: "Makes a warm-up persona pack from your description. Needs one that answers in JSON." },
  {
    job: "flow",
    title: "AI flow maker",
    hint: "Builds and fixes flows in the flow editor's AI panel, which can also pick another for one chat. Claude makes the best flows. A model on this computer is free and private, but slower and makes more mistakes: check what it builds.",
  },
];

function JobsPanel({ settings, choices }: { settings: AppSettings; choices: AiChoice[] }) {
  useStore();
  const noClaude = settings.claude_api_key.trim() === "";
  const canChat = (job: keyof AiJobs) => job === "signup" || job === "ask";
  const chosen = (job: keyof AiJobs) => (job === "flow" ? flowMakerChoice(settings) : jobChoice(settings, settings.ai_jobs[job], canChat(job)));
  const claudeJobs = jobRows.filter((r) => chosen(r.job) === "claude");
  return (
    <Panel title="Which AI does what" footer="Sign up and Ask AI can also ask Claude chat through MCP (no API key needed: Masq pauses and queues the question for your active MCP chat). The AI flow maker can use Claude or an AI that speaks like OpenAI (Ollama, LM Studio and the others above). It keeps to the one chosen and doesn't move to the backups below.">
      {jobRows.map((r) => {
        const id = chosen(r.job);
        const rowChoices = r.job === "flow" ? flowMakerChoices(settings) : canChat(r.job) ? [...choices, chatChoice] : choices;
        return (
          <Row key={r.job} label={<Explained title={r.title} hint={r.hint} />}>
            <Dropdown
              title={r.title}
              value={id}
              current={rowChoices.find((c) => c.id === id)?.label ?? "Claude"}
              width={200}
              onChange={(v) => (settings.ai_jobs[r.job] = v === "claude" ? "" : v)}
              options={rowChoices.map((c) => ({ value: c.id, label: c.label }))}
            />
          </Row>
        );
      })}
      {noClaude && claudeJobs.length > 0 && (
        <InlineNotice tone="caution" text={`${claudeJobs.map((r) => r.title).join(", ")} ${claudeJobs.length === 1 ? "uses" : "use"} Claude, which has no key yet. Add one above, or choose another AI (like Claude chat (MCP) or an OpenAI OAuth connection).`} />
      )}
    </Panel>
  );
}

function BackupPanel({ settings, choices }: { settings: AppSettings; choices: AiChoice[] }) {
  useStore();
  const list = settings.ai_backup.filter((id) => choices.some((c) => c.id === id));
  const left = choices.filter((c) => !list.includes(c.id));
  const name = (id: string) => choices.find((c) => c.id === id)?.label ?? id;
  return (
    <Panel
      title="If it fails, try"
      note="When a job's AI refuses the key, is too busy or doesn't answer, these are asked next, in this order."
    >
      {list.length === 0 && <div className="sa-empty">No backups: a job stops when its AI fails.</div>}
      {list.map((id, i) => (
        <PanelRow key={id} className="sa-backup">
          <span className="sa-backup-index">{i + 1}</span>
          <span className="sa-backup-name">{name(id)}</span>
          <Spacer />
          <Button kind="icon" icon="arrow.up" title="Move up" aria-label={`Move ${name(id)} up`} disabled={i === 0} onClick={() => (settings.ai_backup = moveBackup(list, i, -1))} />
          <Button kind="icon" icon="arrow.down" title="Move down" aria-label={`Move ${name(id)} down`} disabled={i === list.length - 1} onClick={() => (settings.ai_backup = moveBackup(list, i, 1))} />
          <Button kind="icon" icon="minus.circle" title="Take out" aria-label={`Take ${name(id)} out of the backups`} onClick={() => (settings.ai_backup = list.filter((x) => x !== id))} />
        </PanelRow>
      ))}
      {left.length > 0 && (
        <PanelRow>
          <Menu kind="secondary" small icon="plus" aria-label="Add a backup" items={left.map((c) => ({ label: c.label, action: () => (settings.ai_backup = [...list, c.id]) }))}>
            Add a Backup
          </Menu>
        </PanelRow>
      )}
    </Panel>
  );
}

// MARK: Sign up

const rescueChoices: { value: SignupSettings["rescue"]; label: string; hint: string }[] = [
  { value: "auto", label: "Automatically", hint: "When a sign-up gets stuck, the AI looks at the screen and Masq carries out its idea." },
  { value: "ask", label: "Ask me first", hint: "The run waits and shows the AI's idea, with Do It, I'll Do It and Stop (here, on the run and in Telegram)." },
  { value: "off", label: "Off", hint: "No AI: a stuck sign-up stops and waits for you on the Accounts page." },
];

/** One word list, one per line. */
function WordsField({ title, hint, value, onChange }: { title: string; hint: string; value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join("\n"));
  useEffect(() => {
    setText((t) => (sameLines(t, value) ? t : value.join("\n")));
  }, [value]);
  return (
    <StackedField title={title} hint={hint}>
      <TextArea
        value={text}
        onChange={(t) => {
          setText(t);
          onChange(linesOf(t));
        }}
        height={58}
        aria-label={title}
      />
    </StackedField>
  );
}

function linesOf(t: string): string[] {
  return t.split(/\r\n|\r|\n/).map((l) => l.trim()).filter((l) => l !== "");
}
function sameLines(t: string, v: string[]): boolean {
  const a = linesOf(t);
  return a.length === v.length && a.every((x, i) => x === v[i]);
}

export function SignupSettingsTab({ settings }: { settings: AppSettings }) {
  useStore();
  const s = settings.signup;
  const rescue = rescueChoices.find((r) => r.value === s.rescue) ?? rescueChoices[0];
  const words = (k: keyof SignupWords) => (v: string[]) => (s.extra_words = { ...s.extra_words, [k]: v });
  return (
    <>
      <Panel
        title="When a sign-up gets stuck"
        note="A screen the rules can't read, a button that does nothing, an error they don't know: the AI chosen for Sign up (Settings → AI) looks at the screen and suggests what to do."
      >
        <Row label={<Explained title="Ask the AI" hint={rescue.hint} />}>
          <Segmented<SignupSettings["rescue"]> aria-label="Ask the AI" value={s.rescue} onChange={(v) => (s.rescue = v)} width={300} options={rescueChoices.map((r) => ({ value: r.value, label: r.label }))} />
        </Row>
        <Disabled when={s.rescue === "off"}>
          <Row label={<Explained title="Times per sign-up" hint="The most times the AI is asked in one run." />}>
            <NumberField label="Times per sign-up" value={s.max_rescues} onChange={(n) => (s.max_rescues = n)} width={70} min={1} max={50} />
          </Row>
        </Disabled>
        <Disabled when={s.rescue === "off"}>
          <Row label={<Explained title="AI spend per sign-up" hint="In US dollars, at the prices in Settings → AI. Empty: no limit." />}>
            <MoneyField value={s.rescue_budget} onChange={(n) => (s.rescue_budget = n)} label="AI spend per sign-up, in US dollars" zero="No limit" />
          </Row>
        </Disabled>
        <Disabled when={s.rescue === "off"}>
          <Switch checked={s.never_send_mail} onChange={(on) => (s.never_send_mail = on)}>
            <Explained title="Never send mail text to the AI" hint="Codes and links are found by rules on this computer. Only when they can't find one is the mail's text shown to the AI; with this on, never." />
          </Switch>
        </Disabled>
      </Panel>
      <Panel title="How it signs up">
        <Switch checked={s.google_button} onChange={(on) => (s.google_button = on)}>
          <Explained title="Use Continue with Google" hint="When the site offers it and the profile is signed in to Google. Faster, and no password to keep." />
        </Switch>
        <Switch checked={s.browse_first} onChange={(on) => (s.browse_first = on)}>
          <Explained title="Look round the site first" hint="A short, human visit before the sign-up page." />
        </Switch>
        <Row label={<Explained title="Wait for each mail up to" hint="A code or link mail that takes longer stops the sign-up for you." />}>
          <InputBox width={96}>
            <NumberFieldPlain value={s.mail_wait} onChange={(n) => (s.mail_wait = n)} label="Wait for each mail up to, in seconds" min={30} max={3600} />
            <span className="m-field-unit" aria-hidden="true">
              s
            </span>
          </InputBox>
        </Row>
        <Switch checked={s.tidy_mail} onChange={(on) => (s.tidy_mail = on)}>
          <Explained title="Tidy used mails" hint="A code or link mail Masq used is marked read and archived, so the inbox stays clean." />
        </Switch>
        <Row label={<Explained title="Keep screen pictures for" hint="A picture of each screen, to see where a sign-up stopped. 0: none kept." />}>
          <InputBox width={110}>
            <NumberFieldPlain value={s.shots_days} onChange={(n) => (s.shots_days = n)} label="Keep screen pictures for, in days" min={0} max={365} />
            <span className="m-field-unit" aria-hidden="true">
              days
            </span>
          </InputBox>
        </Row>
      </Panel>
      <Panel
        title="Extra button words"
        note="Masq knows the usual words (Sign up, Join, Create account, Get started, Next, Continue, Skip, Not now…) in many languages. Add a site's own words here, one per line."
      >
        <WordsField title="Buttons that start a sign-up" hint="Like Join the club, Become a member." value={s.extra_words.create} onChange={words("create")} />
        <WordsField title="Buttons that go on" hint="Like Weiter, Proceed, Let's go." value={s.extra_words.next} onChange={words("next")} />
        <WordsField title="Buttons that skip or close" hint="Like Maybe later, I'll explore myself." value={s.extra_words.skip} onChange={words("skip")} />
      </Panel>
      <Panel title="Block list" note="Sites Masq never signs up on, one per line, like example.com. A site's subdomains are blocked too.">
        <BlockList value={s.block_list} onChange={(v) => (s.block_list = v)} />
      </Panel>
      <Panel title="Always the case" className="sa-rules">
        <ul className="sa-rulelist">
          <li>Accounts use the profile's own email, name and birthday from its Sign-up details. No throwaway mailboxes, no Gmail dot or plus copies, no made-up people.</li>
          <li>One account per site in each profile, and a sign-up runs in one profile at a time.</li>
          <li>At most 3 new accounts on one site a day, across all profiles.</li>
          <li>No sign-ups on social networks, review or rating sites, email providers, gambling sites, or for referral and bonus offers.</li>
          <li>It stops for you on a phone number or text message check, a card or payment, and an ID or selfie check.</li>
        </ul>
      </Panel>
    </>
  );
}

/** A plain whole-number field inside a box with a unit. */
function NumberFieldPlain({ value, onChange, label, min, max }: { value: number; onChange: (n: number) => void; label: string; min: number; max: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <Input
      plain
      aria-label={label}
      value={text}
      onChange={(t) => {
        setText(t);
        const n = /^\s*\d+\s*$/.test(t) ? Number(t.trim()) : NaN;
        if (n >= min && n <= max) onChange(n);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

function BlockList({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join("\n"));
  useEffect(() => {
    setText((t) => (sameLines(t, value) ? t : value.join("\n")));
  }, [value]);
  return (
    <TextArea
      value={text}
      onChange={(t) => {
        setText(t);
        onChange(linesOf(t));
      }}
      mono
      height={90}
      placeholder={"bank.example.com\nshop.example.org"}
      aria-label="Block list"
    />
  );
}
