import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

// Shared by main.ts and the e2e tests so tests exercise the real HTTP setup.
export function configureApp(app: INestApplication): void {
  const express = app as NestExpressApplication;
  express.disable('x-powered-by');
  // Exactly one proxy (the Ingress) sits in front of the API.
  express.set('trust proxy', 1);
  express.useBodyParser('json', { limit: '100kb' });
  app.use(cookieParser());
  app.use(
    helmet({
      // JSON API: nothing should ever be rendered or framed from it.
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  app.setGlobalPrefix('api');
  // No CORS: the browser reaches the API on the same origin through the Ingress.
}
