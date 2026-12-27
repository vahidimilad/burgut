# Build from the folder above: docker build -f console/Dockerfile .
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
WORKDIR /app/console
COPY console/package.json console/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY console/src ./src
COPY console/bin ./bin
COPY helper /app/helper
RUN mkdir /data && chown node:node /data && chmod 700 /data
ENV NODE_ENV=production
USER node
CMD ["node", "--no-warnings", "src/server.js"]
