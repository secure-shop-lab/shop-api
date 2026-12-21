// Seeds sample catalog data. Safe to run repeatedly: every write is an upsert
// keyed on a unique slug or SKU. Contains no users or secrets.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

type SeedVariant = { sku: string; size?: string; colour?: string; priceNetPence: number; weightG: number };
type SeedProduct = { slug: string; name: string; description: string; category: string; variants: SeedVariant[] };

const categories = [
  { slug: 'clothing', name: 'Clothing' },
  { slug: 'home', name: 'Home' },
];

const products: SeedProduct[] = [
  {
    slug: 'merino-crew-jumper',
    name: 'Merino crew jumper',
    description: 'Soft, breathable merino wool jumper knitted in Scotland.',
    category: 'clothing',
    variants: [
      { sku: 'JMP-NAVY-S', size: 'S', colour: 'Navy', priceNetPence: 6249, weightG: 350 },
      { sku: 'JMP-NAVY-M', size: 'M', colour: 'Navy', priceNetPence: 6249, weightG: 370 },
      { sku: 'JMP-NAVY-L', size: 'L', colour: 'Navy', priceNetPence: 6249, weightG: 390 },
    ],
  },
  {
    slug: 'waxed-cotton-cap',
    name: 'Waxed cotton cap',
    description: 'Showerproof waxed cotton cap with a quilted lining.',
    category: 'clothing',
    variants: [{ sku: 'CAP-OLIVE', colour: 'Olive', priceNetPence: 2083, weightG: 120 }],
  },
  {
    slug: 'stoneware-mug-set',
    name: 'Stoneware mug set',
    description: 'Set of four glazed stoneware mugs, 350 ml each.',
    category: 'home',
    variants: [{ sku: 'MUG-SET-4', priceNetPence: 2999, weightG: 1600 }],
  },
  {
    slug: 'linen-tea-towel',
    name: 'Linen tea towel',
    description: 'Absorbent stonewashed linen tea towel.',
    category: 'home',
    variants: [
      { sku: 'TT-NATURAL', colour: 'Natural', priceNetPence: 999, weightG: 90 },
      { sku: 'TT-SAGE', colour: 'Sage', priceNetPence: 999, weightG: 90 },
    ],
  },
];

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const categoryIds = new Map<string, string>();
    for (const c of categories) {
      const row = await prisma.category.upsert({ where: { slug: c.slug }, update: { name: c.name }, create: c });
      categoryIds.set(c.slug, row.id);
    }
    for (const p of products) {
      const categoryId = categoryIds.get(p.category);
      if (!categoryId) throw new Error(`Unknown category ${p.category}`);
      const data = { name: p.name, description: p.description, categoryId, images: [] as string[] };
      const product = await prisma.product.upsert({ where: { slug: p.slug }, update: data, create: { slug: p.slug, ...data } });
      for (const v of p.variants) {
        const vData = { productId: product.id, size: v.size ?? null, colour: v.colour ?? null, priceNetPence: v.priceNetPence, weightG: v.weightG };
        await prisma.variant.upsert({ where: { sku: v.sku }, update: vData, create: { sku: v.sku, ...vData } });
      }
    }
    console.log(`Seeded ${categories.length} categories and ${products.length} products`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error('Seed failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
