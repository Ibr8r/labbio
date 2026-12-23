# Node 22 satisfies the project's Node 20+ prerequisite and matches the lockfile tooling.
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN CI=1 pnpm install --frozen-lockfile
COPY . .
# Vite builds dist/public; esbuild bundles server to dist/index.js.
RUN pnpm build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN CI=1 pnpm install --frozen-lockfile --prod && corepack disable
# Font loader probes process.cwd()/server/assets/fonts, then /app/assets/fonts.
# Copy explicitly: fonts are NOT included in dist/public or automatically in dist/index.js.
# The loader requires Cairo-Regular.ttf plus all six Cairo/Inter static TTF files.
COPY --from=build /app/server/assets/fonts ./assets/fonts
COPY --from=build /app/server/assets/brand ./assets/brand
COPY --from=build /app/dist ./dist
# Migrations, base catalog and the release checks used by the pre-deploy step (node scripts/migrate.mjs).
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/seed ./seed
COPY --from=build /app/scripts/migrate.mjs /app/scripts/release-preflight.mjs ./scripts/
# Express serves this path with a SPA fallback; ensure it exists even if no pages exist.
RUN mkdir -p /app/dist/public && chown -R node:node /app
# No database/OAuth/API secrets are copied or supplied as build arguments.
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
# Process-only HTTP health; no database round trip is performed by this path.
# The entrypoint binds 0.0.0.0 and honors PORT. Do not bake secrets into it.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
USER node
CMD ["node", "dist/index.js"]
