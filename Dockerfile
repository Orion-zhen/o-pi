FROM docker.io/oven/bun:latest AS builder
WORKDIR /build

COPY package.json ./
RUN bun install --no-save --ignore-scripts

COPY . .
ARG APP=remote-worker
ARG TARGET=linux-x64
RUN bun scripts/build.mjs "$APP" --target "$TARGET"

FROM scratch
COPY --from=builder /build/dist/ /
