import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { Auth } from '../auth/auth.guard.js';
import type { AuthedRequest } from '../auth/request.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { PrismaService } from '../prisma/prisma.service.js';

const UK_POSTCODE = /^(GIR ?0AA|[A-PR-UWYZ][A-HK-Y]?\d[A-Z\d]? ?\d[ABD-HJLNP-UW-Z]{2})$/i;
const line = z.string().trim().min(1).max(100);

const AddressBody = z
  .object({
    name: line,
    line1: line,
    line2: line.optional(),
    city: line,
    county: line.optional(),
    postcode: z
      .string()
      .trim()
      .regex(UK_POSTCODE, 'Enter a valid UK postcode')
      .transform((p) => p.toUpperCase().replace(/\s+/g, '').replace(/^(.+)(\d[A-Z]{2})$/, '$1 $2')),
  })
  .strict();
type AddressBody = z.infer<typeof AddressBody>;
const Id = z.uuid();

const publicFields = { id: true, name: true, line1: true, line2: true, city: true, county: true, postcode: true, country: true };

/**
 * Every query is scoped to the signed-in user (`userId` in the WHERE clause).
 * Another user's ID gives 404, never their data: this is the IDOR defence.
 */
@Controller('account/addresses')
@Auth()
export class AddressesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  list(@Req() req: AuthedRequest) {
    return this.prisma.address.findMany({ where: { userId: req.auth.data.userId }, select: publicFields, orderBy: { createdAt: 'asc' } });
  }

  @Get(':id')
  async one(@Param('id', new ZodValidationPipe(Id)) id: string, @Req() req: AuthedRequest) {
    const row = await this.prisma.address.findFirst({ where: { id, userId: req.auth.data.userId }, select: publicFields });
    if (!row) throw new NotFoundException('Address not found');
    return row;
  }

  @Post()
  @HttpCode(201)
  async create(@Body(new ZodValidationPipe(AddressBody)) body: AddressBody, @Req() req: AuthedRequest) {
    const userId = req.auth.data.userId;
    if ((await this.prisma.address.count({ where: { userId } })) >= 20) {
      throw new NotFoundException('Address limit reached');
    }
    return this.prisma.address.create({ data: { ...body, userId }, select: publicFields });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', new ZodValidationPipe(Id)) id: string, @Req() req: AuthedRequest) {
    const { count } = await this.prisma.address.deleteMany({ where: { id, userId: req.auth.data.userId } });
    if (count === 0) throw new NotFoundException('Address not found');
  }
}
