FROM node:22-alpine

WORKDIR /app

# Install dependencies first so this layer can be cached.
COPY package*.json ./
RUN npm ci

# Copy the application source and create the production frontend bundle.
COPY . .
RUN npm run build

# Remove development-only packages from the final image.
RUN npm prune --omit=dev

ENV NODE_ENV=production
ENV PORT=3001

EXPOSE 3001

USER node

CMD ["node", "server/index.cjs"]
