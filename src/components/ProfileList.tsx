import { forwardRef, ReactNode } from "react";
import { Eraser, Flame, Layers, Link2, Link2Off, Play, Plus, Radio, Search, Square, Trash2, X } from "lucide-react";
import { ENGINES, Group, Profile, StatusInfo, SyncState } from "../api";
import { proxyLabel } from "../format";
import { Seal } from "./Seal";
import { IconButton, Kbd, StatusDot } from "./ui";

interface Props {
  title: string;
  leading?: ReactNode;
  profiles: Profile[];
  totalCount: number;
  groups: Group[];
  statuses: Record<string, StatusInfo>;
  warmingIds: Set<string>;
  sync: SyncState | null;
  search: string;
  setSearch: (s: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  checked: Set<string>;
  setChecked: (s: Set<string>) => void;
  onNew: () => void;
  onBulkCreate: () => void;
  bulk: { launch: () => void; stop: () => void; warmup: () => void; sync: () => void; clear: () => void; remove: () => void; move: (groupId: string | null) => void };
}

const ProfileList = forwardRef<HTMLInputElement, Props>(function ProfileList(p, searchRef) {
  const selecting = p.checked.size > 0;
  const allChecked = p.profiles.length > 0 && p.profiles.every((x) => p.checked.has(x.id));
  const toggle = (id: string) => {
    const s = new Set(p.checked);
    if (s.has(id)) s.delete(id); else s.add(id);
    p.setChecked(s);
  };
  const toggleAll = () => {
    const s = new Set(p.checked);
    p.profiles.forEach((x) => (allChecked ? s.delete(x.id) : s.add(x.id)));
    p.setChecked(s);
  };

  return (
    <section className="flex h-full w-[300px] shrink-0 flex-col border-r border-rule bg-[#172036]" aria-label="Profiles">
      <header data-tauri-drag-region className="flex h-[52px] shrink-0 items-center gap-1 pr-2 pl-2">
        {p.leading}
        <div data-tauri-drag-region className="min-w-0 flex-1 pl-1">
          <h2 data-tauri-drag-region className="truncate text-lg font-semibold">{p.title}</h2>
        </div>
        <IconButton label="Create several profiles" onClick={p.onBulkCreate}><Layers size={15} /></IconButton>
        <IconButton label="New profile (⌘N)" onClick={p.onNew} className="text-foil hover:text-foil-hi"><Plus size={17} /></IconButton>
      </header>

      <div className="px-3 pb-2">
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <input ref={searchRef} type="search" aria-label="Search profiles" placeholder="Name, proxy, tag or note" value={p.search}
            onChange={(e) => p.setSearch(e.target.value)} onKeyDown={(e) => e.key === "Escape" && p.setSearch("")}
            className="w-full rounded-[7px] border border-transparent bg-ink/60 py-[6px] pr-12 pl-8 text-base text-text outline-none placeholder:text-faint focus:border-foil/70" />
          {p.search ? (
            <button type="button" aria-label="Clear search" onClick={() => p.setSearch("")} className="absolute top-1/2 right-2 -translate-y-1/2 text-muted hover:text-text"><X size={13} /></button>
          ) : (
            <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2"><Kbd>⌘F</Kbd></span>
          )}
        </div>
      </div>

      {p.profiles.length > 0 && (
        <div className="flex h-7 items-center justify-between px-4 text-sm text-muted">
          <span>{p.profiles.length === p.totalCount ? `${p.profiles.length} profile${p.profiles.length === 1 ? "" : "s"}` : `${p.profiles.length} of ${p.totalCount}`}</span>
          <button type="button" className="hover:text-text" onClick={toggleAll}>{allChecked ? "Deselect all" : "Select all"}</button>
        </div>
      )}

      <div role="listbox" aria-label="Profiles" aria-multiselectable="false" className="flex-1 overflow-y-auto px-2 pb-2">
        {p.profiles.map((x) => {
          const st = p.statuses[x.id]?.status;
          const on = x.id === p.selectedId;
          const proxy = proxyLabel(x.proxy);
          const isChecked = p.checked.has(x.id);
          return (
            <div key={x.id} role="option" aria-selected={on} tabIndex={on ? 0 : -1} onClick={() => p.onSelect(x.id)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                e.preventDefault();
                const i = p.profiles.findIndex((y) => y.id === x.id) + (e.key === "ArrowDown" ? 1 : -1);
                const next = p.profiles[i];
                const list = e.currentTarget.parentElement;
                if (next) {
                  p.onSelect(next.id);
                  requestAnimationFrame(() => (list?.children[i] as HTMLElement | undefined)?.focus());
                }
              }}
              className={`group relative mb-px flex items-center gap-3 rounded-[8px] py-2 pr-2.5 pl-2 outline-none focus-visible:ring-2 focus-visible:ring-foil/70 ${on ? "bg-raised-hi" : isChecked ? "bg-raised/70" : "hover:bg-raised/50"}`}>
              {on && <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-full bg-foil" />}
              <div className="relative size-8 shrink-0">
                <Seal seed={x.fingerprint_seed} size={32} detail="mini" className={`transition-opacity ${selecting || isChecked ? "opacity-0" : "group-hover:opacity-0"}`} />
                <input type="checkbox" aria-label={`Select ${x.name}`} checked={isChecked} onClick={(e) => e.stopPropagation()} onChange={() => toggle(x.id)}
                  className={`check absolute inset-0 m-auto ${selecting || isChecked ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className={`truncate text-md ${on ? "font-semibold text-text" : "text-text"}`}>{x.name}</span>
                  {st && st !== "stopped" && <StatusDot status={st} />}
                  {p.warmingIds.has(x.id) && <Flame size={12} className="shrink-0 text-foil" aria-label="Warming up" />}
                  {p.sync?.leader === x.id && <Radio size={12} className="shrink-0 text-foil" aria-label="Main window of the sync" />}
                  {p.sync?.followers.some((f) => f.id === x.id && f.active) && <Link2 size={12} className="shrink-0 text-foil" aria-label="Following the sync" />}
                  {p.sync?.followers.some((f) => f.id === x.id && !f.active) && <Link2Off size={12} className="shrink-0 text-muted" aria-label="Sync paused" />}
                </div>
                <div className="truncate text-sm text-muted">
                  {proxy ? proxy.host : "Direct connection"}
                  {x.engine !== "cloak" && <span className="text-faint"> · {ENGINES.find((e) => e.id === x.engine)?.short}</span>}
                </div>
              </div>
              {x.tags.length > 0 && (
                <div className="flex shrink-0 -space-x-0.5">
                  {x.tags.slice(0, 3).map((t) => <span key={t.tag} title={t.tag} className="size-2 rounded-full ring-2 ring-[#172036]" style={{ background: t.color }} />)}
                </div>
              )}
            </div>
          );
        })}
        {p.profiles.length === 0 && (
          <div className="px-4 py-10 text-center">
            {p.search ? (
              <>
                <p className="text-md text-soft">No profiles match “{p.search}”.</p>
                <button type="button" onClick={() => p.setSearch("")} className="mt-2 text-base text-foil hover:underline">Clear search</button>
              </>
            ) : p.totalCount === 0 ? (
              <p className="text-md text-soft">No profiles yet.</p>
            ) : (
              <p className="text-md text-soft">Nothing here yet.</p>
            )}
          </div>
        )}
      </div>

      {selecting && (
        <div className="rise border-t border-rule bg-slate p-2.5">
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-base font-medium">{p.checked.size} selected</span>
            <button type="button" className="text-sm text-muted hover:text-text" onClick={() => p.setChecked(new Set())}>Done</button>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {([
              ["Launch", <Play size={14} key="i" />, p.bulk.launch, ""],
              ["Stop", <Square size={13} key="i" />, p.bulk.stop, ""],
              ["Warm up", <Flame size={14} key="i" />, p.bulk.warmup, ""],
              ["Sync", <Link2 size={14} key="i" />, p.bulk.sync, ""],
              ["Clear", <Eraser size={14} key="i" />, p.bulk.clear, ""],
              ["Delete", <Trash2 size={14} key="i" />, p.bulk.remove, "text-stop"],
            ] as const).map(([label, icon, fn, cls]) => (
              <button key={label} type="button" onClick={fn}
                className={`flex flex-col items-center gap-1 rounded-[7px] py-1.5 text-sm text-soft hover:bg-raised hover:text-text ${cls}`}>
                {icon}{label}
              </button>
            ))}
          </div>
          <select aria-label="Move selected profiles to a group" value="" onChange={(e) => p.bulk.move(e.target.value === "__none" ? null : e.target.value)}
            className="mt-2 w-full rounded-[7px] border border-rule bg-ink/60 px-2.5 py-1.5 text-base text-soft outline-none">
            <option value="" disabled>Move to group</option>
            <option value="__none">Ungrouped</option>
            {p.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </div>
      )}
    </section>
  );
});

export default ProfileList;
