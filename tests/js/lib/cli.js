// Command-line handling for run.js, kept apart from the runner so it can be tested on its own.
// Pure ES module (no gi imports): the VS Code extension's tests import it from Node too.

/** Prefix of every machine-readable line in --json mode; any other line is plain test output. */
export const EVENT_PREFIX = "@@cjs-test ";

/**
 * Parses the run.js arguments.
 *
 *   [filter]     substring of "<file> <name>" (human mode, as before)
 *   --json       print one EVENT_PREFIX + JSON line per event instead of the human report
 *   --list       only list the tests; nothing is run
 *   --id <id>    run exactly the test "<file> › <name>"; repeatable
 *
 * @param {string[]} argv - The program arguments.
 * @returns {{filter: string, json: boolean, list: boolean, ids: string[]}} The options.
 * @throws {Error} On an unknown option or an --id without a value.
 */
export function parseArgs(argv) {
    const opts = { filter: "", json: false, list: false, ids: [] };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--json") opts.json = true;
        else if (arg === "--list") opts.list = true;
        else if (arg === "--id") {
            if (i + 1 >= argv.length) throw new Error("--id needs a test id");
            opts.ids.push(argv[++i]);
        } else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`);
        else opts.filter = arg;
    }
    return opts;
}

/** The id that --id and the JSON events use for a registered test. */
export const testId = (t) => `${t.file} › ${t.name}`;

/**
 * Fails when two tests share an id: --id could not tell them apart, and an editor would show
 * one result for both.
 *
 * @param {{file: string, name: string}[]} tests - The registered tests.
 * @throws {Error} Naming the first duplicated id.
 */
export function assertUniqueIds(tests) {
    const seen = new Set();
    for (const t of tests) {
        const id = testId(t);
        if (seen.has(id)) throw new Error(`duplicate test id: ${id}`);
        seen.add(id);
    }
}

/**
 * Selects the tests to run: the exact ids when given, otherwise the substring filter.
 * An unknown id is an error, so a stale selection (e.g. a renamed test) is not silently
 * reported as "0 tests run".
 *
 * @param {{file: string, name: string}[]} tests - The registered tests.
 * @param {{filter: string, ids: string[]}} opts - Parsed options (see parseArgs).
 * @returns {{file: string, name: string}[]} The tests to run, in the requested order.
 * @throws {Error} Listing every unknown id.
 */
export function selectTests(tests, { filter, ids }) {
    if (ids.length) {
        const byId = new Map(tests.map((t) => [testId(t), t]));
        const missing = ids.filter((id) => !byId.has(id));
        if (missing.length) throw new Error(`unknown test id(s): ${missing.join(", ")}`);
        return ids.map((id) => byId.get(id));
    }
    return tests.filter((t) => `${t.file} ${t.name}`.includes(filter));
}

/** Formats one machine-readable event line for --json mode. */
export const eventLine = (event) => EVENT_PREFIX + JSON.stringify(event);
