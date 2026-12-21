# shop-api

Core API for the shop: users, authentication, catalog and cart. NestJS 12 on Node 22, PostgreSQL through Prisma 7, Redis for sessions.

It owns the `shop` database; no other service reads its tables.

## Endpoints (phase 1)

| Method and path | Purpose |
| --- | --- |
| `GET /api/health/live` | Liveness: the process is running. Never checks dependencies. |
| `GET /api/health/ready` | Readiness: database and Redis reachable; `503` otherwise. |
| `GET /api/products?page=&limit=&category=` | Active products with prices including VAT. `limit` is at most 50. |
| `GET /api/products/:slug` | One product. |

Money is integer pence; VAT rates are basis points (`2000` = 20%). Prices are returned net, with VAT, and gross.

## Run locally

The simplest way is the Docker Compose stack in `shop-deploy`. To run this service directly:

```sh
npm ci
cp .env.example .env          # then edit; point at a local Postgres and Redis
export $(grep -v '^#' .env | xargs)
npm run db:migrate:deploy
npm run build && npm run db:seed
npm start
```

## Scripts

| Script | What it does |
| --- | --- |
| `npm run build` | Generates the Prisma client and compiles to `dist/` |
| `npm test` | Unit and HTTP tests (Node test runner; database and Redis are faked) |
| `npm run lint` | Type check |
| `npm run db:migrate:dev` | Create a new migration from `prisma/schema.prisma` (needs a dev database) |
| `npm run db:migrate:deploy` | Apply migrations |
| `npm run db:seed` | Load sample catalog data (idempotent) |

## Container images

One Dockerfile, two targets:

| Target | Image | Use |
| --- | --- | --- |
| `runtime` | Distroless Node 22, non-root (uid 65532), no shell | The API |
| `migrate` | Node 22 slim with the Prisma CLI, runs as `node` | One-shot `prisma migrate deploy`; a Helm pre-upgrade Job in Kubernetes |

Base images are pinned by digest. Behind a TLS-inspecting proxy, pass extra CA certificates as a build secret: `docker build --secret id=ca,src=ca.pem .`

## Security notes

- Configuration is validated at startup; error messages name the bad variable, never its value.
- All input is validated with Zod before any database access.
- Helmet sets a deny-all Content-Security-Policy and other headers; `X-Powered-By` is removed.
- No CORS: the browser reaches the API on the same origin through the Ingress.
- Health responses report `ok` or `fail` only, never error details.
