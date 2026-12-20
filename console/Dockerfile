# Build from the folder above: docker build -f console/Dockerfile .
FROM node:24-slim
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
