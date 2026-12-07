/** Order API tools against a local mock (replies shaped like the guide's samples, with its padded values). Never the live API. */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttp, type Server } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.ts';
import { loadConfig } from '../src/config.ts';

type Req = { path: string; body: string };
let requests: Req[] = [];
let handler: (r: Req) => string;
let http: Server;
let base = '';
let backupDir = '';

const wrap = (inner: string) => `<?xml version="1.0" encoding="utf-8"?><ystorews:ystorewsResponse xmlns:ystorews="urn:yahoo:sbs:ystorews"><Version> 1.0 </Version><RequestID> R-1 </RequestID>${inner}</ystorews:ystorewsResponse>`;
const err = (code: string, msg: string) => wrap(`<ErrorResourceList><Error><Code> ${code} </Code><Message> ${msg} </Message></Error></ErrorResourceList>`);

const ORDER = (lines: number) => `<Order>
<OrderID> 485 </OrderID>
<CreationTime> Wed Aug 15 00:50:09 2007 GMT </CreationTime>
<StatusList><OrderStatus><StatusID> 26 </StatusID></OrderStatus><OrderStatus><StatusID> 8 </StatusID></OrderStatus></StatusList>
<ShipMethod> Air (3-5 days) </ShipMethod>
<CartShipmentInfo><ShipState> 1-2d </ShipState><TrackingNumber> tn-1 </TrackingNumber><Shipper> ups </Shipper></CartShipmentInfo>
<ShipToInfo><GeneralInfo><FirstName> Ann </FirstName><LastName> Lee </LastName></GeneralInfo><AddressInfo><City> Sunnyvale </City><Zip> 95014 </Zip></AddressInfo></ShipToInfo>
<BuyerEmail> ann@test.com </BuyerEmail>
<CustomFieldsList><CustomField><Key>k</Key><Value>v1</Value></CustomField><CustomField><Key>k</Key><Value>v2</Value></CustomField></CustomFieldsList>
<ItemList>${Array.from({ length: lines }, (_, i) => `<Item><LineNumber> ${i} </LineNumber><ItemID> item${i} </ItemID><Quantity> 1 </Quantity><UnitPrice> 11 </UnitPrice>
<SelectedOptionList><Option><Name>Size</Name><Value>L</Value></Option></SelectedOptionList></Item>`).join('')}</ItemList>
<OrderTotals><Subtotal>11.01</Subtotal><Shipping>0.00</Shipping><Tax>0.00</Tax><Promotions><AppliedPromotion><Id>2</Id><Name>P</Name><Type>PERCENTAGE</Type><Discount>0.10</Discount><Message>10% off</Message></AppliedPromotion></Promotions><Total>10.91</Total></OrderTotals>
<MerchantNotes>
> 2007 Aug 22 03:16: Marked OK; reason given: test
</MerchantNotes>
<Currency> USD </Currency>
</Order>`;

function mock(r: Req): string {
  if (r.path.endsWith('/V1/customorderstatus')) {
    const id = /<StatusID>(\d+)<\/StatusID>/.exec(r.body)?.[1];
    if (r.body.includes('<Verb>create</Verb>')) return wrap('<ResponseResourceList><CustomOrderStatus><StatusID> 18 </StatusID></CustomOrderStatus></ResponseResourceList>');
    if (r.body.includes('<Verb>update</Verb>')) return wrap('<ProcessingStatus> All OK </ProcessingStatus>');
    if (id === '16' || id === '17') return wrap(`<ResponseResourceList><CustomOrderStatus><StatusID> ${id} </StatusID><Code> Backordered${id} </Code><MsgToBuyer> Soon </MsgToBuyer><IncludeInStats> false </IncludeInStats><InUse> true </InUse></CustomOrderStatus></ResponseResourceList>`);
    return err('30001', 'This custom order status ID does not exist.');
  }
  if (r.body.includes('<Verb>update</Verb>')) return wrap('<ProcessingStatus> All OK </ProcessingStatus>');
  if (r.body.includes('<IntervalRange>') || r.body.includes('<CountedRange>')) {
    if (r.body.includes('<Start>1</Start>')) return err('20021', 'Invalid Start Range specified.');   // live: start is not an existing order
    return wrap('<ResponseResourceList><OrderListQuery><Order><OrderID> 485 </OrderID><BuyerEmail> a@b.c </BuyerEmail></Order><Order><OrderID> 486 </OrderID></Order></OrderListQuery></ResponseResourceList>');
  }
  const id = /<OrderID>(\d+)<\/OrderID>/.exec(r.body)?.[1];
  if (id === '485') return wrap('<ResponseResourceList><OrderListQuery>' + ORDER(1) + '</OrderListQuery></ResponseResourceList>');
  if (id === '500') return wrap('<ResponseResourceList><OrderList>' + ORDER(2).replace(' 485 ', ' 500 ') + '</OrderList></ResponseResourceList>');   // XSD's reply path
  return err('10004', 'Order id not found in store.');
}

before(async () => {
  http = createHttp((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const r = { path: req.url ?? '', body };
      requests.push(r);
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(handler(r));
    });
  });
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  const a = http.address();
  base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
});
after(() => new Promise<void>((ok) => http.close(() => ok())));
beforeEach(() => { requests = []; handler = mock; backupDir = mkdtempSync(join(tmpdir(), 'turbify-orders-test-')); });

async function connect() {
  const server = createServer(loadConfig({
    TURBIFY_STORE_ID: 'shop', TURBIFY_API_TOKEN: 'SECRET', TURBIFY_BACKUP_DIR: backupDir,
    TURBIFY_ORDER_URL: base + '/V1/order', TURBIFY_CUSTOM_STATUS_URL: base + '/V1/customorderstatus',
  }));
  const client = new Client({ name: 't', version: '1' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  return async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { data: JSON.parse((r.content as Array<{ text: string }>)[0].text), isError: r.isError === true };
  };
}
const updates = () => requests.filter((r) => r.body.includes('<Verb>update</Verb>') || r.body.includes('<Verb>create</Verb>'));

test('get_order: request shape and parsed order (trimmed values, statuses, items, totals, repeated custom keys)', async () => {
  const call = await connect();
  const { data } = await call('get_order', { order_id: 'shop-485' });
  assert.equal(requests[0].path, '/V1/order');
  assert.match(requests[0].body, /<Verb>get<\/Verb><ResourceList><OrderListQuery><Filter><Include>all<\/Include><\/Filter><QueryParams><OrderID>485<\/OrderID><\/QueryParams><\/OrderListQuery>/);
  const o = data.order;
  assert.equal(o.order_id, 'shop-485');
  assert.deepEqual(o.statuses, [{ id: '26', label: 'Custom status' }, { id: '8', label: 'Tracked' }]);
  assert.deepEqual(o.shipment, { ship_state: '1-2d', tracking_number: 'tn-1', shipper: 'ups' });
  assert.deepEqual(o.ship_to, { first_name: 'Ann', last_name: 'Lee', city: 'Sunnyvale', zip: '95014' });
  assert.deepEqual(o.items, [{ line_number: '0', item_id: 'item0', quantity: '1', unit_price: '11', options: [{ name: 'Size', value: 'L' }] }]);
  assert.equal(o.totals.total, '10.91');
  assert.equal(o.totals.promotions[0].message, '10% off');
  assert.deepEqual(o.custom_fields, { k: ['v1', 'v2'] });
  assert.match(o.merchant_notes, /^> 2007 Aug 22/);
  assert.equal(o.currency, 'USD');
});

test('get_order: order number forms, other store refused, 10004 reported with hint, XSD reply path read', async () => {
  const call = await connect();
  assert.equal((await call('get_order', { order_id: '485', include: ['status', 'buyeremail'] })).data.ok, true);
  assert.match(requests[0].body, /<Filter><Include>status<\/Include><Include>buyeremail<\/Include><\/Filter>/);
  assert.match((await call('get_order', { order_id: 'other-485' })).data.input_error, /not an order number of store shop/);
  const nf = await call('get_order', { order_id: '9' });
  assert.equal(nf.isError, true);
  assert.equal(nf.data.errors[0].code, '10004');
  assert.match(nf.data.errors[0].hint, /no order with this number/);
  assert.equal((await call('get_order', { order_id: '500' })).data.order.items.length, 2);
});

test('list_orders: interval and counted ranges, limits', async () => {
  const call = await connect();
  let r = await call('list_orders', { start: 485, end: 486 });
  assert.match(requests[0].body, /<Filter><Include>status<\/Include><Include>shipmentinfo<\/Include><Include>ordertotals<\/Include><\/Filter><QueryParams><IntervalRange><Start>485<\/Start><End>486<\/End><\/IntervalRange>/);
  assert.equal(r.data.count, 2);
  assert.equal(r.data.orders[0].buyer_email, 'a@b.c');
  r = await call('list_orders', { start: 485, count: 2, include: ['buyeremail'] });
  assert.match(requests[1].body, /<CountedRange><Start>485<\/Start><Count>2<\/Count><\/CountedRange>/);
  assert.match((await call('list_orders', { start: 1, end: 101 })).data.input_error, /At most 100/);
  assert.match((await call('list_orders', { start: 1 })).data.input_error, /either end/);
  assert.match((await call('list_orders', { start: 1, end: 2, count: 2 })).data.input_error, /either end/);
  assert.equal(requests.length, 2);
  const bad = await call('list_orders', { start: 1, count: 5 });
  assert.equal(bad.data.errors[0].code, '20021');
  assert.match(bad.data.errors[0].hint, /start the range at an existing order number/);
});

test('update_order preview: reads the order, sends nothing, shows current and change, warns about e-mail', async () => {
  const call = await connect();
  const { data } = await call('update_order', {
    order_id: '485', status: { id: 4, note: 'Waiting for stock' }, shipment: { ship_state: 'shipped', tracking_number: '1Z999', shipper: 'UPS', email_customer: true },
    ship_to: { city: 'Zurich' }, merchant_note: 'Called customer, Café',
  });
  assert.equal(data.mode, 'preview');
  assert.equal(updates().length, 0);
  assert.deepEqual(data.current.shipment, { ship_state: '1-2d', tracking_number: 'tn-1', shipper: 'ups' });
  assert.equal(data.change.status.label, 'On Hold');
  assert.equal(data.change.email_customer, true);
  assert.match(data.next, /customer WILL be e-mailed/);
  assert.equal(data.request_xml.includes('SECRET'), false);
  assert.match(data.request_xml, /<Order><OrderID>485<\/OrderID><StatusList><OrderStatus><StatusID>4<\/StatusID><Note>Waiting for stock<\/Note><\/OrderStatus><\/StatusList><CartShipmentInfo><TrackingNumber>1Z999<\/TrackingNumber><Shipper>ups<\/Shipper><ShipState>shipped<\/ShipState><EmailCustomer>true<\/EmailCustomer><\/CartShipmentInfo><ShipToInfo><AddressInfo><City>Zurich<\/City><\/AddressInfo><\/ShipToInfo><MerchantNotes>Called customer, Café<\/MerchantNotes><\/Order>/);
});

test('update_order: input checks before anything is sent', async () => {
  const call = await connect();
  const bad = async (args: Record<string, unknown>, re: RegExp) => assert.match((await call('update_order', { order_id: '485', ...args })).data.input_error, re);
  await bad({ status: { id: 7, note: 'x' } }, /Shipped statuses/);
  await bad({ status: { id: 2, note: ' ' } }, /note is required/);
  // Order XSD formats, enforced live (10402 for a Company with "é", 2026-12-07): refused before sending
  await bad({ ship_to: { company: 'Café Ltd' } }, /ship_to.company: the Order API accepts only letters A-Z/);
  await bad({ status: { id: 2, note: "Customer's request" } }, /status.note: .*no accents, apostrophes/);
  await bad({ bill_to: { city: 'Zürich' } }, /bill_to.city: .*no accents or &/);
  await bad({ ship_to: { phone_number: '(555) 123-4567' } }, /phone_number: .*digits and -/);
  await bad({ shipment: { ship_state: 'clear', tracking_number: ' ' } }, /tracking_number is empty: the Order API cannot clear a field/);
  await bad({ shipment: { ship_state: 'shipped', shipper: 'royalmail' } }, /shipper must be one of/);
  await bad({ shipment: { ship_state: 'shipped' }, item_shipments: [{ line_number: 0, ship_state: 'shipped' }] }, /not both/);
  await bad({ item_shipments: [{ line_number: 0, ship_state: 'shipped' }] }, /has 1 item line/);
  await bad({ ship_to: { phone_number: '+1 555' } }, /digits and -/);
  await bad({ ship_to: {} }, /at least one field/);
  await bad({}, /Nothing to change/);
  assert.equal(updates().length, 0);
});

test('update_order apply: per-line shipments on a 2-line order, backup with customer data (0600), processing status', async () => {
  const call = await connect();
  let r = await call('update_order', { order_id: 'shop-500', item_shipments: [{ line_number: 2, ship_state: 'shipped' }], apply: true });
  assert.match(r.data.input_error, /lines 0-1; line 2 does not exist/);
  r = await call('update_order', { order_id: 'shop-500', item_shipments: [{ line_number: 1, ship_state: 'shipped', tracking_number: 'T1' }, { line_number: 0, ship_state: 'clear' }], apply: true });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.processing_status, 'All OK');
  const u = updates();
  assert.equal(u.length, 1);
  assert.match(u[0].body, /<ItemList><Item><LineNumber>1<\/LineNumber><ItemShipmentInfo><TrackingNumber>T1<\/TrackingNumber><ShipState>shipped<\/ShipState><\/ItemShipmentInfo><\/Item><Item><LineNumber>0<\/LineNumber><ItemShipmentInfo><ShipState>clear<\/ShipState><\/ItemShipmentInfo><\/Item><\/ItemList>/);
  assert.doesNotMatch(u[0].body, /EmailCustomer/);
  const f = readdirSync(backupDir);
  assert.match(f[0], /^shop-\d{8}-\d{6}-order-update-[0-9a-f]{6}\.json$/);
  assert.equal(JSON.parse(readFileSync(join(backupDir, f[0]), 'utf8')).order.order_number, '500');
  if (process.platform !== 'win32') assert.equal(statSync(join(backupDir, f[0])).mode & 0o777, 0o600);
});

test('update_order apply: API error comes back as an error', async () => {
  handler = (r) => r.body.includes('<Verb>update</Verb>') ? err('20019', 'Direct shipment status updates not allowed.') : mock(r);
  const call = await connect();
  const r = await call('update_order', { order_id: '485', status: { id: 0, note: 'ok' }, apply: true });
  assert.equal(r.isError, true);
  assert.equal(r.data.errors[0].code, '20019');
  assert.match(r.data.errors[0].hint, /shipment info/);
});

test('custom statuses: scan stops after 10 unused IDs, lookup by ID, create/update preview and apply', async () => {
  const call = await connect();
  let r = await call('list_custom_statuses', {});
  assert.deepEqual(r.data.statuses.map((s: { status_id: string }) => s.status_id), ['16', '17']);
  assert.equal(requests.length, 12);   // 16, 17, then 18-27 unused
  assert.equal(requests[0].path, '/V1/customorderstatus');
  assert.match(requests[0].body, /<CustomOrderStatusListQuery><CustomQueryParams><StatusID>16<\/StatusID><\/CustomQueryParams><\/CustomOrderStatusListQuery>/);
  requests = [];
  r = await call('list_custom_statuses', { status_ids: [17, 40] });
  assert.deepEqual(r.data.not_found, [40]);
  assert.equal(r.data.statuses[0].code, 'Backordered17');

  r = await call('create_custom_status', { code: 'Backordered', message_to_buyer: 'Ships soon' });
  assert.match(r.data.input_error, /needs include_in_stats/);
  r = await call('create_custom_status', { code: 'Backordered', message_to_buyer: 'Ships soon', include_in_stats: true, in_use: true });
  assert.equal(r.data.mode, 'preview');
  assert.match(r.data.warning, /cannot be deleted/);
  assert.equal(updates().length, 0);
  r = await call('create_custom_status', { code: 'Backordered', message_to_buyer: 'Ships soon', include_in_stats: true, in_use: true, apply: true });
  assert.match(updates()[0].body, /<Verb>create<\/Verb><ResourceList><CustomOrderStatus><Code>Backordered<\/Code><MsgToBuyer>Ships soon<\/MsgToBuyer><IncludeInStats>true<\/IncludeInStats><InUse>true<\/InUse><\/CustomOrderStatus>/);
  assert.equal(r.data.status.status_id, '18');

  r = await call('update_custom_status', { status_id: 16, in_use: false });
  assert.equal(r.data.current.code, 'Backordered16');
  r = await call('update_custom_status', { status_id: 16, in_use: false, apply: true });
  assert.equal(r.data.processing_status, 'All OK');
  assert.match(updates()[1].body, /<CustomOrderStatus><StatusID>16<\/StatusID><InUse>false<\/InUse><\/CustomOrderStatus>/);
});
