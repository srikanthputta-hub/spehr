import { useState } from "react";
import { addToBasket, tellAdded } from "@/components/orders/OrderBasket";
import { Button } from "@/components/ui/button";
import { imagingItem } from "@/lib/order-basket";
import { RADIOLOGY_CATALOG, type OrderPatient } from "@/lib/order-placement";
import { BrowseList } from "./BrowseList";

/** Every imaging exam this hospital offers. Contrast, priority and the reason are set on the unsigned order. */
export function RadiologyOrderPanel({ patient }: { patient: OrderPatient }) {
  const [open, setOpen] = useState(false);
  return (
    <BrowseList title="Imaging exams" open={open} onOpen={setOpen}>
      {RADIOLOGY_CATALOG.map((exam) => (
        <li key={exam.snomed} className="flex items-center justify-between gap-3 px-3 py-1">
          <span className="min-w-0">
            {exam.exam} <span className="text-xs text-ink-2">{exam.bodyPart}</span>
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void addToBasket(patient, [{ item: imagingItem(exam) }]).then((a) => tellAdded(a))
            }
            aria-label={`Add ${exam.exam} to the unsigned orders`}
          >
            Add
          </Button>
        </li>
      ))}
    </BrowseList>
  );
}
