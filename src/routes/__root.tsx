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
import { startLocalGcSweeper } from "@/lib/local-gc";
import { useEffect } from "react";
import { Toaster } from "@/components/ui/sonner";
import { THEME_SCRIPT } from "@/lib/theme";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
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
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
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
    // The head script adds the theme class before React runs, so this one attribute may differ from the server's.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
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

  return (
    <QueryClientProvider client={queryClient}>
      <FacilityProvider>
        {/* After hydration only: the engines must start from the saved automation switch, never from the server's default. */}
        {!isOfficeRoute && (
          <ClientOnly>
            <ClinicalAutomation />
          </ClientOnly>
        )}
        <a
          href="#page-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[70] focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-foreground focus:shadow-lg print:hidden"
        >
          Skip to page content
        </a>
        {!isOfficeRoute && <SimulationStrip />}
        <PrintFrame />
        <div
          id="page-content"
          tabIndex={-1}
          className={isOfficeRoute ? "outline-none" : "app-screen outline-none"}
        >
          <Outlet />
        </div>
        <Toaster />
      </FacilityProvider>
    </QueryClientProvider>
  );
}
