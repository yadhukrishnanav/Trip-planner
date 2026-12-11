# Worker image: ffmpeg for video posters, no browser, no build step.
FROM node:22-alpine

RUN apk add --no-cache ffmpeg

WORKDIR /app

# Only what the worker needs — the web app deploys separately on Vercel.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts

ENV NODE_ENV=production
EXPOSE 8787
CMD ["npx", "tsx", "src/ingest/worker.ts"]
