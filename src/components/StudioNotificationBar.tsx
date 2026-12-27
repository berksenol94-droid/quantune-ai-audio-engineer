import React from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, X } from 'lucide-react';

export type StudioNotificationType = 'success' | 'warning' | 'error' | 'info';

export interface StudioNotification {
  id: string;
  type: StudioNotificationType;
  title: string;
  detail?: string;
}

interface StudioNotificationBarProps {
  notification: StudioNotification | null;
  onDismiss: () => void;
}

export const StudioNotificationBar: React.FC<StudioNotificationBarProps> = ({
  notification,
  onDismiss,
}) => {
  if (!notification) return null;

  const isAlert = notification.type === 'error' || notification.type === 'warning';

  const palette =
    notification.type === 'success'
      ? {
          wrap: 'bg-[#16A34A]/10 border-[#16A34A]/35 text-[#DCFCE7]',
          detail: 'text-[#BBF7D0]',
          icon: <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0 mt-0.5" aria-hidden="true" />,
        }
      : notification.type === 'warning'
        ? {
            wrap: 'bg-[#D97706]/12 border-[#D97706]/40 text-[#FEF3C7]',
            detail: 'text-[#FDE68A]',
            icon: <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" aria-hidden="true" />,
          }
        : notification.type === 'error'
          ? {
              wrap: 'bg-[#DC2626]/14 border-[#DC2626]/45 text-[#FEE2E2]',
              detail: 'text-[#FCA5A5]',
              icon: <ShieldAlert className="w-4 h-4 text-[#DC2626] shrink-0 mt-0.5" aria-hidden="true" />,
            }
          : {
              wrap: 'bg-[#1E293B]/60 border-[#38BDF8]/35 text-[#E0F2FE]',
              detail: 'text-[#BAE6FD]',
              icon: <Info className="w-4 h-4 text-[#38BDF8] shrink-0 mt-0.5" aria-hidden="true" />,
            };

  return (
    <div
      role={isAlert ? 'alert' : 'status'}
      aria-live={isAlert ? 'assertive' : 'polite'}
      className={`mb-3.5 px-4 py-2.5 rounded-lg border flex items-start justify-between gap-4 text-xs ${palette.wrap}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        {palette.icon}
        <div className="min-w-0">
          <div className="font-semibold leading-snug">{notification.title}</div>
          {notification.detail && (
            <div className={`mt-0.5 leading-relaxed ${palette.detail}`}>{notification.detail}</div>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={onDismiss}
        aria-label="Bildirimi kapat"
        className="p-1 rounded hover:bg-white/10 transition-colors cursor-pointer shrink-0"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
