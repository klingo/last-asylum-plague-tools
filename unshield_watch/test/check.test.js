import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, parseDotenv, readServer } from '../check.js';

test('parseDotenv reads KEY=value lines, with or without quotes, and skips the rest', () => {
    const text = '# a comment\r\nLAT_API_KEY=lap_abc\nDISCORD_WEBHOOK_URL="https://x.test/a?b=c"\n\nnot a line\n';
    assert.deepEqual(parseDotenv(text), { LAT_API_KEY: 'lap_abc', DISCORD_WEBHOOK_URL: 'https://x.test/a?b=c' });
});

test('readServer takes SERVER from the [vars] and is null without one', () => {
    assert.equal(readServer('name = "x"\n[vars]\nSERVER = 127\nALLIANCES = []\n'), 127);
    assert.equal(readServer('# SERVER = 5\nname = "x"\n'), null);
});

const profile = {
    nick: 'Anna',
    uid: 42,
    sid: 127,
    union_abbr: 'STBF',
    shielding: 0,
    x: 537,
    y: 422,
    power: 189_599_950,
    map_updated_at: 1000,
    last_seen_at: 4600,
};

test('describe shows the shield, alliance, position and the age of the data', () => {
    const text = describe(profile, 993, 1000 * 1000 + 3_600_000 * 2);
    assert.match(text, /^Anna \[STBF\] \(K127\) {2}id 42$/m);
    assert.match(text, /shield: {4}UNSHIELDED/);
    assert.match(text, /position: {2}X 537 : Y 422/);
    assert.match(text, /power: {5}189\.6M/);
    assert.match(text, /map scan: {2}120 min ago/);
    assert.match(text, /last seen: 60 min ago/);
    assert.match(text, /requests left today: 993/);
});

test('describe copes with a shielded player without an alliance or position', () => {
    const bare = { ...profile, shielding: 1, union_abbr: '', x: null, map_updated_at: undefined };
    const text = describe(bare, undefined, 0);
    assert.match(text, /\[no alliance\]/);
    assert.match(text, /shield: {4}shielded/);
    assert.match(text, /position: {2}unknown/);
    assert.match(text, /map scan: {2}unknown/);
    assert.match(text, /requests left today: unknown/);
});
