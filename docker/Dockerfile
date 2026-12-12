FROM node:22-bookworm-slim AS install
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@12.25.1

ENV npm_config_nodedir=/usr/local \
    npm_config_build_from_source=true

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM install AS builder
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

FROM install AS deps
RUN pnpm install --frozen-lockfile --prod

FROM gcr.io/distroless/nodejs22-debian12 AS runtime
WORKDIR /app

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/src/db/migrations ./src/db/migrations
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./

ENV NODE_ENV=production
EXPOSE 3000

CMD ["dist/server.js"]
