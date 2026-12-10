# Changelog

## Unreleased
- 2026-12-10: README links Turbify's help article on applying for a Partner ID
  (help.turbify.com/article/apply-for-an-api-partner-id, live 2026-12-10); the open issue about where to apply is closed.

## 0.2.3 - 2026-12-07
- Hint for order error 20021 ("Invalid Start Range specified"): the start is outside the store's order numbers, so
  start at an existing order. The guide gives only the message; seen live on two stores.
- README install lines, the release notes and the start-up help text use `npx -y ytimes-turbify-store-mcp@latest`, which
  asks for the newest published version at each start.

## 0.2.2 - 2026-12-07
- Corrected 0.2.1: info-type pages are not in the catalog (their type has no catalog table), so the wording about
  "info pages" is gone. The instructions and README now say what the API can reach: only the tables in the catalog and
  their items, not pages without a catalog table and not fields that exist only in the store editor.

## 0.2.1 - 2026-12-07
- Server instructions, the search_items and find_items descriptions and the search result note now say that the catalog
  holds every store object (section and info pages too; a product is an item with a price or a sale price) and that
  search results can include such pages, so the values must be checked with get_items before acting on the IDs.
  Seen live: an advanced search on a custom field plus a price range returned 57 section pages with empty values among
  243 IDs.

## 0.2.0 - 2026-12-07
- Published on npm as `ytimes-turbify-store-mcp` (account ytimes).
- Claude Desktop extension (.mcpb) attached to the GitHub Release, built by `.github/workflows/release.yml` on a version tag.
- Order API: tools get_order, list_orders, list_custom_statuses (read) and update_order, create_custom_status,
  update_custom_status (write, preview unless `apply: true`). update_order checks line numbers against the order, shows
  current and new values, e-mails the customer only with `email_customer: true`, backs the order up before applying.
  Payment API left out on purpose (it moves money).
- create_items puts items in `default-table` unless `table_id` is given: the live API refuses a create without TableId
  (10403 "tag Item"), found 2026-12-07.
- Fixed: an error message like "The input for tag Item is..." was read as a result for an item called "is".
- Order values are checked against the order XSD formats before sending (ASCII only; notes, company, e-mail, tracking,
  ship state without apostrophes, & or brackets; phone digits and -; no empty values). The live API refused a Company
  with "é" (10402) and dropped the whole update. Merchant notes take any text (UTF-8 stored fine).
- update_order confirmed live on a test order (status, item shipment, address, note), then reverted.
- Public repository https://github.com/y-times/ytimes-turbify-store-mcp: CONTRIBUTING.md, SECURITY.md (private
  vulnerability reporting), GitHub Actions CI (type check, tests, build on Windows, macOS, Linux; .mcpb pack on Linux),
  repository links in package.json and manifest.json.
- npm package name is now `ytimes-turbify-store-mcp` (also the backup folder name and the .mcpb file name).
- README: how to get a token (Partner ID, API Settings, renewal makes a new token), order notes. Settings
  TURBIFY_ORDER_URL and TURBIFY_CUSTOM_STATUS_URL for tests.

## 0.1.0 - 2026-12-07
- First version: MCP server (stdio) for the Turbify Catalog API with tools get_items, list_item_fields, search_items,
  find_items, update_items, create_items, delete_items. Writes are previews unless `apply: true`; field names checked
  against the item's live fields; backups before applied updates/deletes; read-only switch; token-expiry notice.
- Distributed as npm package (`npx -y turbify-store-mcp`) and Claude Desktop extension (`npm run mcpb`).
