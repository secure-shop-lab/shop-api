# syntax=docker/dockerfile:1.7
# Base images are pinned by digest; Dependabot proposes updates.
ARG BUILD_IMAGE=node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533

# ---- dependencies (all, including dev tools for the build) ----
FROM ${BUILD_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Optional build secret "ca": extra CA certificates for networks with a TLS-
# inspecting proxy. Not needed on a normal network; never stored in a layer.
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    npm ci --ignore-scripts --no-audit --no-fund

# ---- compile TypeScript, then drop dev dependencies ----
# --omit=optional also drops the Prisma CLI and TypeScript, which npm otherwise
# keeps because they are optional peers of @prisma/client.
FROM deps AS build
COPY tsconfig.json tsconfig.build.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN npm run build \
 && npm prune --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund

# ---- one-shot database migration image (runs as a Job / Compose service) ----
FROM deps AS migrate
# Install scripts were skipped above; run only Prisma's, which fetches the
# migration engine at build time so the container needs no network at runtime.
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    npm rebuild prisma @prisma/engines
COPY prisma.config.ts ./
COPY prisma ./prisma
USER node
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

# ---- runtime: distroless, no shell or package manager, non-root ----
FROM ${RUNTIME_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Files stay owned by root and read-only to the app user.
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER nonroot
EXPOSE 3000
# The distroless image's entrypoint is node.
CMD ["dist/main.js"]
