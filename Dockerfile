FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/engine/package.json packages/engine/
COPY packages/contract/package.json packages/contract/
COPY packages/target-api/package.json packages/target-api/
COPY packages/agent/package.json packages/agent/
COPY packages/backend/package.json packages/backend/
COPY packages/dashboard/package.json packages/dashboard/
COPY packages/e2e/package.json packages/e2e/

RUN npm ci

COPY . .

RUN npm run build

ENV NODE_ENV=production
ENV FIELDFENCE_HOST=0.0.0.0
ENV FIELDFENCE_DB_PATH=/app/data/fieldfence.db
ENV FIELDFENCE_STATIC_DIR=/app/packages/dashboard/dist
ENV FIELDFENCE_TRUST_PROXY=true
ENV FIELDFENCE_COOKIE_SECURE=auto
ENV FIELDFENCE_PUBLIC_DEMO=true
EXPOSE 10000

CMD ["sh", "-c", "mkdir -p /app/data && FIELDFENCE_PORT=\"${PORT:-10000}\" exec node packages/backend/dist/server.cjs"]
