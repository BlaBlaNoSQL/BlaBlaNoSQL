/**
 * Proof of index use on trips_search (issue #27): runs the real queries of the back end (Q11, Q12, Q26, Q28) through
 * explain("executionStats") instead of reading their documents, then sums up each winning plan. Read only.
 * Usage and expected plans: docs/bases/mongodb.md, "Preuves explain()".
 */

/** Stages that read the whole collection or sort in memory: either one in a plan of the doc is a regression. */
const COLLECTION_SCAN = "COLLSCAN";
const MEMORY_SORTS = new Set(["SORT", "SORT_KEY_GENERATOR", "$sort"]);

/** Aggregation stages that only carry the query part: its plan is already in the winning plan. */
const CURSOR_STAGES = new Set(["$cursor", "$geoNearCursor"]);

/**
 * A Db whose trips_search answers find() and aggregate() with their plan, not their documents. The models of the back
 * end run unchanged on it: each toArray() records the explain() of the query it would have sent and returns [].
 * @param {import("mongodb").Db} db Real database, read only
 * @returns {{ db: object, plans: object[] }} `plans` fills up as the models query `db`
 */
export function createExplainingDb(db) {
    const plans = [];
    const record = async (cursor) => {
        plans.push(await cursor.explain("executionStats"));
        return [];
    };
    const explaining = {
        collection(name) {
            const real = db.collection(name);
            return {
                find: (filter, options) => ({ toArray: () => record(real.find(filter, options)) }),
                aggregate: (pipeline, options) => ({ toArray: () => record(real.aggregate(pipeline, options)) }),
            };
        },
    };
    return { db: explaining, plans };
}

/** Every object of a plan tree, parent first (inputStage, inputStages, queryPlan of the slot based engine). */
function* planNodes(node) {
    if (!node || typeof node !== "object") return;
    yield node;
    yield* planNodes(node.queryPlan);
    yield* planNodes(node.inputStage);
    for (const child of node.inputStages ?? []) yield* planNodes(child);
}

/**
 * One line for a plan tree, last stage first: "LIMIT <- FETCH <- IXSCAN". Identical sibling inputs are counted
 * instead of repeated: $geoNear scans its index once per ring around the point, "12 × (FETCH <- IXSCAN)".
 */
function planText(node) {
    if (!node.stage && node.queryPlan) return planText(node.queryPlan);
    const inputs = node.inputStage ? [node.inputStage] : (node.inputStages ?? []);
    if (inputs.length === 0) return node.stage;
    const groups = [];
    for (const text of inputs.map(planText)) {
        const last = groups.at(-1);
        if (last?.text === text) last.count += 1;
        else groups.push({ text, count: 1 });
    }
    const children = groups.map(({ text, count }) => (count > 1 ? `${count} × (${text})` : text));
    return `${node.stage} <- ${children.length > 1 ? `[${children.join(", ")}]` : children[0]}`;
}

/** First value of `key` met in a depth-first walk of an explain() output (find and aggregate nest them differently). */
function findKey(value, key) {
    if (!value || typeof value !== "object") return undefined;
    if (Object.hasOwn(value, key)) return value[key];
    for (const child of Object.values(value)) {
        const found = findKey(child, key);
        if (found !== undefined) return found;
    }
    return undefined;
}

/** Names of the aggregation stages left after the query part ($group, $sort…), in order. */
function pipelineStages(explain) {
    return (explain.stages ?? []).map((stage) => Object.keys(stage)[0]).filter((name) => !CURSOR_STAGES.has(name));
}

/**
 * Short form of an explain("executionStats") output: winning plan stages, indexes read, figures read and returned.
 * The sort counts as in memory when the plan or the pipeline after it sorts (no index gives that order).
 * @param {object} explain Output of find().explain() or aggregate().explain()
 * @returns {{ plan: string, stages: string[], indexes: string[], pipeline: string[], collectionScan: boolean, memorySort: boolean,
 *   nReturned: number | null, keysExamined: number | null, docsExamined: number | null }}
 */
export function summarizePlan(explain) {
    const winningPlan = findKey(explain, "winningPlan");
    if (!winningPlan) throw new Error("explain() output without winningPlan: was the query run on MongoDB?");
    const nodes = [...planNodes(winningPlan)].filter((node) => typeof node.stage === "string");
    const stages = nodes.map((node) => node.stage);
    const stats = findKey(explain, "executionStats") ?? {};
    const pipeline = pipelineStages(explain);
    return {
        plan: planText(winningPlan),
        stages,
        indexes: [...new Set(nodes.map((node) => node.indexName).filter(Boolean))],
        pipeline,
        collectionScan: stages.includes(COLLECTION_SCAN),
        memorySort: [...stages, ...pipeline].some((stage) => MEMORY_SORTS.has(stage)),
        nReturned: stats.nReturned ?? null,
        keysExamined: stats.totalKeysExamined ?? null,
        docsExamined: stats.totalDocsExamined ?? null,
    };
}

/**
 * Whether a summed-up plan reads the index the doc announces, never the whole collection.
 * @param {ReturnType<typeof summarizePlan>} summary
 * @param {string} expectedIndex
 */
export function usesIndex(summary, expectedIndex) {
    return summary.indexes.includes(expectedIndex) && !summary.collectionScan;
}

/**
 * Lines printed for one query, in the shape pasted in docs/bases/mongodb.md.
 * @param {{ label: string, expectedIndex: string, summary: ReturnType<typeof summarizePlan> }} result
 * @returns {string[]}
 */
export function formatSummary({ label, expectedIndex, summary }) {
    const verdict = usesIndex(summary, expectedIndex) ? "OK" : "KO";
    const figures = `nReturned ${summary.nReturned}, keysExamined ${summary.keysExamined}, docsExamined ${summary.docsExamined}`;
    return [
        `${label}: ${verdict} (expected index: ${expectedIndex})`,
        `  plan: ${summary.plan}${summary.pipeline.length ? ` | then ${summary.pipeline.join(", ")}` : ""}`,
        `  indexes read: ${summary.indexes.join(", ") || "none"}; sort in memory: ${summary.memorySort ? "yes" : "no"}`,
        `  ${figures}`,
    ];
}
