import type { PendingConfirmation } from '../agent/permissionConfirmation';

/**
 * Permission Confirmation — the interactive UI for sensitive actions.
 *
 * Shows each action Krisha needs the operator to approve before it can run,
 * with an explicit Approve / Reject decision. Nothing proceeds without the
 * operator's click. Mirrors the visual language of RollbackApprovalCard and
 * LpvApprovalCard so the operator sees one consistent approval surface.
 *
 * Presentational: the parent owns the pending list (from
 * PermissionConfirmationManager.pending()) and the approve/reject callbacks.
 */
interface PermissionConfirmationCardProps {
  confirmations: PendingConfirmation[];
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  busy?: boolean;
  isLightMode: boolean;
}

const RISK_LABEL: Record<string, string> = {
  safe: 'Safe',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
};

const RISK_COLOR: Record<string, string> = {
  safe: '#22c55e',
  low: '#3b82f6',
  medium: '#f59e0b',
  high: '#e5484d',
  critical: '#e5484d',
};

export function PermissionConfirmationCard({
  confirmations,
  onApprove,
  onReject,
  busy,
  isLightMode,
}: PermissionConfirmationCardProps) {
  const pending = confirmations.length > 0 ? confirmations[0] : null;

  const bg = isLightMode ? 'rgba(255,255,255,0.97)' : 'rgba(18,20,26,0.97)';
  const fg = isLightMode ? '#1c1e26' : '#f2f3f7';
  const sub = isLightMode ? '#5a5e6d' : '#a8adbf';
  const border = isLightMode ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.12)';

  if (!pending) return null;

  const risk = RISK_COLOR[pending.risk] ?? '#f59e0b';
  const expiresIn = Math.max(0, Math.round((pending.expiresAt - Date.now()) / 1000));
  const isBusy = busy ?? false;
  const permissionsList = pending.permissions.join(', ');

  return (
    <div style={{
      position: 'fixed', right: 20, bottom: 20, zIndex: 60, maxWidth: 380,
      background: bg, color: fg, borderRadius: 14, padding: '14px 16px',
      boxShadow: '0 8px 30px rgba(0,0,0,0.25)', border: `1px solid ${border}`,
      fontFamily: 'inherit',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <span style={{
          fontSize: 10, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase',
          color: risk, border: `1px solid ${risk}`, borderRadius: 6, padding: '2px 6px',
        }}>
          {RISK_LABEL[pending.risk]}
        </span>
        <span style={{ fontSize: 13, fontWeight: 700, flex: 1 }}>Permission needed</span>
      </div>
      <div style={{ fontSize: 12, color: sub, marginBottom: 8, lineHeight: 1.45 }}>
        <div style={{ fontWeight: 700, marginBottom: 2 }}>{pending.tool}</div>
        <div style={{ fontSize: 11.5 }}>{pending.reason}</div>
        <div style={{ marginTop: 4, fontSize: 11, opacity: 0.9 }}>
          Requires: {permissionsList}
          {pending.taskId ? ` · task ${pending.taskId.slice(0, 8)}…` : ''}
        </div>
        <div style={{ marginTop: 4 }}>
          Expires in {expiresIn}s · grant lasts this session
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          onClick={() => { void onApprove(pending.id); }}
          disabled={isBusy}
          style={{ flex: 1, padding: '8px 0', borderRadius: 9, border: 'none', cursor: isBusy ? 'wait' : 'pointer', fontWeight: 700, fontSize: 12, background: '#22c55e', color: '#fff' }}
        >
          Approve
        </button>
        <button
          onClick={() => { void onReject(pending.id); }}
          disabled={isBusy}
          style={{ flex: 1, padding: '8px 0', borderRadius: 9, cursor: isBusy ? 'wait' : 'pointer', fontWeight: 600, fontSize: 12, background: 'transparent', color: fg, border: `1px solid ${isLightMode ? 'rgba(0,0,0,0.2)' : 'rgba(255,255,255,0.25)'}` }}
        >
          Reject
        </button>
      </div>
      <div style={{ marginTop: 8, fontSize: 10.5, color: sub }}>
        Approving grants the listed permission(s) for this session so the action can run. Rejecting withholds them and the action will not proceed.
      </div>
    </div>
  );
}
