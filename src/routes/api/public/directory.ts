import { createFileRoute } from "@tanstack/react-router";
import { corsHeadersFor, rejectDisallowedOrigin } from "@/lib/cors-allowlist";
import { FACILITY_NAMES, FACILITY_SPECIALTIES } from "@/lib/facility-specialties";

// The facility list is unchanged (MySPEHR depends on it); the specialty each one serves is added alongside.
const FACILITIES: string[] = FACILITY_NAMES;

function corsFor(request: Request) {
  return {
    "Content-Type": "application/json",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    ...corsHeadersFor(request.headers.get("Origin")),
  };
}

/**
 * Public directory endpoint consumed by MySPEHR (different origin) so its
 * appointment-booking UI can populate facility + physician dropdowns from
 * SPEHR's live staff roster.
 *
 * Origin allowlist below is defense-in-depth only (see src/lib/cors-allowlist.ts):
 * it stops a hostile web page from calling this from a visitor's browser, not
 * curl or server-to-server callers, which send no Origin header at all. Note:
 * MySpehr's own domain is not yet in the allowlist (it wasn't specified when
 * this was added) — add it there once confirmed, or this browser-based
 * integration will start failing CORS preflight.
 */
export const Route = createFileRoute("/api/public/directory")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => {
        const rejected = rejectDisallowedOrigin(request);
        if (rejected) return rejected;
        return new Response(null, { status: 204, headers: corsFor(request) });
      },
      GET: async ({ request }) => {
        const rejected = rejectDisallowedOrigin(request);
        if (rejected) return rejected;
        const cors = corsFor(request);
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { data, error } = await supabaseAdmin
            .from("staff_roster")
            .select("name, facility, role, active, specialty, title, credentials")
            .eq("role", "physician")
            .order("facility")
            .order("name");
          if (error) throw error;
          const providers = (data ?? [])
            .filter((r) => r.active !== false)
            .map((r) => ({
              name: r.name,
              facility: r.facility,
              specialty: (r as { specialty?: string | null }).specialty ?? null,
              title: (r as { title?: string | null }).title ?? null,
            }));
          return new Response(
            JSON.stringify({
              facilities: FACILITIES,
              specialties: FACILITY_SPECIALTIES.map((f) => ({
                facility: f.facility,
                specialty: f.label,
              })),
              providers,
            }),
            {
              headers: cors,
            },
          );
        } catch (e) {
          return new Response(JSON.stringify({ error: (e as Error).message }), {
            status: 500,
            headers: cors,
          });
        }
      },
    },
  },
});
