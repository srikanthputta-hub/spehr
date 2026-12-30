import { Printer } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CHART_DOCUMENTS, type ChartDocument } from "@/components/print/chart-documents";

/** Opens a patient's printable medication record or results, each at /print/<mrn>?doc=... */
export function PrintMenu({ mrn, name }: { mrn: string; name: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost" className="h-6 px-1.5" aria-label={`Print for ${name}`}>
          <Printer aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {(Object.keys(CHART_DOCUMENTS) as ChartDocument[]).map((doc) => (
          <DropdownMenuItem key={doc} asChild>
            <Link to="/print/$mrn" params={{ mrn }} search={{ doc }}>
              {CHART_DOCUMENTS[doc]}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
