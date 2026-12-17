// Integration tests for data consistency. Run with `npm run test:integration`.
// The first run downloads a MongoDB binary (cached afterwards).
import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { useTestServer, createUser, api, newPost, User, Post, Comment } from "./helpers.js";

useTestServer();

// ---------- Slugs ----------

test("Amharic titles get readable Unicode slugs that resolve", async () => {
    const author = await createUser();
    const created = await newPost(author, "ሰላም ዓለም");
    assert.equal(created.status, 201);
    assert.equal(created.body.post.slug, "ሰላም-ዓለም");

    const found = await api("GET", `/posts/getPostBySlug/${encodeURIComponent("ሰላም-ዓለም")}`);
    assert.equal(found.status, 200);
    assert.equal(found.body.post.title, "ሰላም ዓለም");
});

test("duplicate titles, even created at the same moment, all succeed with distinct slugs", async () => {
    const author = await createUser();
    const results = await Promise.all(Array.from({ length: 8 }, () => newPost(author, "Same Title")));
    assert.deepEqual(results.map((r) => r.status), Array(8).fill(201));
    const slugs = results.map((r) => r.body.post.slug);
    assert.equal(new Set(slugs).size, 8);
    assert.ok(slugs.includes("same-title"));
    for (const slug of slugs) assert.match(slug, /^same-title(-[0-9a-f]{6})?$/);
});

test("editing a title keeps the original slug, so old links still work", async () => {
    const author = await createUser();
    const { body } = await newPost(author, "Original Title");
    const updated = await api("PUT", `/posts/updateBlog/${body.post._id}`, { user: author, body: { title: "Renamed Title" } });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.post.slug, "original-title");
    assert.equal((await api("GET", "/posts/getPostBySlug/original-title")).status, 200);
});

// ---------- Search & pagination ----------

test("search treats input as plain text, including regex characters", async () => {
    const author = await createUser();
    await newPost(author, "C++ tips (part 1)");
    const plus = await api("GET", `/posts/search?q=${encodeURIComponent("c++")}`);
    assert.equal(plus.status, 200);
    assert.ok(plus.body.results.some((p) => p.title === "C++ tips (part 1)"));

    const evil = await api("GET", `/posts/search?q=${encodeURIComponent("(a+)+$")}`);
    assert.equal(evil.status, 200);
    assert.deepEqual(evil.body.results, []);

    assert.equal((await api("GET", `/posts/search?q=${"x".repeat(101)}`)).status, 400);
});

test("cursor pagination returns every post exactly once, even when new posts arrive", async () => {
    const author = await createUser();
    for (let i = 0; i < 23; i++) await newPost(author, `Paged ${i}`);

    const seen = [];
    let cursor;
    let pages = 0;
    do {
        const page = await api("GET", `/posts/user/${author.id}?limit=10${cursor ? `&after=${cursor}` : ""}`);
        assert.equal(page.status, 200);
        seen.push(...page.body.posts.map((p) => p._id));
        cursor = page.body.nextcursor;
        if (pages++ === 0) await newPost(author, "Arrived while paging"); // must not shift later pages
    } while (cursor);

    assert.equal(seen.length, 23);
    assert.equal(new Set(seen).size, 23);
    assert.deepEqual(seen, [...seen].sort().reverse()); // newest first, by _id
});

// ---------- Follow ----------

test("concurrent follow requests create exactly one relationship on both sides", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const results = await Promise.all(Array.from({ length: 10 }, () => api("POST", `/users/follow/${b.id}`, { user: a })));
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.ok(results.every((r) => r.status === 200 || r.status === 409));

    const [me, them] = await Promise.all([User.findById(a.id), User.findById(b.id)]);
    assert.deepEqual(me.following.map(String), [b.id]);
    assert.deepEqual(them.followers.map(String), [a.id]);

    const unfollows = await Promise.all(Array.from({ length: 10 }, () => api("POST", `/users/unfollow/${b.id}`, { user: a })));
    assert.equal(unfollows.filter((r) => r.status === 200).length, 1);
    const [me2, them2] = await Promise.all([User.findById(a.id), User.findById(b.id)]);
    assert.equal(me2.following.length, 0);
    assert.equal(them2.followers.length, 0);
});

test("following a missing user changes nothing", async () => {
    const a = await createUser();
    const missing = new mongoose.Types.ObjectId().toString();
    assert.equal((await api("POST", `/users/follow/${missing}`, { user: a })).status, 404);
    assert.equal((await User.findById(a.id)).following.length, 0);
});

// ---------- Replies ----------

test("concurrent replies and deletions keep replyCount equal to the real number of replies", async () => {
    const author = await createUser();
    const { body } = await newPost(author, "Discussion");
    const parent = await api("POST", `/comments/createComment/${body.post._id}`, { user: author, body: { content: "Parent" } });
    const parentId = parent.body.comment._id;

    const replies = await Promise.all(Array.from({ length: 15 }, (_, i) =>
        api("POST", `/comments/replyToComment/${parentId}`, { user: author, body: { content: `Reply ${i}` } })));
    assert.deepEqual(replies.map((r) => r.status), Array(15).fill(201));
    assert.equal((await Comment.findById(parentId)).replyCount, 15);

    const deletions = await Promise.all(replies.slice(0, 6).map((r) =>
        api("DELETE", `/comments/deleteReply/${r.body.comment._id}`, { user: author })));
    assert.deepEqual(deletions.map((r) => r.status), Array(6).fill(200));

    const [stored, actual] = await Promise.all([
        Comment.findById(parentId), Comment.countDocuments({ parentComment: parentId }),
    ]);
    assert.equal(actual, 9);
    assert.equal(stored.replyCount, actual);
});

// ---------- Likes ----------

test("concurrent likes never add the same user twice; like and dislike are exclusive", async () => {
    const [author, reader] = [await createUser(), await createUser()];
    const { body } = await newPost(author, "Likeable");
    const id = body.post._id;

    await Promise.all(Array.from({ length: 6 }, () => api("POST", `/posts/toggleLike/${id}`, { user: reader })));
    const likes = (await Post.findById(id)).likes.map(String);
    assert.ok(likes.length <= 1 && likes.every((u) => u === reader.id));

    await Post.updateOne({ _id: id }, { $set: { likes: [reader.id], dislikes: [] } });
    const disliked = await api("POST", `/posts/toggleDislike/${id}`, { user: reader });
    assert.equal(disliked.status, 200);
    assert.deepEqual([disliked.body.likesCount, disliked.body.dislikesCount], [0, 1]);
});
