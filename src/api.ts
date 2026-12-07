/**
 * Transport + reply interpretation for the Turbify Catalog API (Catalog and CatalogQuery resources).
 * Live hosts are catalog.store.turbifyapis.io (the 2013 guide's <storeid>.catalog.store.yahooapis.com is outdated).
 */
import { fieldType } from './fields.ts';
import { esc, parseReply, findAll, child, children, text, type XNode, type XVal } from './xml.ts';

export const DEFAULT_CATALOG_URL = 'https://catalog.store.turbifyapis.io/V1/Catalog';
export const DEFAULT_QUERY_URL = 'https://catalog.store.turbifyapis.io/V1/CatalogQuery';
export const DEFAULT_ORDER_URL = 'https://order.store.turbifyapis.io/V1/order';
// The order guide gives /V1/customorderstatus on the old per-store host; the path on the live host is checked live (see CLAUDE.md)
export const DEFAULT_CUSTOM_STATUS_URL = 'https://order.store.turbifyapis.io/V1/customorderstatus';
export const MAX_PER_CALL = 100;          // ItemListType / ItemIDListType maxOccurs
export const MAX_SEARCH_RECORDS = 1000;   // error 10404

export interface ApiMessage { code: string; message: string; hint?: string }

export interface CallResult {
  ok: boolean;              // HTTP 200, XML, no ErrorMessages
  http: number;
  root: XNode | null;
  errors: ApiMessage[];
  warnings: ApiMessage[];
  infos: ApiMessage[];
  contractExpiresInSecs?: number;
  processingStatus?: string;   // Order API update replies: "All OK"
}

export interface ApiOptions {
  storeId: string;
  token: string;
  catalogUrl?: string;
  queryUrl?: string;
  orderUrl?: string;
  customStatusUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export type ApiFamily = 'catalog' | 'order';

/** What the merchant or caller can do about an error code ('' when nothing specific). Codes mean different things per API. */
export function errorHint(code: string, family: ApiFamily = 'catalog'): string {
  if (family === 'order') {
    switch (code) {
      case '10009':
      case '10010':
        return 'The store ID or API token is wrong or expired, or this store has not granted API access to the token\'s Partner ID (Store Manager > Real-Time Links > API Settings).';
      case '10004': return 'There is no order with this number in the store.';
      case '10006': return 'Too many requests at the same time for this store: try again in a moment.';
      case '20002': return 'The order has one item: update shipment for the whole order (cart), not per line.';
      case '20003': return 'Use either whole-order shipment info or per-line shipment info, not both.';
      case '20017': return 'A status change needs a note.';
      case '20018': return 'Status must be 0-5 or a custom status ID (16-112). 6-8 (shipped/tracked) follow from shipment updates.';
      case '20019': return 'Shipped statuses cannot be set directly: update the shipment info instead.';
      case '20020': return 'A line number is past the number of items in the order (lines count from 0).';
      case '20021': return 'The start number is outside this store\'s order numbers (too low or too high): start the range at an existing order number (order IDs look like <store>-<number>; take one from Store Manager or an order e-mail).';
      case '20022': return 'At most 100 orders per range request.';
      case '30001': return 'This custom status ID does not exist.';
      case '30002': return 'The store has the maximum number of custom statuses.';
      case '30004': return 'The store has no custom order statuses yet.';
    }
    return '';
  }
  switch (code) {
    case '10009':
    case '10010':
      return 'The store ID or API token is wrong, expired (tokens expire yearly) or lacks Catalog API access. Check the token in Store Manager > API Settings (Real-Time Links) and the store ID.';
    case '10006':
      return 'The store is not online, or Turbify could not reach it. Try again; contact Turbify if it persists.';
    case '10404':
      return 'At most 1000 records per search: narrow start/end.';
    case '10406':
      return 'start must be 1 or more and not past the total number of records.';
    case '10600':
      return 'Too many Store Editor or Catalog Manager processes are running: try again later.';
    case '10601':
      return 'The Store Editor is publishing: try again when the publish has finished.';
    case '10602':
      return 'An action in Store Editor or Catalog Manager is in progress and the request may have been queued: read the items again later before re-sending.';
    case '10603':
      // Not in the 2013 guide. Seen live 2026-11-30: every call failed; opening Catalog Manager once in the Store Control Panel fixed it.
      return 'Turbify could not reach Catalog Manager. Opening Catalog Manager once in the Store Control Panel has fixed this before; then try again.';
    case '40011':
      return 'Quantity pricing applies to this item, so price/sale price cannot be changed this way.';
  }
  return '';
}

export const TRANSIENT_CODES = new Set(['10600', '10601', '10602', '10603', '10006']);

export class StoreApi {
  readonly storeId: string;
  private token: string;
  private catalogUrl: string;
  private queryUrl: string;
  private orderUrl: string;
  private customStatusUrl: string;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(o: ApiOptions) {
    this.storeId = o.storeId;
    this.token = o.token;
    this.catalogUrl = o.catalogUrl || DEFAULT_CATALOG_URL;
    this.queryUrl = o.queryUrl || DEFAULT_QUERY_URL;
    this.orderUrl = o.orderUrl || DEFAULT_ORDER_URL;
    this.customStatusUrl = o.customStatusUrl || DEFAULT_CUSTOM_STATUS_URL;
    this.timeoutMs = o.timeoutMs ?? 60000;
    this.fetchImpl = o.fetchImpl ?? fetch;
  }

  envelope(verb: string, resource: string, token = this.token): string {
    return '<?xml version="1.0" encoding="UTF-8"?><ystorewsRequest><Version>1.0</Version>'
      + '<StoreID>' + esc(this.storeId) + '</StoreID>'
      + '<SecurityHeader><PartnerStoreContractToken>' + esc(token) + '</PartnerStoreContractToken></SecurityHeader>'
      + '<Verb>' + verb + '</Verb><ResourceList>' + resource + '</ResourceList></ystorewsRequest>';
  }

  /** The request as it would be sent, token masked (for dry runs). */
  maskedRequest(verb: string, resource: string): string {
    return this.envelope(verb, resource, '***');
  }

  query(resource: string): Promise<CallResult> {
    return this.call(this.queryUrl, 'get', resource);
  }

  write(verb: 'create' | 'update' | 'delete', resource: string): Promise<CallResult> {
    return this.call(this.catalogUrl, verb, resource);
  }

  /** Order API: resources Order (get/update), OrderListQuery (get). */
  order(verb: 'get' | 'update', resource: string): Promise<CallResult> {
    return this.call(this.orderUrl, verb, resource, 'order');
  }

  /** Order API: CustomOrderStatus (create/update), CustomOrderStatusListQuery (get). */
  customStatus(verb: 'get' | 'create' | 'update', resource: string): Promise<CallResult> {
    return this.call(this.customStatusUrl, verb, resource, 'order');
  }

  private async call(url: string, verb: string, resource: string, family: ApiFamily = 'catalog'): Promise<CallResult> {
    const res: CallResult = { ok: false, http: 0, root: null, errors: [], warnings: [], infos: [] };
    let body: string;
    try {
      const r = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/xml; charset=UTF-8' },
        body: this.envelope(verb, resource),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      res.http = r.status;
      body = await r.text();
    } catch (e) {
      const msg = e instanceof Error ? (e.name === 'TimeoutError' ? `no reply within ${this.timeoutMs / 1000} s` : e.message + (e.cause instanceof Error ? ': ' + e.cause.message : '')) : String(e);
      res.errors.push({ code: 'network', message: msg, hint: 'Could not reach the Turbify API. Check the internet connection and try again.' });
      return res;
    }
    const root = parseReply(body);
    if (!root) {
      res.errors.push({ code: 'unreadable', message: `HTTP ${res.http}, reply is not XML: ` + body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) });
      return res;
    }
    res.root = root;
    const collect = (list: string, tag: string): ApiMessage[] =>
      children(root, list).flatMap((l) => children(l, tag)).map((m) => {
        const code = text(child(m, 'Code')).trim();
        const out: ApiMessage = { code, message: text(child(m, 'Message')).trim() };
        const hint = errorHint(code, family);
        if (hint) out.hint = hint;
        return out;
      });
    // Catalog API: ErrorMessages/Error; Order API: ErrorResourceList/Error
    res.errors = [...collect('ErrorMessages', 'Error'), ...collect('ErrorResourceList', 'Error')];
    res.warnings = collect('WarningMessages', 'Warning');
    res.infos = collect('InfoMessages', 'Info');
    const exp = text(child(root, 'ContractExpiresInSecs')).trim();
    if (/^[0-9]+$/.test(exp)) res.contractExpiresInSecs = Number(exp);
    const ps = text(child(root, 'ProcessingStatus')).trim();
    if (ps) res.processingStatus = ps;
    if (res.http !== 200 && res.errors.length === 0) res.errors.push({ code: `http-${res.http}`, message: `HTTP status ${res.http}` });
    res.ok = res.http === 200 && res.errors.length === 0;
    return res;
  }
}

/* ------------------------------------------------------------------ reply readers */

export interface Item {
  ID: string;
  [field: string]: unknown;
}

export interface OptionSpec { name: string; values: string[] }
export interface CodeSpec { value?: string; option_codes?: Array<{ code: string; options: Array<{ name: string; value: string }> }> }

/** Items of a get reply as plain objects: standard fields as text, custom fields in `custom`, OptionList and Code structured. */
export function readItems(root: XNode | null): Item[] {
  if (!root) return [];
  return findAll(root, 'Item').filter((n): n is XNode => typeof n === 'object').map(itemFromNode).filter((i) => i.ID !== '');
}

function itemFromNode(n: XNode): Item {
  const item: Item = { ID: text(child(n, 'ID')).trim() };
  for (const [k, vals] of Object.entries(n)) {
    if (k === 'ID') continue;
    if (k === 'CustomData') {
      const custom: Record<string, string> = {};
      for (const cd of vals) custom[text(child(cd, 'Name')).trim()] = text(child(cd, 'Value'));
      item.custom = custom;
    } else if (k === 'OptionList') {
      item.OptionList = readOptions(vals[0]);
    } else if (k === 'Code') {
      item.Code = readCode(vals[0]);
    } else {
      const v = vals[0];
      // the API pads some values ("10.00 "); only free-text fields keep their exact text
      item[k] = typeof v === 'string' ? (isFreeText(k) ? v : v.trim()) : simplify(v);
    }
  }
  return item;
}

export function readOptions(n: XVal | undefined): OptionSpec[] {
  return children(n, 'Option').map((o) => ({
    name: text(child(o, 'Name')),
    values: children(child(o, 'ValueList'), 'Value').map(text),
  }));
}

/** Code is a CodeType (<Code><Value>X</Value>...</Code>); plain text is accepted too. Returned as a string when there are no option codes. */
export function readCode(n: XVal | undefined): string | CodeSpec {
  if (typeof n === 'string') return n.trim();
  const value = text(child(n, 'Value')).trim();
  const lists = children(n, 'ItemCodeList');
  if (!lists.length) return value;
  return {
    value,
    option_codes: lists.map((l) => ({
      code: text(child(l, 'Value')).trim(),
      options: children(l, 'ItemCodeOption').map((o) => ({ name: text(child(o, 'Name')), value: text(child(o, 'Value')) })),
    })),
  };
}

function simplify(v: XVal): unknown {
  if (typeof v === 'string') return v;
  const o: Record<string, unknown> = {};
  for (const [k, vals] of Object.entries(v)) o[k] = vals.length === 1 ? simplify(vals[0]) : vals.map(simplify);
  return o;
}

/** IDs + record counts of a SimpleSearch/AdvancedSearch reply. */
export function readSearch(root: XNode | null): { ids: string[]; start?: number; end?: number; total?: number } {
  const ids = findAll(root ?? undefined, 'ItemIDList').flatMap((l) => children(l, 'ID').map((i) => text(i).trim())).filter(Boolean);
  const rec = findAll(root ?? undefined, 'Records')[0];
  const num = (k: string): number | undefined => {
    const t = text(child(rec, k)).trim();
    return /^[0-9]+$/.test(t) ? Number(t) : undefined;
  };
  return { ids, start: num('StartIndex'), end: num('EndIndex'), total: num('TotalRecordsCount') };
}

export interface ItemOutcome { item: string; code: string; status: 'ok' | 'partial' | 'not_found' | 'exists' | 'error'; message: string; hint?: string }

const OUTCOME: Record<string, ItemOutcome['status']> = {
  '20000': 'ok', '20001': 'partial', '40000': 'ok', '40012': 'partial', '50000': 'ok',
  '40013': 'not_found', '50010': 'not_found', '20013': 'exists',
};

/** Per-item outcomes of a create/update/delete reply (messages name the item: "Item X updated successfully."). */
export function itemOutcomes(r: CallResult, ids?: string[]): ItemOutcome[] {
  const out: ItemOutcome[] = [];
  const wanted = ids ? new Set(ids.map((i) => i.toLowerCase())) : undefined;
  for (const m of [...r.infos, ...r.warnings, ...r.errors]) {
    // "Item X updated", "item ID X is missing", "The item X already exists"; not "the input for tag Item is ..." (live 10403, 2026-12-07)
    const mm = /(?<!tag\s)item\s+(?:ID\s+)?([a-zA-Z0-9-]+)/i.exec(m.message);
    if (!mm || (wanted && !wanted.has(mm[1].toLowerCase()))) continue;
    let status = OUTCOME[m.code] ?? (r.errors.includes(m) ? 'error' : 'ok');
    if (status === 'error' && /already exists/i.test(m.message)) status = 'exists';
    const o: ItemOutcome = { item: mm[1], code: m.code, status, message: m.message };
    if (m.hint) o.hint = m.hint;
    out.push(o);
  }
  return out;
}

function isFreeText(field: string): boolean {
  const t = fieldType(field);
  return t === undefined || t.kind === 'text';
}
