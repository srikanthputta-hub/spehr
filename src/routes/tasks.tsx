import { createFileRoute, redirect } from "@tanstack/react-router";

/** The old task list. Doses are due, verified and recorded on the worklists, which this address now opens. */
export const Route = createFileRoute("/tasks")({
  beforeLoad: () => {
    throw redirect({ to: "/worklists", search: { tab: "medication" }, replace: true });
  },
});
