# Front web — frente P2.
FROM node:20-alpine
WORKDIR /app
COPY packages/web-client/package.json ./
COPY packages/web-client/server.js ./
COPY packages/web-client/public ./public
CMD ["node", "server.js"]
