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

RUN npm run build -w @fieldfence/dashboard

ENV NODE_ENV=production
ENV FIELDFENCE_HOST=0.0.0.0
ENV FIELDFENCE_DB_PATH=/app/data/hosted-demo.db
EXPOSE 10000

CMD ["npx", "--no-install", "tsx", "scripts/hosted-server.ts"]
