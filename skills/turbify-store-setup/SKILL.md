---
name: turbify-store-setup
description: Install, check or fix the Turbify Store MCP server (ytimes-turbify-store-mcp) so an AI app can work with a Turbify (formerly Yahoo) store's catalog and orders. Use when the user wants to connect their Turbify store to Claude Code, Claude Desktop, ChatGPT or another MCP client, or the connection does not work.
---

# Set up the Turbify Store MCP server

Full, current instructions: https://github.com/y-times/ytimes-turbify-store-mcp#readme. Read them before giving commands or
settings; where they differ from this file, they win. Do not invent settings, menu names or commands.

## The API token

The token lets anyone change the catalog and read customers' orders.

- Never ask the user to paste the token into the chat, and never print it.
- The user enters it themselves: in the app's settings field, or by running the command in their own terminal window, not
  through you.
- Do not open or print files that hold it (`~/.claude.json`, `claude_desktop_config.json`, tunnel profiles). To check the
  setup, use `claude mcp list` or try a read.
- If the user pastes it anyway, tell them they can renew or revoke it in Store Manager under **Real-Time Links > API
  Settings**.

## Steps

1. Ask which AI app and which computer (macOS, Windows, Linux).
2. Check what they have: the store ID and an API token. Without a token, follow "Getting a token" in the README (it starts
   with applying to Turbify for a Partner ID, so it takes a while).
3. Except for the Claude Desktop extension, check `node --version`: it must be 18 or newer (https://nodejs.org).
4. Install for their app, starting read-only.
5. Test with a read, then turn read-only off only if the user wants changes.

### Claude Desktop

Download the `.mcpb` file from https://github.com/y-times/ytimes-turbify-store-mcp/releases/latest, install it under
**Settings > Extensions**, enter the store ID and token, and switch on **Read only**. Node.js is not needed.

### Claude Code

Give the user this command to run in their own terminal, after they replace the two placeholders:

```sh
claude mcp add --scope user --env TURBIFY_STORE_ID=yourstore --env TURBIFY_API_TOKEN=your-token --env TURBIFY_READ_ONLY=true --transport stdio turbify-store -- npx -y ytimes-turbify-store-mcp@latest
```

The token is then stored as plain text in `~/.claude.json`, and may stay in the terminal's history. Then they start a new
Claude Code session. To change a setting, remove the server with `claude mcp remove turbify-store --scope user` and add it
again.

### ChatGPT

It needs OpenAI's Secure MCP Tunnel. Follow the "ChatGPT" section of the README and its guide for their system.

### Other MCP clients

Use the JSON block in the README's "Other MCP clients" section. The app must be able to start a local program.

## Test

Ask for the user's item ID, then read that item with `get_items`. Do not change anything to test.

## If it does not work

- "The store ID or API token is not set": the two values did not reach the server.
- 10009 or 10010: wrong store ID or token, an expired token, or API access not granted for the store.
- 10600 to 10602: Turbify is busy or publishing; try again later. 10603: open Catalog Manager once, then try again.
- "Permission denied" at start: delete the `_npx` folder in the npm cache (`~/.npm/_npx/`).
- Claude Desktop logs: **Settings > Developer**.
- Still stuck: https://github.com/y-times/ytimes-turbify-store-mcp/issues. Remove the token and customer data from anything
  posted there.
