import { Button } from "@/components/ui/button";

/** Shown in place of the page while the tab is unused. Any click, key or mouse movement brings the page back. */
export function PausedScreen() {
  return (
    <div
      role="status"
      data-testid="paused-screen"
      className="flex min-h-screen items-center justify-center bg-background px-4"
    >
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">SPEHR is paused</h1>
        <p className="mt-2 text-balance text-sm text-muted-foreground">
          Nobody has used this tab for a while, so it stopped loading to save data. The simulation
          keeps running.
        </p>
        <Button className="mt-6">Continue</Button>
      </div>
    </div>
  );
}
