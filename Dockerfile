FROM node:22-alpine AS api-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci --omit=dev --workspace backend --include-workspace-root=false

FROM node:22-alpine AS api
WORKDIR /app
ENV NODE_ENV=production
COPY --from=api-deps /app/node_modules ./node_modules
COPY backend/package.json backend/package.json
COPY backend/src backend/src
WORKDIR /app/backend
EXPOSE 4000
CMD ["node", "src/server.js"]

FROM node:22-alpine AS web-build
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
COPY frontend frontend
COPY chrome-extension/research-text.js chrome-extension/research-text.js
RUN npm ci
RUN npm --workspace frontend run build

FROM nginx:stable-alpine AS web
COPY --from=web-build /app/frontend/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
