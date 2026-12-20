# Build from the folder above: docker build -f console/Dockerfile .
FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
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
