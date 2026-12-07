/**
 * The catalog operations behind the MCP tools. Every method returns a plain JSON-able object; input problems throw InputError.
 * Writes are previews unless apply === true; an applied update or delete first saves the items' current values to a backup file.
 */
import { saveBackup } from './backup.ts';
import {
  StoreApi, MAX_PER_CALL, MAX_SEARCH_RECORDS, TRANSIENT_CODES, itemOutcomes, readItems, readSearch,
  type ApiMessage, type CallResult, type Item,
} from './api.ts';
import { ITEM_FIELDS, InputError, MANAGER_NAMES, canonicalField, checkId, describeType, fieldType } from './fields.ts';
import { buildSpec, checkAgainstItem, itemFieldSet, itemXml, type ItemInput, type ItemSpec } from './items.ts';
import { asciiEntities, esc } from './xml.ts';

/** Table ID of Turbify's default catalog table (create works with it, confirmed live 2026-12-07; the live API refuses a create without a table). */
export const DEFAULT_TABLE = 'default-table';

export type Attributes = 'all' | 'mandatory' | 'store' | 'shopping' | 'custom';

export interface CatalogOptions {
  backupDir: string;
  pauseMs?: number;   // between write calls of one request
}

type Json = Record<string, unknown>;

const PUBLISH_NOTE = 'Changes land in Catalog Manager. They reach the live store only after the merchant publishes (Store Manager > Publish); the API cannot publish.';

export class Catalog {
  readonly api: StoreApi;
  private o: CatalogOptions;

  constructor(api: StoreApi, o: CatalogOptions) {
    this.api = api;
    this.o = o;
  }

  /* ------------------------------------------------------------ read */

  /**
   * Items by ID (any number; 100 per call). An ID a multi-ID reply does not return is asked again alone before it is
   * reported as not found. On an API failure nothing is reported as not found.
   */
  async fetchItems(ids: string[], attrs: Attributes): Promise<{ ok: boolean; items: Item[]; notFound: string[]; errors: ApiMessage[]; expires?: number }> {
    const items: Item[] = [];
    const errors: ApiMessage[] = [];
    let expires: number | undefined;
    const got = (list: Item[], id: string) => list.some((i) => i.ID.toLowerCase() === id.toLowerCase());
    const notFound: string[] = [];
    for (let i = 0; i < ids.length; i += MAX_PER_CALL) {
      const chunk = ids.slice(i, i + MAX_PER_CALL);
      const r = await this.api.query(this.itemQueryXml(chunk, attrs));
      expires = r.contractExpiresInSecs ?? expires;
      if (!r.ok) return { ok: false, items, notFound: [], errors: r.errors, expires };
      const found = readItems(r.root);
      items.push(...found);
      for (const id of chunk) {
        if (got(found, id)) continue;
        if (chunk.length === 1) { notFound.push(id); continue; }
        const single = await this.api.query(this.itemQueryXml([id], attrs));
        if (!single.ok) return { ok: false, items, notFound: [], errors: single.errors, expires };
        const one = readItems(single.root);
        if (got(one, id)) items.push(...one); else notFound.push(id);
      }
    }
    return { ok: true, items, notFound, errors, expires };
  }

  private itemQueryXml(ids: string[], attrs: Attributes): string {
    return '<CatalogQuery><ItemQueryList><ItemIDList>' + ids.map((id) => '<ID>' + esc(id) + '</ID>').join('')
      + '</ItemIDList><AttributesType>' + attrs + '</AttributesType></ItemQueryList></CatalogQuery>';
  }

  async getItems(idsIn: string[], attrs: Attributes, only: string[] | undefined, maxLen: number): Promise<Json> {
    const ids = uniqueIds(idsIn);
    const r = await this.fetchItems(ids, attrs);
    if (!r.ok) return failure('Reading the items failed.', r.errors);
    let items: unknown[] = r.items;
    if (only && only.length) items = r.items.map((it) => pickFields(it, only));
    return clean({
      ok: true, store: this.api.storeId, attributes: attrs, items: truncate(items, maxLen),
      not_found: r.notFound.length ? r.notFound : undefined,
      truncated_note: maxLen > 0 ? `Values longer than ${maxLen} characters are cut; ask with max_value_length 0 for full values.` : undefined,
      notice: tokenNotice(r.expires),
    });
  }

  async listItemFields(id: string): Promise<Json> {
    const r = await this.fetchItems([checkId(id)], 'all');
    if (!r.ok) return failure('Reading the item failed.', r.errors);
    if (!r.items.length) return { ok: false, error: `Item ${id} is not in the catalog.` };
    const item = r.items[0];
    const set = itemFieldSet(item);
    const standard: Record<string, string> = {};
    for (const f of set.standard) {
      const t = fieldType(f);
      standard[f] = t ? describeType(t) : 'not in the 2013 API schema';
    }
    return clean({
      ok: true, item: item.ID, standard, custom: set.custom,
      note: 'Read live (attributes "all" returns every field of the item\'s table, empty ones included). Items in the same table share these fields. Custom field names are the catalog\'s own; search uses the same names.',
      notice: tokenNotice(r.expires),
    });
  }

  async searchItems(keyword: string, start?: number, end?: number, tableId?: string): Promise<Json> {
    if (!keyword.trim()) throw new InputError('keyword is empty');
    const body = '<CatalogQuery><SimpleSearch>' + rangeXml(start, end) + '<Keyword>' + esc(asciiEntities(keyword)) + '</Keyword>'
      + (tableId ? '<TableId>' + esc(checkId(tableId, 'Table ID')) + '</TableId>' : '') + '</SimpleSearch></CatalogQuery>';
    return this.searchResult(await this.api.query(body));
  }

  async findItems(criteria: Array<{ attribute: string; operator: string; value: string }>, match: 'all' | 'any', tableId?: string, start?: number, end?: number): Promise<Json> {
    if (criteria.length < 1 || criteria.length > 5) throw new InputError('Give 1 to 5 criteria');
    const table = tableId ? '<TableId>' + esc(checkId(tableId, 'Table ID')) + '</TableId>' : '';
    let crit = '';
    for (const c of criteria) {
      if (!['lt', 'gt', 'eq', 'cn'].includes(c.operator)) throw new InputError(`operator "${c.operator}": use lt, gt, eq or cn (lower case)`);
      if (!c.attribute.trim()) throw new InputError('attribute is empty');
      crit += '<Criteria>' + table + '<Attribute>' + esc(searchAttribute(c.attribute)) + '</Attribute><Operator>' + c.operator
        + '</Operator><Value>' + esc(asciiEntities(String(c.value))) + '</Value></Criteria>';
    }
    const body = '<CatalogQuery><AdvancedSearch>' + rangeXml(start, end) + '<Filter><Match>' + match + '</Match><CriteriaList>'
      + crit + '</CriteriaList></Filter></AdvancedSearch></CatalogQuery>';
    return this.searchResult(await this.api.query(body));
  }

  private searchResult(r: CallResult): Json {
    if (!r.ok) return failure('The search failed.', r.errors);
    const s = readSearch(r.root);
    const noMatch = r.infos.some((i) => i.code === '30010');
    return clean({
      ok: true, ids: s.ids, total: noMatch ? 0 : s.total, start: s.start, end: s.end,
      more: s.total !== undefined && s.end !== undefined && s.end < s.total ? `More results: ask again with start ${s.end + 1}.` : undefined,
      note: 'Search returns item IDs only, and they can include section or info pages (no price or sale price); use get_items for details and to check the values.',
      notice: tokenNotice(r.contractExpiresInSecs),
    });
  }

  /* ------------------------------------------------------------ write */

  async writeItems(verb: 'create' | 'update', inputs: ItemInput[], apply: boolean, tableId?: string, likeItem?: string): Promise<Json> {
    if (!inputs.length) throw new InputError('Give at least one item');
    const specs = inputs.map(buildSpec);
    const seen = new Set<string>();
    for (const s of specs) {
      const l = s.ID.toLowerCase();
      if (seen.has(l)) throw new InputError(`Item ${s.ID} appears twice`);
      seen.add(l);
    }
    if (tableId !== undefined) {
      if (verb !== 'create') throw new InputError('table_id only works with create (update cannot move an item to another table)');
      checkId(tableId, 'Table ID');
    } else if (verb === 'create') {
      // The live API refuses a create without TableId (10403 "tag Item", 2026-12-07) although the XSD marks it optional.
      tableId = DEFAULT_TABLE;
    }
    if (verb === 'create') {
      for (const s of specs) {
        const miss = ['Name', 'Price', 'Orderable', 'Taxable'].filter((f) => s.fields[f] === undefined);
        if (miss.length) throw new InputError(`create ${s.ID}: the API guide lists ${miss.join(', ')} as required`);
      }
    }

    const ids = specs.map((s) => s.ID);
    const current = await this.fetchItems(ids, 'all');
    if (!current.ok) return failure('Reading the current values failed, so nothing was sent.', current.errors);
    const byId = new Map(current.items.map((i) => [i.ID.toLowerCase(), i]));
    if (verb === 'update') {
      const missing = ids.filter((id) => !byId.has(id.toLowerCase()));
      if (missing.length) return { ok: false, error: `Not in the catalog: ${missing.join(', ')}. Nothing was sent (use create_items for new items).` };
      for (const s of specs) checkAgainstItem(s, byId.get(s.ID.toLowerCase()) as Item, `Item ${s.ID}`);
    } else {
      const exists = ids.filter((id) => byId.has(id.toLowerCase()));
      if (exists.length) return { ok: false, error: `Already in the catalog: ${exists.join(', ')}. Nothing was sent (use update_items to change them).` };
    }
    let fieldCheck = 'checked against each item\'s live fields';
    if (verb === 'create') {
      if (likeItem) {
        const like = await this.fetchItems([checkId(likeItem)], 'all');
        if (!like.ok) return failure(`Model item ${likeItem} could not be read, so nothing was sent.`, like.errors);
        if (!like.items.length) return { ok: false, error: `Model item ${likeItem} is not in the catalog. Nothing was sent.` };
        for (const s of specs) checkAgainstItem(s, like.items[0], `Model item ${likeItem}`);
        fieldCheck = `checked against the fields of ${likeItem}`;
      } else {
        fieldCheck = 'not checked: pass like_item (an existing item of the same table) to check field names before sending';
      }
    }

    const changes = specs.map((s) => changeSummary(s, verb === 'update' ? byId.get(s.ID.toLowerCase()) : undefined));
    const bodies: string[] = [];
    for (let i = 0; i < specs.length; i += MAX_PER_CALL) {
      bodies.push('<Catalog><ItemList>' + specs.slice(i, i + MAX_PER_CALL).map((s) => itemXml(s, tableId)).join('') + '</ItemList></Catalog>');
    }
    if (!apply) {
      return clean({
        ok: true, mode: 'preview', verb, store: this.api.storeId, items: specs.length, table: verb === 'create' ? tableId : undefined, field_check: fieldCheck,
        changes: truncate(changes, 500),
        request_xml: bodies.length === 1 ? this.api.maskedRequest(verb, bodies[0]) : `${bodies.length} requests of up to ${MAX_PER_CALL} items`,
        next: 'Nothing was sent. Show the user these changes; call again with apply: true only after the user has confirmed them.',
      });
    }
    const backup = verb === 'update' ? await this.saveBackup('update', current.items) : undefined;
    return this.send(verb, bodies, ids, { field_check: fieldCheck, changes: truncate(changes, 300), backup });
  }

  async deleteItems(idsIn: string[], apply: boolean): Promise<Json> {
    const ids = uniqueIds(idsIn);
    const current = await this.fetchItems(ids, 'all');
    if (!current.ok) return failure('Reading the items failed, so nothing was deleted.', current.errors);
    const existing = current.items.map((i) => i.ID);
    if (!apply) {
      return clean({
        ok: true, mode: 'preview', verb: 'delete', store: this.api.storeId,
        would_delete: current.items.map((i) => ({ id: i.ID, name: i.Name })),
        not_in_catalog: current.notFound.length ? current.notFound : undefined,
        next: 'Nothing was deleted. Deleting is permanent and breaks the items\' pages and links. Name these IDs to the user and call again with apply: true only after the user has confirmed.',
      });
    }
    if (!existing.length) return { ok: false, error: 'None of these items is in the catalog. Nothing was sent.' };
    const backup = await this.saveBackup('delete', current.items);
    const bodies: string[] = [];
    for (let i = 0; i < existing.length; i += MAX_PER_CALL) {
      bodies.push('<Catalog><ItemIDList>' + existing.slice(i, i + MAX_PER_CALL).map((id) => '<ID>' + esc(id) + '</ID>').join('') + '</ItemIDList></Catalog>');
    }
    return this.send('delete', bodies, existing, { not_in_catalog: current.notFound.length ? current.notFound : undefined, backup });
  }

  private async send(verb: 'create' | 'update' | 'delete', bodies: string[], ids: string[], extra: Json): Promise<Json> {
    const outcomes = [];
    const errors: ApiMessage[] = [];
    let allOk = true;
    let stopped: string | undefined;
    let expires: number | undefined;
    for (let n = 0; n < bodies.length; n++) {
      if (n > 0) await sleep(this.o.pauseMs ?? 500);
      const r = await this.api.write(verb, bodies[n]);
      expires = r.contractExpiresInSecs ?? expires;
      const per = itemOutcomes(r, ids);
      outcomes.push(...per);
      const named = new Set(per.map((p) => p.message));
      errors.push(...r.errors.filter((e) => !named.has(e.message)));
      if (!r.ok || per.some((p) => p.status !== 'ok')) allOk = false;
      if (!r.root || r.errors.some((e) => TRANSIENT_CODES.has(e.code) || e.code.startsWith('100'))) {
        if (n < bodies.length - 1) stopped = `Stopped after request ${n + 1} of ${bodies.length}; the rest was not sent.`;
        break;
      }
    }
    return clean({
      ok: allOk, mode: 'applied', verb, store: this.api.storeId, ...extra,
      results: outcomes.length ? outcomes : undefined, errors: errors.length ? errors : undefined, stopped,
      next: allOk ? `Read the items again with get_items to verify. ${verb !== 'delete' ? PUBLISH_NOTE : ''}`.trim()
        : 'Some items were not changed: see results (status per item). Read the items again before retrying.',
      notice: tokenNotice(expires),
    });
  }

  private saveBackup(action: string, items: Item[]): Promise<string> {
    return saveBackup(this.o.backupDir, this.api.storeId, action, items.map((i) => i.ID),
      { note: 'Values before the change. Undo = update_items (or create_items for deleted items) with these values.', items });
  }
}

/* ------------------------------------------------------------------ helpers */

function uniqueIds(ids: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    for (const part of String(raw).split(',')) {
      const id = part.trim();
      if (!id) continue;
      checkId(id);
      if (!seen.has(id.toLowerCase())) { seen.add(id.toLowerCase()); out.push(id); }
    }
  }
  if (!out.length) throw new InputError('Give at least one item ID');
  return out;
}

function pickFields(item: Item, only: string[]): Json {
  const out: Json = { ID: item.ID };
  const missing: string[] = [];
  const custom = (item.custom ?? {}) as Record<string, string>;
  for (const want of only) {
    const api = canonicalField(want) ?? want;
    const std = Object.keys(item).find((k) => k !== 'custom' && k.toLowerCase() === api.toLowerCase());
    const cus = Object.keys(custom).find((k) => k.toLowerCase() === want.toLowerCase());
    if (std) out[std] = item[std];
    if (cus) ((out.custom ??= {}) as Record<string, string>)[cus] = custom[cus];
    if (!std && !cus) missing.push(want);
  }
  if (missing.length) out.not_a_field_of_this_item = missing;
  return out;
}

function changeSummary(s: ItemSpec, cur: Item | undefined): Json {
  const curCustom = (cur?.custom ?? {}) as Record<string, string>;
  const fields: Json = {};
  for (const [f, v] of Object.entries(s.fields)) fields[f] = cur ? { current: cur[f] ?? '', new: v } : v;
  if (s.code !== undefined) fields.Code = cur ? { current: cur.Code ?? '', new: s.code } : s.code;
  if (s.options) fields.OptionList = cur ? { current: cur.OptionList ?? [], new: s.options, note: 'replaces the whole list' } : s.options;
  const custom: Json = {};
  for (const [n, v] of Object.entries(s.custom)) custom[n] = cur ? { current: curCustom[n] ?? '', new: v } : v;
  return clean({ id: s.ID, name: cur?.Name, fields: Object.keys(fields).length ? fields : undefined, custom: Object.keys(custom).length ? custom : undefined });
}

/** Advanced search takes Catalog Manager attribute names: API names are mapped back (SalePrice -> sale-price, Name -> name). */
function searchAttribute(a: string): string {
  const api = canonicalField(a);
  if (!api || api === 'OptionList') return a.trim() === 'OptionList' ? 'options' : a.trim();
  const manager = Object.entries(MANAGER_NAMES).find(([, v]) => v === api)?.[0];
  return manager ?? (ITEM_FIELDS.some(([f]) => f === api) ? api.toLowerCase() : a.trim());
}

function rangeXml(start?: number, end?: number): string {
  let x = '';
  if (start !== undefined) {
    if (!Number.isInteger(start) || start < 1) throw new InputError('start must be 1 or more');
    x += `<StartIndex>${start}</StartIndex>`;
  }
  if (end !== undefined) {
    if (!Number.isInteger(end) || end < 1) throw new InputError('end must be 1 or more');
    if (end - (start ?? 1) + 1 > MAX_SEARCH_RECORDS) throw new InputError(`At most ${MAX_SEARCH_RECORDS} records per search`);
    x += `<EndIndex>${end}</EndIndex>`;
  }
  return x;
}

export function failure(what: string, errors: ApiMessage[]): Json {
  const transient = errors.some((e) => TRANSIENT_CODES.has(e.code) || e.code === 'network');
  return clean({ ok: false, error: what, errors, retry: transient ? 'This is usually temporary: try again later.' : undefined });
}

export function tokenNotice(secs?: number): string | undefined {
  if (secs === undefined) return undefined;
  const days = Math.floor(secs / 86400);
  return days <= 30 ? `The API token expires in ${days} day(s). The merchant renews it in Store Manager (API Settings).` : undefined;
}

/** Cuts long string values (0 = no limit). */
export function truncate<T>(v: T, max: number): T {
  if (max <= 0) return v;
  if (typeof v === 'string') return (v.length > max ? v.slice(0, max) + ` ... [${v.length} chars]` : v) as T;
  if (Array.isArray(v)) return v.map((x) => truncate(x, max)) as T;
  if (v && typeof v === 'object') {
    const o: Json = {};
    for (const [k, x] of Object.entries(v)) o[k] = k === 'ID' || k === 'id' ? x : truncate(x, max);
    return o as T;
  }
  return v;
}

export function clean(o: Json): Json {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
