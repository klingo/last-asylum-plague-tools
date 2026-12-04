import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { VIEWER_DIR, buildSite } from '../build.js';
import { previewServer } from '../preview.js';

const day = (date, members) => ({ date, fetched_at: `${date}T03:30:00Z`, server: 127, alliance: 'SoIM', members, failed: [] });
const member = (uid, name, power) => ({
    uid,
    name,
    rank: 'R1',
    power: 1,
    squads: [{ slot: 1, power, soldier_load: 1, seen_at: 1000, heroes: [{ id: 50010, lv: 150, star: 50, q: 5, awaken: 40, honor: 68, ue: 32, tier: 10 }] }],
});

function withTempDir(run) {
    const dir = mkdtempSync(join(tmpdir(), 'squad-site-'));
    return Promise.resolve(run(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

test('the site has the viewer, the ranking and one file per player, and replaces an older build', () =>
    withTempDir((dir) => {
        const out = join(dir, 'site');
        mkdirSync(out);
        writeFileSync(join(out, 'old.txt'), 'x');
        const written = buildSite([day('2026-12-01', [member(1, 'Anna', 30), member(2, 'Bob', 20)]), day('2026-12-02', [member(1, 'Anna', 31)])], out);

        assert.equal(existsSync(join(out, 'old.txt')), false);
        for (const file of ['index.html', 'app.js', 'chart.js', 'style.css', 'i18n/en.json', 'i18n/de.json', 'i18n/ru.json']) {
            assert.ok(existsSync(join(out, file)), file);
        }
        assert.equal(written.length, 3);
        const ranking = readJson(join(out, 'api', 'ranking.json'));
        assert.equal(ranking.date, '2026-12-02');
        assert.deepEqual([ranking.alliance, ranking.windowDays, ranking.staleDays, ranking.historyDays], ['SoIM', 7, 14, 90]);
        assert.deepEqual(ranking.members.map((row) => row.name), ['Anna']);
        assert.deepEqual(ranking.former.map((row) => row.name), ['Bob']);
        assert.equal('players' in ranking, false);
        const anna = readJson(join(out, 'api', 'players', '1.json'));
        assert.equal(anna.days.length, 2);
        // the squad cards need the hero's id, level, stars, quality and awakening; the rest of what is stored stays out
        assert.deepEqual(anna.slots[0].heroes, [{ id: 50010, lv: 150, star: 50, q: 5, awaken: 40 }]);
        assert.equal(JSON.stringify(anna).includes('honor'), false);
        assert.equal(readJson(join(out, 'api', 'players', '2.json')).member, false);
    }));

test('with no snapshot yet the site builds with an empty ranking', () =>
    withTempDir((dir) => {
        const out = join(dir, 'site');
        buildSite([], out);
        const ranking = readJson(join(out, 'api', 'ranking.json'));
        assert.equal(ranking.date, null);
        assert.deepEqual(ranking.members, []);
        assert.ok(existsSync(join(out, 'index.html')));
    }));

test('the viewer folder is the one the build copies', () => {
    assert.ok(existsSync(join(VIEWER_DIR, 'index.html')));
});

test('the preview serves the built files, 404 for others, and nothing outside its folder', () =>
    withTempDir(async (dir) => {
        const out = join(dir, 'site');
        buildSite([], out);
        const server = previewServer(out);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${server.address().port}`;
        try {
            const page = await fetch(`${base}/`);
            assert.equal(page.status, 200);
            assert.match(page.headers.get('content-type'), /text\/html/);
            assert.equal((await fetch(`${base}/api/ranking.json`)).headers.get('content-type'), 'application/json; charset=utf-8');
            assert.equal((await fetch(`${base}/nope.js`)).status, 404);
            assert.notEqual((await fetch(`${base}/..%2fpackage.json`)).status, 200);
        } finally {
            server.close();
        }
    }));
