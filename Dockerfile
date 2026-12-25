# Bash Arena: game client + multiplayer server in one image.
# The server serves the built client from ../dist, so one container = one URL.
#
#   docker build -t bash-arena .
#   docker run -p 3001:3001 -v bash-arena-data:/data bash-arena
#
# Then open http://localhost:3001/health (should say "ok": true).

FROM node:24-slim AS build
WORKDIR /app
# --include=dev: the build needs TypeScript and Vite even when the platform
# sets NODE_ENV=production for the build step.
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --include=dev --no-audit --no-fund
COPY . .
RUN npm run build && cd server && npm run build
# Fail the build here (not at 3 a.m. on the VM) if anything the server needs is missing.
RUN test -f dist/index.html && test -f server/dist/index.js

FROM node:24-slim
ARG GIT_SHA=unknown
ENV NODE_ENV=production PORT=3001 DATA_DIR=/data GIT_SHA=$GIT_SHA
WORKDIR /app
COPY --from=build /app/server/package.json /app/server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/server/dist ./server/dist
# Run as the unprivileged "node" user; /data (accounts.json) belongs to it.
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3001
# Uses $PORT, so the check still works when the port is changed.
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
