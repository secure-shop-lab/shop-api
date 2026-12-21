import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { grossPence } from './pricing.js';
import type { ListProductsQuery, ProductPage, ProductView } from './products.dto.js';

const productInclude = {
  category: { select: { name: true, slug: true } },
  variants: {
    where: { active: true },
    orderBy: { priceNetPence: 'asc' as const },
    select: { id: true, sku: true, size: true, colour: true, priceNetPence: true, vatRateBps: true },
  },
};

type ProductRow = {
  id: string;
  name: string;
  slug: string;
  description: string;
  images: string[];
  category: { name: string; slug: string };
  variants: { id: string; sku: string; size: string | null; colour: string | null; priceNetPence: number; vatRateBps: number }[];
};

@Injectable()
export class ProductsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListProductsQuery): Promise<ProductPage> {
    const where = {
      active: true,
      ...(query.category ? { category: { slug: query.category } } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        include: productInclude,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.product.count({ where }),
    ]);
    return { items: rows.map(toView), page: query.page, limit: query.limit, total };
  }

  async bySlug(slug: string): Promise<ProductView> {
    const row = await this.prisma.product.findFirst({ where: { slug, active: true }, include: productInclude });
    if (!row) throw new NotFoundException('Product not found');
    return toView(row);
  }
}

export function toView(p: ProductRow): ProductView {
  const variants = p.variants.map((v) => ({ ...v, priceGrossPence: grossPence(v.priceNetPence, v.vatRateBps) }));
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    description: p.description,
    category: p.category,
    images: p.images,
    fromPriceGrossPence: variants.length ? Math.min(...variants.map((v) => v.priceGrossPence)) : null,
    currency: 'GBP',
    variants,
  };
}
