import { useNavigate } from "@tanstack/react-router";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFullScreen,
  DialogTitle,
} from "@/components/ui/dialog";
import { BedBoard } from "./BedBoard";

/** The bed board over another page, for a board that must keep its place. */
export function BedManagementBoard({
  facility,
  onClose,
}: {
  facility: string;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogFullScreen>
        <div className="flex min-h-9 items-center gap-2 border-b border-line bg-surface px-3 py-1">
          <DialogTitle className="text-lg font-semibold leading-snug text-ink">
            Bed board
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-2">{facility}</DialogDescription>
          <DialogClose asChild>
            <Button size="sm" variant="outline" className="ml-auto">
              <X aria-hidden /> Close
            </Button>
          </DialogClose>
        </div>
        <div className="flex-1 overflow-auto">
          <BedBoard
            facility={facility}
            onOpenChart={(mrn) => {
              onClose();
              void navigate({ to: "/patient/$mrn", params: { mrn } });
            }}
          />
        </div>
      </DialogFullScreen>
    </Dialog>
  );
}
