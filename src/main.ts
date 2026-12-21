import 'reflect-metadata';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import { loadEnv } from './config/env.js';

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const logger = new ConsoleLogger({ json: env.NODE_ENV === 'production', prefix: 'shop-api' });
  const app = await NestFactory.create(AppModule, { logger, bufferLogs: true });
  configureApp(app);
  app.enableShutdownHooks();
  await app.listen(env.PORT, '0.0.0.0');
  logger.log(`listening on port ${env.PORT}`);
}

void bootstrap();
