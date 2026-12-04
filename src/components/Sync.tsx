import { useState } from "react";
import { Link2, Link2Off, Radio, RefreshCw, Square } from "lucide-react";
import { ccKeyUsage, keyUsage, Profile, syncApi, SyncState } from "../api";
import { Seal } from "./Seal";
import { Button, Modal, Notice } from "./ui";

/** Choose the main window for a new sync. */
export function SyncDialog({ profiles: selected, keys, ccKeys, running, onClose, onDone }: {
  profiles: Profile[]; keys: ReturnType<typeof keyUsage>; ccKeys: ReturnType<typeof ccKeyUsage>; running: Set<string>;
  onClose: () => void; onDone: (msg: string, error?: boolean) => void;
}) {
  // Mirroring drives input over CDP, which Firefox doesn't have.
  const profiles = selected.filter((p) => p.engine !== "aliasmode-firefox");
  const skipped = selected.filter((p) => p.engine === "aliasmode-firefox");
  const [leader, setLeader] = useState(profiles[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const toOpen = profiles.filter((p) => !running.has(p.id) && p.engine === "cloak").length; // CloakBrowser and Clearcote need keys
  const short = keys != null && toOpen > keys.free;
  const ccToOpen = profiles.filter((p) => !running.has(p.id) && p.engine === "clearcote").length;
  const ccShort = ccKeys != null && ccToOpen > ccKeys.free;
  const name = (id: string) => profiles.find((p) => p.id === id)?.name ?? id;

  const start = async () => {
    setBusy(true);
    try {
      const errors = await syncApi.start(leader, profiles.map((p) => p.id).filter((id) => id !== leader));
      const joined = profiles.length - 1 - errors.length;
      onDone([`Synchronizing ${joined} profile${joined === 1 ? "" : "s"} with ${name(leader)}.`, ...errors.map(([id, e]) => `${name(id)}: ${e}`)].join("\n"), errors.length > 0);
      onClose();
    } catch (e) {
      onDone(String(e), true);
      setBusy(false);
    }
  };

  return (
    <Modal width={520} title={`Synchronize ${profiles.length} profiles`}
      description="Everything you do in the main window is repeated in the others: clicks, typing, scrolling, tabs and addresses."
      onClose={onClose} footer={
        <>
          <Button kind="ghost" onClick={onClose}>Cancel</Button>
          <Button kind="primary" onClick={start} disabled={busy || profiles.length < 2}>{busy ? "Opening profiles…" : "Start sync"}</Button>
        </>
      }>
      <div>
        <div className="mb-1.5 px-1 text-md">Main window</div>
        <div role="radiogroup" aria-label="Main window" className="divide-y divide-rule/70 overflow-hidden rounded-[10px] border border-rule bg-ink/30">
          {profiles.map((p) => (
            <label key={p.id} className={`flex cursor-default items-center gap-3 px-3 py-2 ${leader === p.id ? "bg-raised/60" : ""}`}>
              <input type="radio" name="leader" className="size-4 accent-[#e2bb6b]" checked={leader === p.id} onChange={() => setLeader(p.id)} />
              <Seal seed={p.fingerprint_seed} size={24} detail="mini" />
              <span className="flex-1 truncate text-md">{p.name}</span>
              <span className="text-sm text-muted">{leader === p.id ? "You act here" : running.has(p.id) ? "Open, follows" : "Opens, follows"}</span>
            </label>
          ))}
        </div>
      </div>
      {skipped.length > 0 && (
        <Notice tone="caution">
          {skipped.map((p) => p.name).join(", ")} {skipped.length === 1 ? "uses" : "use"} AliasMode Firefox, which sync can't control, so {skipped.length === 1 ? "it stays" : "they stay"} out.
          {profiles.length < 2 && " Choose at least two Chromium profiles."}
        </Notice>
      )}
      {ccShort && (
        <Notice tone="caution">
          {ccToOpen} Clearcote profile{ccToOpen === 1 ? "" : "s"} need to open, but only {ccKeys!.free} Clearcote seat{ccKeys!.free === 1 ? " is" : "s are"} free. The ones without one won't join.
        </Notice>
      )}
      {short && (
        <Notice tone="caution">
          {toOpen} CloakBrowser profile{toOpen === 1 ? "" : "s"} need to open, but only {keys!.free} license key{keys!.free === 1 ? " is" : "s are"} free. The ones without a key won't join.
        </Notice>
      )}
      <p className="px-1 text-sm leading-relaxed text-muted">
        The other windows are resized to match the main one. Identical actions at the same moment on the same site can link
        these profiles to each other, so use sync for tasks where that doesn't matter.
      </p>
    </Modal>
  );
}

/** Shown while a sync runs: who leads, who follows, and the controls. */
export function SyncBar({ state, profiles, notify }: { state: SyncState; profiles: Profile[]; notify: (m: string, e?: boolean) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const name = (id: string) => profiles.find((p) => p.id === id)?.name ?? "Profile";
  const leader = profiles.find((p) => p.id === state.leader);
  const act = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      const r = await fn();
      if (Array.isArray(r) && r.length) notify(r.map(([id, e]: [string, string]) => `${name(id)}: ${e}`).join("\n"), true);
      else if (ok) notify(ok);
    } catch (e) { notify(String(e), true); } finally { setBusy(null); }
  };
  const live = state.followers.filter((f) => f.active).length;

  return (
    <div className="rise flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-foil/30 bg-foil/[0.07] px-4 py-2" role="region" aria-label="Synchronization">
      <span className="inline-flex items-center gap-2 text-base">
        <Radio size={14} className="animate-pulse text-foil" />
        <span>Mirroring <b className="font-semibold">{leader?.name ?? "the main window"}</b> into {live} of {state.followers.length}</span>
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {state.followers.map((f) => (
          <button key={f.id} type="button" disabled={busy !== null} aria-pressed={f.active}
            title={f.active ? `Pause mirroring into ${name(f.id)}` : `Resume mirroring into ${name(f.id)}`}
            onClick={() => act(f.id, () => syncApi.setFollower(f.id, !f.active))}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-sm transition-colors disabled:opacity-60 ${f.active ? "border-foil/40 bg-foil/15 text-text hover:bg-foil/25" : "border-rule text-muted hover:text-soft"}`}>
            {f.active ? <Link2 size={12} className="text-foil" /> : <Link2Off size={12} />}
            {name(f.id)}
            <span className="text-muted">{busy === f.id ? "…" : f.active ? "" : "paused"}</span>
          </button>
        ))}
      </div>
      <Button size="sm" kind="ghost" disabled={busy !== null} onClick={() => act("align", () => syncApi.align(), "Followers now match the main window")}
        title="Open the same tabs and pages as the main window">
        <RefreshCw size={12} /> Match main window
      </Button>
      <Button size="sm" disabled={busy !== null} onClick={() => act("stop", () => syncApi.stop(), "Sync stopped. All profiles stay open.")}>
        <Square size={11} fill="currentColor" /> Stop sync
      </Button>
    </div>
  );
}
