# Build from the folder above: docker build -f console/Dockerfile .
FROM node:25-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370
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
