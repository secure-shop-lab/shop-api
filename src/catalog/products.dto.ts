import { z } from 'zod';

export const ListProductsQuery = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  category: z
    .string()
    .regex(/^[a-z0-9-]{1,64}$/)
    .optional(),
});
export type ListProductsQuery = z.infer<typeof ListProductsQuery>;

export const ProductSlug = z.string().regex(/^[a-z0-9-]{1,128}$/);

export interface VariantView {
  id: string;
  sku: string;
  size: string | null;
  colour: string | null;
  priceNetPence: number;
  vatRateBps: number;
  priceGrossPence: number;
}

export interface ProductView {
  id: string;
  name: string;
  slug: string;
  description: string;
  category: { name: string; slug: string };
  images: string[];
  fromPriceGrossPence: number | null;
  currency: 'GBP';
  variants: VariantView[];
}

export interface ProductPage {
  items: ProductView[];
  page: number;
  limit: number;
  total: number;
}
