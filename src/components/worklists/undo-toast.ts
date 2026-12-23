import { toast } from "sonner";

export const UNDO_MS = 10_000;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Please try again.");

/** Confirms a reversible action and offers to take it back for ten seconds. */
export function toastWithUndo(
  title: string,
  undo: () => void | Promise<void>,
  description?: string,
): void {
  let used = false;
  toast.success(title, {
    description,
    duration: UNDO_MS,
    action: {
      label: "Undo",
      onClick: () => {
        if (used) return;
        used = true;
        Promise.resolve()
          .then(undo)
          .then(() => toast("Undone", { description: title }))
          .catch((e) => toast.error("Could not undo", { description: messageOf(e) }));
      },
    },
  });
}

export const toastError = (title: string, e: unknown) =>
  toast.error(title, { description: messageOf(e) });
