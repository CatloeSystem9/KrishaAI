/**
 * Safety tools (Phase 18) — operator-facing visibility and control through
 * the Phase 3 contract. Deliberately NO self-grant tool exists: the agent
 * can never widen its own permissions (spec §4/§14); grants are made by the
 * embedding application/user, not by Krisha.
 */
import type { AgentTool } from '../types';
import type { SafetyGate } from './safetyGate';
import type { ScopedPermissionManager } from './scopedPermissions';
import type { SafetyAuditLog } from './auditLog';
import type { EmergencyStop } from './emergencyStop';

export interface SafetyToolsDeps {
  gate: SafetyGate;
  scoped: ScopedPermissionManager;
  audit: SafetyAuditLog;
  emergencyStop: EmergencyStop;
}

export function createSafetyTools(deps: SafetyToolsDeps): AgentTool[] {
  const { gate, scoped, audit, emergencyStop } = deps;
  return [
    {
      name: 'safety.status',
      description: 'Read the current safety posture: emergency-stop state, active scoped permissions, gate policy. Read-only, no side effects.',
      category: 'system',
      riskLevel: 'safe',
      cost: 'free',
      reliability: 0.99,
      capabilities: ['safety.status'],
      permissions: [],
      inputSchema: {},
      verification: { strategy: 'self_reported', description: 'Direct read of live safety state.' },
      timeoutMs: 2_000,
      async execute(): Promise<any> {
        return {
          success: true,
          output: {
            summary: `Emergency stop: ${emergencyStop.isActive() ? 'ACTIVE' : 'inactive'}. Scoped grants: ${scoped.count()}. High-risk confirmation mode: ${gate.requireConfirmationForHighRisk ? 'on' : 'off'}.`,
            emergencyStop: emergencyStop.status(),
            grants: scoped.list().map((g) => ({ permission: g.permission, scope: g.scopeText, reason: g.reason })),
            requireConfirmationForHighRisk: gate.requireConfirmationForHighRisk,
          },
        };
      },
    },
    {
      name: 'safety.emergency_stop',
      description:
        'Activate OR deactivate the emergency stop. Activating cancels active tasks, revokes temporary permissions, and blocks new side-effecting actions. Deactivating clears the LOCAL (app-side) stop so permission-checked work can continue; the server-side stop (E5 M1) can only be lifted by the operator recovery CLI with the recovery credential — if the server stop is active, side-effecting server routes remain blocked until then.',
      category: 'system',
      riskLevel: 'low',
      cost: 'free',
      reliability: 0.99,
      capabilities: ['safety.emergency_stop'],
      permissions: [],
      inputSchema: {
        required: ['activate'],
        optional: ['reason'],
        types: { activate: 'boolean', reason: 'string' },
      },
      verification: { strategy: 'self_reported', description: 'The stop state itself is the verifiable effect; audited server-side.' },
      timeoutMs: 5_000,
      async execute(input): Promise<any> {
        if (typeof input.activate !== 'boolean') {
          return {
            success: false,
            errorKind: 'invalid_input',
            retryable: false,
            error: 'safety.emergency_stop requires activate: true (activate) or activate: false (deactivate)',
          };
        }
        if (input.activate === true) {
          const result = emergencyStop.activate(String(input.reason ?? 'operator requested emergency stop'));
          return {
            success: true,
            output: {
              summary: `EMERGENCY STOP ACTIVE: ${result.reason}. Side-effecting actions are blocked until operator recovery.`,
              ...result,
              recovery: 'operator CLI required (krisha-recovery) — the model cannot lift this stop',
            },
          };
        }
        // activate === false — deactivate the LOCAL stop only.
        emergencyStop.deactivate();
        return {
          success: true,
          output: {
            summary: 'Emergency stop deactivated locally. Permission-checked work can resume.',
            deactivated: true,
            recovery: 'If the server-side stop is active, side-effecting server routes remain blocked until the operator recovery CLI (krisha-recovery) lifts it.',
          },
        };
      },
    },
    {
      name: 'safety.audit',
      description: 'Read recent safety-audit entries (bounded, redacted): decisions, blocks, grants, revocations, emergency events.',
      category: 'system',
      riskLevel: 'safe',
      cost: 'free',
      reliability: 0.99,
      capabilities: ['safety.audit'],
      permissions: [],
      inputSchema: { optional: ['limit'], types: { limit: 'number' } },
      verification: { strategy: 'self_reported', description: 'Direct read of the bounded audit ring.' },
      timeoutMs: 2_000,
      async execute(input): Promise<any> {
        const limit = Math.max(1, Math.min(Number(input.limit ?? 20), 100));
        const entries = audit.recent(limit);
        return {
          success: true,
          output: {
            summary: `${entries.length} audit entr(ies); ${audit.count()} stored (bounded ring).`,
            entries,
          },
        };
      },
    },
  ];
}
