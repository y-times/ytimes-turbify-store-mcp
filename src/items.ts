/** Builds <Item> XML for create/update from tool input, in the XSD element order, with every value checked. */
import { ITEM_FIELDS, InputError, canonicalField, checkId, normaliseValue, OPTION_NAME_PATTERN } from './fields.ts';
import { esc, valueXml } from './xml.ts';
import type { CodeSpec, Item, OptionSpec } from './api.ts';

export interface ItemInput {
  id: string;
  fields?: Record<string, string>;
  custom?: Record<string, string>;
  options?: OptionSpec[];
  code?: string | CodeSpec;
}

/** A checked change: standard fields by API name (normalised), custom fields by name, plus structured options/code. */
export interface ItemSpec {
  ID: string;
  fields: Record<string, string>;
  custom: Record<string, string>;
  options?: OptionSpec[];
  code?: string | CodeSpec;
}

const MAX_OPTIONS = 50;   // OptionListType / ValueListType / ItemCodeList maxOccurs
const MAX_CUSTOM = 100;   // CustomData maxOccurs

export function buildSpec(input: ItemInput): ItemSpec {
  const spec: ItemSpec = { ID: checkId(input.id), fields: {}, custom: {} };
  for (const [name, value] of Object.entries(input.fields ?? {})) {
    const l = name.trim().toLowerCase();
    if (l === 'id' || l === 'tableid' || l === 'table-id') throw new InputError(`${name} cannot be set as a field (the item ID is "id"; a new item's table is "table_id" on create; update cannot move an item to another table)`);
    const api = canonicalField(name);
    if (!api) throw new InputError(`"${name}" is not a standard field. Custom fields go in "custom"; list_item_fields shows an item's fields.`);
    if (api === 'OptionList') throw new InputError('Options go in the "options" parameter (the full list).');
    if (api === 'Code') { spec.code = value; continue; }
    if (typeof value !== 'string') throw new InputError(`${name} must be a string`);
    spec.fields[api] = normaliseValue(api, value);
  }
  const custom = Object.entries(input.custom ?? {});
  if (custom.length > MAX_CUSTOM) throw new InputError(`At most ${MAX_CUSTOM} custom fields per item`);
  for (const [name, value] of custom) {
    if (!OPTION_NAME_PATTERN.test(name)) throw new InputError(`Custom field name "${name}" has characters the API does not allow`);
    if (typeof value !== 'string') throw new InputError(`custom.${name} must be a string`);
    spec.custom[name] = value;
  }
  if (input.options !== undefined) spec.options = checkOptions(input.options);
  if (input.code !== undefined) spec.code = checkCode(input.code);
  if (!Object.keys(spec.fields).length && !Object.keys(spec.custom).length && spec.options === undefined && spec.code === undefined) {
    throw new InputError(`Nothing to change for item ${spec.ID}`);
  }
  return spec;
}

function checkOptions(opts: OptionSpec[]): OptionSpec[] {
  if (!Array.isArray(opts) || opts.length === 0) throw new InputError('options needs at least one option (the API cannot send an empty option list)');
  if (opts.length > MAX_OPTIONS) throw new InputError(`At most ${MAX_OPTIONS} options`);
  return opts.map((o, i) => {
    if (!o || typeof o.name !== 'string' || !o.name.trim()) throw new InputError(`options[${i}] needs a name`);
    if (!Array.isArray(o.values) || o.values.length === 0 || o.values.length > MAX_OPTIONS) throw new InputError(`options[${i}] (${o.name}) needs 1 to ${MAX_OPTIONS} values`);
    return { name: o.name, values: o.values.map(String) };
  });
}

function checkCode(c: string | CodeSpec): string | CodeSpec {
  if (typeof c === 'string') return c;
  const lists = c.option_codes ?? [];
  if (lists.length > MAX_OPTIONS) throw new InputError(`At most ${MAX_OPTIONS} option codes`);
  for (const l of lists) {
    if (!l.code || !Array.isArray(l.options) || l.options.length === 0) throw new InputError('Each option code needs "code" and at least one {name, value} option');
  }
  return c;
}

/** Option names go through the entity step too (non-ASCII -> &#NNN; text), so they match the XSD's ASCII pattern. */
function optionName(n: string): string {
  const v = valueXml(n);
  if (v.startsWith('<![CDATA[')) throw new InputError(`Option name "${n}" cannot contain <`);
  return v;
}

export function itemXml(spec: ItemSpec, tableId?: string): string {
  let x = '<Item><ID>' + esc(spec.ID) + '</ID>';
  for (const [f] of ITEM_FIELDS) {
    if (f === 'Code' && spec.code !== undefined) x += codeXml(spec.code);
    else if (f === 'OptionList' && spec.options) {
      x += '<OptionList>' + spec.options.map((o) => '<Option><Name>' + optionName(o.name) + '</Name><ValueList>'
        + o.values.map((v) => '<Value>' + valueXml(v) + '</Value>').join('') + '</ValueList></Option>').join('') + '</OptionList>';
    } else if (spec.fields[f] !== undefined) x += `<${f}>` + valueXml(spec.fields[f]) + `</${f}>`;
  }
  for (const [n, v] of Object.entries(spec.custom)) x += '<CustomData><Name>' + optionName(n) + '</Name><Value>' + valueXml(v) + '</Value></CustomData>';
  if (tableId) x += '<TableId>' + esc(tableId) + '</TableId>';
  return x + '</Item>';
}

function codeXml(c: string | CodeSpec): string {
  if (typeof c === 'string') return '<Code><Value>' + valueXml(c) + '</Value></Code>';
  let x = '<Code>';
  if (c.value !== undefined) x += '<Value>' + valueXml(c.value) + '</Value>';
  for (const l of c.option_codes ?? []) {
    x += '<ItemCodeList><Value>' + valueXml(l.code) + '</Value>'
      + l.options.map((o) => '<ItemCodeOption><Name>' + valueXml(o.name) + '</Name><Value>' + valueXml(o.value) + '</Value></ItemCodeOption>').join('')
      + '</ItemCodeList>';
  }
  return x + '</Code>';
}

/** The fields an item really has (its table decides): standard field names present in an "all" reply, custom field names. */
export function itemFieldSet(item: Item): { standard: string[]; custom: string[] } {
  const standard = Object.keys(item).filter((k) => k !== 'ID' && k !== 'custom');
  const custom = Object.keys((item.custom as Record<string, string>) ?? {});
  return { standard, custom };
}

/**
 * Refuses fields the item (or the model item for create) does not have; custom names take the catalog's own spelling.
 * OptionList and Code are always allowed (an item without options may not return OptionList at all).
 */
export function checkAgainstItem(spec: ItemSpec, item: Item, label: string): void {
  const set = itemFieldSet(item);
  const std = new Set(set.standard.map((s) => s.toLowerCase()));
  const bad: string[] = [];
  for (const f of Object.keys(spec.fields)) if (!std.has(f.toLowerCase())) bad.push(f);
  const custom: Record<string, string> = {};
  for (const [n, v] of Object.entries(spec.custom)) {
    const hit = set.custom.find((c) => c.toLowerCase() === n.toLowerCase());
    if (hit === undefined) bad.push(`custom:${n}`); else custom[hit] = v;
  }
  spec.custom = custom;
  if (bad.length) {
    throw new InputError(`${label} has no field ${bad.join(', ')}. Its fields: standard ${set.standard.join(', ') || '(none)'}; custom ${set.custom.join(', ') || '(none)'}. Standard fields outside the item's table cannot be set; custom fields go in "custom".`);
  }
}
