/**
 * The site as the Worker serves it, `dist/`: a copy of `public/` plus the Alliance Duel under `duel/`, which is the viewer
 * of `game_ad_ranking_capture` with the weeks of its `data/`, written by its `export.py --hub` (standard library only; set
 * `PYTHON` where `python` isn't it). `npm run build`; `dev` and `deploy` run it too.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FOLDER = fileURLToPath(new URL('.', import.meta.url));
const OUT = join(FOLDER, 'dist');

rmSync(OUT, { recursive: true, force: true });
cpSync(join(FOLDER, 'public'), OUT, { recursive: true });
const exported = spawnSync(process.env.PYTHON ?? 'python', ['export.py', '--hub', '--out', join(OUT, 'duel')], {
    cwd: join(FOLDER, '..', 'game_ad_ranking_capture'),
    stdio: 'inherit',
});
if (exported.status !== 0) {
    console.error('The Alliance Duel export failed: nothing to publish.');
    process.exitCode = 1;
}
