import { Monitor, Moon, Sun } from "lucide-react";
import { setTheme, useThemeChoice, type ThemeChoice } from "@/lib/theme";
import { cn } from "@/lib/utils";

const OPTIONS: Record<ThemeChoice, { label: string; icon: typeof Sun; next: ThemeChoice }> = {
  system: { label: "Match device", icon: Monitor, next: "light" },
  light: { label: "Light", icon: Sun, next: "dark" },
  dark: { label: "Dark", icon: Moon, next: "system" },
};

/** One button that steps through device setting, light and dark. The choice is kept in this browser. */
export function ThemeToggle({ className }: { className?: string }) {
  const choice = useThemeChoice();
  const { label, icon: Icon, next } = OPTIONS[choice];
  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      title={`Theme: ${label}. Switch to ${OPTIONS[next].label}.`}
      aria-label={`Theme: ${label}. Switch to ${OPTIONS[next].label}.`}
      className={cn(
        "inline-grid h-6 place-items-center rounded md:min-w-6 hover:bg-white/15",
        className,
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}
