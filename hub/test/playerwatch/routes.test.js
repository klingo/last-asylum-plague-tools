import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { getDoc, putDoc } from '../../src/db.js';
import { MAX_PLAYERS } from '../../src/tools/playerwatch/list.js';
import { ACTION, ADMIN, VIEW, call, isolate, makeEnv } from '../helpers.js';

isolate();

const NOW = Date.now();
const calls = [];
let env;

/** The tracker's profile routes: `names` maps a name to a uid; a uid is known when it is among `known` or a name's. */
function tracker({ names = { Anna: 111 }, known = [222] } = {}) {
    calls.length = 0;
    globalThis.fetch = async (url) => {
        const { pathname, search } = new URL(url);
        calls.push(pathname + search);
        const profile = (uid, nick) => new Response(JSON.stringify({ uid, nick, shielding: 0, x: 5, y: 6, sid: 127 }), { status: 200, headers: { 'x-ratelimit-remaining': '900' } });
        const byName = pathname.match(/^\/v1\/players\/127\/(.+)$/);
        if (byName) return names[decodeURIComponent(byName[1])] ? profile(names[decodeURIComponent(byName[1])], decodeURIComponent(byName[1])) : new Response('{}', { status: 404 });
        const byId = pathname.match(/^\/v1\/players\/(\d+)$/);
        if (byId) return [...known, ...Object.values(names)].includes(Number(byId[1])) ? profile(Number(byId[1]), `P${byId[1]}`) : new Response('{}', { status: 404 });
        return new Response('{}', { status: 404 });
    };
}

const api = (path, { method = 'GET', body, password = ADMIN } = {}) => call(env, `/api/playerwatch${path}`, { method, body, password });
const list = () => getDoc(env.DB, 'playerwatch', 'list');

beforeEach(() => {
    env = makeEnv();
    tracker();
});

test('the view password reads the state, everything that changes the list is the admin\'s, Telegram\'s call is public', async () => {
    for (const [password, status] of [[null, 401], [VIEW, 200], [ACTION, 200], [ADMIN, 200]]) assert.equal((await api('/state', { password })).status, status, String(password));
    for (const [method, path, body] of [['POST', '/players', { query: 'Anna' }], ['PUT', '/active', { active: true }], ['POST', '/test'], ['DELETE', '/players/111']]) {
        for (const password of [null, VIEW, ACTION]) assert.equal((await api(path, { method, body, password })).status, password ? 403 : 401, `${method} ${path} ${password}`);
    }
    assert.equal((await api('/telegram', { method: 'POST', body: {}, password: null })).status, 404); // public, but no secret set: nothing there
    assert.equal((await api('/nothing')).status, 404);
});

test('the state of an empty list, and what each level sees of the channels', async () => {
    env = makeEnv({ DISCORD_WEBHOOK_URL: 'https://discord.test/a,https://discord.test/b', TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '1,-2,3', TELEGRAM_WEBHOOK_SECRET: 's3cret' });
    const admin = await api('/state');
    assert.deepEqual([admin.body.kid, admin.body.active, admin.body.players, admin.body.max], [127, false, [], MAX_PLAYERS]);
    assert.deepEqual(admin.body.channels, { webhooks: 2, telegram: 3, greeting: true });
    const view = await api('/state', { password: VIEW });
    assert.equal('channels' in view.body, false);
    assert.ok(!JSON.stringify(admin.body).includes('tok') && !JSON.stringify(admin.body).includes('s3cret') && !JSON.stringify(admin.body).includes('discord.test'));
});

test('adding by name looks the player up once and keeps the uid and the name they had; adding by id the same; a duplicate is refused', async () => {
    const added = await api('/players', { method: 'POST', body: { query: ' Anna ' } });
    assert.equal(added.status, 200);
    assert.deepEqual(added.body.players.map((p) => [p.uid, p.name, p.reading]), [['111', 'Anna', null]]);
    assert.deepEqual(calls, ['/v1/players/127/Anna?fresh=1']);
    assert.equal((await list()).players['111'].name, 'Anna');
    const byId = await api('/players', { method: 'POST', body: { query: '222000000000' } });
    assert.equal(byId.body.error, 'not_found');
    tracker({ known: [222000000000] });
    assert.equal((await api('/players', { method: 'POST', body: { query: '222000000000' } })).status, 200);
    assert.equal((await api('/players', { method: 'POST', body: { query: '222000000000' } })).status, 409);
    assert.equal((await api('/players', { method: 'POST', body: { query: 'Ghost' } })).body.error, 'not_found');
    assert.equal((await api('/players', { method: 'POST', body: { query: '  ' } })).body.error, 'bad_query');
});

test('the list is capped, and a full list refuses before a request is spent', async () => {
    await putDoc(env.DB, 'playerwatch', 'list', { active: false, players: Object.fromEntries(Array.from({ length: MAX_PLAYERS }, (_, i) => [String(900 + i), { name: `P${i}`, addedAt: 'x' }])) });
    calls.length = 0;
    assert.equal((await api('/players', { method: 'POST', body: { query: 'Anna' } })).body.error, 'full');
    assert.deepEqual(calls, []);
});

test('removing a player, switching on and off, and what the state shows of a player with a reading', async () => {
    await putDoc(env.DB, 'playerwatch', 'list', { active: false, players: { 111: { name: 'Anna', addedAt: 'x' }, 222: { name: 'Bob', addedAt: 'x' } } });
    await putDoc(env.DB, 'playerwatch', 'seen', { kid: 127, scanAt: NOW, bounds: { min: 1, max: 1000 }, lastScanAt: NOW, players: { 111: { nick: 'Anna', tag: 'STBF', x: 5, y: 6, kid: 127, power: 1, shielded: true, scanAt: NOW } }, checked: {}, announced: null, stalledAt: null, since: null });
    assert.equal((await api('/active', { method: 'PUT', body: { active: 'yes' } })).body.error, 'bad_request');
    const on = await api('/active', { method: 'PUT', body: { active: true } });
    assert.equal(on.body.active, true);
    assert.deepEqual(on.body.players.map((p) => [p.uid, p.reading?.shielded ?? null]), [['111', true], ['222', null]]);
    assert.equal(on.body.scanAt, NOW);
    assert.equal((await api('/players/999', { method: 'DELETE' })).body.error, 'unknown_player');
    const removed = await api('/players/111', { method: 'DELETE' });
    assert.deepEqual(removed.body.players.map((p) => p.uid), ['222']);
    assert.equal((await list()).active, true); // the switch survived the edit
});

test('the state gives each player the gatherings the Worker kept for them, and none for a player without (also from a document written before there were any)', async () => {
    await putDoc(env.DB, 'playerwatch', 'list', { active: true, players: { 111: { name: 'Anna', addedAt: 'x' }, 222: { name: 'Bob', addedAt: 'x' } } });
    const gather = { uid: '111', kind: 'herb', type: 'iron', resourceId: 308, level: 8, x: 512, y: 390, amount: 675_000, perHour: 180_000, startedAt: NOW - 3_600_000, endsAt: NOW + 9_900_000 };
    const old = { kid: 127, scanAt: NOW, bounds: { min: 1, max: 1000 }, lastScanAt: NOW, players: {}, checked: {}, announced: null, stalledAt: null, since: null }; // no `gathers` in it
    await putDoc(env.DB, 'playerwatch', 'seen', old);
    assert.deepEqual((await api('/state', { password: VIEW })).body.players.map((p) => p.gathers), [[], []]);
    await putDoc(env.DB, 'playerwatch', 'seen', { ...old, gathers: { 111: [gather] } });
    assert.deepEqual((await api('/state', { password: VIEW })).body.players.map((p) => [p.uid, p.gathers]), [['111', [gather]], ['222', []]]);
});

test('the test message goes to every channel, and says so when none is set', async () => {
    assert.equal((await api('/test', { method: 'POST' })).body.error, 'no_channels');
    env = makeEnv({ DISCORD_WEBHOOK_URL: 'https://discord.test/hook', TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '5' });
    const sent = [];
    globalThis.fetch = async (url, init) => {
        sent.push([String(url).replace('tok', 'TOKEN'), JSON.parse(init.body)]);
        return new Response(null, { status: 204 });
    };
    const answer = await api('/test', { method: 'POST' });
    assert.deepEqual(answer.body, { sent: 2, channels: 2 });
    assert.match(sent[0][1].content, /^✅ Player Watch: test message/);
    assert.deepEqual(sent[0][1].allowed_mentions, { parse: [] });
    assert.equal(sent[1][0], 'https://api.telegram.org/botTOKEN/sendMessage');
    assert.equal(sent[1][1].parse_mode, 'HTML');
});

test('/start on Telegram: the secret is checked; a chat of the list gets what is watched, any other only its id', async () => {
    env = makeEnv({ TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '5', TELEGRAM_WEBHOOK_SECRET: 'sec' });
    await putDoc(env.DB, 'playerwatch', 'list', { active: true, players: { 111: { name: 'Anna', addedAt: 'x' } } });
    const sent = [];
    globalThis.fetch = async (url, init) => {
        sent.push(JSON.parse(init.body));
        return new Response('{}', { status: 200 });
    };
    const start = async (chat, secret) => {
        const headers = secret ? { 'X-Telegram-Bot-Api-Secret-Token': secret } : {};
        return (await call(env, '/api/playerwatch/telegram', { method: 'POST', password: null, headers, body: { message: { text: '/start', chat: { id: chat } } } })).status;
    };
    assert.equal(await start(5), 404); // no secret header
    assert.equal(await start(5, 'wrong'), 404);
    assert.equal(sent.length, 0);
    assert.equal(await start(5, 'sec'), 200);
    assert.match(sent[0].text, /<b>Player Watch<\/b> alerts you/);
    assert.match(sent.map((m) => m.text).join('\n'), /• <b>Anna<\/b>/);
    sent.length = 0;
    assert.equal(await start(77, 'sec'), 200);
    assert.deepEqual(sent.map((m) => [m.chat_id, m.text]), [['77', 'Private bot. Your chat id is 77: ask the owner to add it to TELEGRAM_CHAT_ID.']]);
});
