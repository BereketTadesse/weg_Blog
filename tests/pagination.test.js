import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { findPage, pageOptions, pageResult } from "../src/utils/pagination.js";
import openapi from "../src/docs/openapi.js";

const id = (n) => n.toString(16).padStart(24, "0");

for (const limit of ["0", "-1", "51", "1.5", "10abc", "1e2", ["1", "2"], {}, "9007199254740992"]) {
    test(`page size ${JSON.stringify(limit)} is rejected`, () => {
        assert.throws(() => pageOptions({ limit }), (error) => error.statusCode === 400);
    });
}

test("page size boundaries and cursors", () => {
    assert.equal(pageOptions().limit, 10);
    assert.equal(pageOptions({ limit: "1" }).limit, 1);
    assert.equal(pageOptions({ limit: "50", after: id(1) }).limit, 50);
    for (const after of ["", "bad", [id(1)], {}]) {
        assert.throws(() => pageOptions({ after }), (error) => error.statusCode === 400);
    }
});

test("empty, exact-sized, and extra-row pages return correct continuation metadata", () => {
    assert.deepEqual(pageResult([], 2), { items: [], pagination: { limit: 2, nextcursor: null, hasnextpage: false } });
    const rows = [3, 2, 1].map((n) => ({ _id: id(n) }));
    assert.deepEqual(pageResult(rows, 2), {
        items: rows.slice(0, 2), pagination: { limit: 2, nextcursor: id(2), hasnextpage: true },
    });
    assert.equal(pageResult(rows.slice(0, 2), 2).pagination.nextcursor, null);
});

// Small query adapter lets tests exercise filtering, ordering, and cursor boundaries
// together without requiring an external database.
function modelFor(rows) {
    const calls = [];
    function matches(row, filter) {
        if (filter.$and) return filter.$and.every((clause) => matches(row, clause));
        return Object.entries(filter).every(([key, expected]) => {
            if (expected && typeof expected === "object") {
                if (expected.$lt) return row[key] < expected.$lt;
                if (expected.$gt) return row[key] > expected.$gt;
                if (expected.$in) return expected.$in.includes(row[key]);
            }
            return row[key] === expected;
        });
    }
    return {
        calls,
        find(filter) {
            const call = { filter };
            calls.push(call);
            const request = {
                sort(sort) { call.sort = sort; return request; },
                limit(limit) { call.limit = limit; return request; },
                populate() { return request; },
                select() { return request; },
                then(resolve, reject) {
                    const result = rows.filter((row) => matches(row, filter))
                        .sort((a, b) => a._id.localeCompare(b._id) * call.sort._id)
                        .slice(0, call.limit);
                    return Promise.resolve(result).then(resolve, reject);
                },
            };
            return request;
        },
    };
}

for (const direction of [-1, 1]) {
    test(`cursor pages in direction ${direction} have no duplicates or skipped rows`, async () => {
        const rows = [1, 2, 3, 4, 5].map((n) => ({ _id: id(n), status: "published", createdAt: new Date(0) }));
        rows.push({ _id: id(6), status: "draft" });
        const model = modelFor(rows);
        const result = [];
        let after;
        do {
            const page = await findPage(model, { status: "published" }, { limit: "2", ...(after ? { after } : {}) }, { direction });
            result.push(...page.items.map((row) => row._id));
            after = page.pagination.nextcursor;
        } while (after);
        assert.deepEqual(result, (direction === -1 ? [5, 4, 3, 2, 1] : [1, 2, 3, 4, 5]).map(id));
        assert.equal(new Set(result).size, 5);
        assert.ok(model.calls.every((call) => call.limit === 3));
    });
}

test("cursor combines with existing follower ID filters instead of replacing them", async () => {
    const model = modelFor([1, 2, 3, 4].map((n) => ({ _id: id(n) })));
    const page = await findPage(model, { _id: { $in: [id(1), id(3)] } }, { after: id(4), limit: "1" });
    assert.deepEqual(page.items.map((row) => row._id), [id(3)]);
    assert.equal(page.pagination.nextcursor, id(3));
    const next = await findPage(model, { _id: { $in: [id(1), id(3)] } }, { after: id(3), limit: "1" });
    assert.deepEqual(next.items.map((row) => row._id), [id(1)]);
    assert.equal(next.pagination.hasnextpage, false);
});

test("new records and deleted cursor records do not disrupt a descending continuation", async () => {
    const rows = [1, 2, 3, 4].map((n) => ({ _id: id(n) }));
    const model = modelFor(rows);
    const first = await findPage(model, {}, { limit: "2" });
    rows.push({ _id: id(5) });
    rows.splice(rows.findIndex((row) => row._id === first.pagination.nextcursor), 1);
    const next = await findPage(model, {}, { limit: "2", after: first.pagination.nextcursor });
    assert.deepEqual(next.items.map((row) => row._id), [id(2), id(1)]);
});

test("every paginated route validates and documents bounded page sizes", async () => {
    const groups = {
        post: ["getAllPosts", "getdraftPosts", "getPostsByAuthor", "searchPosts"],
        comment: ["getCommentsByPost", "getRepliesByComment"],
        user: ["getFollowers", "getFollowing", "getUserProfile"],
    };
    let count = 0;
    for (const [resource, handlers] of Object.entries(groups)) {
        const source = await readFile(new URL(`../src/routes/${resource}.route.js`, import.meta.url), "utf8");
        for (const line of source.split("\n").filter((line) => line.startsWith("router.route"))) {
            if (!handlers.some((handler) => line.endsWith(`${handler});`))) continue;
            assert.match(line, /validatePagination|validatePostList/);
            const route = line.match(/router\.route\("([^"]+)"\)/)[1].replace(/:(\w+)/g, "{$1}");
            const operation = openapi.paths[`/api/${resource}s${route}`].get;
            const limit = operation.parameters.find((parameter) => parameter.name === "limit");
            assert.equal(limit.schema.maximum, 50);
            assert.equal(limit.schema.default, 10);
            assert.ok(operation.parameters.some((parameter) => parameter.name === "after"));
            count++;
        }
    }
    assert.equal(count, 10);
});
