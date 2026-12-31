FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@latest --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build:web

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3456
ENV STATIC_DIR=/app/.output/web
ENV DATA_DIR=/app/data

COPY --from=builder /app/.output/web /app/.output/web
COPY --from=builder /app/server /app/server

VOLUME ["/app/data"]
EXPOSE 3456

CMD ["node", "server/index.mjs"]
