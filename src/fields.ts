/**
 * Standard Item fields of the Turbify Catalog API, in the XSD sequence order (the API needs that order).
 * Source: Catalog API XSD + guide, January 2013 update (Part B 1.5 and 2.1).
 *
 * OptionList and Code are structured (see items.ts); every other field is a single text value.
 */

export type FieldType =
  | { kind: 'text' }
  | { kind: 'yesno' }
  | { kind: 'price' }      // "12.50" or quantity pricing "10 5 45" (base, then quantity/price pairs)
  | { kind: 'saleprice' }  // price, "10%" or "NIL" (clears it)
  | { kind: 'amount' }     // number with up to 2 decimals
  | { kind: 'url' }
  | { kind: 'enum'; values: string[] }
  | { kind: 'code' }       // CodeType: <Code><Value>..</Value><ItemCodeList>..</ItemCodeList></Code>
  | { kind: 'options' };   // OptionListType

const text = { kind: 'text' } as const;
const yesno = { kind: 'yesno' } as const;

export const ITEM_FIELDS: ReadonlyArray<readonly [string, FieldType]> = [
  ['Name', text],
  ['Code', { kind: 'code' }],
  ['Price', { kind: 'price' }],
  ['SalePrice', { kind: 'saleprice' }],
  ['ShipWeight', { kind: 'amount' }],
  ['Orderable', yesno],
  ['Taxable', yesno],
  ['GiftCert', yesno],
  ['OptionList', { kind: 'options' }],
  ['Headline', text],
  ['Caption', text],
  ['Abstract', text],
  ['Label', text],
  ['NeedBill', yesno],
  ['NeedPayment', yesno],
  ['NeedShip', yesno],
  ['Availability', { kind: 'enum', values: ['SAME_DAY', 'NEXT_DAY', '2_3_DAY', '3_4_DAY', '5_7_DAY', '1_2_WEEKS', '2_3_WEEKS', '4_6_WEEKS', '6_8_WEEKS', 'CONTACT_US', 'IN_STOCK', 'AVAILABLE', 'OUT_OF_STOCK', 'PRE_ORDER'] }],
  ['PersonalizationCharge', { kind: 'amount' }],
  ['ProductURL', { kind: 'url' }],
  ['Manufacturer', text],
  ['Brand', text],
  ['Gender', { kind: 'enum', values: ['men', 'women', 'unisex'] }],
  ['Inyshopping', yesno],
  ['Upc', text],
  ['ManufacturerPartNumber', text],
  ['ModelNumber', text],
  ['ISBN', text],
  ['MerchantCategory', text],
  ['Classification', { kind: 'enum', values: ['new', 'overstock', 'damaged', 'returned', 'refurbished', 'open box', 'liquidation', 'used'] }],
  ['Condition', { kind: 'enum', values: ['New', 'Like new', 'Very good', 'Good', 'Acceptable', 'Refurbished', 'Used'] }],
  ['Color', text],
  ['Size', text],
  ['Msrp', text],
  ['AgeGroup', { kind: 'enum', values: ['infant', 'toddler', 'child', 'pre-teen', 'teen', 'adult'] }],
  ['AgeRange', text],
  ['Medium', { kind: 'enum', values: ['CD', 'Casette', 'MiniDisc', 'LPd', 'EP', '45', 'VHS', 'Beta', '8mm', 'Laser Disc', 'DVD', 'VCD'] }],
  ['PromoText', text],
  ['StyleNumber', text],
  ['Style', text],
  ['Ypath', text],
  ['YahooShoppingCategory', text],
  ['EAN', text],
];

const FIELD_MAP = new Map(ITEM_FIELDS.map(([n, t]) => [n.toLowerCase(), [n, t] as const]));

/** Catalog Manager names (guide Part B 1.5) that differ from the API name, lower case -> API name. */
export const MANAGER_NAMES: Record<string, string> = {
  'sale-price': 'SalePrice', 'ship-weight': 'ShipWeight', 'gift-certificate': 'GiftCert',
  'need-bill': 'NeedBill', 'need-payment': 'NeedPayment', 'need-ship': 'NeedShip',
  'personalization-charge': 'PersonalizationCharge', 'product-url': 'ProductURL', 'in-yshopping': 'Inyshopping',
  'manufacturer-part-number': 'ManufacturerPartNumber', 'model-number': 'ModelNumber',
  'merchant-category': 'MerchantCategory', 'age-group': 'AgeGroup', 'age-range': 'AgeRange',
  'promo-text': 'PromoText', 'style-number': 'StyleNumber', 'yahoo-shopping-category': 'YahooShoppingCategory',
  'options': 'OptionList',
};

export class InputError extends Error {}

/** API name of a standard field (case-insensitive; Catalog Manager names accepted), or null when it is not one. */
export function canonicalField(name: string): string | null {
  const l = name.trim().toLowerCase();
  const hit = FIELD_MAP.get(l);
  if (hit) return hit[0];
  return MANAGER_NAMES[l] ?? null;
}

export function fieldType(apiName: string): FieldType | undefined {
  return FIELD_MAP.get(apiName.toLowerCase())?.[1];
}

/** Human description of a field's accepted format (for errors and the field list). */
export function describeType(t: FieldType): string {
  switch (t.kind) {
    case 'text': return 'text (HTML allowed)';
    case 'yesno': return 'yes or no';
    case 'price': return 'price like 12.50, or quantity pricing "10 5 45" (base price, then quantity/price pairs)';
    case 'saleprice': return 'price like 9.99, a percentage like 10%, or NIL to clear it';
    case 'amount': return 'number with up to 2 decimals';
    case 'url': return 'http(s) URL with a lower-case host';
    case 'enum': return 'one of: ' + t.values.join(', ');
    case 'code': return 'item code (text), optionally with option-specific codes';
    case 'options': return 'full option list (replaces the whole list)';
  }
}

/** Checks and normalises a scalar value for a standard field (patterns from the XSD). Throws InputError. */
export function normaliseValue(apiName: string, raw: string): string {
  const t = fieldType(apiName);
  if (!t) throw new InputError(`Unknown field ${apiName}`);
  const v = raw.trim();
  const bad = (): never => { throw new InputError(`${apiName}: "${raw}" is not valid; expected ${describeType(t)}`); };
  switch (t.kind) {
    case 'yesno':
      if (!/^(yes|no)$/i.test(v)) bad();
      return v[0].toUpperCase() + v.slice(1).toLowerCase();
    case 'price':
      if (!/^[0-9]+(\.[0-9]{1,2})?(\s[0-9]+\s[0-9]+(\.[0-9]{1,2})?)*$/.test(v)) bad();
      return v;
    case 'saleprice':
      if (!/^([0-9]+(\.[0-9]{1,2})?(\s[0-9]+\s[0-9]+(\.[0-9]{1,2})?)*|[0-9]+(\.[0-9]{1,2})?%|NIL)$/.test(v)) bad();
      return v;
    case 'amount':
      if (!/^[0-9]+(\.[0-9]{1,2})?$/.test(v)) bad();
      return v;
    case 'url':
      if (!/^https?:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*(:[0-9]+)?(\/.*)?$/.test(v)) bad();
      return v;
    case 'enum': {
      const hit = t.values.find((x) => x.toLowerCase() === v.toLowerCase());
      if (hit === undefined) bad();
      return hit as string;
    }
    case 'code':
    case 'options':
      throw new InputError(`${apiName} is structured: use the ${t.kind === 'code' ? 'code' : 'options'} parameter`);
    default:
      return raw; // text: kept exactly as given (HTML is not trimmed)
  }
}

export const ID_PATTERN = /^[a-zA-Z0-9-]+$/;           // ystoreCatalogIDType, also table and store IDs
export const OPTION_NAME_PATTERN = /^[a-zA-Z0-9@\s'!#$%"<>()*+,./:;?_{|}-]+$/; // ystoreOptionNameInputType (custom field names, option names)

export function checkId(id: string, what = 'Item ID'): string {
  const v = id.trim();
  if (!ID_PATTERN.test(v)) throw new InputError(`${what} "${id}": only letters, digits and - are allowed`);
  return v;
}
