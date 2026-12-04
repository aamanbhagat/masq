import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelLeft, Power, Settings as Gear } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, BrowserUpdates, ccKeyUsage, fieldsOf, Group, isWarming, keyUsage, Profile, ProfileFields, RuntimeInfo, updateNotice, StatusInfo, syncApi, SyncState, Warmup, warmupApi } from "./api";
import { SyncBar, SyncDialog } from "./components/Sync";
import SourceList, { Filter, filterTitle } from "./components/SourceList";
import ProfileList from "./components/ProfileList";
import ProfileEditor, { EditorTab, seedValid, transparentProxyValid } from "./components/ProfileEditor";
import { BulkCreateDialog, BulkWarmupDialog, ClearDataDialog, ConfirmDialog, GroupDialog, SettingsDialog, UnsavedDialog } from "./components/dialogs";
import { Seal, sealHue } from "./components/Seal";
import Automations, { EditHandle, View } from "./components/Automations";
import { Button, IconButton, Kbd } from "./components/ui";

type Dialog =
  | { kind: "clear"; ids: string[] }
  | { kind: "bulk" }
  | { kind: "settings" }
  | { kind: "delete"; ids: string[] }
  | { kind: "group"; group: Group | null }
  | { kind: "warmup"; ids: string[] }
  | { kind: "sync"; ids: string[] }
  | null;

/** The editable copy of the selected profile. `base` is what's saved. */
type Draft = { id: string; base: ProfileFields; draft: ProfileFields };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const changedKeys = (d: Draft) => (Object.keys(d.draft) as (keyof ProfileFields)[]).filter((k) => !same(d.draft[k], d.base[k]));
const ACTIVE = ["running", "starting", "stopping"];

export default function App() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [statuses, setStatuses] = useState<Record<string, StatusInfo>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<Filter>({ kind: "all" });
  const [search, setSearch] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [toast, setToast] = useState<{ msg: string; error?: boolean; id: number } | null>(null);
  const [info, setInfo] = useState<RuntimeInfo | null>(null);
  const [ccKeyCount, setCcKeyCount] = useState(0);
  const [libraryHidden, setLibraryHidden] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<EditorTab>("identity");
  const [warmups, setWarmups] = useState<Record<string, Warmup>>({});
  const [sync, setSync] = useState<SyncState | null>(null);
  const [view, setView] = useState<View>("profiles");
  /** The open flow's unsaved state, while the Automations view shows. */
  const flowEdit = useRef<EditHandle | null>(null);

  const [ds, setDs] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const notify = useCallback((msg: string, error?: boolean) => setToast({ msg, error, id: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.error ? 8000 : 3000);
    return () => clearTimeout(t);
  }, [toast]);

  const reload = useCallback(async () => {
    const [ps, gs] = await Promise.all([api.listProfiles(), api.listGroups()]);
    setProfiles(ps);
    setGroups(gs);
    setSelectedId((cur) => (cur && ps.some((p) => p.id === cur) ? cur : ps[0]?.id ?? null));
    setChecked((cur) => new Set([...cur].filter((id) => ps.some((p) => p.id === id))));
  }, []);

  const loadInfo = useCallback(() => {
    api.runtimeInfo().then(setInfo).catch(() => setInfo(null));
    api.getSettings().then((s) => setCcKeyCount(s.clearcote_keys.length)).catch(() => {});
  }, []);

  useEffect(() => {
    reload().catch((e) => notify(String(e), true)).finally(() => setLoaded(true));
    loadInfo();
    api.statuses().then((ss) => setStatuses(Object.fromEntries(ss.map((s) => [s.id, s]))));
    const loadWarmups = () => warmupApi.list().then((ws) => setWarmups(Object.fromEntries(ws.map((w) => [w.profile_id, w])))).catch(() => {});
    loadWarmups();
    const unWarm = warmupApi.onChange(() => loadWarmups());
    syncApi.state().then(setSync).catch(() => {});
    const unSync = syncApi.onChange(setSync);
    // Browsers update themselves at every start; say what changed. The check may have finished
    // before this listener was attached, so its stored result is read too, once.
    let shownUpdate = false;
    const showUpdate = (u: BrowserUpdates | null) => {
      if (!u || shownUpdate) return;
      shownUpdate = true;
      const n = updateNotice(u);
      if (n) notify(n.text, n.error);
      loadInfo();
    };
    const unUpd = api.onBrowsersUpdated(showUpdate);
    api.browserUpdates().then(showUpdate).catch(() => {});
    const un = api.onStatus((s) => {
      setStatuses((cur) => ({ ...cur, [s.id]: s }));
      if (s.status === "error" && s.error) notify(s.error, true);
    });
    return () => { un.then((f) => f()); unWarm.then((f) => f()); unSync.then((f) => f()); unUpd.then((f) => f()); };
  }, [reload, loadInfo, notify]);

  const selected = profiles.find((p) => p.id === selectedId) ?? null;

  // Keep the draft in step with the saved profile. Fields the user hasn't touched follow
  // outside changes (bulk "move to group", a reload); edited fields keep the user's value.
  useEffect(() => {
    if (!selected) { setDs(null); return; }
    const saved = fieldsOf(selected);
    setDs((cur) => {
      if (!cur || cur.id !== selected.id) return { id: selected.id, base: saved, draft: saved };
      if (same(cur.base, saved)) return cur;
      const draft = { ...cur.draft };
      for (const k of Object.keys(saved) as (keyof ProfileFields)[]) {
        if (same(cur.draft[k], cur.base[k])) (draft as Record<string, unknown>)[k] = saved[k];
      }
      return { id: selected.id, base: saved, draft };
    });
  }, [selected]);

  const draft = ds && selected && ds.id === selected.id ? ds : null;
  const changed = useMemo(() => (draft ? changedKeys(draft) : []), [draft]);
  const dirty = changed.length > 0;
  const dirtyRef = useRef(false);
  dirtyRef.current = view === "automations" ? !!flowEdit.current?.dirty : dirty;   // whichever editor is showing

  const setField = useCallback(<K extends keyof ProfileFields>(k: K, v: ProfileFields[K]) => {
    setDs((cur) => (cur ? { ...cur, draft: { ...cur.draft, [k]: v } } : cur));
    setSaveError(null);
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (!draft || !dirty) return true;
    if (!seedValid(draft.draft.fingerprint_seed)) { setTab("identity"); setSaveError("The fingerprint seed must be from 10000 to 99999."); return false; }
    if (!transparentProxyValid(draft.draft)) { setTab("compatibility"); setSaveError("Transparent proxy needs an http:// proxy with a username and password."); return false; }
    if (!draft.draft.name.trim()) { setTab("identity"); setSaveError("Give the profile a name."); return false; }
    setSaving(true);
    try {
      const p = await api.updateProfile(draft.id, draft.draft);
      const f = fieldsOf(p);
      setDs({ id: p.id, base: f, draft: f });
      setProfiles((ps) => ps.map((x) => (x.id === p.id ? p : x)));
      setSaveError(null);
      notify("Changes saved");
      return true;
    } catch (e) {
      setSaveError(String(e));
      return false;
    } finally {
      setSaving(false);
    }
  }, [draft, dirty, notify]);

  const discard = useCallback(() => {
    setDs((cur) => (cur ? { ...cur, draft: cur.base } : cur));
    setSaveError(null);
  }, []);

  /** Run `fn` now, or after the user decides what to do with unsaved changes. */
  const guard = useCallback((fn: () => void) => { if (flowEdit.current ? flowEdit.current.dirty : dirtyRef.current) setPending(() => fn); else fn(); }, []);

  const select = useCallback((id: string) => {
    if (id === selectedId) return;
    guard(() => { setSaveError(null); setSelectedId(id); });
  }, [guard, selectedId]);

  // Ask before the window closes with unsaved changes.
  useEffect(() => {
    let un: (() => void) | undefined;
    getCurrentWindow().onCloseRequested((e) => {
      if (!(flowEdit.current ? flowEdit.current.dirty : dirtyRef.current)) return;
      e.preventDefault();
      setPending(() => () => { getCurrentWindow().destroy(); });
    }).then((f) => { un = f; }).catch(() => {});
    return () => un?.();
  }, []);

  const runningIds = useMemo(() => new Set(Object.values(statuses).filter((s) => ACTIVE.includes(s.status)).map((s) => s.id)), [statuses]);
  const isActive = (id: string) => runningIds.has(id);
  const warmingIds = useMemo(() => new Set(Object.values(warmups).filter(isWarming).map((w) => w.profile_id)), [warmups]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return profiles.filter((p) => {
      if (filter.kind === "running" && !runningIds.has(p.id)) return false;
      if (filter.kind === "warming" && !warmingIds.has(p.id)) return false;
      if (filter.kind === "ungrouped" && p.group_id) return false;
      if (filter.kind === "group" && p.group_id !== filter.id) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || p.proxy.toLowerCase().includes(q) || p.notes.toLowerCase().includes(q)
        || p.tags.some((t) => t.tag.toLowerCase().includes(q));
    });
  }, [profiles, filter, search, runningIds, warmingIds]);

  const launch = async (ids: string[]) => {
    if (!ids.length) return;
    const errors = await api.start(ids);
    if (errors.length) {
      // Group identical reasons ("All 4 license keys are in use") instead of repeating them per profile.
      const name = (id: string) => profiles.find((p) => p.id === id)?.name ?? id;
      const byReason = new Map<string, string[]>();
      for (const [id, e] of errors) byReason.set(e, [...(byReason.get(e) ?? []), name(id)]);
      const started = ids.length - errors.length;
      const lines = [...byReason].map(([e, names]) => (names.length === 1 ? `${names[0]}: ${e}` : `${names.length} profiles didn't launch: ${e}`));
      notify((started > 0 && ids.length > 1 ? `Launched ${started} of ${ids.length}.\n` : "") + lines.join("\n"), true);
      if (errors.some(([, e]) => e.includes("license key"))) loadInfo();
    }
  };

  const keys = keyUsage(info, statuses);
  const ccKeys = ccKeyUsage(info, statuses, profiles);
  const ccBlocked = ccKeyCount === 0 ? "Add a Clearcote license key in Settings to launch Clearcote profiles."
    : ccKeys && ccKeys.valid === 0 ? "None of your Clearcote keys are valid. Check them in Settings."
    : ccKeys && ccKeys.free === 0 ? `All ${ccKeys.valid} Clearcote key${ccKeys.valid === 1 ? " is" : "s are"} in use. Stop a Clearcote profile to launch another, or add a key in Settings.`
    : null;
  const noFreeKey = keys != null && keys.free === 0
    ? keys.valid === 0 ? "None of your license keys are valid. Check them in Settings." : `All ${keys.valid} license keys are in use. Stop a profile to launch another.`
    : null;

  const launchSelected = async () => {
    if (!selected) return;
    if (dirty && !(await save())) return;
    launch([selected.id]);
  };

  const createProfile = () => guard(async () => {
    try {
      const fields = await api.defaultProfile();
      const group_id = filter.kind === "group" ? filter.id : null;
      const p = await api.createProfile({ ...fields, name: `Profile ${profiles.length + 1}`, group_id });
      setProfiles((ps) => [...ps, p]);
      setSelectedId(p.id);
      setTab("identity");
      if (filter.kind === "running" || (filter.kind === "ungrouped" && group_id)) setFilter({ kind: "all" });
      requestAnimationFrame(() => (document.getElementById("f-name") as HTMLInputElement | null)?.select());
    } catch (e) { notify(String(e), true); }
  });

  const cloneProfile = (id: string) => guard(async () => {
    try {
      const p = await api.cloneProfile(id);
      setProfiles((ps) => [...ps, p]);
      setSelectedId(p.id);
      notify(`Created “${p.name}” with a new fingerprint`);
    } catch (e) { notify(String(e), true); }
  });

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || dialog || pending) return;
      const k = e.key.toLowerCase();
      if (k === "s") { e.preventDefault(); if (view === "automations") flowEdit.current?.save(); else save(); }
      else if (k === "n" && view === "profiles") { e.preventDefault(); createProfile(); }
      else if (k === "f" && view === "profiles") { e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select(); }
      else if (k === ",") { e.preventDefault(); setDialog({ kind: "settings" }); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const checkedIds = [...checked];
  const byIds = (ids: string[]) => profiles.filter((p) => ids.includes(p.id));

  return (
    <div className="flex h-full">
      {view === "automations" && (
        <Automations profiles={profiles} statuses={statuses} notify={notify} guard={guard} handle={flowEdit} setView={setView}
          libraryHidden={libraryHidden} setLibraryHidden={setLibraryHidden} onOpenSettings={() => setDialog({ kind: "settings" })} />
      )}
      {view === "profiles" && !libraryHidden && (
        <SourceList profiles={profiles} groups={groups} runningIds={runningIds} warmingIds={warmingIds} filter={filter} setFilter={setFilter} keys={keys} ccKeys={ccKeys}
          view={view} setView={(v) => guard(() => setView(v))}
          onEditGroup={(group) => setDialog({ kind: "group", group })} info={info} onOpenSettings={() => setDialog({ kind: "settings" })} />
      )}
      {view === "profiles" && (<>

      <ProfileList
        ref={searchRef} title={filterTitle(filter, groups)} profiles={visible} totalCount={profiles.length} groups={groups} statuses={statuses} warmingIds={warmingIds} sync={sync}
        search={search} setSearch={setSearch} selectedId={selectedId} onSelect={select} checked={checked} setChecked={setChecked}
        onNew={createProfile} onBulkCreate={() => setDialog({ kind: "bulk" })}
        leading={(
          <div className={`flex items-center ${libraryHidden ? "pl-[72px]" : ""}`}>
            <IconButton label={libraryHidden ? "Show library" : "Hide library"} onClick={() => setLibraryHidden((h) => !h)}><PanelLeft size={15} /></IconButton>
          </div>
        )}
        bulk={{
          launch: () => launch(checkedIds.filter((id) => !isActive(id))),
          stop: () => api.stop(checkedIds),
          warmup: () => setDialog({ kind: "warmup", ids: checkedIds }),
          sync: () => (checkedIds.length < 2 ? notify("Select at least two profiles to synchronize.", true)
            : sync ? notify("A sync is already running. Stop it first.", true) : setDialog({ kind: "sync", ids: checkedIds })),
          clear: () => setDialog({ kind: "clear", ids: checkedIds }),
          remove: () => setDialog({ kind: "delete", ids: checkedIds }),
          move: async (groupId) => {
            try { await api.setGroup(checkedIds, groupId); await reload(); notify(`Moved ${checkedIds.length} profile${checkedIds.length === 1 ? "" : "s"}`); }
            catch (e) { notify(String(e), true); }
          },
        }}
      />

      <main className="flex min-w-0 flex-1 flex-col transition-[background] duration-500"
        style={draft ? { background: `radial-gradient(110% 380px at 0% 0%, hsl(${sealHue(draft.draft.fingerprint_seed)} 45% 22% / 0.55), transparent)` } : undefined}>
        <header data-tauri-drag-region className="flex h-[52px] shrink-0 items-center justify-end gap-1 px-3">
          {runningIds.size > 0 && (
            <Button kind="ghost" size="sm" onClick={() => api.stopAll()} title="Close every open profile">
              <Power size={13} /> Stop all
              <span className="rounded-full bg-go/20 px-1.5 text-xs font-semibold text-go">{runningIds.size}</span>
            </Button>
          )}
          <IconButton label="Settings (⌘,)" onClick={() => setDialog({ kind: "settings" })}><Gear size={16} /></IconButton>
        </header>

        {sync && <SyncBar state={sync} profiles={profiles} notify={notify} />}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {selected && draft ? (
            <ProfileEditor
              key={selected.id} profile={selected} draft={draft.draft} set={setField} changed={changed}
              status={statuses[selected.id]} groups={groups} warmup={warmups[selected.id] ?? null} tab={tab} setTab={setTab}
              saving={saving} saveError={saveError} onSave={save} onDiscard={discard}
              onLaunch={launchSelected} launchBlocked={draft.draft.engine === "cloak" ? noFreeKey
                : draft.draft.engine === "clearcote" ? ccBlocked : null}
              clearcoteKey={ccKeyCount > 0} onStop={() => api.stop([selected.id])}
              onClone={() => cloneProfile(selected.id)}
              onDelete={() => setDialog({ kind: "delete", ids: [selected.id] })}
              onClear={() => setDialog({ kind: "clear", ids: [selected.id] })}
              notify={notify}
            />
          ) : loaded && profiles.length === 0 ? (
            <Welcome onCreate={createProfile} onBulk={() => setDialog({ kind: "bulk" })} />
          ) : loaded ? (
            <div className="flex h-full items-center justify-center text-md text-muted">Select a profile to see its settings.</div>
          ) : null}
        </div>
      </main>
      </>)}

      {dialog?.kind === "clear" && (
        <ClearDataDialog profiles={byIds(dialog.ids)} anyRunning={dialog.ids.some(isActive)} onClose={() => setDialog(null)} onDone={notify} />
      )}
      {dialog?.kind === "bulk" && (
        <BulkCreateDialog groups={groups} template={selected} onClose={() => setDialog(null)}
          onCreated={(ps) => { setProfiles((cur) => [...cur, ...ps]); notify(`Created ${ps.length} profiles`); }} />
      )}
      {dialog?.kind === "sync" && <SyncDialog profiles={byIds(dialog.ids)} keys={keys} ccKeys={ccKeys} running={runningIds} onClose={() => setDialog(null)} onDone={notify} />}
      {dialog?.kind === "warmup" && <BulkWarmupDialog profiles={byIds(dialog.ids)} onClose={() => setDialog(null)} onDone={notify} />}
      {dialog?.kind === "settings" && <SettingsDialog info={info} statuses={statuses} profiles={profiles} onClose={() => setDialog(null)} onSaved={() => { loadInfo(); notify("Settings saved"); }} notify={notify} />}
      {dialog?.kind === "group" && (
        <GroupDialog group={dialog.group} onClose={() => setDialog(null)} onSaved={reload}
          onDeleted={() => { setFilter({ kind: "all" }); reload(); }} />
      )}
      {dialog?.kind === "delete" && (
        <ConfirmDialog
          title={dialog.ids.length === 1 ? `Delete “${byIds(dialog.ids)[0]?.name}”?` : `Delete ${dialog.ids.length} profiles?`}
          message="Open profiles close first. Their browser data moves to the Trash, so you can still recover it from there."
          confirm={dialog.ids.length === 1 ? "Delete profile" : `Delete ${dialog.ids.length} profiles`}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            try { await api.deleteProfiles(dialog.ids); await reload(); notify(dialog.ids.length === 1 ? "Profile deleted" : `${dialog.ids.length} profiles deleted`); }
            catch (e) { notify(String(e), true); }
          }}
        />
      )}
      {pending && view === "automations" && flowEdit.current && (
        <UnsavedDialog name={flowEdit.current.name} saving={false}
          onCancel={() => setPending(null)}
          onDiscard={() => { const fn = pending; setPending(null); flowEdit.current?.discard(); fn(); }}
          onSave={async () => { const fn = pending; setPending(null); if (await flowEdit.current?.save()) fn(); }} />
      )}
      {pending && view === "profiles" && selected && (
        <UnsavedDialog name={draft?.draft.name || selected.name} saving={saving}
          onCancel={() => setPending(null)}
          onDiscard={() => { const fn = pending; setPending(null); discard(); fn(); }}
          onSave={async () => { const fn = pending; if (await save()) { setPending(null); fn(); } else setPending(null); }} />
      )}

      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-5 z-[60] flex justify-center">
        {toast && (
          <div key={toast.id} role={toast.error ? "alert" : "status"}
            className={`rise pointer-events-auto max-w-[520px] rounded-[10px] border px-4 py-2.5 text-base whitespace-pre-line shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6)] ${toast.error ? "border-stop/40 bg-[#3a1c25] text-[#f6c0c0]" : "border-rule bg-raised-hi text-text"}`}>
            {toast.msg}
          </div>
        )}
      </div>
    </div>
  );
}

function Welcome({ onCreate, onBulk }: { onCreate: () => void; onBulk: () => void }) {
  return (
    <div className="flex h-full items-center justify-center px-8 pb-16">
      <div className="max-w-[420px] text-center">
        <div className="mx-auto mb-6 flex w-fit -space-x-5">
          {[48213, 71590, 30377].map((s, i) => (
            <Seal key={s} seed={s} size={72} className={`rounded-full ring-4 ring-ink ${i === 1 ? "relative z-10 -translate-y-2" : ""}`} />
          ))}
        </div>
        <h1 className="text-2xl font-semibold tracking-[-0.01em]">Make your first profile</h1>
        <p className="mx-auto mt-2 max-w-[44ch] text-md text-soft">
          Each profile is a separate browser with its own fingerprint, proxy, cookies and history. Sites see every one as a different person.
        </p>
        <div className="mt-6 flex justify-center gap-2">
          <Button kind="primary" size="lg" onClick={onCreate}>New profile <Kbd onFoil>⌘N</Kbd></Button>
          <Button size="lg" onClick={onBulk}>Create several</Button>
        </div>
      </div>
    </div>
  );
}
