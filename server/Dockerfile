FROM golang:1.27-alpine AS build

WORKDIR /src
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
ARG CMD=api
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/service ./cmd/${CMD}

FROM alpine:3.22
RUN apk add --no-cache ca-certificates
COPY --from=build /out/service /usr/local/bin/service
COPY shared/maps /app/shared/maps
COPY shared/data /app/shared/data
WORKDIR /app
ENTRYPOINT ["/usr/local/bin/service"]
