# QuillShield MCP server, built from this repository's source.
# Versions are pinned (images, bun.lock) so the build is reproducible.

FROM oven/bun:1.3.11-alpine AS build
WORKDIR /app
COPY package.json bun.lock tsconfig.json ./
RUN bun install --frozen-lockfile
COPY src ./src
COPY skills ./skills
RUN bun run build

FROM node:22.23.5-alpine

LABEL org.opencontainers.image.title="QuillShield MCP server" \
      org.opencontainers.image.description="Run QuillShield smart contract audits from Cursor, Claude or any MCP client" \
      org.opencontainers.image.source="https://github.com/quillai-network/quillshield-mcp" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app
COPY --from=build /app/dist/mcp.js ./mcp.js
USER node

# Starts without credentials and lists its tools; calls need QUILLSHIELD_API_KEY.
ENTRYPOINT ["node", "/app/mcp.js"]
