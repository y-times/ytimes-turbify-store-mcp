# Turbify Store MCP server (unofficial)

Lets Claude (and other AI apps that support the Model Context Protocol) read and change the product catalog and the orders
of a **Turbify store** (formerly Yahoo Store / Yahoo Merchant Solutions) through the Turbify Catalog API and Order API.

Ask things like:

- "Show me the price, sale price and availability of item `red-shirt`."
- "Find all orderable items under $5."
- "Set every item in the `summer-sale` list to 20% off." (you see a preview first)
- "Rewrite the caption of `blue-mug`, keep the HTML structure."
- "What is the status of order 10234, and where is it shipping?"
- "Mark order 10234 as shipped with UPS tracking 1Z999..." (you see a preview first)

Not made or endorsed by Turbify. Works on macOS, Windows and Linux.

## What it can do

| Tool | What it does |
|---|---|
| `get_items` | Read items by ID: standard fields, your custom fields, options, item code |
| `list_item_fields` | The fields an item's table really has, with the format each accepts |
| `search_items` | Keyword search in item ID, name and code (up to 1000 IDs per call) |
| `find_items` | Search by up to 5 conditions, like Catalog Manager's advanced search (results can include section pages, see below) |
| `update_items` | Change fields of existing items |
| `create_items` | Create new items |
| `delete_items` | Delete items |
| `get_order` | Read one order: status, shipping, addresses, buyer e-mail, lines, totals, custom fields |
| `list_orders` | Read a range of orders by number (up to 100 per call) |
| `list_custom_statuses` | List your store's own order statuses (IDs 16 and up) |
| `update_order` | Change an order's status, shipment and tracking, addresses, buyer e-mail; add merchant notes |
| `create_custom_status` | Add an order status of your own |
| `update_custom_status` | Rename or change one of your own order statuses |

That is every operation the Catalog API offers (create, update, delete, keyword search, advanced search, item details) and
every non-bulk Order API operation except payments (get and update orders, custom order statuses). The Payment API is left
out on purpose: it moves money.

The catalog holds more than products: section pages are items too (a product is an item with a price or a sale price).
Searches can return such pages: an empty value counts as "less than" any limit, so a search for a price below 50 also
finds pages without a price. Claude is told to read the found items and check their values before acting on them.

Turbify's advanced search has a fault that the server corrects: when all conditions must match and one of them is
"less than" on a number field (price, sale price, shipping weight), Turbify also returns items with an empty or zero
value that fail the other conditions (a search for one brand below $200 comes back with unrelated section pages). `find_items` runs such a search a second time without the "less than"
conditions and keeps only the items both searches return. For very large results (more than 10,000 matches) it cannot
compare; the result then says it was not checked.

The API works only on the tables in your catalog and their items. Pages whose type has no catalog table (info-type pages,
for example) and fields that exist only in the store editor are out of its reach.

**Safety built in**

- Changes are **previews first**: Claude shows you the current and new values and sends nothing until you confirm.
- Field names are checked against the item's real fields before anything is sent, and values against the API's formats.
- Before an update or delete, the items' current values are saved to a backup file on your computer (see [Backups](#backups)).
- A **read-only** switch hides the six tools that change the catalog or orders.
- An order update never e-mails the customer unless you ask for it; the preview says so when it will.
- Changes land in Catalog Manager. Shoppers see them only after you **publish** in Store Manager, as with any catalog edit.

## What you need

1. A Turbify store with Catalog Manager and API access, and its **store ID** (for example `yhst-12345678901234`, or your store's short name).
2. An **API token** (Turbify calls it a contract token). See [Getting a token](#getting-a-token).
3. Claude Desktop, Claude Code, ChatGPT (see [ChatGPT](#chatgpt)), or another MCP client. For anything other than the Claude Desktop extension:
   [Node.js](https://nodejs.org) 18 or newer.

Keep the token private: anyone who has it can change your catalog and read your orders.

### Getting a token

Turbify's *Order and Payment APIs: Getting Started Guide* (October 2013, the latest edition) describes this process:

1. **Get a Partner ID.** Everyone who uses the APIs needs one, store owners included. You apply to Turbify: see
   [Apply for an API Partner ID](https://help.turbify.com/article/apply-for-an-api-partner-id) in Turbify's help (the
   guide's `apipartners.store.yahoo.com` page dates from the Yahoo days). A developer who works for you may already have a
   Partner ID you can use.
2. In **Store Manager**, open **Real-Time Links > API Settings**, choose **Add New Partner**, enter the Partner ID and accept
   the terms of service.
3. Turbify **e-mails the token** to the address registered for that Partner ID.

One token served both the catalog and the orders on the store we tested with.

The token is valid for one year. Renew it in the same API Settings page: select it, choose *Renew Selected* (you can pick an
expiry date up to five years ahead) and *Renew*. Renewing creates a **new token**, e-mailed to the partner: put it into the
server's settings before the old one expires. You can also revoke a token there. The server tells you when 30 days or fewer
are left.
## Install

**Stuck? Ask your AI first.** Claude Code, ChatGPT, Grok or another AI assistant can help you with the installation: give
it the link to this page and tell it what computer and AI app you use. Keep your API token out of the chat. Still stuck?
[Open an issue](https://github.com/y-times/ytimes-turbify-store-mcp/issues).

### Optional: setup skill

[`skills/turbify-store-setup/SKILL.md`](skills/turbify-store-setup/SKILL.md) tells your AI assistant how to install and check
this server without asking for your token. In any AI chat, give it the link to the file. In Claude Code you can also install it
as a skill (macOS/Linux), then ask "help me set up the Turbify store server":

```sh
mkdir -p ~/.claude/skills/turbify-store-setup
curl -fsSL https://raw.githubusercontent.com/y-times/ytimes-turbify-store-mcp/main/skills/turbify-store-setup/SKILL.md \
  -o ~/.claude/skills/turbify-store-setup/SKILL.md
```

On Windows, save the file as `SKILL.md` in `.claude\skills\turbify-store-setup` in your user folder.

### Claude Desktop (recommended for most people)

1. Download `ytimes-turbify-store-mcp-<version>.mcpb` from the
   [latest release](https://github.com/y-times/ytimes-turbify-store-mcp/releases/latest).
2. In Claude Desktop open **Settings > Extensions**, choose **Install Extension...** under the developer section (or open the
   file with Claude Desktop) and pick the downloaded file.
3. Enter your **Store ID** and **API token** when asked. The token is kept in your system's secure storage
   (Keychain on macOS, Credential Manager on Windows).

Claude Desktop includes Node.js, so nothing else needs to be installed.

### Claude Code

```sh
claude mcp add --scope user --env TURBIFY_STORE_ID=yourstore --env TURBIFY_API_TOKEN=your-token --transport stdio turbify-store -- npx -y ytimes-turbify-store-mcp@latest
```

`@latest` asks for the newest published version at each start.

`--scope user` makes it available in all your projects (stored in `~/.claude.json`). For a team project you can share it in
the project's `.mcp.json` **without** the token, which each person sets in their own environment:

```json
{
  "mcpServers": {
    "turbify-store": {
      "command": "npx",
      "args": ["-y", "ytimes-turbify-store-mcp@latest"],
      "env": { "TURBIFY_STORE_ID": "yourstore", "TURBIFY_API_TOKEN": "${TURBIFY_API_TOKEN}" }
    }
  }
}
```

### Other MCP clients, or Claude Desktop without the extension

Add this to the client's MCP configuration. For Claude Desktop that is `claude_desktop_config.json`
(macOS `~/Library/Application Support/Claude/`, Windows `%APPDATA%\Claude\`, Linux `~/.config/Claude/`). Note that the token
is then stored as plain text in that file.

```json
{
  "mcpServers": {
    "turbify-store": {
      "command": "npx",
      "args": ["-y", "ytimes-turbify-store-mcp@latest"],
      "env": { "TURBIFY_STORE_ID": "yourstore", "TURBIFY_API_TOKEN": "your-token" }
    }
  }
}
```

### ChatGPT

ChatGPT cannot start a local program, so it reaches this server through OpenAI's
[Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels.md): `tunnel-client` runs on your
computer, starts the server and connects it to ChatGPT. Nothing has to be put on the internet. Tested on 2026-12-13 with a
ChatGPT Pro account, `tunnel-client` 0.0.23 on Linux: reading an item and previewing a price change work. Applying a change from
ChatGPT has not been tried yet.

**Plan:** OpenAI's [help article](https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-apps-in-chatgpt-beta)
names ChatGPT Business, Enterprise and Edu for custom MCP servers, on the web only. It does not mention Plus or Pro,
but reading worked on a Pro account when we tried it (Plus not tried).

1. In [Platform tunnel settings](https://platform.openai.com/settings/organization/tunnels) create a tunnel, include your
   ChatGPT workspace in it and copy its `tunnel_...` ID (needs the Tunnels Read, Manage and Use permissions).
2. Create a runtime [API key](https://platform.openai.com/settings/organization/api-keys) for `tunnel-client`.
3. Install `tunnel-client` from its [latest release](https://github.com/openai/tunnel-client/releases/latest). You also
   need [Node.js](https://nodejs.org) 18 or newer.
4. Start it (macOS/Linux shell):

   ```sh
   export CONTROL_PLANE_API_KEY="your-openai-runtime-key"
   export TURBIFY_STORE_ID="yourstore"
   export TURBIFY_API_TOKEN="your-token"
   export TURBIFY_READ_ONLY=true

   tunnel-client init --sample sample_mcp_stdio_local --profile turbify-store \
     --tunnel-id tunnel_... \
     --mcp-command "npx -y ytimes-turbify-store-mcp@latest"
   tunnel-client doctor --profile turbify-store --explain
   tunnel-client run --profile turbify-store
   ```

5. In ChatGPT open [Plugins](https://chatgpt.com/plugins), press **+**, choose **Add custom MCP server**, set
   **Connection** to **Tunnel** and pick your tunnel. The server has no sign-in of its own, so choose no authentication
   instead of OAuth. Accept the risk notice and press **Create as a plugin**.

The same steps in detail, with screenshots and how to start the tunnel at login (clone or download the repository and open
the file in a browser): [Linux](docs/chatgpt/linux-setup.html), [macOS](docs/chatgpt/mac-setup.html), [Windows](docs/chatgpt/windows-setup.html).
The macOS and Windows guides have not been tried on those systems yet.

Good to know:

- ChatGPT reaches the store only while `tunnel-client run` is running.
- If ChatGPT reports that the store ID or token is not set, the `TURBIFY_*` variables did not reach the server (OpenAI's
  documentation does not say which variables the server process gets).
- Remove `TURBIFY_READ_ONLY` once reading works, if ChatGPT should make changes.
- What ChatGPT reads, orders with customer data included, goes to OpenAI.
- For several stores, make one tunnel and one profile per store.

### Several stores

Add the server once per store with a different name (`turbify-store-a`, `turbify-store-b`) and that store's ID and token.

## Settings

| Environment variable | Claude Desktop setting | Meaning |
|---|---|---|
| `TURBIFY_STORE_ID` | Store ID | Required. |
| `TURBIFY_API_TOKEN` | API token | Required. Never logged or shown; previews show `***`. |
| `TURBIFY_READ_ONLY` | Read only | `true` hides the six tools that change something (`update_items`, `create_items`, `delete_items`, `update_order`, `create_custom_status`, `update_custom_status`). |
| `TURBIFY_BACKUP_DIR` | | Folder for backups (default below). |

## Backups

Before an applied item update or delete, or an order update, the current values are written to a JSON
file (order backups hold customer data; the files are readable by your user account only):

- Windows: `%LOCALAPPDATA%\ytimes-turbify-store-mcp\backups`
- macOS: `~/Library/Application Support/ytimes-turbify-store-mcp/backups`
- Linux: `~/.local/state/ytimes-turbify-store-mcp/backups`

The result of each change names the file. To undo, ask Claude to restore the values from that file (an update; a deleted
item is re-created). Merchant notes are added to an order, not replaced, so they cannot be taken back.

## Good to know

- **Publishing**: the API changes Catalog Manager only. Publish in Store Manager to put changes on the live site.
- **Options** (sizes, colors) and option-specific item codes are replaced as a whole list: Claude reads the current list, edits it
  and sends it back complete.
- **Special characters (catalog)**: the Catalog API requires non-ASCII characters (é, ©, emoji) to be sent as HTML entities; the server does that
  automatically. Catalog Manager then shows them as codes like `&#233;`, while your store pages show the characters.
- **HTML** is fine in any text field (captions, custom fields).
- **Busy errors**: while the Store Editor is publishing or Catalog Manager is busy, the API refuses calls (errors 10600-10602).
  Error 10603 ("unable to connect to the Catalog Manager") has cleared before after opening Catalog Manager once in the Store
  Control Panel. Claude reports these with what to do; try again a little later.
- **Search** returns item IDs only (up to 1000 per call); Claude then reads the items it needs.
- **Less than / greater than** compare numbers only on number fields. On a text field they compare as text, also when your
  custom text field holds numbers: 92 is then not "less than" 150.
- **New items** go into Catalog Manager's standard table, `default-table`, unless you name another table. The API refuses a
  new item without a table.
- **Sale price** accepts an amount or a percentage like `10%`; Turbify stores the computed amount.
- **Orders contain your customers' personal data.** Claude sees what it reads; read only what you need (for lists the server
  reads status, shipping and totals unless you ask for more).
- **Order lookups** go by order number (`10234` or `yourstore-10234`) or a range of numbers; the API has no search by
  customer, date or "latest orders".
- **Order statuses**: Turbify's own (0-5, plus 6-8 that follow from the shipment) and your custom ones (16 and up). Every
  status change needs a note. Custom statuses cannot be deleted through the API.
- **Order text formats**: the Order API takes only plain ASCII in order fields: no accents (write `Zurich`, not `Zürich`); status notes,
  company, e-mail, tracking and shipping state also no apostrophes, underscores, `&` or brackets; phone numbers digits and `-`
  only. The server checks this before sending, because Turbify refuses the whole update otherwise. Merchant notes take any text.
- **No clearing**: an order field cannot be emptied through the API, and a tracking number cannot be removed (`clear` removes
  only the shipment state).
- **Shipment**: shipper is one of UPS, USPS, FedEx, Airborne or DHL, or leave it out. Tracking can be set for the whole order
  or per order line (not both); a one-line order takes the whole-order form only.

## Troubleshooting

- *"The store ID or API token is not set"*: enter both in the extension settings, or set the environment variables.
- *10009 Authorization required / 10010 Access denied*: wrong store ID or token, an expired token, or API access was not
  granted for this store.
- Claude Desktop logs: Settings > Developer, or the `mcp*.log` files in Claude's log folder.
- Still stuck, or found a bug: [open an issue](https://github.com/y-times/ytimes-turbify-store-mcp/issues) (never paste your token or
  customer data). Security problems: see [SECURITY.md](SECURITY.md).

## For developers

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Tests need Node.js 22 or newer.

```sh
npm install
npm test            # end-to-end tests against a local mock of the API (never the live store)
npm run typecheck
npm run build       # dist/index.js: one bundled file, no runtime dependencies
npm run mcpb        # build/ytimes-turbify-store-mcp-<version>.mcpb for Claude Desktop
```

`TURBIFY_CATALOG_URL`, `TURBIFY_CATALOG_QUERY_URL`, `TURBIFY_ORDER_URL` and `TURBIFY_CUSTOM_STATUS_URL` override the API
endpoints (tests). The live endpoints are `https://catalog.store.turbifyapis.io/V1/Catalog`, `.../V1/CatalogQuery`,
`https://order.store.turbifyapis.io/V1/order` and `.../V1/customorderstatus`; the 2013 API guide's `yahooapis.com` hosts are
outdated.

## License

MIT. Turbify is a trademark of its owner; this project is independent.
