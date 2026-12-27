import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Circle,
  Loader2,
  MinusCircle,
  XCircle,
} from 'lucide-react';
import {
  formatDurationLabel,
  type SignalChainNode,
  type SignalChainStageId,
  type SignalChainStatus,
  type WorkflowStageSummary,
} from '../utils/signalChain';

interface SignalChainStripProps {
  nodes: SignalChainNode[];
  workflow: WorkflowStageSummary;
  activeSection: string;
  isProcessing: boolean;
  elapsedMs: number | null;
  onSelectStage: (stage: SignalChainStageId) => void;
}

function StatusGlyph({ status }: { status: SignalChainStatus }) {
  switch (status) {
    case 'completed':
      return <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] shrink-0" aria-hidden="true" />;
    case 'active':
      return <Loader2 className="w-3.5 h-3.5 text-[#F59E0B] shrink-0 animate-spin" aria-hidden="true" />;
    case 'skipped':
      return <MinusCircle className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" aria-hidden="true" />;
    case 'warning':
      return <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] shrink-0" aria-hidden="true" />;
    case 'error':
      return <XCircle className="w-3.5 h-3.5 text-[#DC2626] shrink-0" aria-hidden="true" />;
    default:
      return <Circle className="w-3.5 h-3.5 text-[#475569] shrink-0" aria-hidden="true" />;
  }
}

function getStatusTextColor(status: SignalChainStatus): string {
  switch (status) {
    case 'completed':
      return 'text-[#16A34A]';
    case 'active':
      return 'text-[#F59E0B]';
    case 'skipped':
      return 'text-[#94A3B8]';
    case 'warning':
      return 'text-[#D97706]';
    case 'error':
      return 'text-[#DC2626]';
    default:
      return 'text-[#64748B]';
  }
}

function getWorkflowAccent(phase: WorkflowStageSummary['phase']): string {
  switch (phase) {
    case 'approved':
      return 'text-[#16A34A]';
    case 'processing':
    case 'ready':
      return 'text-[#F59E0B]';
    case 'blocked':
    case 'error':
      return 'text-[#DC2626]';
    default:
      return 'text-[#94A3B8]';
  }
}

export const SignalChainStrip: React.FC<SignalChainStripProps> = ({
  nodes,
  workflow,
  activeSection,
  isProcessing,
  elapsedMs,
  onSelectStage,
}) => {
  const displayDuration = isProcessing
    ? elapsedMs !== null
      ? formatDurationLabel(elapsedMs)
      : '0 ms'
    : workflow.totalDurationMs !== null
      ? formatDurationLabel(workflow.totalDurationMs)
      : null;

  return (
    <section
      aria-label="Ses işleme sinyal zinciri"
      className="mb-4 bg-[#131720] border border-[#262D3D] rounded-lg px-4 py-3 lg:px-5 lg:py-3.5 space-y-2.5"
    >
      {/* Top Row: Current Workflow Stage + Processing Progress & Duration */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
          <span className={`font-semibold whitespace-nowrap ${getWorkflowAccent(workflow.phase)}`}>
            {workflow.stepLabel}
          </span>
          <span className="hidden sm:inline text-[#475569]" aria-hidden="true">
            ·
          </span>
          <span className="text-[#E6EAF2] sm:truncate leading-snug">{workflow.title}</span>
        </div>

        <div className="flex items-center gap-3 font-mono-tabular text-[11px] text-[#8B97AD] shrink-0">
          {displayDuration && (
            <span>
              Süre: <strong className="text-[#CBD5E1] font-medium">{displayDuration}</strong>
            </span>
          )}
          <span>
            İlerleme: <strong className="text-[#F59E0B] font-medium">%{workflow.progressPct}</strong>
          </span>
        </div>
      </div>

      {/* Slim real progress bar when processing or completed */}
      {(isProcessing || workflow.progressPct > 0) && (
        <div className="w-full h-1 bg-[#1B212E] rounded-full overflow-hidden">
          <div
            className={`h-full transition-all duration-200 ${
              workflow.phase === 'error' || workflow.phase === 'blocked'
                ? 'bg-[#DC2626]'
                : workflow.phase === 'approved'
                  ? 'bg-[#16A34A]'
                  : 'bg-[#F59E0B]'
            }`}
            style={{ width: `${Math.max(isProcessing ? 6 : 0, workflow.progressPct)}%` }}
          />
        </div>
      )}

      {/* 6-Stage Interactive Signal Chain: Analysis -> Repair -> Mixing -> Mastering -> QC -> Export */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 lg:gap-0 items-stretch">
        {nodes.map((node, index) => {
          const isCurrentScreen = activeSection === node.navSection;
          const isAnimatedActive = node.status === 'active' && isProcessing;

          return (
            <div key={node.id} className="flex items-stretch min-w-0">
              <button
                type="button"
                onClick={() => onSelectStage(node.navSection)}
                aria-current={isCurrentScreen ? 'page' : undefined}
                title={`${node.label} (${node.statusLabel}): ${node.detail}`}
                className={`flex-1 min-w-0 text-left px-3 py-2.5 rounded-md border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[#F59E0B] focus-visible:outline-offset-2 ${
                  isCurrentScreen
                    ? 'bg-[#1A2130] border-[#F59E0B] text-[#F8FAFC]'
                    : node.status === 'error'
                      ? 'bg-[#191318] border-[#DC2626]/45 hover:border-[#DC2626] text-[#F8FAFC]'
                      : node.status === 'active'
                        ? 'bg-[#171D2A] border-[#F59E0B]/55 hover:border-[#F59E0B] text-[#F8FAFC]'
                        : 'bg-[#0E1118] border-[#202736] hover:border-[#344058] text-[#CBD5E1]'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold text-[#F8FAFC] truncate">
                    {node.order}. {node.label}
                  </span>
                  {isAnimatedActive ? (
                    <StatusGlyph status="active" />
                  ) : node.status === 'active' ? (
                    <Circle className="w-3.5 h-3.5 text-[#F59E0B] fill-[#F59E0B]/25 shrink-0" aria-hidden="true" />
                  ) : (
                    <StatusGlyph status={node.status} />
                  )}
                </div>

                <div className={`text-[11px] font-medium mt-1 truncate ${getStatusTextColor(node.status)}`}>
                  {node.statusLabel}
                </div>
                <div className="text-[11px] text-[#8B97AD] font-mono-tabular truncate mt-0.5">
                  {node.summary}
                </div>
              </button>

              {index < nodes.length - 1 && (
                <div
                  className="hidden lg:flex items-center justify-center px-1.5 text-[#475569] shrink-0"
                  aria-hidden="true"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
