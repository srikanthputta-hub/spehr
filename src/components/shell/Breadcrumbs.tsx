import { Fragment } from "react";
import { Link } from "@tanstack/react-router";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { moduleLink, useShell } from "./shell-context";

export function Breadcrumbs() {
  const { crumbs } = useShell();
  if (crumbs.length === 0) return null;
  return (
    <Breadcrumb
      data-testid="breadcrumbs"
      className="border-b border-border bg-card px-3 py-1.5 md:px-4 print:hidden"
    >
      <BreadcrumbList className="flex-nowrap gap-1.5 text-xs sm:gap-1.5">
        {crumbs.map((c, i) => (
          <Fragment key={i}>
            {i > 0 && <BreadcrumbSeparator />}
            <BreadcrumbItem className={c.module ? "shrink-0" : "min-w-0"}>
              {c.module ? (
                <BreadcrumbLink asChild>
                  <Link {...moduleLink(c.module)}>{c.label}</Link>
                </BreadcrumbLink>
              ) : (
                <BreadcrumbPage className="truncate">{c.label}</BreadcrumbPage>
              )}
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
