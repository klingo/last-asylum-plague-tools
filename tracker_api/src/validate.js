/**
 * Checks a JSON value against a schema of `openapi.json` (pure, no I/O). Only what our spec uses: `$ref`, `allOf`, `type`
 * (also a list, `["integer", "null"]` is a nullable integer), `properties` / `required` / `additionalProperties`, `items`,
 * `prefixItems` (the map's rows are tuples) and `enum`.
 *
 * It is the drift check: an answer the spec doesn't describe gives problems, so a new field, a missing one or another type
 * shows up. The spec's own examples go through it too (test/spec.test.js), so they can't rot. A field that is declared but
 * not `required` may be missing; an undeclared field is always a problem unless the schema says `additionalProperties: true`.
 */

/** The schema a `#/...` reference points at. */
export function deref(spec, ref) {
    if (!ref.startsWith('#/')) throw new Error(`Unsupported $ref ${ref}`);
    let node = spec;
    for (const part of ref.slice(2).split('/')) {
        node = node?.[part.replaceAll('~1', '/').replaceAll('~0', '~')];
        if (node === undefined) throw new Error(`Unresolved $ref ${ref}`);
    }
    return node;
}

/** A schema with its `$ref` followed and its `allOf` merged into one (properties and required joined). */
export function resolve(spec, schema) {
    if (schema.$ref) return resolve(spec, deref(spec, schema.$ref));
    if (!schema.allOf) return schema;
    const merged = { ...schema, properties: { ...schema.properties }, required: [...(schema.required ?? [])] };
    delete merged.allOf;
    for (const part of schema.allOf) {
        const resolved = resolve(spec, part);
        Object.assign(merged.properties, resolved.properties);
        merged.required.push(...(resolved.required ?? []));
        for (const key of ['type', 'additionalProperties', 'items', 'prefixItems']) {
            if (resolved[key] !== undefined && merged[key] === undefined) merged[key] = resolved[key];
        }
    }
    return merged;
}

/** The JSON type of a value: `integer` (a whole number), `number`, `string`, `boolean`, `null`, `array` or `object`. */
export function jsonType(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
    return typeof value;
}

const fits = (type, actual) => type === actual || (type === 'number' && actual === 'integer');

/** The most elements of one array that are looked at (the map has 15'000 cities; the first ones show the shape). */
const SAMPLE = 200;

/**
 * The problems of `value` against `schema`: `{ path, kind, message }` with kind `type`, `enum`, `unknown-field` or
 * `missing-field`. Paths use `[]` for any array element (`squads[].heroes[].id`), and the same problem is reported once.
 */
export function validate(spec, schema, value, path = '$') {
    const found = new Map();
    walk(spec, schema, value, path, found);
    return [...found.values()];
}

function report(found, path, kind, message) {
    const key = `${path}|${kind}|${message}`;
    if (!found.has(key)) found.set(key, { path, kind, message });
}

function walk(spec, schemaIn, value, path, found) {
    const schema = resolve(spec, schemaIn);
    const actual = jsonType(value);
    if (schema.type !== undefined) {
        const types = Array.isArray(schema.type) ? schema.type : [schema.type];
        if (!types.some((type) => fits(type, actual))) {
            report(found, path, 'type', `expected ${types.join(' | ')}, got ${actual}`);
            return;
        }
    }
    if (schema.enum && !schema.enum.includes(value)) report(found, path, 'enum', `${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
    if (actual === 'array') {
        if (schema.prefixItems) {
            const count = schema.prefixItems.length;
            if (value.length < count) report(found, path, 'missing-field', `row has ${value.length} values, the spec lists ${count}`);
            if (value.length > count && !schema.items) report(found, path, 'unknown-field', `row has ${value.length} values, the spec lists ${count}`);
            schema.prefixItems.forEach((item, index) => {
                if (index < value.length) walk(spec, item, value[index], `${path}[${index}]`, found);
            });
        } else if (schema.items) {
            for (const item of value.slice(0, SAMPLE)) walk(spec, schema.items, item, `${path}[]`, found);
        }
    } else if (actual === 'object') {
        const properties = schema.properties ?? {};
        for (const name of schema.required ?? []) {
            if (!(name in value)) report(found, `${path}.${name}`, 'missing-field', 'declared as required, not in the answer');
        }
        for (const [name, item] of Object.entries(value)) {
            if (name in properties) walk(spec, properties[name], item, `${path}.${name}`, found);
            else if (schema.additionalProperties && schema.additionalProperties !== true) walk(spec, schema.additionalProperties, item, `${path}.${name}`, found);
            else if (schema.additionalProperties !== true) report(found, `${path}.${name}`, 'unknown-field', `not in the spec (${jsonType(item)})`);
        }
    }
}
