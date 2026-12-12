/**
 * End-to-end tests: MCP client <-> server (in memory) <-> local mock of the Turbify Catalog API. Never calls the live API.
 * Run: npm test
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttp, type Server } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.ts';
import { loadConfig, defaultBackupDir } from '../src/config.ts';
import { valueXml } from '../src/xml.ts';
import { parseReply } from '../src/xml.ts';

/* ------------------------------------------------------------------ mock API */

type Req = { path: string; body: string };
let requests: Req[] = [];
let handler: (r: Req) => { status?: number; body: string } = () => ({ body: '' });
let http: Server;
let base = '';
let backupDir = '';

const NS = 'xmlns:ystorews="urn:yahoo:sbs:ystorews"';
const reply = (inner: string) => `<?xml version="1.0" encoding="utf-8"?><ystorews:ystorewsResponse ${NS}><Version>1.0</Version>${inner}<ContractExpiresInSecs>9999999</ContractExpiresInSecs></ystorews:ystorewsResponse>`;
const info = (code: string, msg: string) => `<InfoMessages><Info><Code>${code}</Code><Message>${msg}</Message></Info></InfoMessages>`;
const error = (code: string, msg: string) => `<ErrorMessages><Error><Code>${code}</Code><Message>${msg}</Message></Error></ErrorMessages>`;

/** A small catalog: test-item (custom fields, options), other-item. */
const CATALOG: Record<string, string> = {
  'test-item': '<Item><ID>test-item</ID><Name>Test item &amp;#233; caf&#233;</Name><Code><Value>TI-1</Value></Code>\n  <Price>12.00 </Price>\n  <SalePrice></SalePrice>'
    + '<Orderable>Yes</Orderable><Taxable>Yes</Taxable><OptionList><Option><Name>Size</Name><ValueList><Value>S</Value><Value>M</Value></ValueList></Option></OptionList>'
    + '<Caption><![CDATA[<p>Hello &amp; welcome</p>]]></Caption><Availability>IN_STOCK</Availability>'
    + '<CustomData><Name>sub-headline</Name><Value>Old sub</Value></CustomData><CustomData><Name>image1</Name><Value></Value></CustomData></Item>',
  'other-item': '<Item><ID>other-item</ID><Name>Other</Name><Code><Value>OI</Value></Code><Price>5.00</Price><Orderable>Yes</Orderable><Taxable>No</Taxable><Caption></Caption></Item>',
};

function catalogMock(r: Req): { status?: number; body: string } {
  const verb = /<Verb>(\w+)<\/Verb>/.exec(r.body)?.[1];
  if (r.path.endsWith('/CatalogQuery') && r.body.includes('<ItemQueryList>')) {
    const ids = [...r.body.matchAll(/<ID>([^<]*)<\/ID>/g)].map((m) => m[1]);
    const found = ids.filter((id) => CATALOG[id]);
    if (!found.length) return { body: reply(info('30010', 'No matching items were found.')) };
    return { body: reply('<ResponseResourceList><Catalog><ItemList>' + found.map((id) => CATALOG[id]).join('') + '</ItemList></Catalog></ResponseResourceList>') };
  }
  if (r.path.endsWith('/CatalogQuery')) {
    return { body: reply('<ResponseResourceList><Catalog><ItemIDList><ID>test-item</ID><ID>other-item</ID></ItemIDList><Records><StartIndex>1</StartIndex><EndIndex>2</EndIndex><TotalRecordsCount>2</TotalRecordsCount></Records></Catalog></ResponseResourceList>') };
  }
  const ids = [...r.body.matchAll(/<Item><ID>([^<]*)<\/ID>/g)].map((m) => m[1]);
  if (verb === 'update') return { body: reply(info('40000', ids.map((i) => `Item ${i} updated successfully.`).join(''))) };
  if (verb === 'create') return { body: reply(info('20000', `Item ${ids[0]} created successfully.`)) };
  if (verb === 'delete') {
    const del = [...r.body.matchAll(/<ID>([^<]*)<\/ID>/g)].map((m) => m[1]);
    return { body: reply('<InfoMessages>' + del.map((i) => `<Info><Code>50000</Code><Message>Item ${i} has been deleted.</Message></Info>`).join('') + '</InfoMessages>') };
  }
  return { status: 400, body: reply(error('10400', 'Bad request')) };
}

before(async () => {
  http = createHttp((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const r = { path: req.url ?? '', body };
      requests.push(r);
      const out = handler(r);
      res.writeHead(out.status ?? 200, { 'Content-Type': 'text/xml' });
      res.end(out.body);
    });
  });
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  const a = http.address();
  base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
});
after(() => new Promise<void>((ok) => http.close(() => ok())));
beforeEach(() => {
  requests = [];
  handler = catalogMock;
  backupDir = mkdtempSync(join(tmpdir(), 'turbify-mcp-test-'));
});

async function connect(env: Record<string, string> = {}) {
  const cfg = loadConfig({
    TURBIFY_STORE_ID: 'teststore', TURBIFY_API_TOKEN: 'SECRET-TOKEN',
    TURBIFY_CATALOG_URL: base + '/V1/Catalog', TURBIFY_CATALOG_QUERY_URL: base + '/V1/CatalogQuery',
    TURBIFY_BACKUP_DIR: backupDir, ...env,
  });
  const server = createServer(cfg);
  const client = new Client({ name: 'test', version: '1' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const content = r.content as Array<{ text: string }>;
    return { data: JSON.parse(content[0].text), isError: r.isError === true };
  };
  return { client, call };
}

const writes = () => requests.filter((r) => r.path.endsWith('/V1/Catalog'));

/* ------------------------------------------------------------------ value encoding */

test('valueXml: entities as text, CDATA for HTML, illegal characters dropped', () => {
  assert.equal(valueXml('café ©'), 'caf&amp;#233; &amp;#169;');
  assert.equal(valueXml('smile 😀'), 'smile &amp;#128512;');
  assert.equal(valueXml('<p>é</p>'), '<![CDATA[<p>&#233;</p>]]>');
  assert.equal(valueXml('<b>]]></b>'), '<![CDATA[<b>]]]]><![CDATA[></b>]]>');
  assert.equal(valueXml('a\u0001b "q" & \'s\''), 'ab &quot;q&quot; &amp; &apos;s&apos;');
  assert.match(valueXml('x'.repeat(5) + '\uD800'), /^x{5}$/);
});

test('reply parsing decodes entities exactly once', () => {
  const r = parseReply(`<R ${NS}><A>caf&amp;#233; &#233; &lt;b&gt; &amp;amp;</A></R>`);
  assert.deepEqual(r?.A, ['caf&#233; é <b> &amp;']);
});

/* ------------------------------------------------------------------ config */

test('config: missing credentials give a setup message, no API call', async () => {
  const cfg = loadConfig({ TURBIFY_STORE_ID: '${user_config.store_id}', TURBIFY_API_TOKEN: '' });
  assert.match(cfg.problem ?? '', /not set/);
  const server = createServer(cfg);
  const client = new Client({ name: 't', version: '1' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  const r = await client.callTool({ name: 'get_items', arguments: { ids: ['x'] } });
  assert.equal(r.isError, true);
  assert.match((r.content as Array<{ text: string }>)[0].text, /TURBIFY_API_TOKEN/);
  assert.equal(requests.length, 0);
  assert.match(loadConfig({ TURBIFY_STORE_ID: 'bad store', TURBIFY_API_TOKEN: 't' }).problem ?? '', /not a store ID/);
});

test('config: backup folder per platform', () => {
  assert.equal(defaultBackupDir({ HOME: '/h' }, 'linux'), join('/h', '.local', 'state', 'ytimes-turbify-store-mcp', 'backups'));
  assert.equal(defaultBackupDir({ HOME: '/h' }, 'darwin'), join('/h', 'Library', 'Application Support', 'ytimes-turbify-store-mcp', 'backups'));
  assert.equal(defaultBackupDir({ LOCALAPPDATA: 'C:\\L' }, 'win32'), join('C:\\L', 'ytimes-turbify-store-mcp', 'backups'));
});

test('read-only mode lists only the read tools', async () => {
  const { client } = await connect({ TURBIFY_READ_ONLY: 'true' });
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['find_items', 'get_items', 'get_order', 'list_custom_statuses', 'list_item_fields', 'list_orders', 'search_items']);
  const { client: rw } = await connect();
  const all = (await rw.listTools()).tools;
  assert.equal(all.length, 13);
  assert.equal(all.find((t) => t.name === 'delete_items')?.annotations?.destructiveHint, true);
  assert.equal(all.find((t) => t.name === 'get_items')?.annotations?.readOnlyHint, true);
});

/* ------------------------------------------------------------------ read */

test('get_items: request shape and parsed item', async () => {
  const { call } = await connect();
  const { data } = await call('get_items', { ids: ['test-item'] });
  const body = requests[0].body;
  assert.match(body, /^<\?xml version="1.0" encoding="UTF-8"\?><ystorewsRequest><Version>1.0<\/Version><StoreID>teststore<\/StoreID>/);
  assert.match(body, /<PartnerStoreContractToken>SECRET-TOKEN<\/PartnerStoreContractToken><\/SecurityHeader><Verb>get<\/Verb>/);
  assert.match(body, /<ItemQueryList><ItemIDList><ID>test-item<\/ID><\/ItemIDList><AttributesType>all<\/AttributesType><\/ItemQueryList>/);
  assert.equal(requests[0].path, '/V1/CatalogQuery');
  const it = data.items[0];
  assert.equal(it.ID, 'test-item');
  assert.equal(it.Name, 'Test item &#233; café');
  assert.equal(it.Code, 'TI-1');
  assert.equal(it.Caption, '<p>Hello &amp; welcome</p>');
  assert.deepEqual(it.OptionList, [{ name: 'Size', values: ['S', 'M'] }]);
  assert.deepEqual(it.custom, { 'sub-headline': 'Old sub', image1: '' });
  assert.equal(data.notice, undefined);
});

test('get_items: missing ID re-checked alone, fields filter, truncation, 100 per call', async () => {
  const { call } = await connect();
  const { data } = await call('get_items', { ids: ['test-item', 'nope'], fields: ['price', 'Sub-Headline', 'bogus'], max_value_length: 3 });
  assert.equal(requests.length, 2);                          // batch, then "nope" alone
  assert.match(requests[1].body, /<ItemIDList><ID>nope<\/ID><\/ItemIDList>/);
  assert.deepEqual(data.not_found, ['nope']);
  assert.deepEqual(data.items[0], { ID: 'test-item', Price: '12. ... [5 chars]', custom: { 'sub-headline': 'Old ... [7 chars]' }, not_a_field_of_this_item: ['bog ... [5 chars]'] });
  requests = [];
  const many = Array.from({ length: 150 }, (_, i) => `id-${i}`);
  await call('get_items', { ids: many });
  assert.equal((requests[0].body.match(/<ID>/g) ?? []).length, 100);
});

test('get_items: API error is reported, never as not found; 10603 carries a hint', async () => {
  handler = () => ({ body: reply(error('10603', 'We were unable to connect to the Catalog Manager.')) });
  const { call } = await connect();
  const { data, isError } = await call('get_items', { ids: ['a', 'b'] });
  assert.equal(isError, true);
  assert.equal(data.not_found, undefined);
  assert.equal(data.errors[0].code, '10603');
  assert.match(data.errors[0].hint, /Opening Catalog Manager/);
  assert.match(data.retry, /temporary/);
  assert.equal(requests.length, 1);
});

test('transport problems: network and non-XML replies', async () => {
  handler = () => ({ status: 502, body: '<html><body>Bad gateway</body></html>x' });
  let { call } = await connect();
  let r = await call('search_items', { keyword: 'x' });
  assert.equal(r.isError, true);
  assert.ok(['unreadable', 'http-502'].includes(r.data.errors[0].code));
  ({ call } = await connect({ TURBIFY_CATALOG_QUERY_URL: 'http://127.0.0.1:1/V1/CatalogQuery' }));
  r = await call('search_items', { keyword: 'x' });
  assert.equal(r.data.errors[0].code, 'network');
});

test('token expiry notice when 30 days or less are left', async () => {
  handler = (r) => ({ body: catalogMock(r).body.replace('9999999', String(5 * 86400)) });
  const { call } = await connect();
  const { data } = await call('get_items', { ids: ['test-item'] });
  assert.match(data.notice, /expires in 5 day/);
});

test('list_item_fields: live fields with formats', async () => {
  const { call } = await connect();
  const { data } = await call('list_item_fields', { id: 'test-item' });
  assert.match(data.standard.Price, /quantity pricing/);
  assert.match(data.standard.Availability, /IN_STOCK/);
  assert.deepEqual(data.custom, ['sub-headline', 'image1']);
});

test('search_items and find_items: request shapes and results', async () => {
  const { call } = await connect();
  let { data } = await call('search_items', { keyword: 'shirt é', start: 1, end: 1000, table_id: 'default' });
  assert.match(requests[0].body, /<SimpleSearch><StartIndex>1<\/StartIndex><EndIndex>1000<\/EndIndex><Keyword>shirt &amp;#233;<\/Keyword><TableId>default<\/TableId><\/SimpleSearch>/);
  assert.deepEqual(data.ids, ['test-item', 'other-item']);
  assert.equal(data.total, 2);
  requests = [];
  ({ data } = await call('find_items', { criteria: [{ attribute: 'SalePrice', operator: 'gt', value: '100' }, { attribute: 'taxable', operator: 'eq', value: '1' }, { attribute: 'sub-headline', operator: 'cn', value: 'x' }], match: 'any', table_id: 't1' }));
  assert.match(requests[0].body, /<AdvancedSearch><Filter><Match>any<\/Match><CriteriaList><Criteria><TableId>t1<\/TableId><Attribute>sale-price<\/Attribute><Operator>gt<\/Operator><Value>100<\/Value><\/Criteria><Criteria><TableId>t1<\/TableId><Attribute>taxable<\/Attribute>/);
  assert.match(requests[0].body, /<Attribute>sub-headline<\/Attribute><Operator>cn<\/Operator>/);
  const tooMany = await call('search_items', { keyword: 'x', start: 1, end: 1001 });
  assert.match(tooMany.data.input_error, /1000/);
  handler = () => ({ body: reply(info('30010', 'No matching items were found.')) });
  ({ data } = await call('search_items', { keyword: 'zzz' }));
  assert.deepEqual(data.ids, []);
  assert.equal(data.total, 0);
});

/** Advanced-search mock: `withLt` answers a request that has an lt condition, `without` the others; paged like the live API. */
function advancedMock(withLt: string[], without: string[]): (r: Req) => { body: string } {
  return (r) => {
    const all = r.body.includes('<Operator>lt</Operator>') ? withLt : without;
    if (!all.length) return { body: reply(info('30010', 'No matching items were found.')) };
    const start = Number(/<StartIndex>(\d+)<\/StartIndex>/.exec(r.body)?.[1] ?? 1);
    const end = Math.min(Number(/<EndIndex>(\d+)<\/EndIndex>/.exec(r.body)?.[1] ?? start + 999), all.length);
    return { body: reply('<ResponseResourceList>\n <Catalog>\n <ItemIDList>' + all.slice(start - 1, end).map((id) => `\n<ID>${id}</ID>`).join('') + '</ItemIDList>'
      + `<Records><StartIndex>${start}</StartIndex><EndIndex>${end}</EndIndex><TotalRecordsCount>${all.length}</TotalRecordsCount></Records></Catalog></ResponseResourceList>`) };
  };
}
const series = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
const BRAND_LT = [{ attribute: 'brand', operator: 'eq', value: 'Acme' }, { attribute: 'Price', operator: 'lt', value: '200.01' }];

test('find_items, Match all with lt: blank-value items the API wrongly returns are removed', async () => {
  // Turbify returns pages with an empty price although they fail the custom-field eq condition (live 2026-12-07)
  handler = advancedMock(['acme-a', 'page-1', 'acme-b', 'page-2', 'acme-c'], ['acme-a', 'acme-b', 'acme-c', 'acme-dear']);
  const { call } = await connect();
  const { data } = await call('find_items', { criteria: BRAND_LT, table_id: 't1' });
  assert.deepEqual(data.ids, ['acme-a', 'acme-b', 'acme-c']);
  assert.equal(data.total, 3);
  assert.equal(data.start, 1);
  assert.equal(data.end, 3);
  assert.equal(data.more, undefined);
  assert.equal(data.checked, true);
  assert.equal(data.removed, 2);
  assert.match(data.note, /price is empty or 0 .*2 such item\(s\) were removed/);
  assert.equal(requests.length, 2);
  assert.match(requests[0].body, /<AdvancedSearch><StartIndex>1<\/StartIndex><EndIndex>1000<\/EndIndex><Filter><Match>all<\/Match><CriteriaList><Criteria><TableId>t1<\/TableId><Attribute>brand<\/Attribute><Operator>eq<\/Operator><Value>Acme<\/Value><\/Criteria><Criteria><TableId>t1<\/TableId><Attribute>price<\/Attribute><Operator>lt<\/Operator><Value>200.01<\/Value><\/Criteria><\/CriteriaList>/);
  assert.match(requests[1].body, /<AdvancedSearch><StartIndex>1<\/StartIndex><EndIndex>1000<\/EndIndex><Filter><Match>all<\/Match><CriteriaList><Criteria><TableId>t1<\/TableId><Attribute>brand<\/Attribute><Operator>eq<\/Operator><Value>Acme<\/Value><\/Criteria><\/CriteriaList>/);
});

test('find_items, Match all with lt: both searches are read to the end, start/end count in the corrected list', async () => {
  // 2300 real matches + 200 blank pages spread among them; the exact search has 2600
  const real = series('k', 2300);
  const raw = real.flatMap((id, i) => (i % 10 === 0 && i < 2000 ? [`page${i}`, id] : [id]));
  handler = advancedMock(raw, [...series('other', 300), ...real]);
  const { call } = await connect();
  let { data } = await call('find_items', { criteria: [...BRAND_LT, { attribute: 'orderable', operator: 'eq', value: '1' }] });
  assert.equal(requests.length, 6);   // 2500 and 2600 IDs, 1000 per call
  assert.deepEqual(requests.map((r) => /<StartIndex>(\d+)/.exec(r.body)?.[1]), ['1', '1001', '2001', '1', '1001', '2001']);
  assert.equal(requests.filter((r) => r.body.includes('<Operator>lt</Operator>')).length, 3);
  assert.equal(data.total, 2300);
  assert.equal(data.removed, 200);
  assert.equal(data.ids.length, 1000);
  assert.deepEqual([data.ids[0], data.ids[999], data.start, data.end], ['k1', 'k1000', 1, 1000]);
  assert.match(data.more, /start 1001/);
  ({ data } = await call('find_items', { criteria: BRAND_LT, start: 2291, end: 2400 }));
  assert.deepEqual(data.ids, series('k', 2300).slice(2290));
  assert.deepEqual([data.total, data.start, data.end, data.more], [2300, 2291, 2300, undefined]);
  ({ data } = await call('find_items', { criteria: BRAND_LT, start: 5, end: 6 }));
  assert.deepEqual(data.ids, ['k5', 'k6']);
  assert.match(data.more, /start 7/);
});

test('find_items, Match all with lt: nothing found, and a failing second search', async () => {
  handler = advancedMock([], ['a']);
  const { call } = await connect();
  let r = await call('find_items', { criteria: BRAND_LT });
  assert.deepEqual([r.data.ids, r.data.total, r.data.removed], [[], 0, 0]);
  assert.equal(requests.length, 1);   // nothing to compare with
  handler = advancedMock(['page-1'], []);
  r = await call('find_items', { criteria: BRAND_LT });
  assert.deepEqual([r.data.ids, r.data.total, r.data.removed], [[], 0, 1]);
  const ok = advancedMock(['a'], ['a']);
  handler = (q) => (q.body.includes('<Operator>lt</Operator>') ? ok(q) : { body: reply(error('10600', 'Busy')) });
  r = await call('find_items', { criteria: BRAND_LT });
  assert.equal(r.isError, true);
  assert.equal(r.data.ids, undefined);
  assert.match(r.data.retry, /temporary/);
});

test('find_items, Match all with lt: too many matches to compare gives the raw result, marked NOT CHECKED', async () => {
  const { call } = await connect();
  for (const [withLt, without] of [[series('x', 10001), ['x1']], [['x1', 'page'], series('x', 10001)]] as Array<[string[], string[]]>) {
    handler = advancedMock(withLt, without);
    requests = [];
    const { data, isError } = await call('find_items', { criteria: BRAND_LT, start: 2, end: 3 });
    assert.equal(isError, false);
    assert.equal(data.checked, false);
    assert.equal(data.removed, undefined);
    assert.match(data.note, /^NOT CHECKED.*more than 10000 matches.*get_items/);
    assert.equal(requests.length, withLt.length > 2 ? 2 : 3);   // one call shows the size; then the search as asked
    const last = requests[requests.length - 1].body;
    assert.match(last, /<AdvancedSearch><StartIndex>2<\/StartIndex><EndIndex>3<\/EndIndex><Filter>.*<Operator>lt<\/Operator>/);
    assert.deepEqual(data.ids, withLt.slice(1, 3));
    assert.equal(data.total, withLt.length);
  }
});

test('find_items: only-lt searches and Match any are sent once, as asked', async () => {
  handler = advancedMock(['cheap', 'page-1'], ['never']);
  const { call } = await connect();
  let { data } = await call('find_items', { criteria: [{ attribute: 'price', operator: 'lt', value: '10' }] });
  assert.equal(requests.length, 1);
  assert.doesNotMatch(requests[0].body, /StartIndex/);
  assert.deepEqual(data.ids, ['cheap', 'page-1']);
  assert.equal(data.checked, undefined);
  assert.match(data.note, /empty price \(section pages, for example\) are in this result\.$/);
  ({ data } = await call('find_items', { criteria: [{ attribute: 'price', operator: 'lt', value: '10' }, { attribute: 'sale-price', operator: 'lt', value: '5' }] }));
  assert.equal(requests.length, 2);
  assert.match(data.note, /empty price, sale-price .*possibly also when they fail another/);
  requests = [];
  ({ data } = await call('find_items', { criteria: BRAND_LT, match: 'any', start: 1, end: 2 }));
  assert.equal(requests.length, 1);
  assert.match(requests[0].body, /<AdvancedSearch><StartIndex>1<\/StartIndex><EndIndex>2<\/EndIndex><Filter><Match>any<\/Match>/);
  assert.deepEqual(data.ids, ['cheap', 'page-1']);
  assert.equal(data.checked, undefined);
  assert.match(data.note, /^Search returns item IDs only, and they can include section pages/);
  requests = [];
  const bad = await call('find_items', { criteria: BRAND_LT, start: 1, end: 1001 });
  assert.match(bad.data.input_error, /1000/);
  assert.equal(requests.length, 0);
});

/* ------------------------------------------------------------------ write */

test('update_items preview: only a lookup is sent; current vs new; token masked', async () => {
  const { call } = await connect();
  const { data } = await call('update_items', { items: [{ id: 'test-item', fields: { 'sale-price': '9.99', availability: 'out_of_stock' }, custom: { 'Sub-Headline': 'New sub é' } }] });
  assert.equal(data.mode, 'preview');
  assert.equal(writes().length, 0);
  assert.deepEqual(data.changes[0].fields.SalePrice, { current: '', new: '9.99' });
  assert.deepEqual(data.changes[0].fields.Availability, { current: 'IN_STOCK', new: 'OUT_OF_STOCK' });
  assert.deepEqual(data.changes[0].custom['sub-headline'], { current: 'Old sub', new: 'New sub é' });
  assert.match(data.request_xml, /<PartnerStoreContractToken>\*\*\*<\/PartnerStoreContractToken>/);
  assert.doesNotMatch(JSON.stringify(data), /SECRET-TOKEN/);
  assert.match(data.request_xml, /<CustomData><Name>sub-headline<\/Name><Value>New sub &amp;#233;<\/Value><\/CustomData>/);
});

test('update_items: refuses unknown fields, bad formats, missing items (nothing sent)', async () => {
  const { call } = await connect();
  let r = await call('update_items', { items: [{ id: 'test-item', fields: { Brand: 'X' } }], apply: true });
  assert.match(r.data.input_error, /has no field Brand/);
  r = await call('update_items', { items: [{ id: 'test-item', custom: { nosuch: 'x' } }], apply: true });
  assert.match(r.data.input_error, /custom:nosuch/);
  r = await call('update_items', { items: [{ id: 'test-item', fields: { Price: '12,50' } }] });
  assert.match(r.data.input_error, /Price: "12,50" is not valid/);
  r = await call('update_items', { items: [{ id: 'test-item', fields: { TableId: 'x' } }] });
  assert.match(r.data.input_error, /cannot be set/);
  r = await call('update_items', { items: [{ id: 'nope', fields: { Name: 'x' } }], apply: true });
  assert.match(r.data.error, /Not in the catalog: nope/);
  r = await call('update_items', { items: [{ id: 'bad id!', fields: { Name: 'x' } }] });
  assert.match(r.data.input_error, /only letters, digits/);
  assert.equal(writes().length, 0);
});

test('update_items apply: XSD order, options/code, backup, per-item outcome', async () => {
  const { call } = await connect();
  const { data } = await call('update_items', {
    apply: true,
    items: [{
      id: 'test-item',
      custom: { 'sub-headline': '<b>New</b>' },
      fields: { Caption: '<p>Ünïcode</p>', Name: 'Renamed', price: '10 5 45', Orderable: 'NO' },
      options: [{ name: 'Size', values: ['S', 'M', 'L'] }],
      code: { value: 'TI-1', option_codes: [{ code: 'TI-1-L', options: [{ name: 'Size', value: 'L' }] }] },
    }],
  });
  assert.equal(data.ok, true);
  const w = writes();
  assert.equal(w.length, 1);
  assert.match(w[0].body, /<Verb>update<\/Verb>/);
  const item = /<Item>.*<\/Item>/.exec(w[0].body)?.[0] ?? '';
  assert.equal(item,
    '<Item><ID>test-item</ID><Name>Renamed</Name>'
    + '<Code><Value>TI-1</Value><ItemCodeList><Value>TI-1-L</Value><ItemCodeOption><Name>Size</Name><Value>L</Value></ItemCodeOption></ItemCodeList></Code>'
    + '<Price>10 5 45</Price><Orderable>No</Orderable>'
    + '<OptionList><Option><Name>Size</Name><ValueList><Value>S</Value><Value>M</Value><Value>L</Value></ValueList></Option></OptionList>'
    + '<Caption><![CDATA[<p>&#220;n&#239;code</p>]]></Caption>'
    + '<CustomData><Name>sub-headline</Name><Value><![CDATA[<b>New</b>]]></Value></CustomData></Item>');
  assert.doesNotMatch(w[0].body, /TableId/);
  assert.deepEqual(data.results, [{ item: 'test-item', code: '40000', status: 'ok', message: 'Item test-item updated successfully.' }]);
  const files = readdirSync(backupDir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^teststore-\d{8}-\d{6}-update-[0-9a-f]{6}\.json$/);
  const saved = JSON.parse(readFileSync(join(backupDir, files[0]), 'utf8'));
  assert.equal(saved.items[0].custom['sub-headline'], 'Old sub');
  assert.equal(data.backup, join(backupDir, files[0]));
  assert.match(data.next, /publish/);
});

test('a message about "tag Item" is not read as an item called "is" (live 10403)', async () => {
  handler = (r) => r.path.endsWith('/V1/Catalog') ? { status: 400, body: reply(error('10403', 'The input for tag Item is either an invalid value or uses an incorrect format.')) } : catalogMock(r);
  const { call } = await connect();
  const { data } = await call('create_items', { items: [{ id: 'new-item', fields: { Name: 'n', Price: '1', Orderable: 'no', Taxable: 'no' } }], apply: true });
  assert.equal(data.ok, false);
  assert.equal(data.results, undefined);
  assert.equal(data.errors[0].code, '10403');
});

test('update_items apply: 40012/40013 reported per item, ok false', async () => {
  handler = (r) => r.path.endsWith('/V1/Catalog')
    ? { body: reply(error('40012', 'Not all attributes were updated for item test-item. The following attribute(s) were not updated: caption.')) }
    : catalogMock(r);
  const { call } = await connect();
  const { data, isError } = await call('update_items', { items: [{ id: 'test-item', fields: { Caption: 'x' } }], apply: true });
  assert.equal(isError, true);
  assert.equal(data.results[0].status, 'partial');
  assert.equal(data.errors, undefined);
});

test('create_items: required fields, exists check, like_item check, TableId last', async () => {
  const { call } = await connect();
  let r = await call('create_items', { items: [{ id: 'new-item', fields: { Name: 'N' } }] });
  assert.match(r.data.input_error, /Price, Orderable, Taxable/);
  const full = { Name: 'New ©', Price: '5', Orderable: 'yes', Taxable: 'no' };
  r = await call('create_items', { items: [{ id: 'test-item', fields: full }], apply: true });
  assert.match(r.data.error, /Already in the catalog: test-item/);
  r = await call('create_items', { items: [{ id: 'new-item', fields: { ...full, Availability: 'IN_STOCK' } }], like_item: 'other-item' });
  assert.match(r.data.input_error, /Model item other-item has no field Availability/);
  r = await call('create_items', { items: [{ id: 'new-item', fields: full, custom: { 'SUB-HEADLINE': 'x' } }], like_item: 'test-item', table_id: 'tbl-1' });
  assert.equal(r.data.mode, 'preview');
  assert.match(r.data.field_check, /test-item/);
  assert.equal(writes().length, 0);
  r = await call('create_items', { items: [{ id: 'new-item', fields: full }] });
  assert.match(r.data.request_xml, /<TableId>default-table<\/TableId><\/Item>/);   // the live API needs a table
  r = await call('create_items', { items: [{ id: 'new-item', fields: full }], table_id: 'tbl-1', apply: true });
  assert.equal(r.data.ok, true);
  assert.match(writes()[0].body, /<Verb>create<\/Verb><ResourceList><Catalog><ItemList><Item><ID>new-item<\/ID><Name>New &amp;#169;<\/Name><Price>5<\/Price><Orderable>Yes<\/Orderable><Taxable>No<\/Taxable><TableId>tbl-1<\/TableId><\/Item>/);
  assert.equal(r.data.results[0].code, '20000');
  assert.equal(readdirSync(backupDir).length, 0);   // nothing to back up for a create
});

test('delete_items: preview names the items, apply backs up and deletes only existing ones', async () => {
  const { call } = await connect();
  let { data } = await call('delete_items', { ids: ['test-item', 'nope'] });
  assert.equal(data.mode, 'preview');
  assert.deepEqual(data.would_delete, [{ id: 'test-item', name: 'Test item &#233; café' }]);
  assert.deepEqual(data.not_in_catalog, ['nope']);
  assert.equal(writes().length, 0);
  ({ data } = await call('delete_items', { ids: ['test-item', 'nope'], apply: true }));
  assert.match(writes()[0].body, /<Verb>delete<\/Verb><ResourceList><Catalog><ItemIDList><ID>test-item<\/ID><\/ItemIDList><\/Catalog>/);
  assert.equal(data.results[0].code, '50000');
  assert.equal(data.results[0].status, 'ok');
  assert.match(readdirSync(backupDir)[0], /-delete-/);
});

test('write stops after a busy/publishing error; nothing more is sent', async () => {
  const { call } = await connect();
  const ids = Array.from({ length: 101 }, (_, i) => `x-${i}`);
  // pretend they exist: every lookup returns the asked IDs
  handler = (r) => {
    if (r.path.endsWith('/V1/Catalog')) return { body: reply(error('10601', 'Your Store Editor is currently publishing.')) };
    const asked = [...r.body.matchAll(/<ID>([^<]*)<\/ID>/g)].map((m) => m[1]);
    return { body: reply('<ResponseResourceList><Catalog><ItemList>' + asked.map((id) => `<Item><ID>${id}</ID><Name>n</Name></Item>`).join('') + '</ItemList></Catalog></ResponseResourceList>') };
  };
  const { data } = await call('update_items', { items: ids.map((id) => ({ id, fields: { Name: 'y' } })), apply: true });
  assert.equal(writes().length, 1);
  assert.equal(data.ok, false);
  assert.match(data.stopped, /request 1 of 2/);
  assert.match(data.errors[0].hint, /publishing/);
});

after(() => { if (backupDir) rmSync(backupDir, { recursive: true, force: true }); });
