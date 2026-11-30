FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/common/package.json packages/common/package.json
COPY services/identity/package.json services/identity/package.json
COPY services/catalog/package.json services/catalog/package.json
COPY services/order/package.json services/order/package.json
COPY gateway/package.json gateway/package.json
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build --workspace @frc/common && npm run build --workspace @frc/catalog

FROM build AS production-dependencies
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/packages/common/package.json ./packages/common/package.json
COPY --from=build /app/packages/common/dist ./packages/common/dist
COPY --from=build /app/services/catalog/package.json ./services/catalog/package.json
COPY --from=build /app/services/catalog/dist ./services/catalog/dist
COPY --from=build /app/services/catalog/migrations ./services/catalog/migrations
COPY --from=build /app/services/catalog/openapi.yaml ./services/catalog/openapi.yaml
COPY --from=build /app/fixtures ./fixtures
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=15s --retries=6 CMD ["node","-e","fetch('http://127.0.0.1:3000/health',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","services/catalog/dist/server.js"]
