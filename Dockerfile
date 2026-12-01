# QuillShield MCP server: runs the published npm package over stdio.
FROM node:22-alpine
RUN npm install -g @quillaudits/mcp@0.1.0 && npm cache clean --force
USER node
ENTRYPOINT ["quillshield-mcp"]
