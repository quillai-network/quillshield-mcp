# QuillShield MCP server: runs the published npm package @quillaudits/mcp over stdio.
# Versions are pinned so the build is reproducible.
FROM node:22.23.5-alpine

LABEL org.opencontainers.image.title="QuillShield MCP server" \
      org.opencontainers.image.description="Run QuillShield smart contract audits from Cursor, Claude or any MCP client" \
      org.opencontainers.image.source="https://github.com/quillai-network/quillshield-mcp" \
      org.opencontainers.image.licenses="MIT"

RUN npm install -g @quillaudits/mcp@0.1.0 && npm cache clean --force

USER node

# Starts without credentials and lists its tools; calls need QUILLSHIELD_API_KEY.
ENTRYPOINT ["quillshield-mcp"]
