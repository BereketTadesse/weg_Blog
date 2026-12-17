import * as pagination from "../src/utils/pagination.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";
import crypto from "node:crypto";
import mongoose from "mongoose";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import User from "../src/models/user.model.js";
import Post from "../src/models/post.model.js";
import SavedPost from "../src/models/savedPost.model.js";
import { AppError, errorHandler } from "../src/middleware/errorHandler.js";
import { NOTIFICATION_TYPE, ACTIVITY_TYPE } from "../src/utils/validationRules.js";

// Isolate external email/image services while exercising the real controllers.
async function loadController(path, dependencies) {
    const module = new SourceTextModule(await readFile(new URL(path, import.meta.url), "utf8"));
    await module.link((specifier) => {
        if (specifier.endsWith("/pagination.js")) {
            return new SyntheticModule(Object.keys(pagination), function () {
                for (const [key, value] of Object.entries(pagination)) this.setExport(key, value);
            });
        }
        if (specifier.endsWith("/errorHandler.js")) {
            return new SyntheticModule(["AppError"], function () { this.setExport("AppError", AppError); });
        }
        assert.ok(Object.hasOwn(dependencies, specifier), `Unexpected import: ${specifier}`);
        const exports = dependencies[specifier];
        return new SyntheticModule(Object.keys(exports), function () {
            for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
        });
    });
    await module.evaluate();
    // Exercise the production error formatter when a controller calls next(error).
    return Object.fromEntries(Object.entries(module.namespace).map(([name, handler]) => [
        name, (req, res, next = () => {}) => handler(req, res, (error) => {
            if (error) return errorHandler(error, req, res, next);
            return next();
        }),
    ]));
}

// Stand-in for the Comment model: post lists ask it for comment counts.
const commentModelStub = { aggregate: async () => [] };
const posts = await loadController("../src/controller/post.controller.js", {
    "../models/post.model.js": { default: Post },
    "../models/comment.model.js": { default: commentModelStub },
    "../models/user.model.js": { default: User },
    "../models/savedPost.model.js": { default: SavedPost },
    mongoose: { default: mongoose },
    "../config/cloudinary.js": { getUploadedFileUrl: () => undefined },
    "../services/notification.service.js": { notify: async () => null, removeNotification: async () => {}, removePostNotifications: async () => {}, NOTIFICATION_TYPE },
    "../services/activity.service.js": { recordActivity: async () => true, removeActivity: async () => {}, removePostActivity: async () => {}, bestEffort: (p) => p },
    "../utils/validationRules.js": { ACTIVITY_TYPE },
    "../utils/tags.js": await import("../src/utils/tags.js"),
    "../services/trending.service.js": { getTrending: async () => ({ since: null, posts: [] }) },
});
const emailService = { send: async () => {} };
const users = await loadController("../src/controller/user.controller.js", {
    "../models/user.model.js": { default: User },
    "../models/post.model.js": { default: Post },
    crypto: { default: crypto },
    jsonwebtoken: { default: {} },
    bcrypt: { default: bcrypt },
    "../utils/sendEmails.js": { default: (...args) => emailService.send(...args) },
    "../config/cloudinary.js": { getUploadedFileUrl: () => undefined },
    "../services/notification.service.js": { notify: async () => null, removeNotification: async () => {}, disconnectUser: () => 0, pushUnreadCount: async () => {}, NOTIFICATION_TYPE },
    "../services/account.service.js": { deleteAccount: async () => ({ recipients: [] }) },
    "../utils/validationRules.js": await import("../src/utils/validationRules.js"),
});

function response() {
    return {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
        cookie(name, value, options) { this.setCookie = { name, value, options }; return this; },
        clearCookie(name, options) { this.clearedCookie = { name, options }; return this; },
    };
}

const ownerId = "aaaaaaaaaaaaaaaaaaaaaaaa";
const otherId = "bbbbbbbbbbbbbbbbbbbbbbbb";

test("a signed-in user cannot list another author's drafts", async (t) => {
    const find = t.mock.method(Post, "find", () => { throw new Error("Must not query drafts"); });
    const res = response();
    await posts.getdraftPosts({ user: { id: otherId }, params: { authorId: ownerId } }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(find.mock.callCount(), 0);
});

for (const authorId of [undefined, ownerId, ownerId.toUpperCase()]) {
    test(`owner can list drafts with authorId=${authorId}`, async (t) => {
        const draftId = new mongoose.Types.ObjectId();
        const drafts = [{ _id: draftId, author: ownerId, status: "draft", content: "Private" }];
        t.mock.method(Post, "find", (query) => {
            assert.equal(query.author, ownerId);
            assert.equal(query.status, "draft");
            return { sort: () => ({ limit: () => ({ populate: () => ({ lean: async () => drafts }) }) }) };
        });
        t.mock.method(commentModelStub, "aggregate", async () => [{ _id: draftId, count: 2 }]);
        const res = response();
        await posts.getdraftPosts({ user: { id: ownerId }, params: { authorId } }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body.posts, [{ ...drafts[0], tags: [], commentsCount: 2 }]); // old posts get tags: []
    });
}

for (const signedIn of [false, true]) {
    test(`public slug lookup hides drafts (signed in: ${signedIn})`, async (t) => {
        const draft = { slug: "private-draft", status: "draft", content: "Private" };
        t.mock.method(Post, "findOneAndUpdate", (query) => ({
            populate: async () => query.slug === draft.slug &&
                (!query.status || query.status === draft.status) ? draft : null,
        }));
        const req = { params: { slug: draft.slug } };
        if (signedIn) req.user = { id: otherId };
        const res = response();
        await posts.getPostBySlug(req, res);
        assert.equal(res.statusCode, 404);
        assert.equal(res.body.post, undefined);
    });
}

test("public slug lookup still returns published posts", async (t) => {
    const published = { slug: "public-post", status: "published" };
    t.mock.method(Post, "findOneAndUpdate", (query) => ({
        populate: async () => query.slug === published.slug && query.status === published.status
            ? published : null,
    }));
    const res = response();
    await posts.getPostBySlug({ params: { slug: published.slug } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.post, published);
});

function registrationSession(t) {
    const events = [];
    let active = false;
    const session = {
        startTransaction() { active = true; events.push("start"); },
        inTransaction() { return active; },
        async commitTransaction() { active = false; events.push("commit"); },
        async abortTransaction() { active = false; events.push("abort"); },
        async endSession() { events.push("end"); },
    };
    t.mock.method(User, "startSession", async () => session);
    return { session, events };
}

for (const role of [undefined, "user", "admin"]) {
    test(`registration assigns user role when client sends ${role}`, async (t) => {
        const { session, events } = registrationSession(t);
        t.mock.method(User, "findOne", async () => null);
        const create = t.mock.method(User, "create", async (data, options) => {
            assert.equal(options.session, session);
            events.push("save");
            return data;
        });
        t.mock.method(emailService, "send", async () => { events.push("email"); });
        const res = response();
        await users.createUser({ body: {
            username: "reader", email: "reader@example.com", password: "long-password", role,
        } }, res);
        assert.equal(res.statusCode, 201);
        assert.equal(create.mock.callCount(), 1);
        assert.equal(create.mock.calls[0].arguments[0][0].role, "user");
        assert.deepEqual(events, ["start", "save", "email", "commit", "end"]);
    });
}

for (const failingStep of ["genSalt", "hash"]) {
    test(`${failingStep} failure rejects save before any database write`, async (t) => {
        const failure = new Error("Hashing unavailable");
        t.mock.method(bcrypt, failingStep, async () => { throw failure; });
        const insert = t.mock.method(User.collection, "insertOne", async () => ({ acknowledged: true }));
        const user = new User({ username: "reader", email: "reader@example.com", password: "long-password" });
        await assert.rejects(user.save(), (error) => error === failure);
        assert.equal(insert.mock.callCount(), 0);
    });
}

test("successful save persists a bcrypt hash instead of the password", async (t) => {
    let storedPassword;
    t.mock.method(User.collection, "insertOne", async (document) => {
        storedPassword = document.password;
        return { acknowledged: true, insertedId: document._id };
    });
    const password = "long-password";
    const user = new User({ username: "reader", email: "reader@example.com", password });
    await user.save();
    assert.notEqual(storedPassword, password);
    assert.equal(await bcrypt.compare(password, storedPassword), true);
});

for (const email of [undefined, null, 123, {}, "", "invalid", "a@b", "a b@example.com"]) {
    test(`resend rejects invalid email: ${JSON.stringify(email)}`, async (t) => {
        const query = t.mock.method(User, "findOneAndUpdate", async () => null);
        const res = response();
        await users.resendVerification({ body: { email } }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(query.mock.callCount(), 0);
    });
}

test("resend normalizes email and atomically rotates a one-hour token with cooldown", async (t) => {
    const now = 1800000000000;
    t.mock.method(Date, "now", () => now);
    const previous = { _id: ownerId, email: "reader@example.com", username: "reader", verificationToken: "old" };
    const query = t.mock.method(User, "findOneAndUpdate", async () => previous);
    const send = t.mock.method(emailService, "send", async () => {});
    const res = response();
    await users.resendVerification({ body: { email: " Reader@Example.COM " } }, res);
    assert.equal(res.statusCode, 200);
    const [filter, update, options] = query.mock.calls[0].arguments;
    assert.equal(filter.email, previous.email);
    assert.equal(filter.isverified, false);
    assert.equal(filter.$or[0].verificationEmailRequestedAt.$exists, false);
    assert.equal(filter.$or[2].verificationEmailRequestedAt.$lte.getTime(), now - 60000);
    assert.equal(options.new, false);
    assert.match(update.$set.verificationToken, /^[a-f0-9]{64}$/);
    assert.notEqual(update.$set.verificationToken, previous.verificationToken);
    assert.equal(update.$set.verificationTokenExpires.getTime(), now + 3600000);
    assert.equal(update.$set.verificationEmailRequestedAt.getTime(), now);
    assert.equal(send.mock.callCount(), 1);
    const payload = send.mock.calls[0].arguments[0];
    assert.equal(payload.email, previous.email);
    assert.ok(payload.text.includes(update.$set.verificationToken));
    assert.equal(JSON.stringify(res.body).includes(update.$set.verificationToken), false);
});

test("ineligible accounts receive the same response without sending email", async (t) => {
    const query = t.mock.method(User, "findOneAndUpdate", async () => null);
    const send = t.mock.method(emailService, "send", async () => {});
    const res = response();
    await users.resendVerification({ body: { email: "reader@example.com" } }, res);
    assert.equal(res.statusCode, 200);
    assert.match(res.body.message, /^If this account needs verification/);
    assert.equal(query.mock.callCount(), 1);
    assert.equal(send.mock.callCount(), 0);
});

test("delivery failure restores old token and releases cooldown with a conditional update", async (t) => {
    const previous = { _id: ownerId, email: "reader@example.com", username: "reader",
        verificationToken: "old", verificationTokenExpires: new Date(Date.now() + 10000) };
    const query = t.mock.method(User, "findOneAndUpdate", async () => previous);
    const restore = t.mock.method(User, "updateOne", async () => ({ modifiedCount: 1 }));
    t.mock.method(emailService, "send", async () => { throw new Error("Provider secret details"); });
    const res = response();
    await users.resendVerification({ body: { email: previous.email } }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(JSON.stringify(res.body).includes("Provider secret details"), false);
    const [filter, update] = restore.mock.calls[0].arguments;
    assert.equal(filter._id, previous._id);
    assert.equal(filter.isverified, false);
    assert.equal(filter.verificationToken, query.mock.calls[0].arguments[1].$set.verificationToken);
    assert.equal(update.$set.verificationToken, previous.verificationToken);
    assert.equal(update.$set.verificationTokenExpires, previous.verificationTokenExpires);
    assert.equal(update.$unset.verificationEmailRequestedAt, 1);
});

test("failed registration email aborts the transaction and allows registration retry", async (t) => {
    const { session, events } = registrationSession(t);
    t.mock.method(User, "findOne", async () => null);
    t.mock.method(User, "create", async (data, options) => {
        assert.equal(options.session, session);
        events.push("save");
        return data;
    });
    let attempts = 0;
    t.mock.method(emailService, "send", async () => {
        events.push("email");
        if (++attempts === 1) throw new Error("Delivery failed");
    });
    const req = { body: { username: "reader", email: "reader@example.com", password: "long-password" } };
    const failed = response();
    await users.createUser(req, failed);
    assert.equal(failed.statusCode, 503);
    assert.match(failed.body.message, /not registered/);
    assert.deepEqual(events, ["start", "save", "email", "abort", "end"]);
    events.length = 0;
    const retry = response();
    await users.createUser(req, retry);
    assert.equal(retry.statusCode, 201);
    assert.deepEqual(events, ["start", "save", "email", "commit", "end"]);
});

for (const failAt of ["save", "commit"]) {
    test(`registration ${failAt} failure aborts and closes its session`, async (t) => {
        const { session, events } = registrationSession(t);
        t.mock.method(User, "findOne", async () => null);
        t.mock.method(User, "create", async (data) => {
            events.push("save");
            if (failAt === "save") throw new Error("Database failure");
            return data;
        });
        if (failAt === "commit") {
            t.mock.method(session, "commitTransaction", async () => {
                events.push("commit-failed");
                throw new Error("Database failure");
            });
        }
        const send = t.mock.method(emailService, "send", async () => { events.push("email"); });
        const res = response();
        await users.createUser({ body: { username: "reader", email: "reader@example.com", password: "long-password" } }, res);
        assert.equal(res.statusCode, 500);
        assert.equal(send.mock.callCount(), failAt === "save" ? 0 : 1);
        assert.deepEqual(events.slice(-2), ["abort", "end"]);
    });
}

test("verification consumes only an unexpired current token atomically", async (t) => {
    const query = t.mock.method(User, "findOneAndUpdate", async () => ({ _id: ownerId }));
    const res = response();
    await users.verifyUser({ params: { verificationToken: "current-token" } }, res);
    assert.equal(res.statusCode, 200);
    const [filter, update] = query.mock.calls[0].arguments;
    assert.equal(filter.verificationToken, "current-token");
    assert.equal(filter.isverified, false);
    assert.ok(filter.verificationTokenExpires.$gt <= Date.now());
    assert.equal(update.$set.isverified, true);
    assert.equal(update.$unset.verificationToken, 1);
    assert.equal(update.$unset.verificationTokenExpires, 1);
});

test("expired, replaced, or consumed verification tokens are rejected", async (t) => {
    t.mock.method(User, "findOneAndUpdate", async () => null);
    const res = response();
    await users.verifyUser({ params: { verificationToken: "old-token" } }, res);
    assert.equal(res.statusCode, 400);
});

const { default: protect } = await loadController("../src/middleware/auth.js", {
    jsonwebtoken: { default: jwt },
    "../models/user.model.js": { default: User },
});

for (const [label, claims, account, allowed] of [
    ["current session", { sessionVersion: 2 }, { sessionVersion: 2, isverified: true }, true],
    ["session before reset", { sessionVersion: 1 }, { sessionVersion: 2, isverified: true }, false],
    ["legacy session before reset", {}, { sessionVersion: 1, isverified: true }, false],
    ["legacy account and session", {}, { isverified: true }, true],
    ["deleted account", {}, null, false],
    ["unverified account", {}, { sessionVersion: 0, isverified: false }, false],
]) {
    test(`authentication: ${label}`, async (t) => {
        t.mock.method(jwt, "verify", () => ({ id: ownerId, ...claims }));
        t.mock.method(User, "findById", () => ({ select: async () => account }));
        let proceeded = false;
        const res = response();
        await protect({ cookies: { token: "test-token" } }, res, () => { proceeded = true; });
        assert.equal(proceeded, allowed);
        assert.equal(res.statusCode, allowed ? 200 : 401);
    });
}

test("reset hashes password, consumes token, and revokes sessions in one database update", async (t) => {
    const update = t.mock.method(User, "findOneAndUpdate", async () => ({ _id: ownerId }));
    const res = response();
    const token = "a".repeat(64);
    await users.resetPassword({ params: { token }, body: { password: "new-password" } }, res);
    assert.equal(res.statusCode, 200);
    const [filter, changes] = update.mock.calls[0].arguments;
    assert.equal(filter.resetPasswordToken, token);
    assert.ok(filter.resetPasswordExpires.$gt <= Date.now());
    assert.equal(await bcrypt.compare("new-password", changes.$set.password), true);
    assert.equal(changes.$inc.sessionVersion, 1);
    assert.equal(changes.$unset.resetPasswordToken, 1);
    assert.equal(changes.$unset.resetPasswordExpires, 1);
    assert.equal(res.clearedCookie.name, "token");
});

test("reset rejects expired or reused tokens without clearing the cookie", async (t) => {
    t.mock.method(User, "findOneAndUpdate", async () => null);
    const res = response();
    await users.resetPassword({ params: { token: "b".repeat(64) }, body: { password: "new-password" } }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.clearedCookie, undefined);
});

test("reset hashing failure cannot change the password or session version", async (t) => {
    t.mock.method(bcrypt, "hash", async () => { throw new Error("Hash failure"); });
    const update = t.mock.method(User, "findOneAndUpdate", async () => null);
    const res = response();
    await users.resetPassword({ params: { token: "c".repeat(64) }, body: { password: "new-password" } }, res);
    assert.equal(res.statusCode, 500);
    assert.equal(update.mock.callCount(), 0);
});

for (const password of [undefined, {}, "short"]) {
    test(`reset rejects invalid password: ${JSON.stringify(password)}`, async (t) => {
        const update = t.mock.method(User, "findOneAndUpdate", async () => null);
        const res = response();
        await users.resetPassword({ params: { token: "a".repeat(64) }, body: { password } }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(update.mock.callCount(), 0);
    });
}

test("logout works without a body and clears cookies using the login options", async (t) => {
    t.mock.method(User, "findOne", async () => ({
        _id: ownerId, username: "reader", email: "reader@example.com", role: "user", isverified: true,
        comparePassword: async () => true, generateToken: () => "signed-token",
    }));
    const login = response();
    await users.loginuser({ body: { email: "reader@example.com", password: "password" } }, login);
    assert.equal(login.statusCode, 200);
    const { maxAge, ...cookieOptions } = login.setCookie.options;
    assert.equal(maxAge, 86400000);
    const query = t.mock.method(User, "findOne", async () => { throw new Error("Logout must not query users"); });
    for (let attempt = 0; attempt < 2; attempt++) {
        const res = response();
        await users.logoutuser({}, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.clearedCookie.name, "token");
        assert.deepEqual(res.clearedCookie.options, cookieOptions);
    }
    assert.equal(query.mock.callCount(), 0);
});

test("generated JWT contains the account session version", (t) => {
    const sign = t.mock.method(jwt, "sign", () => "signed-token");
    const user = new User({ username: "reader", email: "reader@example.com", password: "long-password", sessionVersion: 4 });
    assert.equal(user.generateToken(), "signed-token");
    assert.equal(sign.mock.calls[0].arguments[0].sessionVersion, 4);
});

test("database failures in authentication return server errors rather than unauthorized", async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(jwt, "verify", () => ({ id: ownerId }));
    t.mock.method(User, "findById", () => ({ select: async () => { throw new Error("Database secret"); } }));
    const res = response();
    let proceeded = false;
    await protect({ cookies: { token: "token" } }, res, () => { proceeded = true; });
    assert.equal(proceeded, false);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { success: false, message: "Internal server error" });
});

test("user and post controllers hide unexpected database error details", async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(User, "findById", () => ({ select: async () => { throw new Error("Database secret"); } }));
    t.mock.method(Post, "findOneAndUpdate", () => ({ populate: async () => { throw new Error("Database secret"); } }));
    const userResponse = response();
    await users.getuser({ user: { id: ownerId } }, userResponse);
    const postResponse = response();
    await posts.getPostBySlug({ params: { slug: "post" } }, postResponse);
    for (const res of [userResponse, postResponse]) {
        assert.equal(res.statusCode, 500);
        assert.deepEqual(res.body, { success: false, message: "Internal server error" });
    }
});

for (const [label, user, passwordMatches, expected] of [
    ["missing account", null, false, 401],
    ["wrong password", { isverified: true }, false, 401],
    ["unverified with wrong password", { isverified: false }, false, 401],
    ["unverified with correct password", { isverified: false }, true, 403],
]) {
    test(`login status: ${label}`, async (t) => {
        t.mock.method(User, "findOne", async () => user && ({ ...user, comparePassword: async () => passwordMatches }));
        const res = response();
        await users.loginuser({ body: { email: "reader@example.com", password: "password" } }, res);
        assert.equal(res.statusCode, expected);
        assert.equal(res.body.success, false);
    });
}

test("missing post on share increment returns 404", async (t) => {
    t.mock.method(Post, "findById", () => ({ select: async () => null }));
    const res = response();
    await posts.incrementShare({ params: { postId: ownerId }, user: { id: ownerId } }, res);
    assert.equal(res.statusCode, 404);
});

test("registration duplicate precheck returns 409 without opening a transaction", async (t) => {
    t.mock.method(User, "findOne", async () => ({ _id: ownerId }));
    const start = t.mock.method(User, "startSession", async () => assert.fail("Must not start a session"));
    const res = response();
    await users.createUser({ body: { username: "reader", email: "reader@example.com", password: "password" } }, res);
    assert.equal(res.statusCode, 409);
    assert.equal(start.mock.callCount(), 0);
});
