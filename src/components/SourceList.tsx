import { ReactNode } from "react";
import { CircleDot, Flame, FolderMinus, Layers, Pencil, Plus } from "lucide-react";
import { ccKeyUsage, Group, keyUsage, Profile, RuntimeInfo } from "../api";
import { View, ViewSwitch } from "./Automations";

export type Filter = { kind: "all" } | { kind: "running" } | { kind: "warming" } | { kind: "ungrouped" } | { kind: "group"; id: string };

export const filterTitle = (f: Filter, groups: Group[]) =>
  f.kind === "all" ? "All profiles" : f.kind === "running" ? "Open now" : f.kind === "warming" ? "Warming up" : f.kind === "ungrouped" ? "Ungrouped" : groups.find((g) => g.id === f.id)?.name ?? "Group";

function Item({ active, onClick, icon, label, count, trailing }: {
  active: boolean; onClick: () => void; icon: ReactNode; label: string; count: number; trailing?: ReactNode;
}) {
  return (
    <div className={`group flex items-center rounded-[7px] ${active ? "bg-raised-hi text-text" : "text-soft hover:bg-raised/70"}`}>
      <button type="button" onClick={onClick} aria-current={active ? "true" : undefined}
        className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-[6px] text-left text-md">
        <span className="flex size-4 items-center justify-center text-muted">{icon}</span>
        <span className="flex-1 truncate">{label}</span>
        <span className="text-sm text-muted">{count}</span>
      </button>
      {trailing}
    </div>
  );
}

export default function SourceList({ profiles, groups, runningIds, warmingIds, filter, setFilter, onEditGroup, info, onOpenSettings, keys, ccKeys, view, setView }: {
  warmingIds: Set<string>; view: View; setView: (v: View) => void;
  profiles: Profile[]; groups: Group[]; runningIds: Set<string>; filter: Filter; setFilter: (f: Filter) => void;
  keys: ReturnType<typeof keyUsage>;
  ccKeys: ReturnType<typeof ccKeyUsage>;
  onEditGroup: (g: Group | null) => void; info: RuntimeInfo | null; onOpenSettings: () => void;
}) {
  const is = (f: Filter) => f.kind === filter.kind && (f.kind !== "group" || (filter.kind === "group" && f.id === filter.id));
  const licensed = info?.license_valid;
  return (
    <aside className="flex h-full w-[212px] shrink-0 flex-col border-r border-rule bg-slate" aria-label="Library">
      <div data-tauri-drag-region className="h-[52px] shrink-0" />
      <ViewSwitch view={view} setView={setView} />
      <nav className="flex-1 overflow-y-auto px-2.5">
        <div className="space-y-px">
          <Item active={is({ kind: "all" })} onClick={() => setFilter({ kind: "all" })} icon={<Layers size={14} />} label="All profiles" count={profiles.length} />
          <Item active={is({ kind: "running" })} onClick={() => setFilter({ kind: "running" })}
            icon={<CircleDot size={14} className={runningIds.size ? "text-go" : ""} />} label="Open now" count={runningIds.size} />
          <Item active={is({ kind: "warming" })} onClick={() => setFilter({ kind: "warming" })}
            icon={<Flame size={14} className={warmingIds.size ? "text-foil" : ""} />} label="Warming up" count={warmingIds.size} />
          <Item active={is({ kind: "ungrouped" })} onClick={() => setFilter({ kind: "ungrouped" })} icon={<FolderMinus size={14} />}
            label="Ungrouped" count={profiles.filter((p) => !p.group_id).length} />
        </div>

        <div className="mt-6 mb-1 flex items-center justify-between pr-1 pl-2.5">
          <h2 className="text-sm font-semibold text-muted">Groups</h2>
          <button type="button" aria-label="New group" title="New group" onClick={() => onEditGroup(null)}
            className="rounded-[5px] p-1 text-muted hover:bg-raised hover:text-text"><Plus size={13} /></button>
        </div>
        <div className="space-y-px pb-4">
          {groups.map((g) => (
            <Item key={g.id} active={is({ kind: "group", id: g.id })} onClick={() => setFilter({ kind: "group", id: g.id })}
              icon={<span className="size-2.5 rounded-full" style={{ background: g.color }} />} label={g.name}
              count={profiles.filter((p) => p.group_id === g.id).length}
              trailing={<button type="button" aria-label={`Edit group ${g.name}`} onClick={() => onEditGroup(g)}
                className="mr-1 rounded-[5px] p-1 text-muted opacity-0 group-hover:opacity-100 hover:text-text focus-visible:opacity-100"><Pencil size={12} /></button>} />
          ))}
          {groups.length === 0 && (
            <button type="button" onClick={() => onEditGroup(null)} className="w-full rounded-[7px] px-2.5 py-2 text-left text-sm text-muted hover:bg-raised/70 hover:text-soft">
              Group profiles by client, project or platform.
            </button>
          )}
        </div>
      </nav>

      <button type="button" onClick={onOpenSettings}
        className="m-2.5 flex items-center gap-2.5 rounded-[8px] border border-rule bg-ink/40 px-3 py-2 text-left hover:bg-raised/60">
        <span className={`size-2 shrink-0 rounded-full ${info == null ? "bg-faint" : keys ? (keys.free > 0 ? "bg-go" : "bg-caution") : licensed ? "bg-go" : "bg-caution"}`} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base text-text">
            {info == null ? "Checking browser…"
              : keys ? (keys.valid === 0 ? "No valid license keys" : `${keys.free} of ${keys.valid} key${keys.valid === 1 ? "" : "s"} free`)
              : licensed ? `${info.license_plan[0].toUpperCase()}${info.license_plan.slice(1)} key` : "Add a license key"}
          </span>
          <span className="block truncate text-sm text-muted">
            {info?.binary_version ? `CloakBrowser ${info.binary_version}` : info ? "Browser not downloaded yet" : " "}
          </span>
          {ccKeys && ccKeys.total > 0 && (
            <span className="block truncate text-sm text-muted">
              Clearcote: {ccKeys.valid === 0 ? "no valid keys" : ccKeys.capacity >= 1000 ? "no seat limit" : `${ccKeys.free} free`}
            </span>
          )}
        </span>
        {keys && keys.valid > 1 && (
          <span className="flex shrink-0 gap-0.5" aria-hidden="true">
            {Array.from({ length: keys.valid }, (_, i) => (
              <span key={i} className={`h-4 w-1 rounded-full ${i < keys.used ? "bg-foil" : "bg-raised-hi"}`} />
            ))}
          </span>
        )}
      </button>
    </aside>
  );
}
