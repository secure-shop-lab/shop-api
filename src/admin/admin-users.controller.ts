import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Patch, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Auth } from '../auth/auth.guard.js';
import { type AuthedRequest, clientIp } from '../auth/request.js';
import { SessionService } from '../auth/session.service.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { PrismaService } from '../prisma/prisma.service.js';

const ListQuery = z.object({ page: z.coerce.number().int().min(1).max(1000).default(1) });
type ListQuery = z.infer<typeof ListQuery>;
const RoleBody = z.object({ role: z.enum(['customer', 'staff', 'admin']) }).strict();
type RoleBody = z.infer<typeof RoleBody>;

@Controller('admin/users')
export class AdminUsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  /** Admins only, after 2FA. Never returns hashes or secrets. */
  @Get()
  @Auth({ roles: ['admin'] })
  async list(@Query(new ZodValidationPipe(ListQuery)) q: ListQuery, @Req() req: AuthedRequest) {
    await this.audit.record('admin.users.list', { actorId: req.auth.data.userId, ip: clientIp(req) });
    const take = 50;
    return this.prisma.user.findMany({
      select: { id: true, email: true, role: true, emailVerifiedAt: true, totpEnabledAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      skip: (q.page - 1) * take,
      take,
    });
  }

  /** Sensitive: requires re-authentication in the last 5 minutes. */
  @Patch(':id/role')
  @Auth({ roles: ['admin'], recentAuth: true })
  async setRole(
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
    @Body(new ZodValidationPipe(RoleBody)) body: RoleBody,
    @Req() req: AuthedRequest,
  ) {
    if (id === req.auth.data.userId) throw new BadRequestException('You cannot change your own role');
    const user = await this.prisma.user.findUnique({ where: { id }, select: { id: true, role: true } });
    if (!user) throw new NotFoundException('User not found');
    await this.prisma.user.update({ where: { id }, data: { role: body.role } });
    // Their sessions carry the old role: end them all.
    await this.sessions.destroyAll(id);
    await this.audit.record('admin.user.role_changed', {
      actorId: req.auth.data.userId,
      target: id,
      ip: clientIp(req),
      detail: { from: user.role, to: body.role },
    });
    return { id, role: body.role };
  }
}
