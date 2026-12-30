import { useChart } from "@/components/chart/chart-context";
import { linkButton } from "@/components/chart/styles";

/** Opens the part of the chart a widget summarises. */
export function OpenLink({ to, label }: { to: string; label: string }) {
  const { goTo } = useChart();
  return (
    <button type="button" className={linkButton} onClick={() => goTo(to)}>
      {label}
    </button>
  );
}
