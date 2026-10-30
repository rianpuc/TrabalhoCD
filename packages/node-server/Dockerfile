# Imagem de um NÓ servidor — frente P4.
FROM node:20-alpine
WORKDIR /app

# Copia manifestos primeiro (cache de camadas)
COPY package.json ./
COPY packages/game-engine/package.json packages/game-engine/
COPY packages/node-server/package.json packages/node-server/

# Instala deps dos workspaces
RUN npm install --omit=dev || npm install

# Copia o código
COPY packages/proto packages/proto
COPY packages/game-engine packages/game-engine
COPY packages/node-server packages/node-server

CMD ["node", "packages/node-server/src/index.js"]
