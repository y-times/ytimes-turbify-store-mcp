import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { StoreApi } from './api.ts';
import { Catalog } from './catalog.ts';
import { Orders, INCLUDE_VALUES, SHIPPERS } from './orders.ts';
import { InputError } from './fields.ts';
import type { Config } from './config.ts';

export const SERVER_NAME = 'ytimes-turbify-store-mcp';
export const SERVER_VERSION = '0.2.5';

const INSTRUCTIONS = `Reads and changes the product catalog and the orders of one Turbify (formerly Yahoo) store through the Turbify Catalog and Order APIs.
Catalog rules:
- Read before you write: get_items shows current values; list_item_fields shows which fields an item's table really has (stores add their own custom fields).
- The catalog holds the store's catalog tables and their items, and not only products: section pages are items too. A product is an item with a price or a sale price.
- The API reaches only what is in those tables. Pages whose type has no catalog table (info-type pages, for example) and fields that exist only in the store editor cannot be read or changed here: say so instead of trying.
- search_items and find_items can return such non-product pages: in a search an empty value counts as below an lt limit, and a section page has an empty price. Turbify's Match all search with an lt condition on a number field also returns items whose value is empty or 0 when they fail the other conditions; find_items removes those itself (it runs the search a second time without the lt conditions) and says so in the result's note. When the note says NOT CHECKED, and before any bulk change, read the results with get_items and keep only the items whose values really match.
- update_items, create_items and delete_items return a PREVIEW by default and send nothing. Show the user the preview, ask, and only then call again with apply: true. Approval of one change does not cover the next.
- Options (OptionList) and option codes replace the whole list: read the current list, edit it, send the full list.
- Write prices exactly as the user gives them; never round or convert currency.
- Non-ASCII characters are sent as HTML entities automatically (the API requires it); values containing < are sent as HTML. Catalog Manager then shows entities like &#233;, the store pages show the characters.
- Changes land in Catalog Manager; the merchant must publish in Store Manager before shoppers see them. The API cannot publish.
- Applied updates and deletes save the items' previous values to a backup file (path in the result) for undo.
- Errors 10600/10601/10602/10603 are temporary (busy, publishing, Catalog Manager unreachable): follow the hint and try later; 10602 may mean the request was queued, so read the items before re-sending.
Order rules:
- Orders hold customer data: show only what the user asks for.
- update_order, create_custom_status and update_custom_status return a PREVIEW by default. Ask the user before apply: true, every time.
- email_customer: true makes Turbify e-mail the buyer about the shipment. Never set it unless the user asked for the customer to be notified.
- A status change needs a note. Statuses 6-8 (shipped, tracked) cannot be set directly: set the shipment's ship_state "shipped" (with tracking) instead.
- Custom statuses cannot be deleted; set in_use false to retire one.
- Order fields accept only plain ASCII (no accents; notes, company and e-mail also no apostrophes, & or brackets; phone digits and -). The server refuses other values before sending; suggest an ASCII spelling and ask. merchant_note takes any text.
- A field cannot be emptied, and a tracking number cannot be removed (ship_state "clear" clears only the shipment state).
- There is no "latest orders" call: list_orders needs a starting order number (order IDs look like <store>-<number>).`;

const idList = z.array(z.string()).min(1).describe('Item IDs (letters, digits and -), e.g. ["red-shirt", "blue-shirt"]');
const optionSchema = z.object({ name: z.string().describe('Option name, e.g. "Size"'), values: z.array(z.string()).min(1).max(50).describe('Choices in order, e.g. ["S","M","L"]') });
const codeSchema = z.union([
  z.string(),
  z.object({
    value: z.string().optional().describe('The item code'),
    option_codes: z.array(z.object({
      code: z.string().describe('Code for this option combination'),
      options: z.array(z.object({ name: z.string(), value: z.string() })).min(1).describe('The option choices this code applies to, e.g. [{"name":"Size","value":"L"}]'),
    })).max(50).optional(),
  }),
]).describe('Item code; text, or {value, option_codes} for codes per option combination (replaces all option codes)');
const itemSchema = z.object({
  id: z.string().describe('Item ID'),
  fields: z.record(z.string(), z.string()).optional().describe('Standard fields by API name or Catalog Manager name, e.g. {"Name":"Red shirt","Price":"19.99","SalePrice":"NIL","Availability":"IN_STOCK","Orderable":"yes","Caption":"<p>HTML ok</p>"}. Formats: list_item_fields.'),
  custom: z.record(z.string(), z.string()).optional().describe('Custom fields of the store\'s table, e.g. {"sub-headline":"..."}'),
  options: z.array(optionSchema).min(1).max(50).optional().describe('The FULL option list (replaces all options)'),
  code: codeSchema.optional(),
});

type Result = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

export function createServer(cfg: Config): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
  const api = cfg.problem ? undefined : new StoreApi({
    storeId: cfg.storeId, token: cfg.token, catalogUrl: cfg.catalogUrl, queryUrl: cfg.queryUrl, orderUrl: cfg.orderUrl, customStatusUrl: cfg.customStatusUrl,
  });
  const cat = api && new Catalog(api, { backupDir: cfg.backupDir });
  const ord = api && new Orders(api, { backupDir: cfg.backupDir });

  const run = (fn: (c: Catalog) => Promise<Record<string, unknown>>) => guard(() => fn(cat as Catalog));
  const runOrders = (fn: (o: Orders) => Promise<Record<string, unknown>>) => guard(() => fn(ord as Orders));
  const guard = async (fn: () => Promise<Record<string, unknown>>): Promise<Result> => {
    if (!api) return reply({ ok: false, error: cfg.problem }, true);
    try {
      const r = await fn();
      return reply(r, r.ok === false);
    } catch (e) {
      if (e instanceof InputError) return reply({ ok: false, input_error: e.message, note: 'Nothing was sent.' }, true);
      return reply({ ok: false, error: 'Unexpected error: ' + (e instanceof Error ? e.message : String(e)) }, true);
    }
  };

  server.registerTool('get_items', {
    title: 'Get catalog items',
    description: 'Read items by ID: all their fields (standard fields, custom fields under "custom", OptionList, Code). Any number of IDs.',
    inputSchema: {
      ids: idList,
      attributes: z.enum(['all', 'mandatory', 'store', 'shopping', 'custom']).default('all').describe('Field group to read; "all" returns every field of the item\'s table'),
      fields: z.array(z.string()).optional().describe('Return only these fields (standard or custom names), e.g. ["Name","Price","sub-headline"]'),
      max_value_length: z.number().int().min(0).default(2000).describe('Cut longer values (captions can be very long); 0 = full values'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, (a) => run((c) => c.getItems(a.ids, a.attributes, a.fields, a.max_value_length)));

  server.registerTool('list_item_fields', {
    title: 'List an item\'s fields',
    description: 'The fields an item really has (its table decides), read live, with the format each standard field accepts. Use before writing to fields you have not seen.',
    inputSchema: { id: z.string().describe('An item ID') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, (a) => run((c) => c.listItemFields(a.id)));

  server.registerTool('search_items', {
    title: 'Search items by keyword',
    description: 'Keyword search ("contains") in item ID, name and code only. Returns item IDs (up to 1000 per call) and the total count. '
      + 'The catalog also holds section pages (items without a price or sale price), so results are not only products.',
    inputSchema: {
      keyword: z.string().min(1),
      table_id: z.string().optional().describe('Only items of this table'),
      start: z.number().int().min(1).optional().describe('First record (default 1)'),
      end: z.number().int().min(1).optional().describe('Last record (default start + 999)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, (a) => run((c) => c.searchItems(a.keyword, a.start, a.end, a.table_id)));

  server.registerTool('find_items', {
    title: 'Find items by conditions',
    description: 'Advanced search with 1 to 5 conditions, like Catalog Manager\'s advanced search. Returns item IDs (up to 1000 per call) and the total count. '
      + 'Attributes use Catalog Manager names (name, code, price, sale-price, availability, orderable, taxable, caption, or a custom field name). '
      + 'Operators: eq (exact), cn (contains), lt, gt. Yes/no fields: eq with 0 or 1. Choice fields (availability, gender, condition...): eq only. '
      + 'lt and gt compare as numbers on number fields (price, sale-price, ship-weight, number-type custom fields) and as text on text fields, also when a text custom field holds numbers ("92" is not lt "150"). '
      + 'Turbify\'s Match all search with an lt condition on a number field returns items whose value is empty or 0 even when they fail the other conditions, so the server runs such a search twice '
      + '(as asked and without the lt conditions) and returns only the IDs in both; start and end then count in that corrected list, and the note says how many IDs were removed, or NOT CHECKED when a search was too large to compare. '
      + 'An empty value still counts as below an lt limit, and results can include section pages (items without a price or sale price): check the values with get_items before acting on the IDs.',
    inputSchema: {
      criteria: z.array(z.object({
        attribute: z.string(),
        operator: z.enum(['eq', 'cn', 'lt', 'gt']),
        value: z.string(),
      })).min(1).max(5),
      match: z.enum(['all', 'any']).default('all').describe('all = every condition (AND), any = at least one (OR)'),
      table_id: z.string().optional().describe('Only items of this table'),
      start: z.number().int().min(1).optional().describe('First record (default 1)'),
      end: z.number().int().min(1).optional().describe('Last record (default start + 999)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, (a) => run((c) => c.findItems(a.criteria, a.match, a.table_id, a.start, a.end)));

  const includeSchema = z.array(z.enum(INCLUDE_VALUES)).optional();
  const orderId = z.string().describe('Order number, e.g. "13966" or "mystore-13966"');

  server.registerTool('get_order', {
    title: 'Get an order',
    description: 'Read one order: statuses, shipment, ship-to/bill-to, buyer e-mail, items, totals, notes, custom checkout fields. Contains customer data.',
    inputSchema: { order_id: orderId, include: includeSchema.describe('Parts to read (default all): ' + INCLUDE_VALUES.join(', ')) },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, (a) => runOrders((o) => o.getOrder(a.order_id, a.include ?? ['all'])));

  server.registerTool('list_orders', {
    title: 'List a range of orders',
    description: 'Read up to 100 orders by number: from start to end, or start plus count. Order numbers without an order are skipped. Replies are capped at 100 KB, so ask for few parts on big ranges.',
    inputSchema: {
      start: z.number().int().min(0).describe('First order number'),
      end: z.number().int().min(0).optional().describe('Last order number (or give count)'),
      count: z.number().int().min(1).max(100).optional().describe('How many orders from start (or give end)'),
      include: z.array(z.enum(['all', 'status', 'shipmentinfo', 'shiptoinfo', 'billtoinfo', 'buyeremail', 'ordertotals'])).optional().describe('Parts to read (default status, shipmentinfo, ordertotals)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, (a) => runOrders((o) => o.listOrders(a.start, a.end, a.count, a.include ?? ['status', 'shipmentinfo', 'ordertotals'])));

  server.registerTool('list_custom_statuses', {
    title: 'List custom order statuses',
    description: 'The store\'s own order statuses (IDs 16-112) with code, message to the buyer, whether in use. Without status_ids it checks from 16 upward.',
    inputSchema: { status_ids: z.array(z.number().int().min(16).max(112)).optional() },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, (a) => runOrders((o) => o.listCustomStatuses(a.status_ids)));

  if (cfg.readOnly) return server;

  server.registerTool('update_items', {
    title: 'Update catalog items',
    description: 'Change fields of existing items (only the fields given). PREVIEW unless apply is true: the preview shows current and new values and sends nothing. '
      + 'Field names are checked against each item\'s live fields. Applied changes are backed up first and must be published by the merchant.',
    inputSchema: {
      items: z.array(itemSchema).min(1),
      apply: z.boolean().default(false).describe('true = send the change. Only after the user confirmed the preview.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  }, (a) => run((c) => c.writeItems('update', a.items, a.apply)));

  server.registerTool('create_items', {
    title: 'Create catalog items',
    description: 'Create new items. Each needs fields Name, Price, Orderable and Taxable (plus whatever else the table requires). PREVIEW unless apply is true. '
      + 'Pass like_item (an existing item of the same table) to check field names first; table_id picks the table.',
    inputSchema: {
      items: z.array(itemSchema).min(1),
      table_id: z.string().optional().describe('Catalog table ID for the new items (Catalog Manager > Manage Tables). Default "default-table", Turbify\'s standard table; the API requires a table.'),
      like_item: z.string().optional().describe('Existing item of the same table, used to check field names'),
      apply: z.boolean().default(false).describe('true = create. Only after the user confirmed the preview.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, (a) => run((c) => c.writeItems('create', a.items, a.apply, a.table_id, a.like_item)));

  server.registerTool('delete_items', {
    title: 'Delete catalog items',
    description: 'Delete items permanently (their pages and links break). PREVIEW unless apply is true. Applied deletes save the items to a backup file first.',
    inputSchema: {
      ids: idList,
      apply: z.boolean().default(false).describe('true = delete. Only after the user confirmed these IDs.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  }, (a) => run((c) => c.deleteItems(a.ids, a.apply)));

  const shipmentFields = {
    ship_state: z.string().describe('"shipped" marks it shipped, "clear" removes the shipment state, any other text is your own shipping state'),
    tracking_number: z.string().optional(),
    shipper: z.string().optional().describe('Carrier: ' + SHIPPERS.join(', ') + ' (the only values the API accepts; leave out for others)'),
    email_customer: z.boolean().optional().describe('true = Turbify e-mails the buyer about this shipment. Only if the user asked for it.'),
  };
  const party = z.object({
    first_name: z.string().optional(), last_name: z.string().optional(), phone_number: z.string().optional().describe('digits and - only'),
    company: z.string().optional(), email: z.string().optional(),
    address1: z.string().optional(), address2: z.string().optional(), city: z.string().optional(), country: z.string().optional(),
    state: z.string().optional(), zip: z.string().optional(),
  }).describe('Only the fields to change');

  server.registerTool('update_order', {
    title: 'Update an order',
    description: 'Change an order: status (with a required note), shipment state and tracking for the whole order or per item line, ship-to/bill-to details, buyer e-mail, or add a merchant note. '
      + 'PREVIEW unless apply is true; the preview shows current values. The order is backed up before an applied change.',
    inputSchema: {
      order_id: orderId,
      status: z.object({ id: z.number().int().describe('0 OK, 1 Fraudulent, 2 Cancelled, 3 Returned, 4 On Hold, 5 Pending Review, or a custom status 16-112'), note: z.string().describe('Reason (required)') }).optional(),
      shipment: z.object(shipmentFields).optional().describe('Shipment of the whole order (required form for one-item orders)'),
      item_shipments: z.array(z.object({ line_number: z.number().int().min(0).describe('Item line, counted from 0 (see get_order items)'), ...shipmentFields })).optional().describe('Shipment per item line (orders with 2+ lines); not together with shipment'),
      ship_to: party.optional(),
      bill_to: party.optional(),
      buyer_email: z.string().optional(),
      merchant_note: z.string().optional().describe('Text added to the order\'s merchant notes'),
      apply: z.boolean().default(false).describe('true = send. Only after the user confirmed the preview.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  }, ({ apply, ...input }) => runOrders((o) => o.updateOrder(input, apply)));

  const statusFields = {
    code: z.string().optional().describe('Short name of the status, e.g. "Backordered"'),
    message_to_buyer: z.string().optional().describe('Message shown to the buyer for orders with this status'),
    include_in_stats: z.boolean().optional().describe('Count orders with this status in the store statistics'),
    in_use: z.boolean().optional().describe('Whether orders can be marked with it (false retires it)'),
  };
  server.registerTool('create_custom_status', {
    title: 'Create a custom order status',
    description: 'Add a store-specific order status (all four fields required). Statuses cannot be deleted afterwards, only retired. PREVIEW unless apply is true.',
    inputSchema: { ...statusFields, apply: z.boolean().default(false) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, ({ apply, ...input }) => runOrders((o) => o.writeCustomStatus('create', input, apply)));

  server.registerTool('update_custom_status', {
    title: 'Update a custom order status',
    description: 'Change a custom status (code, message to the buyer, statistics, in use). PREVIEW unless apply is true.',
    inputSchema: { status_id: z.number().int().min(16).max(112), ...statusFields, apply: z.boolean().default(false) },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  }, ({ apply, ...input }) => runOrders((o) => o.writeCustomStatus('update', input, apply)));

  return server;
}

function reply(data: unknown, isError: boolean): Result {
  const r: Result = { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  if (isError) r.isError = true;
  return r;
}
