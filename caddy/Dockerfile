FROM node:22-alpine AS client-build

WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json ./client/package.json
RUN npm ci
COPY client ./client
COPY shared/protocol/golden.json ./shared/protocol/golden.json
RUN npm run build --workspace client

FROM caddy:2.10-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=client-build /app/client/dist /srv
EXPOSE 80 443
