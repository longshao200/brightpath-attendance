"use client";

import type { ComponentProps, ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type IconActionProps = Omit<ComponentProps<typeof Button>, "children" | "size" | "variant" | "aria-label"> & {
  label: string;
  /** Who the action applies to. Read by screen readers, not shown in the tooltip. */
  target: string;
  icon: ReactNode;
  busy?: boolean;
};

/** Icon-only row action. Its name shows on hover or keyboard focus. */
export function IconAction({ label, target, icon, busy = false, className, ...props }: IconActionProps) {
  return <TooltipProvider><Tooltip>
    {/* Closing a dialog returns focus here; only keyboard focus should open the name. */}
    <TooltipTrigger asChild onFocus={(event) => { if (!event.currentTarget.matches(":focus-visible")) event.preventDefault(); }}>
      <Button type="button" size="icon" variant="ghost" aria-label={`${label} for ${target}`} aria-busy={busy} className={cn("max-sm:size-11", className)} {...props}>
        {busy ? <LoaderCircle className="animate-spin" /> : icon}
      </Button>
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip></TooltipProvider>;
}
