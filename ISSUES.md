# Open issues

- Not yet sent to the live API: create_custom_status, update_custom_status (custom statuses are permanent, so no test one
  was made). update_order is confirmed live (2026-12-07, on a test order).
- Unverified: whether the live API really refuses every value the XSD pattern does (e.g. underscores in e-mail addresses;
  only Company with "é" was seen refused, 10402). The server follows the XSD. SimpleSearch with TableId (in the XSD, not
  in the guide's examples).
- Not tried: installing the .mcpb through the Claude Desktop UI (the config resolution was tested with mcpb's own
  getMcpConfigForManifest), Windows and macOS runs, .mcpb on Claude Desktop for Linux (docs mention only macOS/Windows).
- Where to apply for a Partner ID today: the 2013 guide's apipartners.store.yahoo.com is from the Yahoo days; ask Turbify.
- Not published yet. npm name `ytimes-turbify-store-mcp` (owner's choice 2026-12-07, free that day; npm login needed). No download location for the .mcpb yet.
