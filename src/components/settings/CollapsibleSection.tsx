import React from 'react';
import { ChevronDown } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';

interface CollapsibleSectionProps {
  title: string;
  description?: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: React.ReactNode;
}

/**
 * A settings section whose body can be collapsed. Collapsed by default so the
 * workspace settings page stays scannable; opening a section mounts its body.
 */
export const CollapsibleSection: React.FC<CollapsibleSectionProps> = ({
  title,
  description,
  defaultOpen = false,
  className,
  children,
}) => {
  const [open, setOpen] = React.useState(defaultOpen);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn('pt-6 border-t', className)}
    >
      <CollapsibleTrigger className="flex w-full items-start gap-2 text-left">
        <ChevronDown
          className={cn(
            'mt-1 h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200',
            open && 'rotate-180',
          )}
        />
        <span className="block">
          <span className="block text-xl font-semibold">{title}</span>
          {description !== undefined && (
            <span className="mt-1 block text-sm text-muted-foreground">{description}</span>
          )}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down">
        <div className="mt-4">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
};
