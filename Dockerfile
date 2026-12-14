# Davylen application image (web server; the same image runs the worker with `npm run worker`).
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY shared ./shared
COPY web ./web
COPY legal ./legal
RUN mkdir -p /data/storage && chown -R node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8080 STORAGE_DIR=/data/storage
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
