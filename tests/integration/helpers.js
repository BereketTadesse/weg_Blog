// Shared setup for integration tests: the real Express app against a real
// (in-memory) MongoDB replica set. Call useTestServer() at the top of a test file.
import { after, before } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";

// Fake credentials: these tests never call Brevo or Cloudinary.
Object.assign(process.env, {
    JWT_SECRET: "integration-test-secret", EMAIL_DRY_RUN: "true",
    BREVO_API_KEY: "test", BREVO_SENDER_EMAIL: "test@example.com",
    CLOUDINARY_CLOUD_NAME: "test", CLOUDINARY_API_KEY: "test", CLOUDINARY_API_SECRET: "test",
});
const { default: app } = await import("../../src/app.js");
export const { default: User } = await import("../../src/models/user.model.js");
export const { default: Post } = await import("../../src/models/post.model.js");
export const { default: Comment } = await import("../../src/models/comment.model.js");
export const { default: Notification } = await import("../../src/models/notification.model.js");
export const { sentEmails } = await import("../../src/utils/sendEmails.js");

const ctx = { base: "" };
let userCounter = 0;

export function useTestServer() {
    let replSet;
    let server;
    before(async () => {
        replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
        await mongoose.connect(replSet.getUri());
        await Promise.all([User, Post, Comment, Notification].map((model) => model.init())); // build indexes first
        server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
        ctx.base = `http://127.0.0.1:${server.address().port}/api`;
    });
    after(async () => {
        server?.closeAllConnections();
        await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
        await mongoose.disconnect();
        await replSet?.stop();
    });
    return ctx;
}

export async function createUser() {
    userCounter++;
    const user = await User.create({
        username: `user${userCounter}`, email: `user${userCounter}@example.com`,
        password: "long-enough-password", isverified: true,
    });
    return { id: user.id, username: user.username, cookie: `token=${user.generateToken()}` };
}

export async function api(method, path, { user, body } = {}) {
    const res = await fetch(`${ctx.base}${path}`, {
        method,
        headers: { ...(user ? { Cookie: user.cookie } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, headers: res.headers, body: await res.json() };
}

export const newPost = (user, title, status = "published") =>
    api("POST", "/posts/createBlog", { user, body: { title, content: "Body text", category: "Other", status } });

/**
 * A tiny SSE client for tests (browsers use EventSource instead).
 * stream.next("notification") waits for the next event with that name.
 */
export async function openStream(user) {
    const controller = new AbortController();
    const res = await fetch(`${ctx.base}/notifications/stream`, {
        headers: user ? { Cookie: user.cookie } : {}, signal: controller.signal,
    });
    const queue = [];
    const waiters = [];
    let buffer = "";
    let markClosed;
    const closed = new Promise((resolve) => { markClosed = resolve; });
    const deliver = () => {
        for (let i = 0; i < waiters.length; i++) {
            const index = queue.findIndex((e) => e.event === waiters[i].event);
            if (index !== -1) {
                const [event] = queue.splice(index, 1);
                clearTimeout(waiters[i].timer);
                waiters.splice(i--, 1)[0].resolve(event.data);
            }
        }
    };
    if (res.headers.get("content-type")?.startsWith("text/event-stream")) {
        (async () => {
            const decoder = new TextDecoder();
            try {
                for await (const chunk of res.body) {
                    buffer += decoder.decode(chunk, { stream: true });
                    let end;
                    while ((end = buffer.indexOf("\n\n")) !== -1) {
                        const block = buffer.slice(0, end);
                        buffer = buffer.slice(end + 2);
                        const event = block.match(/^event: (.*)$/m)?.[1];
                        const data = block.match(/^data: (.*)$/m)?.[1];
                        if (event) queue.push({ event, data: JSON.parse(data) });
                    }
                    deliver();
                }
            } catch { /* aborted by close() */ }
            markClosed(true); // the server ended the stream (or we aborted it)
        })();
    } else {
        markClosed(true);
    }
    return {
        status: res.status,
        body: res.ok ? null : await res.json(),
        next: (event, ms = 3000) => new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`No "${event}" event within ${ms}ms`)), ms);
            waiters.push({ event, resolve, timer });
            deliver();
        }),
        /** Resolves true if NO event with that name arrives within `ms`. */
        silent: async (event, ms = 300) => {
            await new Promise((r) => setTimeout(r, ms));
            return !queue.some((e) => e.event === event);
        },
        /** Resolves true once the server hangs up; false if it is still open after `ms`. */
        closedWithin: (ms = 2000) => Promise.race([closed, new Promise((r) => setTimeout(() => r(false), ms))]),
        close: () => controller.abort(),
    };
}
