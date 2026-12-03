/* eslint-disable no-console */

export type AuditOutcome = 'success' | 'failure' | 'denied';

export interface SecurityAuditEvent {
  event: string;
  outcome: AuditOutcome;
  actor?: string;
  target?: string;
  ip?: string;
  detail?: string;
}

/**
 * 输出结构化 JSON 安全审计日志（[AUDIT] {...}），供容器日志收集/SIEM 检索与告警。
 * 严禁传入密码、Cookie、Token 等敏感凭据。
 */
export function logSecurityAudit(entry: SecurityAuditEvent): void {
  const payload = {
    type: 'security_audit',
    ts: new Date().toISOString(),
    event: entry.event,
    outcome: entry.outcome,
    ...(entry.actor ? { actor: entry.actor } : {}),
    ...(entry.target ? { target: entry.target } : {}),
    ...(entry.ip ? { ip: entry.ip } : {}),
    ...(entry.detail ? { detail: entry.detail } : {}),
  };
  console.info('[AUDIT]', JSON.stringify(payload));
}
