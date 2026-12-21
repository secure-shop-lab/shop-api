import { Controller, Get, Param, Query } from '@nestjs/common';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ListProductsQuery, ProductSlug } from './products.dto.js';
import { ProductsService } from './products.service.js';

@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  list(@Query(new ZodValidationPipe(ListProductsQuery)) query: ListProductsQuery) {
    return this.products.list(query);
  }

  @Get(':slug')
  bySlug(@Param('slug', new ZodValidationPipe(ProductSlug)) slug: string) {
    return this.products.bySlug(slug);
  }
}
