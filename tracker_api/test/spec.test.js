import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deref, validate } from '../src/validate.js';

const spec = JSON.parse(readFileSync(fileURLToPath(new URL('../openapi.json', import.meta.url)), 'utf8'));
const METHODS = ['get', 'post', 'put', 'delete', 'patch'];
const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.entries(item)
        .filter(([method]) => METHODS.includes(method))
        .map(([method, operation]) => ({ path, method, operation })),
);

/** Every `$ref` string in the document. */
function refsOf(node, found = []) {
    if (Array.isArray(node)) node.forEach((item) => refsOf(item, found));
    else if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
            if (key === '$ref') found.push(value);
            else refsOf(value, found);
        }
    }
    return found;
}

test('every $ref resolves', () => {
    const refs = refsOf(spec);
    assert.ok(refs.length > 50);
    for (const ref of refs) assert.doesNotThrow(() => deref(spec, ref), ref);
});

test('every operation has a unique operationId, a tag, a summary and a description', () => {
    const ids = operations.map(({ operation }) => operation.operationId);
    assert.equal(new Set(ids).size, ids.length, 'operationIds are unique');
    for (const { path, method, operation } of operations) {
        const where = `${method.toUpperCase()} ${path}`;
        assert.ok(operation.operationId, `${where}: operationId`);
        assert.ok(operation.tags?.length, `${where}: tag`);
        assert.ok(operation.summary, `${where}: summary`);
        assert.ok(operation.description, `${where}: description`);
        assert.ok('x-cost' in operation, `${where}: x-cost`);
        assert.ok(Array.isArray(operation['x-used-by']) || method === 'post', `${where}: x-used-by`);
    }
});

test('every path parameter of a route is declared', () => {
    const parameters = (list = []) => list.map((p) => (p.$ref ? deref(spec, p.$ref) : p));
    for (const { path, operation } of operations) {
        const declared = parameters(operation.parameters).filter((p) => p.in === 'path').map((p) => p.name).sort();
        const inPath = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).sort();
        assert.deepEqual(declared, inPath, path);
    }
});

test('every successful answer has a schema and an example, and the example matches the schema', () => {
    let checked = 0;
    for (const { path, method, operation } of operations) {
        // A route that is never called has no known answer to describe (the map update's 403 text is the exception).
        if (operation['x-never-called'] && Object.keys(operation.responses).join() === 'default') continue;
        for (const [status, answer] of Object.entries(operation.responses)) {
            const response = answer.$ref ? deref(spec, answer.$ref) : answer;
            const json = response.content?.['application/json'];
            assert.ok(json, `${method} ${path} ${status}: a JSON body`);
            assert.ok(json.schema, `${method} ${path} ${status}: a schema`);
            assert.ok(json.example !== undefined, `${method} ${path} ${status}: an example`);
            const problems = validate(spec, json.schema, json.example);
            assert.deepEqual(problems, [], `${method} ${path} ${status}: the example doesn't match its schema`);
            checked++;
        }
    }
    assert.ok(checked > 30);
});

test('the known undocumented parts are marked', () => {
    const properties = spec.components.schemas.PlayerCore.properties;
    assert.equal(properties.shielding['x-undocumented'], true);
    assert.equal(spec.components.schemas.PlayerDetail.properties.squads['x-undocumented'], true);
    const getMap = spec.paths['/v1/map/{server}'].get;
    assert.equal(getMap.operationId, 'getMap');
    assert.match(getMap.description, /EMPTY on every server/); // the rows of thieves and caravans were never seen: the spec says so
    for (const layer of ['thieves', 'caravans']) assert.equal(spec.components.schemas.MapResponse.properties[layer]['x-meaning'], 'inferred', layer);
    assert.equal(spec.components.schemas.Quota.properties.pro['x-seen-values'][0], true);
});

test("the website's map routes are gone from the spec and left out of the drift check", () => {
    for (const path of ['/api/map', '/api/map/update', '/api/map/update/status']) assert.equal(spec.paths[path], undefined, path);
    assert.ok(spec['x-ignored-routes'].includes('/api/map'));
    for (const name of ['MapCityRow', 'MapThiefRow', 'MapMechRow', 'MapEscortRow', 'MapUpdateStatus']) assert.equal(spec.components.schemas[name], undefined, name);
});

test('a route that starts work is a POST that says who may call it and when, and the tools call it from one place', () => {
    const starts = operations.filter(({ operation }) => operation['x-starts-work']);
    assert.deepEqual(starts.map(({ operation }) => operation.operationId), ['postMapUpdate']);
    for (const { method, operation } of starts) {
        assert.equal(method, 'post');
        assert.match(operation.description, /action password/);
        assert.match(operation.description, /only when somebody with the action password presses/);
        assert.match(operation.description, /never by a script/); // by itself only for a watched page, within the key's slots (hub/src/tools/caravans/auto.js)
        assert.ok(operation['x-used-by'].length > 0);
    }
});

test('the map job is free, and the map and its scan cost one request each', () => {
    assert.deepEqual(['/v1/map/{server}', '/v1/map/{server}/update', '/v1/map/jobs/{job_id}'].map((path) => Object.values(spec.paths[path])[0]['x-cost']), [1, 1, 0]);
});

test('a route marked never-called is a POST (nothing we only read) and says so', () => {
    const never = operations.filter(({ operation }) => operation['x-never-called']);
    assert.ok(never.length >= 2);
    for (const { path, method, operation } of never) {
        assert.equal(method, 'post', path);
        assert.match(operation.description, /never call/i, path);
    }
});

test('the routes the tools use are all in the spec', () => {
    const used = new Set(operations.flatMap(({ operation }) => operation['x-used-by']));
    for (const wanted of ['hub/src/tools/squads/job.js#tick', 'hub/src/tools/plunder/index.js#refreshAll', 'hub/src/tools/arena/index.js#refreshAll', 'hub/src/tools/caravans/index.js#handle']) {
        assert.ok(used.has(wanted), wanted);
    }
});

test('the ignored routes are prefixes', () => {
    assert.ok(Array.isArray(spec['x-ignored-routes']));
    for (const prefix of spec['x-ignored-routes']) assert.ok(prefix.startsWith('/'), prefix);
});

test('every x-used-by names a file of the repository and a function it exports', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    let checked = 0;
    for (const { operation } of operations) {
        for (const reference of operation['x-used-by'] ?? []) {
            const [file, name] = reference.split('#');
            const source = readFileSync(`${root}${file}`, 'utf8');
            assert.match(source, new RegExp(`export (async )?(function|const) ${name}[\\s(]`), `${reference}: no such export`);
            checked++;
        }
    }
    assert.ok(checked >= 10);
});
