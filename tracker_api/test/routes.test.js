import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingRoutes, normalizePath, piecesInScript, routesOf, uncoveredPieces } from '../src/routes.js';

const ours = {
    paths: {
        '/v1/players/{uid}': { get: {} },
        '/api/map': { get: {} },
        '/api/map/update': { post: {} },
        '/api/players/{uid}/trend': { get: {} },
    },
};

test('routes are METHOD plus the path with {} for every parameter', () => {
    assert.equal(normalizePath('/v1/players/{server}/{name}'), '/v1/players/{}/{}');
    assert.deepEqual([...routesOf(ours)].sort(), ['GET /api/map', 'GET /api/players/{}/trend', 'GET /v1/players/{}', 'POST /api/map/update']);
});

test('a documented route we lack is reported, a renamed parameter is not, an ignored one is skipped', () => {
    const official = {
        paths: {
            '/v1/players/{id}': { get: {} },
            '/v1/quota': { get: {} },
            '/account/keys': { post: {} },
            '/health': { get: {} },
        },
    };
    assert.deepEqual(missingRoutes(ours, official, ['/account', '/health']), ['GET /v1/quota']);
});

test('"/" in the ignore list is only the home page, not every route', () => {
    const official = { paths: { '/': { get: {} }, '/v1/quota': { get: {} } } };
    assert.deepEqual(missingRoutes(ours, official, ['/']), ['GET /v1/quota']);
});

test('pieces: a path that starts a route and a tail after an id, query strings cut off', () => {
    const script = `
        const a = await api("/api/players/" + uid + "/arena" + (fresh ? "?fresh=1" : ""));
        const b = \`/api/alliances/\${aid}/events?limit=40\`;
        fetch("/api/map?kid=" + kid);
        const c = "/static/app.css";
    `;
    const pieces = piecesInScript(script);
    assert.deepEqual(pieces.filter((p) => p.path).map((p) => p.path).sort(), ['/api/alliances/', '/api/map', '/api/players/']);
    assert.deepEqual(pieces.filter((p) => p.tail).map((p) => p.tail).sort(), ['/arena', '/events']);
});

test('uncovered pieces: covered prefixes and tails pass, new ones are listed, ignored ones skipped', () => {
    const pieces = [{ path: '/api/map' }, { path: '/api/players/' }, { path: '/api/leaderboard' }, { path: '/auth/patreon' }, { tail: '/trend' }, { tail: '/arena' }];
    assert.deepEqual(uncoveredPieces(ours, pieces, ['/auth/']), ['/api/leaderboard', '…{id}/arena']);
});
