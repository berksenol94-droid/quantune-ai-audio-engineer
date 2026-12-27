import React from 'react';
import { ChevronRight } from 'lucide-react';

interface StudioPageHeaderProps {
  title: string;
  description: string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
}

export const StudioPageHeader: React.FC<StudioPageHeaderProps> = ({
  title,
  description,
  meta,
  actions,
}) => (
  <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#202736]">
    <div className="min-w-0 max-w-3xl">
      <h1 className="text-xl font-semibold text-[#F8FAFC] tracking-tight">{title}</h1>
      <p className="text-xs text-[#94A3B8] mt-1.5 leading-relaxed">{description}</p>
      {meta && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono-tabular text-[#8B97AD]">
          {meta}
        </div>
      )}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div>}
  </div>
);

interface StudioEmptyStateProps {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
}

export const StudioEmptyState: React.FC<StudioEmptyStateProps> = ({
  title,
  description,
  actionLabel,
  onAction,
  actionDisabled = false,
}) => (
  <div className="py-10 px-6 text-center rounded-lg bg-[#0E1118] border border-dashed border-[#262F42] mt-5">
    <h2 className="text-sm font-semibold text-[#F8FAFC]">{title}</h2>
    <p className="text-xs text-[#8B97AD] mt-1.5 max-w-lg mx-auto leading-relaxed">{description}</p>
    {actionLabel && onAction && (
      <button
        type="button"
        disabled={actionDisabled}
        onClick={onAction}
        className="mt-4 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#262D3D] disabled:text-[#64748B] text-[#0B0D11] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
      >
        {actionLabel}
      </button>
    )}
  </div>
);

interface StudioTechnicalDetailsProps {
  title: string;
  summaryHint?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}

export const StudioTechnicalDetails: React.FC<StudioTechnicalDetailsProps> = ({
  title,
  summaryHint,
  defaultOpen = false,
  children,
}) => (
  <details
    open={defaultOpen}
    className="group bg-[#131720] border border-[#262D3D] rounded-lg overflow-hidden"
  >
    <summary className="list-none cursor-pointer select-none px-6 py-4 flex flex-wrap items-center justify-between gap-3 hover:bg-[#171C28] transition-colors focus-visible:outline-2 focus-visible:outline-[#F59E0B] focus-visible:outline-offset-[-2px]">
      <span className="inline-flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
        <ChevronRight className="w-4 h-4 text-[#8B97AD] transition-transform duration-150 group-open:rotate-90 shrink-0" />
        {title}
      </span>
      {summaryHint && (
        <span className="text-xs font-mono-tabular text-[#8B97AD]">{summaryHint}</span>
      )}
    </summary>
    <div className="px-6 pb-6 pt-2 border-t border-[#202736]">{children}</div>
  </details>
);
