# Stage 1: Build the application
FROM node:26-slim AS build

# VITE_* vars are inlined at build time — they must be ARGs, not runtime ENVs.
ARG VITE_BASE_URL=/
ARG VITE_SENTRY_DSN=
ARG VITE_SENTRY_ENVIRONMENT=
ARG VITE_SENTRY_TRACES_SAMPLE_RATE=
ENV VITE_BASE_URL=$VITE_BASE_URL
ENV VITE_SENTRY_DSN=$VITE_SENTRY_DSN
ENV VITE_SENTRY_ENVIRONMENT=$VITE_SENTRY_ENVIRONMENT
ENV VITE_SENTRY_TRACES_SAMPLE_RATE=$VITE_SENTRY_TRACES_SAMPLE_RATE

WORKDIR /app

# Install necessary build tools
RUN apt-get update && apt-get install -y build-essential

# Install pnpm directly (corepack was removed in Node 26)
RUN npm install -g pnpm@11.9.0

# Copy package files
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Install dependencies
RUN pnpm install --frozen-lockfile

# Copy the rest of the application
COPY . .

# Build the Vite app and compile the server
RUN pnpm run build && \
    pnpm exec tsc --project tsconfig.server.json

# Stage 2: Create data directory (distroless has no shell)
FROM node:26-slim AS prep
RUN mkdir -p /home/nonroot/data && chown -R 65532:65532 /home/nonroot

# Stage 3: Create the runtime image
FROM gcr.io/distroless/nodejs26-debian13:nonroot

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=5173
ENV VITE_BASE_URL=/

COPY --chown=nonroot:nonroot --from=build /app/dist ./dist
COPY --chown=nonroot:nonroot --from=build /app/node_modules ./node_modules
COPY --chown=nonroot:nonroot --from=build /app/package*.json ./
COPY --chown=nonroot:nonroot --from=prep /home/nonroot /home/nonroot

USER nonroot:nonroot

EXPOSE 5173

CMD ["--import", "@sentry/node/import", "dist/server/server/index.js"]
