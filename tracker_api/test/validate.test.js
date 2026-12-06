import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deref, jsonType, resolve, validate } from '../src/validate.js';

const spec = {
    components: {
        schemas: {
            Base: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } },
            Thing: {
                allOf: [{ $ref: '#/components/schemas/Base' }, { type: 'object', required: ['name'], properties: { name: { type: 'string' }, note: { type: ['string', 'null'] } } }],
            },
            Row: { type: 'array', prefixItems: [{ type: 'integer' }, { type: 'string' }] },
        },
    },
};
const thing = { $ref: '#/components/schemas/Thing' };

test('jsonType tells integers from decimals', () => {
    assert.deepEqual([1, 1.5, 'a', true, null, [], {}].map(jsonType), ['integer', 'number', 'string', 'boolean', 'null', 'array', 'object']);
});

test('deref follows a pointer and fails on a missing one', () => {
    assert.equal(deref(spec, '#/components/schemas/Base').type, 'object');
    assert.throws(() => deref(spec, '#/components/schemas/Nope'), /Unresolved/);
    assert.throws(() => deref(spec, 'other.json#/a'), /Unsupported/);
});

test('resolve merges allOf (properties and required)', () => {
    const merged = resolve(spec, thing);
    assert.deepEqual(Object.keys(merged.properties).sort(), ['id', 'name', 'note']);
    assert.deepEqual(merged.required.sort(), ['id', 'name']);
});

test('a matching value has no problems; an optional field may be missing', () => {
    assert.deepEqual(validate(spec, thing, { id: 1, name: 'a' }), []);
    assert.deepEqual(validate(spec, thing, { id: 1, name: 'a', note: null }), []);
});

test('a new field, a missing required field and a wrong type are reported', () => {
    const problems = validate(spec, thing, { name: 5, extra: true });
    assert.deepEqual(
        problems.map((p) => `${p.path} ${p.kind}`).sort(),
        ['$.extra unknown-field', '$.id missing-field', '$.name type'],
    );
});

test('a whole number fits "number" but a decimal does not fit "integer"', () => {
    const schema = { type: 'object', properties: { a: { type: 'number' }, b: { type: 'integer' } } };
    assert.deepEqual(validate(spec, schema, { a: 3, b: 3 }), []);
    assert.equal(validate(spec, schema, { b: 3.5 })[0].kind, 'type');
});

test('array items are checked with [] in the path, and one problem is reported once', () => {
    const schema = { type: 'array', items: thing };
    const problems = validate(spec, schema, [{ id: 1 }, { id: 2 }, { id: 3, name: 'x' }]);
    assert.equal(problems.length, 1);
    assert.equal(problems[0].path, '$[].name');
});

test('rows are tuples: length and each position are checked', () => {
    const row = { $ref: '#/components/schemas/Row' };
    assert.deepEqual(validate(spec, row, [1, 'a']), []);
    assert.equal(validate(spec, row, [1]).at(0).kind, 'missing-field');
    assert.equal(validate(spec, row, [1, 'a', 3]).at(0).kind, 'unknown-field');
    assert.equal(validate(spec, row, ['x', 'a']).at(0).path, '$[0]');
});

test('additionalProperties: a schema checks the values, true allows anything', () => {
    const map = { type: 'object', additionalProperties: { type: 'string' } };
    assert.deepEqual(validate(spec, map, { a: 'x' }), []);
    assert.equal(validate(spec, map, { a: 1 })[0].path, '$.a');
    assert.deepEqual(validate(spec, { type: 'object', additionalProperties: true }, { a: 1 }), []);
});

test('enum and null', () => {
    assert.equal(validate(spec, { enum: ['a', 'b'] }, 'c')[0].kind, 'enum');
    assert.deepEqual(validate(spec, { type: 'null' }, null), []);
    assert.equal(validate(spec, { type: 'integer' }, null)[0].kind, 'type');
});
