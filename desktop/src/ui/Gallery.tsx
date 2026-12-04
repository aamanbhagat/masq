// Every piece of the design kit, in the light and the dark appearance side by side, for review.
// Not part of the app: render it from a throwaway entry (`createRoot(el).render(<Gallery />)`).
import { useState, type ReactNode } from "react";
import { shortcut } from "../native";
import {
  Alert,
  type Appearance,
  Avatar,
  BackButton,
  BrandMark,
  type BrowserStateName,
  Button,
  Check,
  Chip,
  ChoiceDropdown,
  ContextMenu,
  ControlSize,
  CopyButton,
  Dropdown,
  EmptyState,
  Explained,
  FormPage,
  Icon,
  icons,
  InlineNotice,
  Input,
  installChrome,
  Knob,
  MaskShape,
  Menu,
  type MenuEntry,
  NoticeView,
  Paint,
  Panel,
  Pill,
  ProfilePicker,
  RadioRow,
  Row,
  RowLabel,
  SaveBar,
  SearchField,
  Segmented,
  Sheet,
  SheetLayout,
  Spacer,
  StackedField,
  StatePill,
  StringListEditor,
  Swatches,
  Switch,
  TabStrip,
  TagChip,
  TextArea,
  Tick,
  TopBar,
  useAppearance,
} from "./index";

installChrome();

const paints = Object.entries(Paint) as [string, string][];
const states: BrowserStateName[] = ["stopped", "starting", "running", "stopping", "error"];
const people = [
  { id: "p1", name: "Amazon seller 01", fingerprint_seed: 1, tags: [{ tag: "shop" }], engine: "cloak" },
  { id: "p2", name: "Facebook ads", fingerprint_seed: 2, tags: [{ tag: "ads" }], engine: "clearcote" },
  { id: "p3", name: "Etsy", fingerprint_seed: 3, tags: [], engine: "aliasChromium" },
  { id: "p4", name: "Reddit warm-up", fingerprint_seed: 4, tags: [{ tag: "social" }], engine: "aliasFirefox" },
  { id: "p5", name: "TikTok EU", fingerprint_seed: 5, tags: [{ tag: "social" }], engine: "cloak" },
  { id: "p6", name: "Gmail backup", fingerprint_seed: 6, tags: [], engine: "cloak" },
  { id: "p7", name: "Shopify", fingerprint_seed: 7, tags: [{ tag: "shop" }], engine: "cloak" },
];
const engineShort: Record<string, string> = { cloak: "CloakBrowser", aliasChromium: "AM Chromium", aliasFirefox: "AM Firefox", clearcote: "Clearcote" };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 10, width: "100%" }}>
      <h2 style={{ fontSize: 15, fontWeight: 600 }}>{title}</h2>
      {children}
    </section>
  );
}

const line = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" } as const;

function Showcase({ appearance }: { appearance: "light" | "dark" }) {
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  const [chips, setChips] = useState<string[]>(["Mon", "Wed"]);
  const [text, setText] = useState("Amazon seller 01");
  const [num, setNum] = useState("30");
  const [secret, setSecret] = useState("hunter2");
  const [query, setQuery] = useState("");
  const [notes, setNotes] = useState("Sign in with the backup phone.\nKeep the proxy in Germany.");
  const [pages, setPages] = useState(["https://example.com", "https://news.ycombinator.com"]);
  const [screen, setScreen] = useState("1920x1080");
  const [engine, setEngine] = useState("cloak");
  const [tab, setTab] = useState("overview");
  const [seg, setSeg] = useState<"list" | "grid">("list");
  const [color, setColor] = useState("#7c6cf6");
  const [radio, setRadio] = useState("stop");
  const [chosen, setChosen] = useState<string[]>(["p2"]);
  const [one, setOne] = useState<string[]>(["p1"]);
  const [sheet, setSheet] = useState(false);
  const [alert, setAlert] = useState<null | "delete" | "save" | "quit">(null);
  const [said, setSaid] = useState("");
  const [name, setName] = useState("");

  const menuItems: MenuEntry[] = [
    { label: "Launch", icon: "play.fill", action: () => setSaid("Launch") },
    { label: "Stop", icon: "stop.fill", action: () => setSaid("Stop"), disabled: true },
    { divider: true },
    { label: "Warm Up…", icon: "flame", action: () => setSaid("Warm Up…") },
    { label: "Synchronize…", icon: "link", action: () => setSaid("Synchronize…") },
    { label: "Change Seed…", icon: "dice", action: () => setSaid("Change Seed…") },
    {
      label: "Move to Group",
      icon: "folder",
      items: [{ label: "Ungrouped", action: () => setSaid("Ungrouped") }, { divider: true }, { label: "Clients", action: () => setSaid("Clients") }, { label: "Shops", action: () => setSaid("Shops") }],
    },
    { section: "Saved", items: [{ label: "Save", action: () => setSaid("Save"), shortcut: shortcut("S") }] },
    { divider: true },
    { label: "Delete…", icon: "trash", destructive: true, action: () => setAlert("delete") },
  ];

  return (
    <div data-appearance={appearance} style={{ flex: "1 1 0", minWidth: 0, background: Paint.canvas, color: Paint.text }}>
      <TopBar
        leading={
          <>
            <BackButton title="Profiles" onClick={() => setSaid("Back")} />
            <span style={{ fontSize: 17, fontWeight: 600 }}>{appearance === "light" ? "Light" : "Dark"}</span>
          </>
        }
        trailing={
          <>
            <Button icon="square.and.arrow.down">Import…</Button>
            <Button kind="primary" icon="plus">
              New Profile
            </Button>
          </>
        }
      />
      <FormPage width={720}>
        <Section title="Colours">
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6, width: "100%" }}>
            {paints.map(([n, v]) => (
              <div key={n} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 }}>
                <span style={{ width: 22, height: 22, borderRadius: 5, background: v, boxShadow: `inset 0 0 0 1px ${Paint.line}` }} />
                {n}
              </div>
            ))}
          </div>
        </Section>

        <Section title="Buttons">
          <div style={line}>
            <Button kind="primary">Primary</Button>
            <Button>Secondary</Button>
            <Button kind="tinted" icon="play.fill">
              Tinted
            </Button>
            <Button kind="ghost" icon="eraser">
              Ghost
            </Button>
            <Button kind="icon" icon="ellipsis" aria-label="More" title="More" />
            <Button kind="icon" icon="minus.circle">
              Icon words
            </Button>
            <Button kind="textLink">Text link</Button>
          </div>
          <div style={line}>
            <Button kind="primary" destructive>
              Delete
            </Button>
            <Button destructive icon="trash">
              Delete…
            </Button>
            <Button kind="tinted" destructive>
              Tinted
            </Button>
            <Button kind="ghost" destructive>
              Ghost
            </Button>
            <Button kind="icon" destructive icon="trash" aria-label="Delete" />
          </div>
          <div style={line}>
            <ControlSize small>
              <Button kind="primary" icon="play.fill">
                Run
              </Button>
              <Button>Small</Button>
              <Button kind="tinted">Tinted</Button>
              <Button kind="ghost">Ghost</Button>
            </ControlSize>
            <Button kind="primary" disabled>
              Disabled
            </Button>
            <Button disabled>Disabled</Button>
            <Button kind="textLink" disabled>
              Disabled link
            </Button>
          </div>
        </Section>

        <Section title="Switches, ticks, chips">
          <Panel title="Panel title" note="A note under the title explains the panel." footer="A footer under the card.">
            <Switch checked={on} onChange={setOn}>
              Block WebRTC
            </Switch>
            <Switch checked={off} onChange={setOff}>
              <Explained title="Humanize input" hint="Moves the mouse and types like a person. Slower, harder to spot." />
            </Switch>
            <Switch checked={on} onChange={setOn} disabled>
              Switched off control
            </Switch>
            <Row label={<Explained title="Screen resolution" hint="What sites see as the screen." />}>
              <Dropdown
                title="Screen resolution"
                value={screen}
                onChange={setScreen}
                current={screen === "custom" ? "Custom size" : screen.replace("x", " × ")}
                width={200}
                options={[
                  { value: "1920x1080", label: "1920 × 1080" },
                  { value: "1536x864", label: "1536 × 864" },
                  { value: "1440x900", label: "1440 × 900" },
                  { value: "1366x768", label: "1366 × 768" },
                  { divider: true },
                  { value: "custom", label: "Custom size" },
                ]}
              />
            </Row>
            <Row label="Browser">
              <ChoiceDropdown
                title="Browser"
                value={engine}
                onChange={setEngine}
                choices={[
                  { value: "cloak", label: "CloakBrowser" },
                  { value: "aliasChromium", label: "AliasMode Chromium" },
                  { value: "aliasFirefox", label: "AliasMode Firefox" },
                  { value: "clearcote", label: "Clearcote" },
                ]}
              />
              <ChoiceDropdown title="Small" value={engine} onChange={setEngine} small choices={[{ value: "cloak", label: "Small dropdown" }, { value: "clearcote", label: "Clearcote" }]} />
            </Row>
            <StringListEditor values={pages} onChange={setPages} placeholder="Start page" addLabel="Add" />
          </Panel>
          <div style={line}>
            <Knob checked={on} onChange={setOn} aria-label="Knob" />
            <Knob checked={off} onChange={setOff} aria-label="Knob off" />
            <Check checked={on} onChange={setOn}>
              Tick box
            </Check>
            <Check checked={off} onChange={setOff}>
              <Explained title="With a hint" hint="Second line" />
            </Check>
            <Check checked={false} mixed onChange={() => undefined}>
              Mixed
            </Check>
            <Check checked onChange={() => undefined} disabled>
              Disabled
            </Check>
          </div>
          <div style={line}>
            {["Mon", "Tue", "Wed", "Thu", "Fri"].map((d) => (
              <Chip key={d} checked={chips.includes(d)} onChange={(c) => setChips(c ? [...chips, d] : chips.filter((x) => x !== d))}>
                {d}
              </Chip>
            ))}
            <Chip checked={false} onChange={() => undefined} disabled>
              Off
            </Chip>
            <Tick on={false} />
            <Tick on />
            <Tick on={false} mixed />
            <Tick on={false} round />
            <Tick on round />
          </div>
          <div style={{ width: 280 }}>
            <RadioRow on={radio === "stop"} title="Stop the flow" onClick={() => setRadio("stop")} />
            <RadioRow on={radio === "continue"} title="Carry on" detail="with the next step" onClick={() => setRadio("continue")} />
            <RadioRow on={false} title="Disabled choice" onClick={() => undefined} disabled />
          </div>
          <RowLabel>
            <span>RowLabel title</span>
            <span>Explanation lines under it wrap when they are long, and are drawn smaller in the second text colour.</span>
          </RowLabel>
        </Section>

        <Section title="Fields">
          <div style={line}>
            <Input value={text} onChange={setText} width={200} onCommit={() => setSaid(`Committed “${text}”`)} />
            <Input value={num} onChange={setNum} type="number" width={80} />
            <Input value={secret} onChange={setSecret} type="password" width={120} />
            <Input value="" prompt="Prompt text" width={140} />
            <Input value="Disabled" disabled width={110} />
          </div>
          <div style={line}>
            <Input value="--disable-gpu" mono width={200} />
            <SearchField value={query} onChange={setQuery} prompt="Search profiles" width={240} />
          </div>
          <TextArea value={notes} onChange={setNotes} height={80} />
          <StackedField title="Start URL" hint="Where the browser opens.">
            <Input value="https://example.com" />
          </StackedField>
          <StackedField title="Name" error="A profile needs a name.">
            <Input value="" prompt="Name" />
          </StackedField>
        </Section>

        <Section title="Menus">
          <div style={line}>
            <Menu items={menuItems} kind="secondary" icon="ellipsis">
              Actions
            </Menu>
            <Menu items={menuItems} kind="icon" icon="ellipsis" aria-label="More" title="More" />
            <Menu items={menuItems} kind="plain" align="end">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, color: Paint.accentText }}>
                Plain label <Icon name="chevron.down" size={9} weight="bold" />
              </span>
            </Menu>
            <span style={{ color: Paint.text2 }}>Chose: {said || "nothing yet"}</span>
          </div>
          <ContextMenu items={menuItems}>
            <div tabIndex={0} style={{ padding: 18, borderRadius: 10, border: `1px dashed ${Paint.lineStrong}`, color: Paint.text2, textAlign: "center" }}>
              Right-click here (or press the menu key) for the context menu
            </div>
          </ContextMenu>
        </Section>

        <Section title="Tabs, segments">
          <div style={{ borderBottom: `1px solid ${Paint.line}`, width: "100%" }}>
            <TabStrip
              value={tab}
              onChange={setTab}
              items={[
                { value: "overview", label: "Overview" },
                { value: "proxy", label: "Proxy", changed: true },
                { value: "fingerprint", label: "Fingerprint" },
                { value: "warmup", label: "Warm-up" },
              ]}
            />
          </div>
          <Segmented
            value={seg}
            onChange={setSeg}
            width={220}
            options={[
              { value: "list", label: "List" },
              { value: "grid", label: "Grid" },
            ]}
          />
        </Section>

        <Section title="Pills, tags, badges">
          <div style={line}>
            {states.map((s) => (
              <StatePill key={s} state={s} />
            ))}
            <Pill text="12 steps" />
            <Pill text="Scheduled" color={Paint.accentText} fill={Paint.accentSoft} symbol="clock" />
          </div>
          <div style={line}>
            <TagChip tag={{ tag: "shop", color: "#5fb85f" }} />
            <TagChip tag={{ tag: "social", color: "#d3649b" }} onRemove={() => setSaid("Removed tag")} />
            <Swatches color={color} onChange={setColor} />
          </div>
          <div style={line}>
            {people.map((p) => (
              <Avatar key={p.id} name={p.name} seed={p.fingerprint_seed} />
            ))}
            <Avatar name="x" seed={-9} size={22} />
            <Avatar name="" seed={0} size={40} />
            <BrandMark />
            <BrandMark size={40} />
            <span style={{ background: Paint.sidebar, padding: 6, borderRadius: 6, display: "inline-flex" }}>
              <MaskShape width={60} />
            </span>
          </div>
        </Section>

        <Section title="Notices">
          <InlineNotice tone="caution" text="The proxy didn't answer. Cookies are kept offline." title="Proxy offline." />
          <InlineNotice tone="error" text="CloakBrowser couldn't start.">
            <Button>Show Log</Button>
            <Button kind="primary">Try Again</Button>
          </InlineNotice>
          <InlineNotice tone="success" text="Warm-up finished." />
          <InlineNotice tone="info" text="Each open CloakBrowser profile uses one key." />
          <div style={{ width: "100%", borderRadius: 10, overflow: "hidden", boxShadow: `inset 0 0 0 1px ${Paint.line}` }}>
            <SaveBar text="Unsaved changes" saving={false} onRevert={() => setSaid("Revert")} onSave={() => setSaid("Save")} />
            <SaveBar text="Unsaved changes" error="the core didn't answer in time" saving={false} onRevert={() => undefined} onSave={() => undefined} />
            <SaveBar text="Fix the name first" saving={false} canSave={false} onRevert={() => undefined} onSave={() => undefined} />
          </div>
          <div style={line}>
            <NoticeView notice={{ text: "Profile saved" }} />
            <NoticeView notice={{ text: "Couldn't reach the proxy", isError: true }} />
          </div>
        </Section>

        <Section title="Pickers">
          <div style={{ width: "100%" }}>
            <ProfilePicker profiles={people} chosen={chosen} onChange={setChosen} isRunning={(id) => id === "p1"} unavailable={(p) => (p.id === "p4" ? "Firefox can't run flows" : null)} engineShort={(p) => engineShort[p.engine]} />
          </div>
          <div style={{ width: "100%" }}>
            <ProfilePicker profiles={people.slice(0, 3)} chosen={one} onChange={setOne} single engineShort={(p) => engineShort[p.engine]} />
          </div>
          <div style={line}>
            <span>Copy the id</span>
            <CopyButton text="p1" what="the id" />
          </div>
        </Section>

        <Section title="Sheets, alerts">
          <div style={line}>
            <Button onClick={() => setSheet(true)}>Open Sheet…</Button>
            <Button destructive onClick={() => setAlert("delete")}>
              Delete Alert…
            </Button>
            <Button onClick={() => setAlert("save")}>Save Changes Alert…</Button>
            <Button onClick={() => setAlert("quit")}>One-Button Alert…</Button>
          </div>
          <div style={{ alignSelf: "flex-start", borderRadius: 12, overflow: "hidden", boxShadow: `inset 0 0 0 1px ${Paint.line}` }}>
            <SheetLayout
              title="New Group"
              message="Groups keep profiles for one client, project or platform together."
              width={420}
              actions={
                <>
                  <Spacer />
                  <Button>Cancel</Button>
                  <Button kind="primary">Create Group</Button>
                </>
              }
            >
              <Input value="Clients" />
            </SheetLayout>
          </div>
          <Sheet open={sheet} onCancel={() => setSheet(false)}>
            <SheetLayout
              title="New Group"
              message="Groups keep profiles for one client, project or platform together."
              actions={
                <>
                  <Spacer />
                  <Button keyboardShortcut="cancelAction" onClick={() => setSheet(false)}>
                    Cancel
                  </Button>
                  <Button
                    kind="primary"
                    keyboardShortcut="defaultAction"
                    disabled={name.trim() === ""}
                    onClick={() => {
                      setSaid(`Created ${name}`);
                      setSheet(false);
                    }}
                  >
                    Create Group
                  </Button>
                </>
              }
            >
              <Input value={name} onChange={setName} prompt="Name" />
              <Swatches color={color} onChange={setColor} />
              <ChoiceDropdown title="Browser" value={engine} onChange={setEngine} choices={Object.entries(engineShort).map(([value, label]) => ({ value, label }))} />
            </SheetLayout>
          </Sheet>
          <Alert
            open={alert === "delete"}
            title="Delete “Amazon seller 01”?"
            message="Open profiles close first. Their browser data moves to the Trash, so you can still recover it from there."
            buttons={[
              { label: "Delete Profile", role: "destructive", action: () => setSaid("Deleted") },
              { label: "Cancel", role: "cancel" },
            ]}
            onClose={() => setAlert(null)}
          />
          <Alert
            open={alert === "save"}
            title="Save changes to “Amazon seller 01”?"
            message="Your edits haven't been saved. If you don't save, they're lost."
            buttons={[
              { label: "Save", action: () => setSaid("Saved") },
              { label: "Don’t Save", role: "destructive", action: () => setSaid("Not saved") },
              { label: "Cancel", role: "cancel" },
            ]}
            onClose={() => setAlert(null)}
          />
          <Alert
            open={alert === "quit"}
            title="Masq's background service stopped"
            message="Open browsers were closed. Open Masq again to carry on."
            buttons={[{ label: "Quit Masq", action: () => setSaid("Quit") }]}
            onClose={() => setAlert(null)}
          />
        </Section>

        <Section title="Empty state">
          <div style={{ width: "100%", height: 220, background: Paint.surface, borderRadius: 10, boxShadow: `inset 0 0 0 1px ${Paint.line}` }}>
            <EmptyState symbol="person.crop.rectangle.stack" title="Make your first profile" text="Each profile is a separate browser with its own fingerprint, proxy and cookies.">
              <Button kind="primary" icon="plus">
                New Profile
              </Button>
            </EmptyState>
          </div>
        </Section>

        <Section title="Icons">
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "6px 10px", width: "100%" }}>
            {Object.keys(icons).map((n) => (
              <div key={n} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: Paint.text2, minWidth: 0 }}>
                <span style={{ color: Paint.text, width: 18, display: "inline-flex", justifyContent: "center" }}>
                  <Icon name={n} size={13} />
                </span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{n}</span>
              </div>
            ))}
          </div>
        </Section>
      </FormPage>
    </div>
  );
}

export function Gallery() {
  const [appearance, setAppearance] = useAppearance();
  const order: Appearance[] = ["system", "light", "dark"];
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 16px", background: Paint.sidebar, color: Paint.sidebarText }}>
        <BrandMark size={22} />
        <span style={{ fontWeight: 600, color: "#fff" }}>Masq design kit</span>
        <Spacer />
        <span style={{ color: Paint.sidebarMuted }}>Window appearance: {appearance}</span>
        <Button kind="ghost" small style={{ color: Paint.sidebarText }} onClick={() => setAppearance(order[(order.indexOf(appearance) + 1) % order.length])}>
          Switch
        </Button>
      </div>
      <div style={{ display: "flex", flex: 1, minHeight: 0, overflow: "auto" }}>
        <Showcase appearance="light" />
        <Showcase appearance="dark" />
      </div>
    </div>
  );
}

export default Gallery;
