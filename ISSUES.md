# Open issues

- Not yet sent to the live API: create_custom_status, update_custom_status (custom statuses are permanent, so no test one
  was made). update_order is confirmed live (2026-12-07, on a test order).
- Unverified: whether the live API really refuses every value the XSD pattern does (e.g. underscores in e-mail addresses;
  only Company with "é" was seen refused, 10402). The server follows the XSD.
- Not tried: installing the .mcpb through the Claude Desktop UI (the config resolution was tested with mcpb's own
  getMcpConfigForManifest), Windows and macOS runs, .mcpb on Claude Desktop for Linux (docs mention only macOS/Windows).
- Turbify Catalog API (CRM:0038100, answer 2026-12-11): a Match all search with a `price lt` condition returns blank-price
  items (section pages) even when they fail the other conditions. Turbify will not fix it in this version; a new catalog API
  is promised for 2027. Since 0.2.5 find_items corrects it (IDs of the search as asked that the same search without the
  `lt` conditions also returns). Re-test when the new API appears. Still open:
  - Tested 2026-12-12 on that one store only: the fault is on number fields (price, sale-price, ship-weight, a number
    custom field), not on text fields and not in Match any; the correction was exact on all four number fields. Other
    stores not tried. If the search without `lt` is not exact elsewhere, or the faulty search misses items, results
    would have extra or missing items.
  - Not explained: one item with price 0 and one with 0.00 in the custom number field were not returned wrongly, while
    1592 items reading 0.00 were. "Never set" versus a stored 0 is a guess.
  - `lt`/`gt` on a text field compare as text ("92" is not lt "150"), and the API does not say which fields are text.
    The tool description warns about it; the server cannot detect it.
  - A search with more than 10,000 matches (with or without the `lt` conditions) is not corrected (result marked NOT CHECKED).
  - A search with only `lt` conditions cannot be corrected: items with an empty value stay in (said in the note).
