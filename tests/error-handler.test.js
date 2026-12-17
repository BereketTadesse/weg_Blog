import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { AppError, errorHandler, notFound } from "../src/middleware/errorHandler.js";

function response() {
    return {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

test("unexpected errors never expose messages, stacks, or provider data", (t) => {
    const log = t.mock.method(console, "error", () => {});
    const error = Object.assign(new Error("mongodb://username:password@internal-host"), {
        status: 400, expose: true, response: { apiKey: "secret" },
    });
    const res = response();
    errorHandler(error, {}, res, () => assert.fail("Unexpected forwarding"));
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { success: false, message: "Internal server error" });
    assert.equal(log.mock.callCount(), 1);
});

for (const status of [400, 401, 403, 404, 409, 503]) {
    test(`explicit application errors preserve status ${status} and safe message`, (t) => {
        t.mock.method(console, "error", () => {});
        const res = response();
        errorHandler(new AppError(status, "Public explanation"), {}, res, () => {});
        assert.equal(res.statusCode, status);
        assert.deepEqual(res.body, { success: false, message: "Public explanation" });
    });
}

for (const [error, status, message] of [
    [{ type: "entity.parse.failed", body: "private input" }, 400, "Invalid JSON request body"],
    [{ type: "entity.too.large" }, 413, "Request body is too large"],
    [{ name: "MulterError", message: "private upload data" }, 400, "Invalid file upload"],
    [{ name: "TokenExpiredError", message: "private token" }, 401, "Unauthorized"],
]) {
    test(`middleware error ${error.type || error.name} uses safe JSON`, () => {
        const res = response();
        errorHandler(error, {}, res, () => {});
        assert.equal(res.statusCode, status);
        assert.deepEqual(res.body, { success: false, message });
    });
}

test("already-started responses delegate instead of writing headers again", () => {
    const error = new Error("stream failure");
    let forwarded;
    errorHandler(error, {}, { headersSent: true }, (value) => { forwarded = value; });
    assert.equal(forwarded, error);
});

test("Express routes parser errors, rejected promises, and unknown routes to JSON", async (t) => {
    t.mock.method(console, "error", () => {});
    const app = express();
    app.use(express.json());
    app.post("/echo", (req, res) => res.json({ success: true }));
    app.get("/failure", async () => { throw new Error("secret provider credentials"); });
    app.use(notFound);
    app.use(errorHandler);
    const server = await new Promise((resolve, reject) => {
        const listening = app.listen(0, "127.0.0.1", (error) => error ? reject(error) : resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
    }));
    const base = `http://127.0.0.1:${server.address().port}`;
    const invalid = await fetch(`${base}/echo`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: '{"password":',
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { success: false, message: "Invalid JSON request body" });
    const failure = await fetch(`${base}/failure`);
    assert.equal(failure.status, 500);
    assert.deepEqual(await failure.json(), { success: false, message: "Internal server error" });
    const missing = await fetch(`${base}/unknown/private-token`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { success: false, message: "Route not found" });
    const success = await fetch(`${base}/echo`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: '{}',
    });
    assert.equal(success.status, 200);
    assert.deepEqual(await success.json(), { success: true });
});

for (const [name, code, status] of [
    ["ValidationError", undefined, 400], ["CastError", undefined, 400],
    ["MongoServerError", 11000, 409], ["VersionError", undefined, 409],
    ["MongoNetworkError", undefined, 503], ["MongoNetworkTimeoutError", undefined, 503],
    ["MongooseServerSelectionError", undefined, 503],
]) {
    test(`${name} maps to ${status} without leaking database details`, (t) => {
        t.mock.method(console, "error", () => {});
        const error = Object.assign(new Error("secret database details"), { name, code, keyValue: { email: "private@example.com" } });
        const res = response();
        errorHandler(error, {}, res, () => {});
        assert.equal(res.statusCode, status);
        assert.equal(res.body.success, false);
        assert.equal(JSON.stringify(res.body).includes("secret"), false);
        assert.equal(JSON.stringify(res.body).includes("private@example.com"), false);
    });
}
