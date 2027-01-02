ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG DEBIAN_MIRROR=mirrors.aliyun.com

FROM node:22-bookworm-slim AS base
ARG DEBIAN_MIRROR
RUN if [ -n "${DEBIAN_MIRROR}" ] && [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      case "${DEBIAN_MIRROR}" in \
        *[!a-zA-Z0-9.-]*) echo "[build] ERROR: Invalid DEBIAN_MIRROR host: ${DEBIAN_MIRROR}" >&2; exit 1 ;; \
      esac; \
      sed -i "s|deb\.debian\.org|${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
  && apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*

FROM base AS deps
ARG NPM_REGISTRY
WORKDIR /app
RUN npm config set registry "${NPM_REGISTRY}"
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS prisma-cli
ARG NPM_REGISTRY
ENV PRISMA_CLI_BINARY_TARGETS=debian-openssl-3.0.x
WORKDIR /prisma-cli
RUN npm --prefix /prisma-cli install --no-save --registry="${NPM_REGISTRY}" prisma@6.19.3

FROM base AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json next.config.mjs tsconfig.json postcss.config.mjs ./
COPY prisma ./prisma
COPY public ./public
COPY src ./src
RUN npx prisma generate && npm run build

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME="0.0.0.0"
ENV PORT="3000"

RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 --ingroup nodejs nextjs

COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY --from=builder /app/prisma ./prisma
COPY --from=prisma-cli /prisma-cli ./prisma-cli
COPY docker-entrypoint.sh ./docker-entrypoint.sh

RUN sed -i 's/\r$//' /app/docker-entrypoint.sh \
  && chmod 755 /app/docker-entrypoint.sh \
  && chown -R nextjs:nodejs /app

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/docker-entrypoint.sh"]
