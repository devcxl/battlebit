FROM node:22-alpine AS client-build

WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json ./client/package.json
RUN npm ci
COPY client ./client
COPY shared ./shared
RUN npm run build --workspace client

FROM caddy:2.10-alpine
ARG CADDYFILE=Caddyfile
COPY ${CADDYFILE} /etc/caddy/Caddyfile
COPY --from=client-build /app/client/dist /srv
EXPOSE 80 443
