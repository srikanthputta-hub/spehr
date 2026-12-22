import type { TabKey } from "@/components/chart/tabs";

export function TabRow({
  tabs,
  active,
  onClick,
  variant,
}: {
  tabs: { key: TabKey; label: string }[];
  active: TabKey | null;
  onClick: (k: TabKey) => void;
  variant: "blue" | "cream";
}) {
  const isCream = variant === "cream";
  return (
    <div className="flex items-center gap-1">
      {tabs.map((t) => {
        const isActive = active === t.key;
        const base =
          "px-3 py-1.5 text-[13px] font-medium rounded-t-[14px] rounded-b-sm border border-b-0 transition";
        const colors = isActive
          ? isCream
            ? "bg-[#fdfbe8] border-amber-400 text-slate-900 shadow-inner"
            : "bg-[#7fa9d8] border-[#5b8bc7] text-white shadow-inner"
          : isCream
            ? "bg-[#f0ecdc] border-amber-300/60 text-slate-700 hover:bg-[#fdfbe8]"
            : "bg-[#a8c5e3] border-[#7fa9d8] text-slate-900 hover:bg-[#7fa9d8] hover:text-white";
        return (
          <button
            key={t.key}
            onClick={() => onClick(t.key)}
            aria-current={isActive ? "page" : undefined}
            className={`${base} ${colors} flex-1`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
