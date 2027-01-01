# One image that serves both the interface and the API.

FROM node:22-slim AS interface
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:22-slim
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --legacy-peer-deps --omit=dev && npm cache clean --force
COPY server/*.js ./
COPY server/samples ./samples
COPY --from=interface /app/build ../build
RUN mkdir uploads && chown node uploads

ENV NODE_ENV=production \
    PORT=8080 \
    DAILY_QUESTIONS=50 \
    DAILY_QUESTIONS_PER_VISITOR=20 \
    DAILY_UPLOADS=100 \
    DAILY_UPLOADS_PER_VISITOR=20 \
    MAX_UPLOAD_MB=10 \
    MAX_PASSAGES=2000 \
    MAX_SESSIONS=10 \
    SESSION_IDLE_MINUTES=60

USER node
EXPOSE 8080
CMD ["node", "--max-old-space-size=768", "server.js"]
