# ytimes-turbify-store-mcp

MCP server (Node.js/TypeScript, stdio) for the Turbify Catalog API and Order API (no Payment API: it moves money), for a
general audience (merchants, agencies), not tied to one store. Maintainer: Y-Times. Private maintainer notes (live test store,
local paths) are in `CLAUDE.local.md`, which is git-ignored: read it if it exists.

## Layout
- `src/fields.ts` standard fields in XSD order + formats; `src/xml.ts` value encoding + reply parsing; `src/api.ts` transport,
  error hints, reply readers; `src/items.ts` Item XML builder; `src/catalog.ts` catalog operations;
  `src/orders.ts` order + custom-status operations; `src/backup.ts` backup files; `src/server.ts` MCP tools;
  `src/index.ts` entry; `src/config.ts` env + backup folder.
- `test/server.test.ts` (catalog), `test/orders.test.ts` (orders): MCP client <-> server in memory <-> local HTTP mock of the API. `npm test`. Never the live API.
- `manifest.json` (MCPB 0.3) + `scripts/pack-mcpb.mjs` -> `build/*.mcpb`. Versions: package.json, manifest.json,
  src/server.ts SERVER_VERSION, VERSION must match (pack script checks manifest vs package).
- Public repo github.com/y-times/ytimes-turbify-store-mcp (MIT, outside contributions by pull request). CI:
  `.github/workflows/ci.yml` (mock tests only; never add a token or live test to CI). CONTRIBUTING.md holds the contributor rules.
- npm: package `ytimes-turbify-store-mcp`, account `ytimes`, first published 2026-12-07 (0.2.0). Release: bump the four versions,
  commit, push, `npm publish --access public` (prepublishOnly runs typecheck, tests, build), then `git tag vX.Y.Z && git push
  origin vX.Y.Z`: `.github/workflows/release.yml` checks tag = version, tests, builds the .mcpb and creates the GitHub Release
  with it attached (notes = that version's CHANGELOG section). The account's 2FA is a passkey (npm
  allows no new authenticator-app setups since late 2025), so the maintainer runs publish and approves the printed
  `npmjs.com/auth/cli/...` link, e.g. on the phone. npm then answers "being processed" (HTTP 202) and shows a placeholder
  version `0.0.0-stage` for a few minutes before the real version appears (seen 2026-12-07). Claude's shell has no TTY, so
  `npm publish` run there fails with EOTP instead of printing the passkey link (seen 2026-12-10): the maintainer runs it in
  a terminal. Syncthing can drop exec bits in node_modules: TypeScript 7's native compiler
  (`node_modules/@typescript/typescript-linux-x64/lib/tsc`) then fails with EACCES and blocks prepublishOnly; `chmod +x` it
  (seen 2026-12-10). `npm publish` ending in E404 "Not Found - PUT .../ytimes-turbify-store-mcp" after a clean build means
  the machine's npm login is no longer valid, not a missing package: `npm whoami` then gives 401. Run `npm login`
  (passkey link), check `npm whoami` prints `ytimes`, publish again (seen 2026-12-12; why the login from 12-07 had
  stopped working is unknown). Trusted publishing from GitHub
  Actions is the npm-recommended next step (not set up).
- Product page: https://www.ytimes.com/ai-store-assistant-for-turbify.html ("AI Store Assistant for Turbify"; the price there is
  the optional setup service, the tool is free). Its download links point to this repo's README.
- Source imports use `.ts` extensions (Node 22 type stripping runs tests directly; esbuild bundles `dist/index.js`).
  Only erasable TypeScript syntax (no enums/namespaces).

## Contract facts (with dates)
- Source: Turbify's Catalog API guide + XSD (Jan 2013), Order/Payment API guide (Oct 2013) + order XSD (Sep 2013), read
  2026-12-07 (not in this repo).
- Live hosts `https://catalog.store.turbifyapis.io/V1/Catalog`, `/V1/CatalogQuery`, `https://order.store.turbifyapis.io/V1/order`,
  `/V1/customorderstatus` (live use 2026-12-07; the guides' yahooapis.com hosts are wrong). One token served catalog and orders.
- Confirmed live on a test store, 2026-12-07: get (all), simple search, advanced search (id eq; price lt + orderable eq 1 with
  paging: Records/TotalRecordsCount), update of a standard field (Abstract) and a custom field with entities/emoji/HTML (40000,
  read back as entity text), clearing catalog fields with empty values (40000).
- Confirmed live 2026-12-07 with temporary items: create needs `TableId` (without it 10403 "The input for tag Item is...";
  `default-table` works), delete 50000, OptionList + Code/ItemCodeList (options come back alphabetically), SalePrice `10%`
  stored as the computed amount (0.90 of 1.00).
- Orders confirmed live 2026-12-07: get order (all), CountedRange, custom status get (unused ID gives 30004). Countries come
  back like `US United States`. update_order on a test order: a custom status replaces the status (6 Partially -> 7 Fully
  Shipped follows from line shipments), item shipment, ShipTo Address2, MerchantNotes with UTF-8 "Café" (stored and read back
  intact). Reply ProcessingStatus "All OK". The order XSD value patterns are enforced: Company "API Test Café" -> 10402
  "Company needs to be specified in correct format", whole update dropped. Values can't be empty, so order fields can't be
  cleared; ship_state "clear" clears the state but NOT the tracking number. Custom-status writes NOT sent live (permanent).
- Order range error 20021 "Invalid Start Range specified" (guide: message only): comes when the start is outside the
  store's order numbers. Live 2026-12-07, status only: start 0, 1, 100 and 99999999 gave 20021 (interval and counted); start at an
  existing order worked, also with an end 99 above it. A missing number between existing orders as start, and 20026/20028 (end range), not tried.
- SimpleSearch with TableId filters by table (an existing item is found with its table, nothing with a made-up table;
  live 2026-12-07). The API never reports an item's table, so this is the way to find it.
- The catalog holds more than products: section pages are items too; a product is just an object with a price or a sale
  price. The API works only on tables that are in the catalog and their items: info-type pages have no catalog table, so
  the API cannot touch them, and editor-only fields (not in the catalog tables) cannot be edited (maintainer, 2026-12-07;
  0.2.1 wrongly said info pages are catalog items, fixed in 0.2.2). Seen live the same day on a second store: an advanced search with
  custom-field eq X + price gt 99.99 + price lt 200.01 + orderable eq 1 returned 243 IDs, 57 of them section pages with
  empty price and empty custom-field (Orderable reads "Yes" on them). Narrowed down the same day (same store, values read back):
  alone, `custom-field eq X` gives 483 (all X, no pages) and `price gt 99.99` 1598 (no pages seen in the first 1000);
  `price lt 200.01` alone gives 2124 including pages with an empty price. In pairs with Match all: X + price gt = 444
  (exact), X + orderable = 483 (exact), but X + price lt = 691 where the values give 225 (more than X alone, so
  not an AND), and price gt + price lt = 1304 including empty-price pages. So `price lt` matches an empty price, and such
  an item then comes back even when it fails `custom-field eq` or `price gt`; `orderable eq 1` still filtered them (only
  Orderable Yes pages in the 4-condition result). The 186 real matches were exact: none missing, none extra. Reported to
  Turbify (CRM:0038100, 2026-12-07 to 12-11). Their final answer (Phil, Turbify Support, relaying Adam): "null is 0, 0 is lt 200.01";
  the catalog/API is made for products, blank-price non-products are not a bug, will NOT be fixed in this catalog/API version;
  next milestone is the new catalog API "next year" (no date). Their earlier suggested workaround (add `price gt 0` to any `lt`)
  does NOT work (tested 2026-12-08, same store: X + price gt 0 + price lt 200.01 = 691, expected 225). Their null-as-0 reading also
  does not explain why blank items pass `custom-field eq` and `price gt` inside a Match all that has an `lt`. So the API's
  own result of a Match all search containing `lt` cannot be trusted.
- Fix in find_items since 0.2.5 (decided 2026-12-12): for Match all with at least one `lt` and at least one other
  condition, the search is run as asked and again without the `lt` conditions, both read to the end (1000 IDs per call),
  and only IDs in both are returned; start/end count in that list. It rests on the two facts above: the search without
  `lt` is exact and the faulty one misses nothing. Rejected: reading items back and re-checking values in code (many
  calls, and it would have to imitate Turbify's eq/cn/yes-no rules). More than 10,000 matches in either search
  (`MAX_CHECK_RECORDS`): no comparison, the API's own result with `checked: false` and a NOT CHECKED note. Only-`lt`
  searches and Match any are sent once, unchanged. Live check 2026-12-12, same store, searches only: X + price lt 200.01
  = 224 (API alone 690), with price gt 99.99 and orderable eq 1 added = 185 (API alone 242, 57 removed = the 57 pages).
  One less than on 2026-12-08 (225/691, 186/243) because the catalog changed: X alone is now 482 (was 483) and
  X + price gt 99.99 is 443 (was 444).
- Other fields and Match any, live 2026-12-12, same store (searches, plus item reads to compare the values; X = 482 items):
  - Number fields show the same fault. X + `sale-price lt 100` = 2856 (2378 outside X), X + `ship-weight lt 1` = 2432
    (2017 outside X), X + a number-type custom field `lt 4.5` = 1855 (1592 outside X). The outside items hold an empty
    value (sale-price, ship-weight: sample of 100 each; price: all 466) or 0.00 (the custom number field: all 1592; it
    reads 0.00 on pages that never set it). Not every 0 item comes back: one item with price 0 and one with 0.00 in the
    custom field were correctly left out, so the trigger may be "never set" rather than 0 (not proven).
  - The intersection was exact for all four number fields: equal to the X items whose value is below the limit or empty
    (224, 478, 415, 263), none missing, none extra. Empty counts as below also for items that do match X.
  - Text fields show no fault: X + `lt` on two custom text fields and X + `name lt B` returned nothing outside X. An empty
    text value still counts as below the limit for X items.
  - `lt`/`gt` on a text field compare as text, also when it holds numbers: custom text field `lt 150` left out the X items
    with 92 and 94, `lt 15` returned 108 to 148, `gt 90` returned only 92 and 94. The API does not report a field's type.
  - Match any is correct: eight searches (X with price lt, price gt, sale-price lt, custom number lt, orderable eq, name
    cn; price gt 500 with price lt 20; three conditions) each equalled the union of the single searches exactly.
- Token process: order guide sections 3-4 (Partner ID, Add New Partner, token e-mailed, renewal makes a NEW token).
- Live replies are pretty-printed (whitespace text between elements) and pad some values (`<Price>10.00 </Price>`):
  non-text fields are trimmed, text fields kept as is.
- Replies decode with fast-xml-parser `htmlEntities: true` (one pass; test "reply parsing decodes entities exactly once").
- 10603 is not in the guide; opening Catalog Manager once fixed it (seen 2026-11-30).
- npx and new versions (npm 10.9.3, seen 2026-12-07, with 0.2.0 already in the npx cache): both `npx -y <package>@latest`
  and the bare `npx -y <package>` ran the new 0.2.2 (each made a new cache folder; the old 0.2.0 folder stayed). So the
  bare form did NOT stick to the cached copy here; whether older npm versions do is unverified. The README install lines
  use `@latest` to state the intent.
- Claude Code / Desktop install syntax checked against code.claude.com/docs/en/mcp and modelcontextprotocol.io on 2026-12-07.

## Rules
- Writes stay preview-by-default; never weaken the field check or the backup-before-write.
- Never log the token; diagnostics go to stderr (stdout is the protocol).
- Live tests only on a store you are allowed to change, on test items and test orders (see CLAUDE.local.md for the maintainer's).
- Order data is customer PII: redact it in any output kept outside the conversation.
