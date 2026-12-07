/**
 * Order API operations behind the MCP tools (non-bulk Order API, guide of 2013-10-03 + XSD 2013-09-12).
 * The Payment API (charges, refunds, voids) is deliberately not included: it moves money.
 * Order updates and custom-status writes are previews unless apply === true; an applied order update first saves the order.
 */
import { StoreApi, type ApiMessage, type CallResult } from './api.ts';
import { InputError } from './fields.ts';
import { esc, child, children, findAll, text, type XNode, type XVal } from './xml.ts';
import { saveBackup } from './backup.ts';
import { clean, failure, tokenNotice } from './catalog.ts';

type Json = Record<string, unknown>;

export const INCLUDE_VALUES = ['all', 'status', 'shipmentinfo', 'shiptoinfo', 'billtoinfo', 'buyeremail', 'itemlist', 'ordertotals', 'customfields'] as const;
export type Include = typeof INCLUDE_VALUES[number];
export const SHIPPERS = ['ups', 'usps', 'fedex', 'airborne', 'dhl'] as const;
export const MAX_RANGE = 100;   // guide 2.2.2: at most 100 orders (and 100 KB) per range reply

export const STATUS_NAMES: Record<string, string> = {
  '0': 'OK', '1': 'Fraudulent', '2': 'Cancelled', '3': 'Returned', '4': 'On Hold', '5': 'Pending Review',
  '6': 'Partially Shipped', '7': 'Fully Shipped', '8': 'Tracked',
};

export function statusLabel(id: string): string {
  if (STATUS_NAMES[id]) return STATUS_NAMES[id];
  const n = Number(id);
  return n >= 16 && n <= 112 ? 'Custom status' : 'Status ' + id;
}

export interface ShipmentInput { ship_state: string; tracking_number?: string; shipper?: string; email_customer?: boolean }
export interface PartyInput {
  first_name?: string; last_name?: string; phone_number?: string; company?: string; email?: string;
  address1?: string; address2?: string; city?: string; country?: string; state?: string; zip?: string;
}
export interface OrderUpdateInput {
  order_id: string;
  status?: { id: number; note: string };
  shipment?: ShipmentInput;
  item_shipments?: Array<ShipmentInput & { line_number: number }>;
  ship_to?: PartyInput;
  bill_to?: PartyInput;
  buyer_email?: string;
  merchant_note?: string;
}
export interface CustomStatusInput { status_id?: number; code?: string; message_to_buyer?: string; include_in_stats?: boolean; in_use?: boolean }

export interface OrdersOptions { backupDir: string }

export class Orders {
  readonly api: StoreApi;
  private o: OrdersOptions;

  constructor(api: StoreApi, o: OrdersOptions) {
    this.api = api;
    this.o = o;
  }

  /** "mystore-13966" or "13966" -> "13966" (the API takes digits only). */
  orderNumber(id: string | number): string {
    const s = String(id).trim();
    if (/^[0-9]+$/.test(s)) return s;
    const m = /^(.+)-([0-9]+)$/.exec(s);
    if (m && m[1].toLowerCase() === this.api.storeId.toLowerCase()) return m[2];
    throw new InputError(`"${s}" is not an order number of store ${this.api.storeId} (use the number, e.g. 13966, or ${this.api.storeId}-13966)`);
  }

  /* ------------------------------------------------------------ read */

  async fetchOrder(num: string, include: Include[]): Promise<{ r: CallResult; order?: Json }> {
    const r = await this.api.order('get', '<OrderListQuery><Filter>' + includeXml(include) + '</Filter><QueryParams><OrderID>' + num + '</OrderID></QueryParams></OrderListQuery>');
    const node = findAll(r.root ?? undefined, 'Order')[0];
    return { r, order: r.ok && node && typeof node === 'object' ? readOrder(node, this.api.storeId) : undefined };
  }

  async getOrder(id: string, include: Include[]): Promise<Json> {
    const num = this.orderNumber(id);
    const { r, order } = await this.fetchOrder(num, checkInclude(include));
    if (!r.ok) return orderFailure('Reading the order failed.', r.errors);
    if (!order) return { ok: false, error: `The reply for order ${num} contained no order.` };
    return clean({ ok: true, store: this.api.storeId, order, notice: tokenNotice(r.contractExpiresInSecs) });
  }

  async listOrders(start: number, end: number | undefined, count: number | undefined, include: Include[]): Promise<Json> {
    if (!Number.isInteger(start) || start < 0) throw new InputError('start must be an order number');
    if ((end === undefined) === (count === undefined)) throw new InputError('Give either end (last order number) or count (number of orders)');
    let q: string;
    if (end !== undefined) {
      if (!Number.isInteger(end) || end < start) throw new InputError('end must be a number not below start');
      if (end - start + 1 > MAX_RANGE) throw new InputError(`At most ${MAX_RANGE} orders per call`);
      q = `<IntervalRange><Start>${start}</Start><End>${end}</End></IntervalRange>`;
    } else {
      if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > MAX_RANGE) throw new InputError(`count must be 1 to ${MAX_RANGE}`);
      q = `<CountedRange><Start>${start}</Start><Count>${count}</Count></CountedRange>`;
    }
    const inc = checkInclude(include);
    if (inc.includes('itemlist') || inc.includes('customfields')) throw new InputError('Ranges support all, status, shipmentinfo, shiptoinfo, billtoinfo, buyeremail and ordertotals (item lists: use get_order or "all")');
    const r = await this.api.order('get', '<OrderListQuery><Filter>' + includeXml(inc) + '</Filter><QueryParams>' + q + '</QueryParams></OrderListQuery>');
    if (!r.ok) return orderFailure('Reading the orders failed.', r.errors);
    const orders = findAll(r.root ?? undefined, 'Order').filter((n): n is XNode => typeof n === 'object').map((n) => readOrder(n, this.api.storeId));
    return clean({
      ok: true, store: this.api.storeId, count: orders.length, orders,
      note: 'Order numbers without an order are skipped. A reply is limited to 100 orders and 100 KB: ask for fewer fields or a smaller range if orders are missing.',
      notice: tokenNotice(r.contractExpiresInSecs),
    });
  }

  /* ------------------------------------------------------------ update order */

  async updateOrder(input: OrderUpdateInput, apply: boolean): Promise<Json> {
    const num = this.orderNumber(input.order_id);
    const { body, summary } = buildOrderUpdate(num, input);
    const { r, order } = await this.fetchOrder(num, ['all']);
    if (!r.ok) return orderFailure('Reading the order failed, so nothing was sent.', r.errors);
    if (!order) return { ok: false, error: `Order ${num} could not be read, so nothing was sent.` };
    const lines = Array.isArray(order.items) ? (order.items as Json[]).length : 0;
    if (input.item_shipments) {
      if (lines <= 1) throw new InputError(`Order ${num} has ${lines} item line(s): use "shipment" for the whole order (error 20002 otherwise).`);
      const bad = input.item_shipments.filter((s) => s.line_number >= lines);
      if (bad.length) throw new InputError(`Order ${num} has lines 0-${lines - 1}; line ${bad.map((b) => b.line_number).join(', ')} does not exist.`);
    }
    const current = clean({
      statuses: order.statuses, shipment: order.shipment, ship_to: input.ship_to ? order.ship_to : undefined,
      bill_to: input.bill_to ? order.bill_to : undefined, buyer_email: input.buyer_email !== undefined ? order.buyer_email : undefined,
      item_shipments: input.item_shipments ? (order.items as Json[]).map((i) => ({ line_number: i.line_number, item_id: i.item_id, shipment: i.shipment })) : undefined,
    });
    if (!apply) {
      return clean({
        ok: true, mode: 'preview', store: this.api.storeId, order: num, current, change: summary,
        request_xml: this.api.maskedRequest('update', body),
        next: 'Nothing was sent. Show the user this change' + (summary.email_customer ? ' (the customer WILL be e-mailed)' : '') + '; call again with apply: true only after the user has confirmed it.',
      });
    }
    const backup = await saveBackup(this.o.backupDir, this.api.storeId, 'order-update', [num], { note: 'The order before the change (contains customer data; delete when no longer needed).', order });
    const w = await this.api.order('update', body);
    if (!w.ok) return clean({ ...orderFailure('The order update failed.', w.errors), backup });
    return clean({
      ok: true, mode: 'applied', store: this.api.storeId, order: num, change: summary, processing_status: w.processingStatus, backup,
      next: 'Read the order again with get_order to verify.', notice: tokenNotice(w.contractExpiresInSecs),
    });
  }

  /* ------------------------------------------------------------ custom statuses */

  async fetchCustomStatus(id: number): Promise<{ r: CallResult; status?: Json }> {
    const r = await this.api.customStatus('get', `<CustomOrderStatusListQuery><CustomQueryParams><StatusID>${id}</StatusID></CustomQueryParams></CustomOrderStatusListQuery>`);
    const n = findAll(r.root ?? undefined, 'CustomOrderStatus')[0];
    return { r, status: r.ok && n && typeof n === 'object' ? readCustomStatus(n) : undefined };
  }

  /**
   * Custom statuses by ID. Without IDs it checks 16 upward and stops after 10 unused IDs in a row (the API has no "list all";
   * statuses are numbered from 16, max 112).
   */
  async listCustomStatuses(ids?: number[]): Promise<Json> {
    const scan = !ids || ids.length === 0;
    const list = scan ? range(16, 112) : ids.map(checkCustomId);
    const found: Json[] = [];
    const unused: number[] = [];
    let gap = 0;
    for (const id of list) {
      const { r, status } = await this.fetchCustomStatus(id);
      const codes = r.errors.map((e) => e.code);
      if (codes.includes('30004')) return { ok: true, store: this.api.storeId, statuses: [], note: 'The store has no custom order statuses.' };
      if (codes.includes('30001') || codes.includes('30009')) {
        unused.push(id);
        if (scan && found.length >= 0 && ++gap >= 10) break;
        continue;
      }
      if (!r.ok) return orderFailure(`Reading custom status ${id} failed.`, r.errors);
      gap = 0;
      if (status) found.push(status);
    }
    return clean({
      ok: true, store: this.api.storeId, statuses: found,
      not_found: !scan && unused.length ? unused : undefined,
      note: scan ? 'Checked IDs from 16 up and stopped after 10 unused IDs in a row; pass status_ids to check others. Use a status ID with update_order to mark orders.' : undefined,
    });
  }

  async writeCustomStatus(verb: 'create' | 'update', input: CustomStatusInput, apply: boolean): Promise<Json> {
    let current: Json | undefined;
    if (verb === 'create') {
      if (input.status_id !== undefined) throw new InputError('A new status gets its ID from Turbify: leave status_id out (error 30008).');
      for (const k of ['code', 'message_to_buyer', 'include_in_stats', 'in_use'] as const) {
        if (input[k] === undefined) throw new InputError(`create needs ${k} (the guide lists code, message_to_buyer, include_in_stats and in_use as required)`);
      }
    } else {
      if (input.status_id === undefined) throw new InputError('update needs status_id');
      checkCustomId(input.status_id);
      if (input.code === undefined && input.message_to_buyer === undefined && input.include_in_stats === undefined && input.in_use === undefined) throw new InputError('Nothing to change');
      const { r, status } = await this.fetchCustomStatus(input.status_id);
      if (!r.ok) return orderFailure(`Reading custom status ${input.status_id} failed, so nothing was sent.`, r.errors);
      current = status;
    }
    const body = '<CustomOrderStatus>'
      + (input.status_id !== undefined ? `<StatusID>${input.status_id}</StatusID>` : '')
      + (input.code !== undefined ? '<Code>' + chk(input.code.trim(), 'code', 'user') + '</Code>' : '')
      + (input.message_to_buyer !== undefined ? '<MsgToBuyer>' + chk(input.message_to_buyer.trim(), 'message_to_buyer', 'user') + '</MsgToBuyer>' : '')
      + (input.include_in_stats !== undefined ? `<IncludeInStats>${input.include_in_stats}</IncludeInStats>` : '')
      + (input.in_use !== undefined ? `<InUse>${input.in_use}</InUse>` : '')
      + '</CustomOrderStatus>';
    if (!apply) {
      return clean({
        ok: true, mode: 'preview', verb, store: this.api.storeId, current, new: clean({ ...input }),
        request_xml: this.api.maskedRequest(verb, body),
        warning: verb === 'create' ? 'Custom statuses cannot be deleted through the API (set in_use false to retire one), and a store can hold a limited number.' : undefined,
        next: 'Nothing was sent. Call again with apply: true only after the user has confirmed.',
      });
    }
    const w = await this.api.customStatus(verb, body);
    if (!w.ok) return orderFailure(`The custom status ${verb} failed.`, w.errors);
    const n = findAll(w.root ?? undefined, 'CustomOrderStatus')[0];
    const created = n && typeof n === 'object' ? readCustomStatus(n) : undefined;
    return clean({
      ok: true, mode: 'applied', verb, store: this.api.storeId, status: created, processing_status: w.processingStatus,
      next: 'Check with list_custom_statuses.', notice: tokenNotice(w.contractExpiresInSecs),
    });
  }
}

/* ------------------------------------------------------------------ building the update */

function buildOrderUpdate(num: string, u: OrderUpdateInput): { body: string; summary: Json } {
  const summary: Json = {};
  let x = `<Order><OrderID>${num}</OrderID>`;   // XSD OrderType sequence order below
  if (u.status) {
    const id = u.status.id;
    if (!Number.isInteger(id) || !((id >= 0 && id <= 5) || (id >= 16 && id <= 112))) {
      throw new InputError('status.id must be 0-5 (0 OK, 1 Fraudulent, 2 Cancelled, 3 Returned, 4 On Hold, 5 Pending Review) or a custom status 16-112. Shipped statuses (6-8) follow from shipment updates.');
    }
    if (!u.status.note || !u.status.note.trim()) throw new InputError('status.note is required (the API refuses a status change without a note, error 20017)');
    x += `<StatusList><OrderStatus><StatusID>${id}</StatusID><Note>${chk(u.status.note, 'status.note', 'user')}</Note></OrderStatus></StatusList>`;
    summary.status = { id, label: statusLabel(String(id)), note: u.status.note };
  }
  if (u.shipment && u.item_shipments) throw new InputError('Use either shipment (whole order) or item_shipments (per line), not both (error 20003).');
  if (u.shipment) {
    x += '<CartShipmentInfo>' + shipmentXml(u.shipment) + '</CartShipmentInfo>';
    summary.shipment = u.shipment;
  }
  if (u.ship_to) { x += '<ShipToInfo>' + partyXml(u.ship_to, 'ship_to') + '</ShipToInfo>'; summary.ship_to = u.ship_to; }
  if (u.bill_to) { x += '<BillToInfo>' + partyXml(u.bill_to, 'bill_to') + '</BillToInfo>'; summary.bill_to = u.bill_to; }
  if (u.buyer_email !== undefined) {
    if (!/^[^\s@]+@[^\s@]+$/.test(u.buyer_email.trim())) throw new InputError('buyer_email is not an e-mail address');
    x += '<BuyerEmail>' + chk(u.buyer_email.trim(), 'buyer_email', 'user') + '</BuyerEmail>';
    summary.buyer_email = u.buyer_email.trim();
  }
  if (u.item_shipments) {
    if (!u.item_shipments.length || u.item_shipments.length > 50) throw new InputError('item_shipments needs 1 to 50 lines');
    const seen = new Set<number>();
    x += '<ItemList>';
    for (const s of u.item_shipments) {
      if (!Number.isInteger(s.line_number) || s.line_number < 0) throw new InputError('line_number must be 0 or more (lines count from 0)');
      if (seen.has(s.line_number)) throw new InputError(`line ${s.line_number} appears twice`);
      seen.add(s.line_number);
      x += `<Item><LineNumber>${s.line_number}</LineNumber><ItemShipmentInfo>` + shipmentXml(s) + '</ItemShipmentInfo></Item>';
    }
    x += '</ItemList>';
    summary.item_shipments = u.item_shipments;
  }
  if (u.merchant_note !== undefined) {
    if (!u.merchant_note.trim()) throw new InputError('merchant_note is empty');
    x += '<MerchantNotes>' + esc(u.merchant_note) + '</MerchantNotes>';   // xs:string: any text ("Café" stored fine, live 2026-12-07)
    summary.merchant_note = u.merchant_note + '  (added to the existing notes)';
  }
  if (Object.keys(summary).length === 0) throw new InputError('Nothing to change (error 20027 otherwise)');
  const emails = (u.shipment?.email_customer === true) || (u.item_shipments ?? []).some((s) => s.email_customer === true);
  if (emails) summary.email_customer = true;
  return { body: x + '</Order>', summary };
}

function shipmentXml(s: ShipmentInput): string {
  if (!s.ship_state || !s.ship_state.trim()) throw new InputError('ship_state is required: "shipped", "clear" (removes the shipment state) or your own text');
  let x = '';
  if (s.tracking_number !== undefined) x += '<TrackingNumber>' + chk(s.tracking_number.trim(), 'tracking_number', 'user') + '</TrackingNumber>';
  if (s.shipper !== undefined) {
    const sh = s.shipper.trim().toLowerCase();
    if (!(SHIPPERS as readonly string[]).includes(sh)) throw new InputError(`shipper must be one of ${SHIPPERS.join(', ')} (leave it out for other carriers)`);
    x += `<Shipper>${sh}</Shipper>`;
  }
  x += '<ShipState>' + chk(s.ship_state.trim(), 'ship_state', 'user') + '</ShipState>';
  if (s.email_customer !== undefined) x += `<EmailCustomer>${s.email_customer ? 'true' : 'false'}</EmailCustomer>`;
  return x;
}

function partyXml(p: PartyInput, label: string): string {
  const g = ([['first_name', 'FirstName'], ['last_name', 'LastName'], ['phone_number', 'PhoneNumber'], ['company', 'Company'], ['email', 'Email']] as const)
    .filter(([k]) => p[k] !== undefined).map(([k, t]) => {
      const kind = k === 'phone_number' ? 'phone' : k === 'company' || k === 'email' ? 'user' : 'address';
      return `<${t}>` + chk(String(p[k]).trim(), `${label}.${k}`, kind) + `</${t}>`;
    }).join('');
  const a = ([['address1', 'Address1'], ['address2', 'Address2'], ['city', 'City'], ['country', 'Country'], ['state', 'State'], ['zip', 'Zip']] as const)
    .filter(([k]) => p[k] !== undefined).map(([k, t]) => `<${t}>` + chk(String(p[k]).trim(), `${label}.${k}`, 'address') + `</${t}>`).join('');
  if (!g && !a) throw new InputError(`${label} needs at least one field`);
  return (g ? '<GeneralInfo>' + g + '</GeneralInfo>' : '') + (a ? '<AddressInfo>' + a + '</AddressInfo>' : '');
}

/*
 * Order API value formats (order XSD 2013-09-12). The live API enforces them: a Company with "é" was refused with 10402 "Company needs
 * to be specified in correct format" and the whole update was dropped (2026-12-07). None of them may be empty, so a field cannot be
 * cleared through the API. MerchantNotes is xs:string (any text). XSD \s = space, tab, CR, LF.
 *   user    ystoreUserInputType    [a-zA-Z0-9.+-@\s]+   (the range + to @ is + , - . / 0-9 : ; < = > ? @)
 *   address ystoreAddressInputType [a-zA-Z0-9./',+#\s"\-(^)]+
 *   phone   ystorePhoneNumberInputType [0-9-]+
 */
export const ORDER_FORMATS = {
  user: { re: /^[a-zA-Z0-9 \t\r\n+,\-./:;<=>?@]+$/, allowed: 'letters A-Z, digits, spaces and + , - . / : ; < = > ? @ (no accents, apostrophes, underscores, & or brackets)' },
  address: { re: /^[a-zA-Z0-9 \t\r\n.\/',+#"\-(^)]+$/, allowed: 'letters A-Z, digits, spaces and . / \' , + # " - ( ) ^ (no accents or &)' },
  phone: { re: /^[0-9-]+$/, allowed: 'digits and - (no spaces or brackets)' },
} as const;

/** Checks a value against its Order API format (nothing is sent if one fails) and XML-escapes it. */
function chk(s: string, field: string, kind: keyof typeof ORDER_FORMATS): string {
  if (s === '') throw new InputError(`${field} is empty: the Order API cannot clear a field, only set a new value`);
  if (!ORDER_FORMATS[kind].re.test(s)) throw new InputError(`${field}: the Order API accepts only ${ORDER_FORMATS[kind].allowed} here`);
  return esc(s);
}

/* ------------------------------------------------------------------ reading */

function t(n: XVal | undefined, k: string): string | undefined {
  const c = child(n, k);
  return c === undefined ? undefined : text(c).trim();
}

function readShipment(n: XVal | undefined): Json | undefined {
  if (!n || typeof n === 'string') return undefined;
  return clean({ ship_state: t(n, 'ShipState'), tracking_number: t(n, 'TrackingNumber'), shipper: t(n, 'Shipper') });
}

function readParty(n: XVal | undefined): Json | undefined {
  if (!n || typeof n === 'string') return undefined;
  const g = child(n, 'GeneralInfo');
  const a = child(n, 'AddressInfo');
  return clean({
    first_name: t(g, 'FirstName'), last_name: t(g, 'LastName'), phone_number: t(g, 'PhoneNumber'), company: t(g, 'Company'), email: t(g, 'Email'),
    address1: t(a, 'Address1'), address2: t(a, 'Address2'), city: t(a, 'City'), country: t(a, 'Country'), state: t(a, 'State'), zip: t(a, 'Zip'),
  });
}

export function readOrder(n: XNode, storeId: string): Json {
  const num = t(n, 'OrderID') ?? '';
  const statuses = children(child(n, 'StatusList'), 'OrderStatus').map((s) => {
    const id = t(s, 'StatusID') ?? '';
    return clean({ id, label: statusLabel(id), note: t(s, 'Note') });
  });
  const items = children(child(n, 'ItemList'), 'Item').map((i) => clean({
    line_number: t(i, 'LineNumber'), item_id: t(i, 'ItemID'), item_code: t(i, 'ItemCode'), quantity: t(i, 'Quantity'),
    unit_price: t(i, 'UnitPrice'), description: t(i, 'Description'), url: t(i, 'URL'), taxable: t(i, 'Taxable'), thumbnail_url: t(i, 'ThumbnailURL'),
    options: children(child(i, 'SelectedOptionList'), 'Option').map((o) => ({ name: t(o, 'Name'), value: t(o, 'Value') })),
    shipment: readShipment(child(i, 'ItemShipmentInfo')),
  }));
  for (const i of items) if (Array.isArray(i.options) && !i.options.length) delete i.options;
  const tot = child(n, 'OrderTotals');
  const totals = tot && typeof tot === 'object' ? clean({
    subtotal: t(tot, 'Subtotal'), shipping: t(tot, 'Shipping'), tax: t(tot, 'Tax'), gift_wrap: t(tot, 'GiftWrap'), discount: t(tot, 'Discount'),
    coupon: t(tot, 'Coupon'), gift_certificate: t(tot, 'GiftCertificate'), credit: t(tot, 'Credit'),
    adjustments: children(child(tot, 'MiscAdjustmentList'), 'MiscAdjustment').map((m) => ({ name: t(m, 'Name'), value: t(m, 'Value') })),
    promotions: children(child(tot, 'Promotions'), 'AppliedPromotion').map((p) => clean({ id: t(p, 'Id'), name: t(p, 'Name'), type: t(p, 'Type'), discount: t(p, 'Discount'), message: t(p, 'Message') })),
    total: t(tot, 'Total'),
  }) : undefined;
  if (totals && Array.isArray(totals.adjustments) && !totals.adjustments.length) delete totals.adjustments;
  if (totals && Array.isArray(totals.promotions) && !totals.promotions.length) delete totals.promotions;
  const custom: Record<string, string | string[]> = {};
  for (const f of children(child(n, 'CustomFieldsList'), 'CustomField')) {
    const k = t(f, 'Key') ?? '';
    const v = t(f, 'Value') ?? '';
    const prev = custom[k];
    custom[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];   // keys can repeat (XSD sample)
  }
  const pp = child(n, 'PayPalReviewInfo');
  const notes = child(n, 'MerchantNotes');
  return clean({
    order_id: num ? `${storeId}-${num}` : undefined, order_number: num || undefined,
    created: t(n, 'CreationTime'), last_updated: t(n, 'LastUpdatedTime'),
    statuses: statuses.length ? statuses : undefined,
    shipment: readShipment(child(n, 'CartShipmentInfo')), ship_method: t(n, 'ShipMethod'),
    ship_to: readParty(child(n, 'ShipToInfo')), bill_to: readParty(child(n, 'BillToInfo')),
    paypal_review: pp && typeof pp === 'object' ? clean({ status: t(pp, 'PayPalReviewStatus'), seller_protection: t(pp, 'SellerProtection') }) : undefined,
    buyer_email: t(n, 'BuyerEmail'),
    items: items.length ? items : undefined, totals,
    referer: t(n, 'Referer'), entry_point: t(n, 'EntryPoint'),
    merchant_notes: notes === undefined ? undefined : text(notes).trim(),
    buyer_comments: t(n, 'BuyerComments'), gift_message: t(n, 'GiftMessage'),
    payment_processor: t(n, 'PaymentProcessor'), payment_type: t(n, 'PaymentType'), currency: t(n, 'Currency'),
    custom_fields: Object.keys(custom).length ? custom : undefined, buyer_ip: t(n, 'BuyerIP'),
  });
}

function readCustomStatus(n: XVal): Json {
  return clean({ status_id: t(n, 'StatusID'), code: t(n, 'Code'), message_to_buyer: t(n, 'MsgToBuyer'), include_in_stats: t(n, 'IncludeInStats'), in_use: t(n, 'InUse') });
}

/* ------------------------------------------------------------------ helpers */

function checkInclude(inc: Include[]): Include[] {
  const list = inc.length ? inc : ['all' as Include];
  for (const i of list) if (!(INCLUDE_VALUES as readonly string[]).includes(i)) throw new InputError(`include "${i}": use ${INCLUDE_VALUES.join(', ')}`);
  return [...new Set(list)];
}

function includeXml(inc: Include[]): string {
  return inc.map((i) => `<Include>${i}</Include>`).join('');
}

function checkCustomId(id: number): number {
  if (!Number.isInteger(id) || id < 16 || id > 112) throw new InputError('Custom status IDs are 16 to 112');
  return id;
}

function range(a: number, b: number): number[] {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

function orderFailure(what: string, errors: ApiMessage[]): Json {
  const f = failure(what, errors);
  if (errors.some((e) => e.code === '10006')) f.retry = 'Too many requests at once: try again in a moment.';
  return f;
}
