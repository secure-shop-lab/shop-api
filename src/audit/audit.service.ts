import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

export type AuditAction =
  | 'login.success'
  | 'login.failure'
  | 'logout'
  | 'logout.all'
  | 'password.reset'
  | 'mfa.enabled'
  | 'mfa.recovery_code_used'
  | 'reauth'
  | 'admin.users.list'
  | 'admin.user.role_changed';

/** Security events, kept in the database. Never records passwords or tokens. */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(action: AuditAction, entry: { actorId?: string | null; target?: string; ip?: string; detail?: Record<string, unknown> }) {
    try {
      await this.prisma.auditLog.create({
        data: { action, actorId: entry.actorId ?? null, target: entry.target ?? null, ip: entry.ip ?? null, detail: entry.detail as object | undefined },
      });
    } catch (err) {
      this.logger.error(`Audit write failed for ${action}: ${(err as Error).message}`);
    }
  }
}
