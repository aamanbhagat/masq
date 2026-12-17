// Persona packs in the app: the picker in a warm-up's options, the sheet that makes one with Claude (or by hand) and
// edits it, and the panel of a running warm-up's persona.
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useApp } from "./context";
import { errorText, plural } from "../kit/format";
import { personaFocus, type Persona, type PersonaInterest, type Warmup } from "../kit/models";
import { dollars } from "../kit/aiFlow";
import { choiceGone, emptyInterest, emptyPersona, fromReady, MAX_INTERESTS, packTemplate, personaCounts, personaProblem, readyByCountry, tidySites, tidyWords, type ReadyPersona } from "../kit/persona";
import { makePersona, PersonaAIError, personaMaker } from "../app/personaAI";
import { openSettingsAt } from "./SettingsView";
import {
  Alert,
  Button,
  Dropdown,
  Explained,
  InlineNotice,
  Input,
  Menu,
  Panel,
  Pill,
  ProgressView,
  Row,
  Segmented,
  Sheet,
  SheetLayout,
  Spacer,
  StackedField,
  TextArea,
  numbered,
} from "../ui";

const personaRules =
  "A persona is made once and kept: no AI runs while a warm-up does. Its sites and searches go through the same filter as the rest of warm-up (no adult or gambling sites), and the same rules hold: it never signs in, posts, buys or clicks ads. A site that refuses the profile's proxy or puts up a bot check twice is left out.";

const weights = [
  { value: 1, label: "Some" },
  { value: 2, label: "A lot" },
  { value: 3, label: "Most" },
];

function focusLabel(f: number): string {
  return personaFocus.reduce((best, o) => (Math.abs(o.value - f) < Math.abs(best.value - f) ? o : best)).label;
}

/** The nearest of the offered focus values, for the Segmented control. */
function nearestFocus(f: number): number {
  return personaFocus.reduce((best, o) => (Math.abs(o.value - f) < Math.abs(best.value - f) ? o : best)).value;
}

/** The chosen persona: who it is, and what it's into. */
function PersonaSummary({ p, failed }: { p: Persona; failed?: string[] }) {
  return (
    <div className="persona-summary">
      {p.about !== "" && <div className="warmup-callout selectable">{p.about}</div>}
      <div className="warmup-pills">
        {p.interests.map((it, i) => (
          <Pill
            key={`${i}-${it.name}`}
            text={it.name}
            title={`${plural(it.searches.length, "search", "searches")}, ${plural(it.videos.length, "video")}, ${plural(it.sites.length, "site")}`}
          />
        ))}
      </div>
      <div className="warmup-callout">{`${personaCounts(p)}. ${focusLabel(p.focus)}: ${personaFocus.find((o) => o.label === focusLabel(p.focus))?.note.toLowerCase() ?? ""}.`}</div>
      {failed !== undefined && failed.length > 0 && <InlineNotice tone="caution" text={`Left out after failing twice: ${failed.join(", ")}.`} />}
    </div>
  );
}

/** For the stand-in core's screens only (mock.ts): the pack the next picker opens its sheet on. */
export const personaScreen: { open?: Persona } = {};

/** Chooses the persona a new warm-up uses, if any; makes and edits them. `value`: a pack's id, or null for none. */
export function PersonaPicker({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  useStore();
  const app = useApp();
  const [editing, setEditing] = useState<Persona | undefined>(undefined);
  useEffect(() => {
    // After the sheet this picker is in, so the persona sheet is drawn over it.
    const p = personaScreen.open;
    personaScreen.open = undefined;
    if (p !== undefined) setTimeout(() => setEditing(p), 0);
  }, []);
  const chosen = app.personas.find((p) => p.id === value);
  // The list read afresh, so a pack deleted elsewhere (even the last one) is known to be gone.
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void app.loadPersonas().then(
      () => setLoaded(true),
      () => undefined, // not read: only a list that has packs in it says one is gone
    );
  }, [app]);
  // A pack deleted elsewhere: none.
  useEffect(() => {
    if (choiceGone(value, app.personas, loaded)) onChange(null);
  }, [value, app.personas, loaded, onChange]);
  return (
    <>
      <Panel title="Persona" note="Optional. What the profile is into beyond where it lives: what it searches for, watches and reads." footer={personaRules}>
        <Row label={<Explained title="Persona" hint={chosen === undefined ? "None: an ordinary resident of the profile's country." : undefined} />}>
          <Dropdown
            title="Persona"
            value={value}
            current={chosen?.name ?? "None"}
            width={220}
            onChange={onChange}
            options={[
              { value: null, label: "None" },
              ...(app.personas.length > 0 ? [{ divider: true as const }] : []),
              ...app.personas.map((p) => ({ value: p.id as string | null, label: p.name })),
            ]}
          />
          {chosen !== undefined && (
            <Button icon="pencil" onClick={() => setEditing(chosen)}>
              Edit
            </Button>
          )}
          <Button icon="wand.and.stars" onClick={() => setEditing(emptyPersona())}>
            New Persona
          </Button>
        </Row>
        {chosen !== undefined && <PersonaSummary p={chosen} />}
      </Panel>
      {editing !== undefined && (
        <PersonaSheet
          start={editing}
          onDone={(saved, deleted) => {
            setEditing(undefined);
            if (saved !== undefined) onChange(saved.id);
            else if (deleted !== undefined && deleted === value) onChange(null);
          }}
        />
      )}
    </>
  );
}

/** An interest as it is edited: its lists as text, one per line. */
interface DraftInterest {
  name: string;
  weight: number;
  searches: string;
  videos: string;
  sites: string;
}

function draftOf(it: PersonaInterest): DraftInterest {
  return { name: it.name, weight: it.weight, searches: it.searches.join("\n"), videos: it.videos.join("\n"), sites: it.sites.join("\n") };
}

function interestOf(d: DraftInterest): PersonaInterest {
  const lines = (t: string) => t.split("\n");
  return {
    name: d.name.trim(),
    weight: d.weight,
    searches: tidyWords(lines(d.searches)),
    videos: tidyWords(lines(d.videos)),
    sites: tidySites(lines(d.sites)),
  };
}

/** Makes a persona with Claude from a description, or by hand, and edits it; Save keeps it (as a template any
 *  warm-up can use). `onDone`: the pack as saved, or the id of the one deleted; neither when cancelled. */
export function PersonaSheet({ start, onDone }: { start: Persona; onDone: (saved?: Persona, deleted?: string) => void }) {
  useStore();
  const app = useApp();
  const isNew = start.id === "";
  const [stage, setStage] = useState<"describe" | "edit">(isNew ? "describe" : "edit");
  // The description was opened from the pack's editor (Make Again): leaving it goes back there, edits kept.
  const [again, setAgain] = useState(false);
  const [brief, setBrief] = useState(start.brief);
  const [focus, setFocus] = useState(nearestFocus(start.focus));
  const [name, setName] = useState(start.name);
  const [about, setAbout] = useState(start.about);
  const [lang, setLang] = useState(start.lang);
  const [id, setId] = useState(start.id);
  const [interests, setInterests] = useState<DraftInterest[]>(() => start.interests.map(draftOf));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; settings?: boolean } | undefined>(undefined);
  const [made, setMade] = useState(false);
  /** What making it cost; undefined when the AI doesn't say. */
  const [cost, setCost] = useState<number | undefined>(undefined);
  const [unknown, setUnknown] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [maker, setMaker] = useState({ name: "Claude", claude: true });
  /** The pack a Save here kept: closing the sheet after it hands it on, whichever button closes it. */
  const [saved, setSaved] = useState<Persona | undefined>(undefined);
  /** The packs Masq ships, read when a new pack is described (they are a file of their own, loaded only then). */
  const [ready, setReady] = useState<ReadyPersona[]>([]);
  /** The ready-made pack this one started from. */
  const [readyFrom, setReadyFrom] = useState<ReadyPersona | undefined>(undefined);
  const stop = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    void app.api.getSettings().then(
      (s) => setMaker(personaMaker(s)),
      () => undefined,
    );
    return () => stop.current?.abort();
  }, [app.api]);

  useEffect(() => {
    if (!isNew) return;
    let gone = false;
    void import("../kit/personaLibrary.json").then(
      (m) => !gone && setReady(m.default as ReadyPersona[]),
      () => undefined, // no ready-made packs: Make with AI and Fill In Myself still work
    );
    return () => {
      gone = true;
    };
  }, [isNew]);

  const takeReady = (r: ReadyPersona) => {
    const p = fromReady(r, focus);
    setName(p.name);
    setAbout(p.about);
    setLang(p.lang);
    setBrief(p.brief);
    setInterests(p.interests.map(draftOf));
    setReadyFrom(r);
    setMade(false);
    setCost(undefined);
    setUnknown([]);
    setError(undefined);
    setStage("edit");
  };

  const persona = (): Persona => ({ id, name: name.trim(), brief: brief.trim(), about: about.trim(), lang, focus, interests: interests.map(interestOf) });

  const make = () => {
    setBusy(true);
    setError(undefined);
    const ctl = new AbortController();
    stop.current = ctl;
    void (async () => {
      try {
        const s = await app.api.getSettings();
        const baseURL = (app.api.backend as { aiBaseURL?: string }).aiBaseURL;
        const got = await makePersona(s, brief, focus, ctl.signal, baseURL, app.api);
        setMaker(personaMaker(s));
        setMade(true);
        const price = got.cost;
        if (price !== undefined) setCost((c) => (c ?? 0) + price);
        setReadyFrom(undefined);
        // Making it again keeps the name the person gave a pack that was saved already.
        if (id === "" || name.trim() === "") setName(got.persona.name);
        setAbout(got.persona.about);
        setLang(got.persona.lang);
        setInterests(got.persona.interests.map(draftOf));
        setUnknown([]);
        setAgain(false);
        setStage("edit");
      } catch (e) {
        if (!ctl.signal.aborted) setError({ text: errorText(e), settings: e instanceof PersonaAIError && e.settings });
      } finally {
        stop.current = undefined;
        setBusy(false);
      }
    })();
  };

  const save = (p: Persona) => {
    const problem = personaProblem(p);
    if (problem !== undefined) {
      setError({ text: problem });
      return;
    }
    setBusy(true);
    setError(undefined);
    void (async () => {
      try {
        const got = await app.api.savePersona(p);
        await app.loadPersonas();
        setId(got.persona.id);
        setSaved(got.persona);
        if (got.unknown_sites.length > 0) {
          setInterests(got.persona.interests.map(draftOf));
          setUnknown(got.unknown_sites);
        } else {
          app.notify(isNew ? "Persona saved" : "Persona saved. Warm-ups already using it keep the version they started with until you choose it again.");
          onDone(got.persona);
        }
      } catch (e) {
        setError({ text: errorText(e) });
      } finally {
        setBusy(false);
      }
    })();
  };

  const removeUnknown = () => {
    const p = persona();
    save({ ...p, interests: p.interests.map((it) => ({ ...it, sites: it.sites.filter((s) => !unknown.includes(s)) })) });
  };

  const remove = () => {
    setConfirmDelete(false);
    setBusy(true);
    void (async () => {
      try {
        await app.api.deletePersona(id);
        await app.loadPersonas();
        app.notify("Persona deleted. Warm-ups using it keep their copy.");
        onDone(undefined, id);
      } catch (e) {
        setError({ text: errorText(e) });
        setBusy(false);
      }
    })();
  };

  const patch = (i: number, change: Partial<DraftInterest>) => setInterests((all) => all.map((d, j) => (j === i ? { ...d, ...change } : d)));
  const notice = error !== undefined && (
    <InlineNotice tone="caution" text={error.text}>
      {error.settings === true && (
        <Button
          small
          onClick={() => {
            onDone(saved);
            app.sheet = undefined; // a warm-up sheet this was opened from, too
            openSettingsAt("ai");
            app.show({ kind: "settings" });
          }}
        >
          Open Settings
        </Button>
      )}
    </InlineNotice>
  );

  if (stage === "describe") {
    const leave = () => {
      if (again) {
        setAgain(false);
        setError(undefined);
        setStage("edit");
      } else onDone(saved);
    };
    return (
      <Sheet open={true} onCancel={busy ? undefined : leave}>
        <SheetLayout
          title={again ? "Make the persona again" : "New persona"}
          message={
            ready.length > 0 && !again
              ? `Describe who this profile is, and the AI writes what they search for, watch and read. Or start from one of ${ready.length} ready-made people, with no API key needed. You can change all of it before you save.`
              : "Describe who this profile is. The AI writes what they search for, watch and read; you can change all of it before you save."
          }
          width={560}
          actions={
            <>
              {!again && (
                <Button disabled={busy} onClick={() => setStage("edit")}>
                  Fill In Myself
                </Button>
              )}
              {!again && ready.length > 0 && (
                <Menu
                  kind="secondary"
                  icon="person.2"
                  disabled={busy}
                  title="A persona Masq ships, by country"
                  items={readyByCountry(ready).map((c) => ({ label: c.country, items: c.packs.map((r) => ({ label: r.label, action: () => takeReady(r) })) }))}
                >
                  Ready-made
                </Menu>
              )}
              <Spacer />
              {busy ? (
                <Button keyboardShortcut="cancelAction" onClick={() => stop.current?.abort()}>
                  Stop
                </Button>
              ) : (
                <Button keyboardShortcut="cancelAction" onClick={leave}>
                  {again ? "Back" : "Cancel"}
                </Button>
              )}
              <Button kind="primary" icon="wand.and.stars" keyboardShortcut="defaultAction" disabled={busy || brief.trim().length < 8} onClick={make}>
                {busy ? "Making…" : "Make with AI"}
              </Button>
            </>
          }
        >
          <StackedField
            title="Who is it?"
            hint={`One request to ${maker.name}${maker.claude ? " with your API key (Settings → AI), usually a few cents" : ", the AI chosen for Persona packs in Settings → AI"}. Only this description is sent.`}
          >
            <TextArea
              autoFocus
              aria-label="Who is it?"
              value={brief}
              onChange={setBrief}
              minHeight={110}
              disabled={busy}
              placeholder="A 28-year-old in Austin, Texas, into bass fishing and Formula 1. Drives a pickup, cooks barbecue at weekends."
            />
          </StackedField>
          <Row label={<Explained title="How much of each session" hint={personaFocus.find((o) => o.value === focus)?.note} />}>
            <Segmented
              value={focus}
              onChange={setFocus}
              options={personaFocus.map((o) => ({ value: o.value, label: o.label }))}
              width={240}
              aria-label="How much of each session"
            />
          </Row>
          {busy && (
            <div className="persona-making">
              <ProgressView label="Making the persona" />
              <span className="warmup-callout">The AI is writing the persona. This takes up to a minute.</span>
            </div>
          )}
          {notice}
        </SheetLayout>
      </Sheet>
    );
  }

  return (
    <Sheet open={true} onCancel={busy ? undefined : () => onDone(saved)}>
      <SheetLayout
        title={isNew && id === "" ? "New persona" : "Edit persona"}
        message={
          made
            ? `Made by ${maker.name}${cost !== undefined ? ` for ${dollars(cost)}` : ""}. Change anything you like, then save.`
            : readyFrom !== undefined
              ? `Ready-made: ${readyFrom.label} (${readyFrom.country}). Change anything you like, then save.`
              : "One search, video or site per line."
        }
        width={680}
        actions={
          <>
            {id !== "" && (
              <Button destructive disabled={busy} onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            )}
            {brief.trim() !== "" && (
              <Button
                icon="wand.and.stars"
                disabled={busy}
                onClick={() => {
                  setError(undefined);
                  setAgain(true);
                  setStage("describe");
                }}
              >
                Make Again
              </Button>
            )}
            <Spacer />
            <Button keyboardShortcut="cancelAction" disabled={busy} onClick={() => onDone(saved)}>
              Cancel
            </Button>
            <Button kind="primary" keyboardShortcut="defaultAction" disabled={busy} onClick={() => save(persona())}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </>
        }
      >
        <Panel>
          <Row label="Name">
            <Input value={name} onChange={setName} width={300} prompt="Texan bass angler and F1 fan" aria-label="Name" />
          </Row>
          <Row label="Who it is">
            <Input value={about} onChange={setAbout} width={420} prompt="One sentence" aria-label="Who it is" />
          </Row>
          <Row label={<Explained title="How much of each session" hint={personaFocus.find((o) => o.value === focus)?.note} />}>
            <Segmented
              value={focus}
              onChange={setFocus}
              options={personaFocus.map((o) => ({ value: o.value, label: o.label }))}
              width={240}
              aria-label="How much of each session"
            />
          </Row>
        </Panel>
        {numbered(interests).map(({ id: rowId, index: i, value: d }) => (
          <Panel key={rowId} title={d.name.trim() || `Interest ${i + 1}`}>
            <Row label="Name">
              <Input value={d.name} onChange={(v) => patch(i, { name: v })} width={220} prompt="Bass fishing" aria-label={`Interest ${i + 1} name`} />
              <Segmented
                value={d.weight}
                onChange={(v) => patch(i, { weight: v })}
                options={weights}
                width={200}
                aria-label={`How much of their time interest ${i + 1} takes`}
              />
              <Button
                kind="icon"
                icon="minus.circle"
                title="Remove this interest"
                aria-label={`Remove interest ${i + 1}`}
                onClick={() => setInterests((all) => all.filter((_, j) => j !== i))}
              />
            </Row>
            <StackedField title="Searches" hint="What they type into a search engine about it.">
              <TextArea value={d.searches} onChange={(v) => patch(i, { searches: v })} height={110} aria-label={`Interest ${i + 1} searches`} />
            </StackedField>
            <StackedField title="YouTube searches" hint="What they look up to watch.">
              <TextArea value={d.videos} onChange={(v) => patch(i, { videos: v })} height={80} aria-label={`Interest ${i + 1} YouTube searches`} />
            </StackedField>
            <StackedField title="Sites" hint="Sites they read, as example.com. Visited logged out.">
              <TextArea mono value={d.sites} onChange={(v) => patch(i, { sites: v })} height={80} aria-label={`Interest ${i + 1} sites`} />
            </StackedField>
          </Panel>
        ))}
        <div>
          <Button icon="plus" disabled={interests.length >= MAX_INTERESTS} onClick={() => setInterests((all) => [...all, draftOf(emptyInterest())])}>
            Add Interest
          </Button>
        </div>
        {unknown.length > 0 && (
          <InlineNotice
            tone="caution"
            text={`Saved. ${plural(unknown.length, "site")} didn't turn up when looked up, so ${unknown.length === 1 ? "it probably doesn't" : "they probably don't"} exist: ${unknown.join(", ")}.`}
          >
            <Button small disabled={busy} onClick={removeUnknown}>
              Remove {unknown.length === 1 ? "It" : "Them"}
            </Button>
            <Button small disabled={busy} onClick={() => onDone(persona().id !== "" ? { ...persona() } : undefined)}>
              Keep
            </Button>
          </InlineNotice>
        )}
        {notice}
      </SheetLayout>
      <Alert
        open={confirmDelete}
        title={`Delete the persona “${name.trim() || "Untitled"}”?`}
        message="Warm-ups that use it keep their own copy and carry on."
        onClose={() => setConfirmDelete(false)}
        buttons={[
          { label: "Delete", role: "destructive", action: remove },
          { label: "Cancel", role: "cancel" },
        ]}
      />
    </Sheet>
  );
}

/** A running warm-up's persona: who it is, the sites it has left out, and a change to another one (or none). */
export function WarmupPersona({
  w,
  id,
  busy,
  act,
}: {
  w: Warmup;
  id: string;
  busy: boolean;
  act: (done: string | undefined, work: () => Promise<void>) => void;
}) {
  useStore();
  const app = useApp();
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  const [making, setMaking] = useState(false);
  const open = w.state === "active" || w.state === "paused";
  const pack = w.pack ?? undefined;
  if (!open && pack === undefined) return null;
  const failed = Object.entries(w.pack_failed ?? {})
    .filter(([, n]) => n >= 2)
    .map(([s]) => s);
  const chosen = editing === undefined ? undefined : app.personas.find((p) => p.id === editing);
  const save = () =>
    act(editing === null ? "No persona from the next session" : `Persona ${chosen?.name ?? ""} from the next session`, async () => {
      await app.api.warmupSetPack(id, editing ?? null);
      setEditing(undefined);
    });
  return (
    <>
      {making && (
        <PersonaSheet
          start={emptyPersona()}
          onDone={(saved) => {
            setMaking(false);
            if (saved !== undefined) setEditing(saved.id);
          }}
        />
      )}
      <Panel title="Persona" note={pack === undefined ? "None: an ordinary resident of its country." : "What it's into, beyond where it lives."}>
        {editing !== undefined ? (
          <>
            <Row label={<Explained title="Persona" hint="From the next session. Sites it learnt to leave out start afresh." />}>
              <Dropdown
                title="Persona"
                value={editing}
                current={chosen?.name ?? "None"}
                width={220}
                onChange={setEditing}
                options={[
                  { value: null, label: "None" },
                  ...(app.personas.length > 0 ? [{ divider: true as const }] : []),
                  ...app.personas.map((p) => ({ value: p.id as string | null, label: p.name })),
                ]}
              />
              <Button icon="wand.and.stars" disabled={busy} onClick={() => setMaking(true)}>
                New Persona
              </Button>
            </Row>
            {chosen !== undefined && <PersonaSummary p={chosen} />}
            <div className="warmup-socials-actions">
              <Spacer />
              <Button onClick={() => setEditing(undefined)} disabled={busy}>
                Cancel
              </Button>
              <Button kind="primary" onClick={save} disabled={busy}>
                Save
              </Button>
            </div>
          </>
        ) : (
          <>
            {pack !== undefined && (
              <>
                <div className="warmup-title">{pack.name}</div>
                <PersonaSummary p={pack} failed={failed} />
              </>
            )}
            {open && (
              <div>
                <Button icon="pencil" disabled={busy} onClick={() => setEditing(packTemplate(app.personas, pack)?.id ?? null)}>
                  {pack === undefined ? "Choose a Persona" : "Change"}
                </Button>
              </div>
            )}
          </>
        )}
      </Panel>
    </>
  );
}
