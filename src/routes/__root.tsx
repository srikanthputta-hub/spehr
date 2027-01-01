import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ClientOnly,
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import type { ErrorComponentProps } from "@tanstack/react-router";

import appCss from "../styles.css?url";
import { FacilityProvider } from "@/lib/facility-context";
import { PrintFrame } from "@/components/PrintFrame";
import { SimulationStrip } from "@/components/SimulationStrip";
import { useAIAutomation } from "@/hooks/useAIAutomation";
import { useAutomationWatchdog } from "@/hooks/useAutomationWatchdog";
import { useBackgroundFhirSync } from "@/hooks/useBackgroundFhirSync";
import { useStartupRecovery } from "@/hooks/useStartupRecovery";
import { useAutoTerminologist } from "@/hooks/useAutoTerminologist";
import { useCodingPipelineSweep } from "@/hooks/useCodingPipelineSweep";
import { useSafetyAlertsWatcher } from "@/hooks/useSafetyAlertsWatcher";
import { useCdsSuggestionsWatcher } from "@/hooks/useCdsSuggestionsWatcher";
import { useIdlePause } from "@/hooks/useIdlePause";
import { PausedScreen } from "@/components/PausedScreen";
import { startLocalGcSweeper } from "@/lib/local-gc";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-6xl font-bold tabular-nums text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold tracking-tight text-foreground">
          Page not found
        </h2>
        <p className="mt-2 text-balance text-sm text-muted-foreground">
          There is no page at this address. It may have been moved.
        </p>
        <div className="mt-6">
          <Button asChild>
            <Link to="/">Go home</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-balance text-sm text-muted-foreground">
          Something went wrong while showing it. Try again, or go back to the home page.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button
            onClick={() => {
              router.invalidate();
              reset();
            }}
          >
            Try again
          </Button>
          <Button asChild variant="outline">
            <a href="/">Go home</a>
          </Button>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "SPEHR" },
      {
        name: "description",
        content:
          'S Group Private Network - Unified multi-role clinical workstation, provider CPOE, live telemetry simulator, and pharmacy verification queue."',
      },
      { name: "author", content: "S Group" },
      { property: "og:title", content: "SPEHR" },
      {
        property: "og:description",
        content:
          'S Group Private Network - Unified multi-role clinical workstation, provider CPOE, live telemetry simulator, and pharmacy verification queue."',
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "twitter:title", content: "SPEHR" },
      {
        name: "twitter:description",
        content:
          'S Group Private Network - Unified multi-role clinical workstation, provider CPOE, live telemetry simulator, and pharmacy verification queue."',
      },
      {
        property: "og:image",
        content:
          "https://storage.googleapis.com/gpt-engineer-file-uploads/attachments/og-images/0d2c7edd-d642-42a1-986a-b9ecefb42945",
      },
      {
        name: "twitter:image",
        content:
          "https://storage.googleapis.com/gpt-engineer-file-uploads/attachments/og-images/0d2c7edd-d642-42a1-986a-b9ecefb42945",
      },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

// Every hook here drives the S.P.E.H.R. clinical simulation itself --
// ghost admissions, safety alerts, CDS suggestions, FHIR sync, terminology
// coding, the automation watchdog, etc. -- including their own toasts
// (e.g. "No empty beds available"). RuFlo Office (/office) is a Claude Code
// agent-activity monitor, unrelated to the clinical app it happens to be
// deployed alongside; it must never run, or surface side effects from, any
// of this. Isolated into its own component (rather than an early return
// inside RootComponent) specifically so it can be conditionally mounted --
// hooks can't be called conditionally within one component, but a whole
// component can be conditionally rendered.
function ClinicalAutomation() {
  useAIAutomation();
  useAutomationWatchdog();
  useBackgroundFhirSync();
  useStartupRecovery();
  useAutoTerminologist();
  useCodingPipelineSweep();
  useSafetyAlertsWatcher();
  useCdsSuggestionsWatcher();
  useEffect(() => {
    startLocalGcSweeper();
  }, []);
  return null;
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isOfficeRoute = pathname === "/office" || pathname.startsWith("/office/");
  // Taking the page and the engines down stops every timer and live subscription at once.
  const paused = useIdlePause();

  return (
    <QueryClientProvider client={queryClient}>
      <FacilityProvider>
        {/* After hydration only: the engines must start from the saved automation switch, never from the server's default. */}
        {!isOfficeRoute && !paused && (
          <ClientOnly>
            <ClinicalAutomation />
          </ClientOnly>
        )}
        {!isOfficeRoute && <SimulationStrip />}
        <PrintFrame />
        <div className={isOfficeRoute ? undefined : "app-screen"}>
          {paused ? <PausedScreen /> : <Outlet />}
        </div>
        <Toaster />
      </FacilityProvider>
    </QueryClientProvider>
  );
}
