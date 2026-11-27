# Small production image: Node 24 on Alpine, runtime files only, runs as a non-root user.
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src

RUN mkdir /data && chown node:node /data
USER node

ENV PORT=3000 DB_PATH=/data/events.db
EXPOSE 3000

CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
