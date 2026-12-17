import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import express from "express";
import multer from "multer";
import * as validators from "../src/middleware/validate.js";
import { AppError, errorHandler } from "../src/middleware/errorHandler.js";
import User from "../src/models/user.model.js";

function run(middleware, req, ...params) {
    let calls = 0;
    let error;
    middleware(req, {}, (value) => { calls++; error = value; }, ...params);
    assert.equal(calls, 1);
    return error;
}
function invalid(middleware, req, ...params) {
    const error = run(middleware, req, ...params);
    assert.ok(error instanceof AppError);
    assert.equal(error.statusCode, 400);
    return error;
}
const validRegistration = () => ({ username: "reader", email: "reader@example.com", password: "long-password" });
const validPost = () => ({ title: "A post", content: "Text", category: "Coding", status: "draft" });

for (const body of [undefined, null, [], "text", 1]) {
    test(`registration rejects non-object body ${JSON.stringify(body)}`, () => {
        invalid(validators.validateRegistration, { body });
    });
}
for (const [field, value] of [
    ["username", " "], ["username", {}], ["email", { $ne: null }], ["email", ["a@b.com"]],
    ["email", "bad-address"], ["password", "short"], ["password", 12345678],
    ["password", "a".repeat(73)], ["password", "é".repeat(37)],
]) {
    test(`registration rejects invalid ${field}: ${JSON.stringify(value)}`, () => {
        invalid(validators.validateRegistration, { body: { ...validRegistration(), [field]: value } });
    });
}

test("registration normalizes email and username but preserves password exactly", () => {
    const req = { body: { username: " reader ", email: " Reader+Blog@Example.Technology ", password: "  password  " } };
    assert.equal(run(validators.validateRegistration, req), undefined);
    assert.equal(req.body.username, "reader");
    assert.equal(req.body.email, "reader+blog@example.technology");
    assert.equal(req.body.password, "  password  ");
    assert.equal(new User(req.body).validateSync(), undefined);
});

test("new password byte boundary is enforced while existing login passwords are accepted", () => {
    assert.equal(run(validators.validateResetPassword, { body: { password: "é".repeat(36) } }), undefined);
    invalid(validators.validateResetPassword, { body: { password: "é".repeat(37) } });
    assert.equal(run(validators.validateLogin, { body: { email: "a@b.com", password: "a".repeat(73) } }), undefined);
});

for (const value of ["bad", "a".repeat(23), "g".repeat(24), {}, ["a".repeat(24)]]) {
    test(`invalid ObjectId ${JSON.stringify(value)} is rejected`, () => {
        invalid(validators.validateObjectId, {}, value, "postId");
    });
}

test("valid ObjectIds and tokens pass; invalid tokens fail", () => {
    assert.equal(run(validators.validateObjectId, {}, "A".repeat(24), "postId"), undefined);
    assert.equal(run(validators.validateToken, {}, "a".repeat(64)), undefined);
    invalid(validators.validateToken, {}, "a".repeat(63));
    invalid(validators.validateToken, {}, "x".repeat(64));
});

for (const patch of [{ title: " " }, { title: "a".repeat(101) }, { content: {} }, { content: " " }, { category: "Unknown" }, { status: "public" }]) {
    test(`invalid post fields ${JSON.stringify(patch)}`, () => {
        invalid(validators.validateCreatePost, { body: { ...validPost(), ...patch } });
        invalid(validators.validateUpdatePost, { body: patch });
    });
}

test("post creation, partial updates, and image-only updates remain supported", () => {
    assert.equal(run(validators.validateCreatePost, { body: validPost() }), undefined);
    assert.equal(run(validators.validateUpdatePost, { body: { title: "Updated" } }), undefined);
    assert.equal(run(validators.validateUpdatePost, { body: {}, file: { filename: "image" } }), undefined);
    invalid(validators.validateUpdatePost, { body: {} });
});

test("comments reject blank, non-string, and oversized text", () => {
    for (const content of [" ", {}, [], "x".repeat(501)]) invalid(validators.validateComment, { body: { content } });
    assert.equal(run(validators.validateComment, { body: { content: "x".repeat(500) } }), undefined);
});

test("profile dates are checked as calendar dates and optional fields can be cleared", () => {
    for (const birthDate of ["2025-02-29", "2024-02-30", "invalid", {}, "2024-13-01"]) {
        invalid(validators.validateProfile, { body: { birthDate } });
    }
    assert.equal(run(validators.validateProfile, { body: { birthDate: "2024-02-29" } }), undefined);
    const req = { body: { birthDate: "", bio: "" } };
    assert.equal(run(validators.validateProfile, req), undefined);
    assert.equal(req.body.birthDate, null);
    invalid(validators.validateProfile, { body: { bio: "a".repeat(501) } });
    invalid(validators.validateProfile, { body: {} });
    assert.equal(run(validators.validateProfile, { body: {}, file: {} }), undefined);
});

test("query validation rejects malformed, duplicate, and object-valued parameters", () => {
    for (const limit of ["0", "-1", "1.5", "10abc", ["1", "2"], {}, "9007199254740992"]) {
        invalid(validators.validatePostList, { query: { limit } });
    }
    invalid(validators.validatePostList, { query: { after: "bad" } });
    assert.equal(run(validators.validatePostList, { query: { limit: "10", after: "a".repeat(24) } }), undefined);
    assert.equal(run(validators.validatePostList, { query: {} }), undefined);
    invalid(validators.validateNewPosts, { query: {} });
    assert.equal(run(validators.validateNewPosts, { query: { latestid: "a".repeat(24) } }), undefined);
    for (const q of [undefined, " ", "x".repeat(101), ["a", "b"], {}]) invalid(validators.validateSearch, { query: { q } });
    for (const q of ["coding", "[", "(a+)+$", "ሰላም"]) assert.equal(run(validators.validateSearch, { query: { q } }), undefined);
});

test("application routers attach validation to body handlers and ID/token parameters", async () => {
    const required = {
        user: ["createUser", "loginuser", "resendVerification", "forgotPassword", "resetPassword", "updateProfile"],
        post: ["createPost", "updatePost", "getAllPosts", "checkNewPosts", "searchPosts"],
        comment: ["createComment", "editComment", "replyToComment", "editReply"],
    };
    for (const [resource, handlers] of Object.entries(required)) {
        const source = await readFile(new URL(`../src/routes/${resource}.route.js`, import.meta.url), "utf8");
        for (const handler of handlers) {
            const route = source.split("\n").find((line) => line.startsWith("router.route") && line.endsWith(`${handler});`));
            assert.ok(route && /validate\w+,/.test(route), `Missing validation for ${handler}`);
        }
        for (const [, name] of source.matchAll(/:(\w+)/g)) {
            if (name.endsWith("Id") || name === "id" || name === "token" || name === "verificationToken") {
                assert.ok(source.includes(`router.param("${name}", validate`), `Missing parameter validation: ${name}`);
            }
        }
    }
});

test("Express validates parsed multipart fields and rejects IDs before upload processing", async (t) => {
    const app = express();
    app.use(express.json());
    const router = express.Router();
    let uploads = 0;
    let handled = 0;
    router.param("postId", validators.validateObjectId);
    router.put("/:postId", (req, res, next) => { uploads++; next(); }, multer().single("featuredImage"),
        validators.validateUpdatePost, (req, res) => { handled++; res.json({ success: true }); });
    app.use("/posts", router);
    app.get("/list", validators.validatePostList, (req, res) => res.json({ success: true }));
    app.use(errorHandler);
    const server = await new Promise((resolve, reject) => {
        const listening = app.listen(0, "127.0.0.1", (error) => error ? reject(error) : resolve(listening));
    });
    t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
    const base = `http://127.0.0.1:${server.address().port}`;
    const badId = await fetch(`${base}/posts/bad`, { method: "PUT" });
    assert.equal(badId.status, 400);
    assert.equal(uploads, 0);
    await badId.json();
    const badFields = new FormData();
    badFields.set("status", "invalid");
    const badBody = await fetch(`${base}/posts/${"a".repeat(24)}`, { method: "PUT", body: badFields });
    assert.equal(badBody.status, 400);
    assert.deepEqual(await badBody.json(), { success: false, message: "Invalid post status" });
    assert.equal(handled, 0);
    const imageOnly = new FormData();
    imageOnly.set("featuredImage", new Blob(["test"], { type: "image/png" }), "test.png");
    const good = await fetch(`${base}/posts/${"a".repeat(24)}`, { method: "PUT", body: imageOnly });
    assert.equal(good.status, 200);
    await good.json();
    assert.equal(handled, 1);
    const duplicateQuery = await fetch(`${base}/list?limit=1&limit=2`);
    assert.equal(duplicateQuery.status, 400);
    await duplicateQuery.json();
});
