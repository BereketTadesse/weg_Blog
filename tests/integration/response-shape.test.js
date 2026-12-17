// Integration tests for what list and profile endpoints send to the frontend.
// Run with `npm run test:integration`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { useTestServer, createUser, api, newPost } from "./helpers.js";

useTestServer();

test("post lists include commentsCount (comments and replies) without a request per post", async () => {
    const author = await createUser();
    const reader = await createUser();
    const busy = await newPost(author, "Busy post");
    const quiet = await newPost(author, "Quiet post");
    const busyId = busy.body.post._id;

    const first = await api("POST", `/comments/createComment/${busyId}`, { user: reader, body: { content: "First" } });
    await api("POST", `/comments/createComment/${busyId}`, { user: reader, body: { content: "Second" } });
    await api("POST", `/comments/replyToComment/${first.body.comment._id}`, { user: author, body: { content: "Reply" } });

    const byId = (posts) => new Map(posts.map((post) => [post._id, post]));

    const all = byId((await api("GET", "/posts/getAllBlogs")).body.data);
    assert.equal(all.get(busyId).commentsCount, 3);
    assert.equal(all.get(quiet.body.post._id).commentsCount, 0);
    assert.equal(all.get(busyId).author.username, author.username, "author is still populated");

    const mine = byId((await api("GET", `/posts/user/${author.id}`)).body.posts);
    assert.equal(mine.get(busyId).commentsCount, 3);

    const found = byId((await api("GET", "/posts/search?q=Busy")).body.results);
    assert.equal(found.get(busyId).commentsCount, 3);

    const comments = await api("GET", `/comments/getCommentsByPost/${busyId}`, { user: reader });
    assert.equal(comments.status, 200);
    assert.equal(comments.body.count, 2, "count is top-level comments");
    assert.equal(comments.body.totalCount, 3, "totalCount includes replies");
    assert.equal(comments.body.comments.length, 2);
});

test("comments for a missing post or comment are still 404", async () => {
    const reader = await createUser();
    const missing = "aaaaaaaaaaaaaaaaaaaaaaaa";
    assert.equal((await api("GET", `/comments/getCommentsByPost/${missing}`, { user: reader })).status, 404);
    assert.equal((await api("GET", `/comments/getRepliesByComment/${missing}`, { user: reader })).status, 404);
});

test("/me never sends the password hash, one-time tokens or session version", async () => {
    const user = await createUser();
    const me = await api("GET", "/users/me", { user });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.username, user.username);
    assert.ok(Array.isArray(me.body.user.following), "following ids are included");
    for (const secret of ["password", "verificationToken", "resetPasswordToken", "sessionVersion"]) {
        assert.equal(Object.hasOwn(me.body.user, secret), false, `${secret} must not be sent`);
    }
});
