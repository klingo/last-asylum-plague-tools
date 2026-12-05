/**
 * Squad ranking trigger: a Cloudflare Worker whose cron starts the GitHub workflow `squads.yml` (the fetch and the
 * publishing) by `workflow_dispatch`, the same as the "Run workflow" button. GitHub's own `schedule` trigger runs hours
 * late or not at all; Cloudflare's cron fires on time, and a dispatch starts a run within seconds.
 *
 * Configuration (`wrangler.toml`, `[vars]`): `REPO` ("owner/name"), `WORKFLOW` (the file name) and `REF` (the branch whose
 * workflow file runs). Secret (`wrangler secret put GITHUB_TOKEN`): a fine-grained personal access token for that one
 * repository with the permission "Actions: Read and write" and nothing else; it expires, see README.
 *
 * GitHub answers 204 to a dispatch. A server error or a network error is tried again (3 attempts); any other answer (a
 * 401 for an expired token, a 404 for a wrong name or a token without access) can't get better by trying again. A run
 * that did not start throws, so that Cloudflare lists the invocation as failed, with the reason in its logs.
 */

const ATTEMPTS = 3;
const WAIT_MS = 2000;

/** The workflow-dispatch request for the configuration. */
export function dispatchRequest(env) {
    const { REPO, WORKFLOW, REF, GITHUB_TOKEN } = env;
    if (!REPO || !WORKFLOW || !REF) throw new Error('REPO, WORKFLOW and REF must be set in wrangler.toml');
    if (!GITHUB_TOKEN) throw new Error('The secret GITHUB_TOKEN is not set (npx wrangler secret put GITHUB_TOKEN)');
    return [
        `https://api.github.com/repos/${REPO}/actions/workflows/${encodeURIComponent(WORKFLOW)}/dispatches`,
        {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${GITHUB_TOKEN}`,
                Accept: 'application/vnd.github+json',
                'X-GitHub-Api-Version': '2022-11-28',
                'User-Agent': 'squad-ranking-trigger',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ref: REF }),
        },
    ];
}

/**
 * Starts the workflow. Resolves when GitHub accepted the dispatch; throws otherwise. `fetchFn` and `wait` are the
 * parts the tests replace.
 */
export async function startRun(env, fetchFn = fetch, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
    const [url, init] = dispatchRequest(env);
    let problem = '';
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        try {
            const response = await fetchFn(url, init);
            if (response.status === 204) return;
            problem = `GitHub answered ${response.status}: ${(await response.text()).slice(0, 300)}`;
            if (response.status < 500) break; // the request itself is wrong: asking again changes nothing
        } catch (error) {
            problem = `The request failed: ${error.message}`;
        }
        if (attempt < ATTEMPTS) await wait(WAIT_MS * attempt);
    }
    throw new Error(`The workflow ${env.WORKFLOW} was not started. ${problem}`);
}

export default {
    async scheduled(event, env) {
        try {
            await startRun(env);
        } catch (error) {
            console.error(error.message);
            throw error;
        }
    },
};
