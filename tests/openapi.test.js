import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import openapi from "../src/docs/openapi.js";

test("OpenAPI covers every application route with matching authentication", async () => {
    const documented = new Set(Object.entries(openapi.paths).flatMap(([path, methods]) =>
        Object.keys(methods).map((method) => `${method} ${path}`)));
    const implemented = new Set();
    for (const resource of ["user", "post", "comment", "notification", "tag"]) {
        const source = await readFile(new URL(`../src/routes/${resource}.route.js`, import.meta.url), "utf8");
        const routes = source.matchAll(/router\.route\("([^"]+)"\)\.(get|post|put|patch|delete)\(([^;]+)\);/g);
        for (const [, route, method, middleware] of routes) {
            const path = `/api/${resource}s${route.replace(/:(\w+)/g, "{$1}")}`.replace(/\/$/, "");
            implemented.add(`${method} ${path}`);
            const operation = openapi.paths[path]?.[method];
            assert.ok(operation, `Missing documentation for ${method} ${path}`);
            assert.equal(operation.security.length > 0, /\bprotect\b/.test(middleware), path);
            const expectedParams = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name);
            assert.deepEqual(operation.parameters.filter((p) => p.in === "path").map((p) => p.name), expectedParams);
            for (const parameter of operation.parameters.filter((p) => p.in === "path")) {
                assert.equal(parameter.required, true);
            }
        }
    }
    assert.equal(implemented.size, 59);
    assert.deepEqual(documented, implemented);
});

test("documentation uses this server and browser-managed cookie authentication", () => {
    assert.equal(openapi.servers[0].url, "/");
    assert.equal(openapi.components.securitySchemes.cookieAuth.in, "cookie");
    assert.equal(openapi.components.securitySchemes.cookieAuth.name, "token");
    const operations = Object.values(openapi.paths).flatMap(Object.values);
    assert.equal(new Set(operations.map((operation) => operation.operationId)).size, operations.length);
    assert.doesNotThrow(() => JSON.stringify(openapi));
});
