// Share previews, sitemap, RSS, /@username profiles and username rules.
// Run with `npm run test:integration`.
import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { useTestServer, createUser, api, Post, User } from "./helpers.js";
import { checkUsernames } from "../../scripts/checkUsernames.js";

const ctx = useTestServer();
const site = "https://weg-blog-nine.vercel.app";
const root = () => ctx.base.replace(/\/api$/, "");
const page = async (path) => {
    const res = await fetch(`${root()}${path}`);
    return { status: res.status, type: res.headers.get("content-type"), cache: res.headers.get("cache-control"), text: await res.text() };
};
const meta = (html, key) => html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`))?.[1];
const write = (user, body) => api("POST", "/posts/createBlog",
    { user, body: { content: "Body", category: "Coding", status: "published", ...body } });

test("share page for a post: its own title, summary, picture and link; views not counted", async () => {
    const [writer] = await users(1);
    await User.updateOne({ _id: writer.id }, { "profileDetail.fullName": "Abebe Kebede" });
    const { slug, _id } = (await write(writer, {
        title: `Coffee & "code" <script>alert(1)</script>`,
        content: "## Why coffee?\n\nBecause **mornings** are hard. [More](https://x.y)",
        tags: ["coffee", "life"],
    })).body.post;

    const res = await page(`/share/post/${encodeURIComponent(slug)}`);
    assert.equal(res.status, 200);
    assert.match(res.type, /text\/html/);
    assert.equal(res.cache, "public, max-age=600");
    assert.ok(!res.text.includes("<script>"), "title is escaped");
    assert.equal(meta(res.text, "og:title"), "Coffee &amp; &quot;code&quot; &lt;script&gt;alert(1)&lt;/script&gt;");
    assert.equal(meta(res.text, "og:description"), "Why coffee? Because mornings are hard. More");
    assert.equal(meta(res.text, "og:url"), `${site}/post/${encodeURIComponent(slug)}`);
    assert.equal(meta(res.text, "og:image"), `${site}/og-image.png`); // no cover picture
    assert.equal(meta(res.text, "og:type"), "article");
    assert.equal(meta(res.text, "article:author"), "Abebe Kebede");
    assert.equal(meta(res.text, "twitter:card"), "summary_large_image");
    assert.equal((await Post.findById(_id)).views, 0);

    // The writer's own summary wins.
    const custom = (await write(writer, { title: "With summary", summary: "My own words." })).body.post;
    assert.equal(meta((await page(`/share/post/${custom.slug}`)).text, "og:description"), "My own words.");
    assert.equal((await write(writer, { title: "Long summary", summary: "x".repeat(201) })).status, 400);
});

test("share pages: drafts and unknown posts or users get the site's default preview with 404", async () => {
    const [writer] = await users(1);
    const draft = (await write(writer, { title: "Secret draft", status: "draft" })).body.post;
    for (const path of [`/share/post/${draft.slug}`, "/share/post/no-such-post", "/share/profile/nobody_here", "/share/profile/bad%20name"]) {
        const res = await page(path);
        assert.equal(res.status, 404, path);
        assert.equal(meta(res.text, "og:title"), "Weg Blog");
        assert.ok(!res.text.includes("Secret draft"));
    }
});

test("share page for a profile: name, bio, /@username link; upper/lower case does not matter", async () => {
    const [writer] = await users(1);
    await User.updateOne({ _id: writer.id }, { "profileDetail.fullName": "Sara T", "profileDetail.bio": "I write about food." });
    const res = await page(`/share/profile/${writer.username.toUpperCase()}`);
    assert.equal(res.status, 200);
    assert.equal(meta(res.text, "og:title"), `Sara T (@${writer.username})`);
    assert.equal(meta(res.text, "og:description"), "I write about food.");
    assert.equal(meta(res.text, "og:url"), `${site}/@${writer.username}`);
    assert.equal(meta(res.text, "og:type"), "profile");
});

test("sitemap lists published posts, their writers and their topics, but no drafts", async () => {
    const [writer, silent] = await users(2);
    const post = (await write(writer, { title: "In the sitemap", tags: ["sitemap-topic"] })).body.post;
    const draft = (await write(writer, { title: "Not in the sitemap", status: "draft", tags: ["draft-only-topic"] })).body.post;

    const res = await page("/sitemap.xml");
    assert.equal(res.status, 200);
    assert.match(res.type, /application\/xml/);
    assert.ok(res.text.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(res.text.includes(`<loc>${site}/</loc>`));
    assert.match(res.text, new RegExp(`<url><loc>${site}/post/${post.slug}</loc><lastmod>\\d{4}-`));
    assert.ok(res.text.includes(`<loc>${site}/@${writer.username}</loc>`));
    assert.ok(res.text.includes(`<loc>${site}/tag/sitemap-topic</loc>`));
    assert.ok(!res.text.includes(draft.slug));
    assert.ok(!res.text.includes("draft-only-topic"));
    assert.ok(!res.text.includes(`/@${silent.username}<`), "users without posts are left out");
});

test("RSS: site, topic and writer feeds with the newest posts", async () => {
    const [writer] = await users(1);
    await write(writer, { title: "Feed post one", tags: ["feed-topic"], summary: "First & best" });
    await write(writer, { title: "Feed post two", tags: ["other-topic"] });
    await write(writer, { title: "Feed draft", status: "draft", tags: ["feed-topic"] });

    const site = await page("/rss.xml");
    assert.equal(site.status, 200);
    assert.match(site.type, /application\/rss\+xml/);
    assert.ok(site.text.includes("<title>Weg Blog</title>"));
    assert.ok(site.text.indexOf("Feed post two") < site.text.indexOf("Feed post one"), "newest first");
    assert.ok(site.text.includes("<description>First &amp; best</description>"));
    assert.ok(!site.text.includes("Feed draft"));

    const topic = (await page("/rss/tag/Feed_Topic")).text;
    assert.ok(topic.includes("<title>Weg Blog: #feed-topic</title>") && topic.includes("Feed post one") && !topic.includes("Feed post two"));
    assert.equal((await page("/rss/tag/unused-topic")).status, 200);

    const mine = await page(`/rss/user/${writer.username}`);
    assert.equal(mine.status, 200);
    assert.ok(mine.text.includes("Feed post one") && mine.text.includes("Feed post two"));
    assert.equal((await page("/rss/user/nobody_here")).status, 404);
});

test("/api/users/by-username: public, case-insensitive, isFollowing for logged-in viewers", async () => {
    const [writer, fan] = await users(2);
    await api("POST", `/users/follow/${writer.id}`, { user: fan });

    const visitor = await api("GET", `/users/by-username/${writer.username.toUpperCase()}`);
    assert.equal(visitor.status, 200);
    assert.equal(visitor.body.user.username, writer.username);
    assert.deepEqual([visitor.body.isFollowing, visitor.body.stats.followersCount], [false, 1]);
    assert.equal((await api("GET", `/users/by-username/${writer.username}`, { user: fan })).body.isFollowing, true);
    assert.equal((await api("GET", "/users/by-username/nobody_here")).status, 404);
    assert.equal((await api("GET", "/users/by-username/bad%20name")).status, 404);
});

test("registration: usernames follow the rule and are unique ignoring case", async () => {
    const register = (username, n) => api("POST", "/users/register",
        { body: { username, email: `reg${n}@example.com`, password: "long-enough-password" } });
    assert.equal((await register("Fresh_Name", 1)).status, 201);
    const clash = await register("fresh_name", 2);
    assert.deepEqual([clash.status, clash.body.message], [409, "This username is already taken"]);
    for (const bad of ["ab", "has space", "dash-name", "x".repeat(31), "ቡና"]) {
        const res = await register(bad, 3);
        assert.deepEqual([res.status, res.body.message], [400, "Username must be 3-30 characters: letters, numbers and _ only"], bad);
    }
});

test("check:usernames script renames old names that break the rule or clash by case", async () => {
    const raw = (username) => ({ _id: new mongoose.Types.ObjectId(), username, email: `${username.replace(/\W/g, "")}@old.example.com`,
        password: "x".repeat(60), isverified: true, createdAt: new Date(), updatedAt: new Date() });
    const [spaced, upper, lower] = [raw("old timer"), raw("Clash"), raw("clash")];
    await User.collection.insertMany([spaced, upper, lower]);

    const silent = () => {};
    const planned = await checkUsernames({ log: silent });                  // dry run changes nothing
    assert.deepEqual(planned.map(({ from, to }) => [from, to]), [["old timer", "old_timer"], ["clash", "clash_2"]]);
    assert.equal((await User.findById(spaced._id)).username, "old timer");

    await checkUsernames({ apply: true, log: silent });
    assert.equal((await User.findById(spaced._id)).username, "old_timer");
    assert.equal((await User.findById(upper._id)).username, "Clash");     // the older account keeps its name
    assert.equal((await User.findById(lower._id)).username, "clash_2");
    assert.deepEqual(await checkUsernames({ log: silent }), []);            // nothing left to fix
});

async function users(n) { return Promise.all(Array.from({ length: n }, () => createUser())); }
