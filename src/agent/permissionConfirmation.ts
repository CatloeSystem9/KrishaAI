/**
 * Interactive permission confirmation (Phase 18 UI).
 *
 * Bridges the existing Phase 3 PermissionManager / Phase 18 SafetyGate to the
 * operator: when a sensitive action needs approval, this manager holds a
 * pending confirmation until the operator approves or rejects through the
 * PermissionConfirmationCard. Approving grants the requested permission
 * domains (session-scoped, mirrored to the server for the interactive-control
 * domains) plus an explicit high-risk authorization; rejecting withholds them
 * so the action fails honestly instead of proceeding silently.
 *
 * This is the client-side confirmation surface. It does NOT replace the
 * ApprovalRegistry / /api/approvals operator surface (rollback, vault,
 * exec_launch, quarantine) — that remains the server-owned decision hub.
 * The two surfaces are complementary: the registry owns operator decisions
 * raised by subsystems; this manager owns permission gating raised by the
 * execution path.
 */

import type { PermissionManager } from './permissions';
import type { ScopedPermissionManager } from './safety/scopedPermissions';
import type { ToolPermission, ToolRiskLevel } from './types';

export interface PendingConfirmation {
  id: string;
  /** The tool whose execution is waiting on this decision. */
  tool: string;
  /** Permission domains the operator is being asked to grant. */
  permissions: ToolPermission[];
  /** Highest risk level among the requested permissions. */
  risk: ToolRiskLevel;
  /** Human-readable reason shown to the operator. */
  reason: string;
  taskId?: string;
  createdAt: number;
  expiresAt: number;
}

export type ConfirmationDecision = 'approve' | 'reject';

const DEFAULT_TTL_MS = 5 * 60 * 1000; // mirrors APPROVAL_REQUEST_TTL_MS

// The server only mirrors the three interactive-control domains to session
// state; filesystem/terminal/vault grants stay client-side only.
const MIRRORABLE_PERMISSIONS = new Set([
  'screen.observation',
  'mouse.control',
  'keyboard.control',
]);

/** Risk assigned to each interactive-control permission domain. */
export const PERMISSION_RISK: Record<string, ToolRiskLevel> = {
  'screen.observation': 'low',
  'mouse.control': 'high',
  'keyboard.control': 'high',
  'filesystem.write': 'high',
  'filesystem.read': 'low',
  'application.launch': 'low',
  'terminal.execution': 'critical',
  'camera.access': 'high',
  'microphone.access': 'high',
  'location.access': 'low',
  'memory.access': 'low',
};

export interface PermissionConfirmationManagerOptions {
  permissions: PermissionManager;
  scoped: ScopedPermissionManager;
  now?: () => number;
  ttlMs?: number;
  /** Notified whenever the pending list changes (the UI re-renders from pending()). */
  onChange?: () => void;
}

export class PermissionConfirmationManager {
  private readonly permissions: PermissionManager;
  private readonly scoped: ScopedPermissionManager;
  private readonly nowFn: () => number;
  private readonly ttlMs: number;
  private readonly pendingRequests = new Map<string, PendingConfirmation>();
  private readonly resolvers = new Map<string, {
    resolve: (value: boolean) => void;
    reject: (error: Error) => void;
  }>();
  private onChange?: () => void;

  constructor(options: PermissionConfirmationManagerOptions) {
    this.permissions = options.permissions;
    this.scoped = options.scoped;
    this.nowFn = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.onChange = options.onChange;
  }

  setOnChange(onChange: () => void): void {
    this.onChange = onChange;
  }

  private notify(): void {
    this.onChange?.();
  }

  /** All confirmations awaiting the operator's decision, oldest first. */
  pending(): PendingConfirmation[] {
    this.expire();
    return Array.from(this.pendingRequests.values()).sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Drop expired confirmations and reject their waiters. */
  private expire(): void {
    const now = this.nowFn();
    for (const [id, confirmation] of this.pendingRequests.entries()) {
      if (now > confirmation.expiresAt) {
        this.pendingRequests.delete(id);
        const resolver = this.resolvers.get(id);
        if (resolver) {
          this.resolvers.delete(id);
          resolver.reject(new Error('permission confirmation expired'));
        }
      }
    }
  }

  /**
   * Register a confirmation request and wait for the operator's decision.
   *
   * Resolves to `true` when the operator approves (the caller should then
   * grant the permissions and proceed), `false` when rejected or expired.
   * While pending, the PermissionConfirmationCard displays the request.
   */
  requestConfirmation(input: {
    tool: string;
    permissions: ToolPermission[];
    risk: ToolRiskLevel;
    reason: string;
    taskId?: string;
  }): Promise<boolean> {
    this.expire();
    const id = `pc_${this.nowFn().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const now = this.nowFn();
    const confirmation: PendingConfirmation = {
      id,
      tool: input.tool,
      permissions: input.permissions,
      risk: input.risk,
      reason: input.reason,
      taskId: input.taskId,
      createdAt: now,
      expiresAt: now + this.ttlMs,
    };
    this.pendingRequests.set(id, confirmation);
    this.notify();

    return new Promise<boolean>((resolve, reject) => {
      this.resolvers.set(id, { resolve, reject });
    });
  }

  /** Operator approved: grant the requested domains and resolve the waiter. */
  approve(id: string): boolean {
    const confirmation = this.pendingRequests.get(id);
    if (!confirmation) return false;

    // Grant each requested permission domain (session-scoped).
    for (const permission of confirmation.permissions) {
      this.permissions.grant(permission);
    }
    // Explicit high-risk authorization so the Phase 18 SafetyGate's
    // require_confirmation path (if enabled) is also satisfied.
    try {
      this.scoped.grant({
        permission: 'safety.high_risk_ack',
        scope: { kind: 'session' },
        reason: `Operator approved ${confirmation.tool} (${confirmation.permissions.join(', ')})`,
        temporary: true,
      });
    } catch {
      // scoped grant is best-effort; base grants still apply
    }
    // Mirror the interactive-control domains to server session state so the
    // authoritative E5 HTTP enforcement sees the same grant. Best-effort: an
    // unreachable server surfaces an honest permission failure downstream.
    const mirrorable = confirmation.permissions.filter((p) => MIRRORABLE_PERMISSIONS.has(p));
    if (mirrorable.length > 0) {
      void fetch('/api/permissions/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant: mirrorable }),
      }).catch(() => {
        /* server unreachable — enforcement fails honestly downstream */
      });
    }

    this.pendingRequests.delete(id);
    this.resolvers.get(id)?.resolve(true);
    this.resolvers.delete(id);
    this.notify();
    return true;
  }

  /** Operator rejected: withhold the permissions and resolve the waiter. */
  reject(id: string): boolean {
    const confirmation = this.pendingRequests.get(id);
    if (!confirmation) return false;
    this.pendingRequests.delete(id);
    this.resolvers.get(id)?.resolve(false);
    this.resolvers.delete(id);
    this.notify();
    return true;
  }

  /** Cancel a pending confirmation (e.g. the surrounding task was cancelled). */
  cancel(id: string): boolean {
    const confirmation = this.pendingRequests.get(id);
    if (!confirmation) return false;
    this.pendingRequests.delete(id);
    const resolver = this.resolvers.get(id);
    if (resolver) {
      this.resolvers.delete(id);
      resolver.reject(new Error('permission confirmation cancelled'));
    }
    this.notify();
    return true;
  }
}
