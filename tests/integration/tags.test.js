// Tags, topic pages, followed topics and post image upload.
// Run with `npm run test:integration`.
import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { useTestServer, createUser, api, Post, User } from "./helpers.js";

const ctx = useTestServer();
const users = async (n) => Promise.all(Array.from({ length: n }, () => createUser()));
const write = (user, title, tags, status = "published") => api("POST", "/posts/createBlog",
    { user, body: { title, content: "  Indented *markdown*\n\n- item", category: "Coding", status, ...(tags !== undefined ? { tags } : {}) } });
const ids = (res) => (res.body.data ?? res.body.results).map((post) => post._id);

test("create: tags are normalised, de-duplicated and returned; content is stored as-is", async () => {
    const [writer] = await users(1);
    const res = await write(writer, "Normalised", ["React JS", "#Node.js", "  AI  ", "react-js"]);
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.post.tags, ["react-js", "nodejs", "ai"]);
    assert.equal(res.body.post.content, "  Indented *markdown*\n\n- item");

    assert.deepEqual((await write(writer, "From JSON string", '["web-dev","Hooks"]')).body.post.tags, ["web-dev", "hooks"]);
    assert.deepEqual((await write(writer, "From comma list", "react, web dev")).body.post.tags, ["react", "web-dev"]);
    assert.deepEqual((await write(writer, "No tags")).body.post.tags, []);

    const tooMany = await write(writer, "Too many", "a,b,c,d,e,f");
    assert.deepEqual([tooMany.status, tooMany.body.message], [400, "Tags must be 1-30 characters, at most 5 per post"]);
    assert.equal((await write(writer, "Too long", ["x".repeat(31)])).status, 400);
});

test("update: sending tags replaces them, leaving them out keeps them, [] removes them", async () => {
    const [writer] = await users(1);
    const id = (await write(writer, "Editable", ["one", "two"])).body.post._id;
    const update = (body) => api("PUT", `/posts/updateBlog/${id}`, { user: writer, body });

    assert.deepEqual((await update({ title: "Renamed" })).body.post.tags, ["one", "two"]);
    assert.deepEqual((await update({ tags: '["Three"]' })).body.post.tags, ["three"]); // tags alone is a valid update
    assert.deepEqual((await update({ tags: [] })).body.post.tags, []);
    assert.equal((await update({ tags: "a,b,c,d,e,f" })).status, 400);
});

test("posts saved before tags existed are returned with tags: []", async () => {
    const [writer] = await users(1);
    const { insertedId } = await Post.collection.insertOne({
        title: "Old post", slug: "old-post-without-tags", content: "Old", author: new mongoose.Types.ObjectId(writer.id),
        category: "Other", status: "published", likes: [], dislikes: [], views: 0, shareCount: 0,
        createdAt: new Date(), updatedAt: new Date(),
    });
    const list = await api("GET", "/posts/getAllBlogs?limit=50");
    assert.deepEqual(list.body.data.find((p) => p._id === String(insertedId)).tags, []);
    assert.deepEqual((await api("GET", "/posts/getPostBySlug/old-post-without-tags")).body.post.tags, []);
});

test("topic page: ?tag= filters published posts newest first; search matches tags", async () => {
    const [writer] = await users(1);
    const first = (await write(writer, "Topic first", ["topic-page"])).body.post._id;
    await write(writer, "Topic draft", ["topic-page"], "draft");
    await write(writer, "Other topic", ["something-else"]);
    const second = (await write(writer, "Topic second", ["Topic Page", "extra"])).body.post._id;

    assert.deepEqual(ids(await api("GET", "/posts/getAllBlogs?tag=Topic_Page")), [second, first]);
    const paged = await api("GET", "/posts/getAllBlogs?tag=topic-page&limit=1");
    assert.deepEqual([ids(paged), paged.body.hasnextpage], [[second], true]);
    assert.deepEqual((await api("GET", "/posts/getAllBlogs?tag=nobody-uses-this")).body.data, []);
    assert.equal((await api("GET", "/posts/getAllBlogs?tag=!!!")).status, 400);

    // "Topic Page" is in no title/content, but it is a tag.
    const found = await api("GET", "/posts/search?q=Topic%20Page");
    assert.ok(ids(found).includes(first));
});

test("tag info: counts and isFollowing; unused tags are 200 with zeros", async () => {
    const [writer, reader] = await users(2);
    await write(writer, "Info one", ["info-tag"]);
    await write(writer, "Info two", ["info-tag"]);
    await write(writer, "Info draft", ["info-tag"], "draft");
    await api("POST", "/tags/info-tag/follow", { user: reader });

    const anonymous = await api("GET", "/tags/Info_Tag");
    assert.deepEqual(anonymous.body, { success: true, data: { tag: "info-tag", postCount: 2, followerCount: 1, isFollowing: false } });
    assert.equal((await api("GET", "/tags/info-tag", { user: reader })).body.data.isFollowing, true);
    assert.deepEqual((await api("GET", "/tags/unused-tag")).body.data, { tag: "unused-tag", postCount: 0, followerCount: 0, isFollowing: false });
    assert.equal((await api("GET", "/tags/!!!")).status, 400);
});

test("popular tags: most posts first, period, prefix, drafts ignored", async () => {
    const [writer] = await users(1);
    await write(writer, "Pop 1", ["popa", "popb"]);
    await write(writer, "Pop 2", ["popa"]);
    await write(writer, "Pop 3", ["popa", "popc"], "draft");
    const old = (await write(writer, "Pop old", ["popb", "popold"])).body.post._id;
    // Raw collection: Mongoose never changes createdAt.
    await Post.collection.updateOne({ _id: new mongoose.Types.ObjectId(old) }, { $set: { createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) } });

    const all = await api("GET", "/tags/popular?q=pop");
    assert.deepEqual(all.body.data, [
        { tag: "popa", postCount: 2 }, { tag: "popb", postCount: 2 }, { tag: "popold", postCount: 1 },
    ]);
    assert.equal(all.body.period, "all");
    const week = await api("GET", "/tags/popular?q=pop&period=week");
    assert.deepEqual(week.body.data, [{ tag: "popa", postCount: 2 }, { tag: "popb", postCount: 1 }]);
    assert.equal((await api("GET", "/tags/popular?q=pop&limit=1")).body.data.length, 1);
    assert.equal((await api("GET", "/tags/popular?period=year")).status, 400);
    assert.equal((await api("GET", "/tags/popular?limit=0")).status, 400);
});

test("follow a topic: idempotent, listed, in /users/me, limited to 100", async () => {
    const [me, other] = await users(2);
    for (let i = 0; i < 2; i++) {
        const res = await api("POST", "/tags/Machine Learning/follow", { user: me });
        assert.deepEqual(res.body, { success: true, tag: "machine-learning", isFollowing: true, followerCount: 1 });
    }
    await api("POST", "/tags/machine-learning/follow", { user: other });
    assert.deepEqual((await api("GET", "/tags/following", { user: me })).body.data, ["machine-learning"]);
    assert.deepEqual((await api("GET", "/users/me", { user: me })).body.user.followedTags, ["machine-learning"]);

    for (let i = 0; i < 2; i++) {
        const res = await api("DELETE", "/tags/machine-learning/follow", { user: me });
        assert.deepEqual(res.body, { success: true, tag: "machine-learning", isFollowing: false, followerCount: 1 });
    }
    assert.equal((await api("POST", "/tags/x/follow")).status, 401);
    assert.equal((await api("POST", "/tags/!!!/follow", { user: me })).status, 400);

    await User.updateOne({ _id: me.id }, { followedTags: Array.from({ length: 100 }, (_, i) => `t${i}`) });
    const full = await api("POST", "/tags/one-more/follow", { user: me });
    assert.deepEqual([full.status, full.body.message], [400, "You can follow at most 100 topics"]);
    assert.equal((await api("POST", "/tags/t5/follow", { user: me })).status, 200); // already followed: still fine
});

test("following feed: people you follow plus topics you follow, each post once", async () => {
    const [me, friend, stranger] = await users(3);
    await api("POST", `/users/follow/${friend.id}`, { user: me });
    await api("POST", "/tags/feed-topic/follow", { user: me });

    const byFriend = (await write(friend, "Friend post", ["unrelated"])).body.post._id;
    const byTopic = (await write(stranger, "Topic post", ["feed-topic"])).body.post._id;
    const both = (await write(friend, "Friend and topic", ["feed-topic"])).body.post._id;
    await write(stranger, "Neither", ["unrelated"]);
    await write(stranger, "Topic draft", ["feed-topic"], "draft");

    assert.deepEqual(ids(await api("GET", "/posts/following", { user: me })), [both, byTopic, byFriend]);
});

test("image upload: login required, a file is required, only images", async () => {
    const send = (form, user) => fetch(`${ctx.base}/posts/uploadImage`, {
        method: "POST", body: form, headers: user ? { Cookie: user.cookie } : {},
    });
    const [writer] = await users(1);
    const svg = new FormData();
    svg.set("image", new Blob(["<svg/>"], { type: "image/svg+xml" }), "x.svg");

    assert.equal((await send(new FormData())).status, 401);
    const empty = await send(new FormData(), writer);
    assert.deepEqual([empty.status, (await empty.json()).message], [400, 'Choose an image to upload in the "image" field']);
    assert.equal((await send(svg, writer)).status, 415);
});
