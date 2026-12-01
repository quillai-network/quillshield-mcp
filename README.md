# QuillShield MCP server

Run [QuillShield](https://www.quillaudits.com/quillshield/) smart contract audits from Cursor, Claude Desktop or any MCP client: list projects and audits, read findings and reports, get a quote and pay it from your prepaid wallet.

- npm: [`@quillaudits/mcp`](https://www.npmjs.com/package/@quillaudits/mcp)
- MCP Registry: `com.quillaudits/mcp`
- Guide: [MCP for Cursor and Claude](https://www.quillaudits.com/quillshield/developers/mcp-for-cursor-and-claude)

This repository holds the listing files (this README, a Dockerfile and `glama.json`). The server itself is the npm package.

## Setup

1. Create an API key in the QuillShield dashboard: **Settings → API keys**.
2. Add the server to your MCP client config:

```json
{
  "mcpServers": {
    "quillaudits": {
      "command": "npx",
      "args": ["-y", "@quillaudits/mcp"],
      "env": {
        "QUILLSHIELD_API_KEY": "qs_live_YOUR_KEY",
        "QUILLSHIELD_API_URL": "https://api-production-7027.up.railway.app"
      }
    }
  }
}
```

Requires Node.js 18+. Cards are never charged from the agent: paid steps use your prepaid wallet, and when it doesn't cover a quote the tools point you to **Billing → Top up**.

## Environment

| Variable | Required | Default |
|---|---|---|
| `QUILLSHIELD_API_KEY` | Yes | — |
| `QUILLSHIELD_API_URL` | No | `https://api-production-7027.up.railway.app` |
| `QUILLSHIELD_ORG_ID` | No | The key's organization |

## Tools

| Tool | What it does |
|---|---|
| `list_projects`, `list_versions` | Projects and their versions |
| `list_audits`, `get_audit`, `watch_audit` | Audit jobs and their progress |
| `list_findings`, `get_report` | Findings and the audit report |
| `get_wallet` | Prepaid wallet balance |
| `create_quote`, `get_quote`, `apply_coupon`, `remove_coupon` | Price an audit, with coupons |
| `pay_quote`, `start_audit`, `submit_audit` | Pay from the wallet and start an audit |
| `list_orders`, `get_order` | Payment history |
| `cancel_audit` | Cancel a running audit |

## Docker

```bash
docker build -t quillshield-mcp .
docker run -i --rm -e QUILLSHIELD_API_KEY=qs_live_YOUR_KEY quillshield-mcp
```

## License

The `@quillaudits/mcp` package is MIT-licensed.
