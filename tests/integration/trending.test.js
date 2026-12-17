// Trending posts and the activity log. Run with `npm run test:integration`.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import mongoose from "mongoose";
import { useTestServer, createUser, api, newPost, Post, User } from "./helpers.js";
import PostActivity from "../../src/models/postActivity.model.js";
import { backfillLikeActivity } from "../../scripts/backfillPostActivity.js";

useTestServer();
beforeEach(async () => { await Post.deleteMany({}); await PostActivity.deleteMany({}); }); // trending is global

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(Date.now() - n * DAY);
const users = async (n) => Promise.all(Array.from({ length: n }, () => createUser()));
const like = (user, id) => api("POST", `/posts/toggleLike/${id}`, { user });
const share = (user, id) => api("POST", `/posts/incrementShare/${id}`, { user });
const trending = async (query = "") => {
    const res = await api("GET", `/posts/trending${query}`);
    assert.equal(res.status, 200);
    return res.body;
};
const ids = (body) => body.data.map((p) => p._id);

test("trending counts when likes HAPPENED: an old post going viral today trends this week", async () => {
    const author = await createUser();
    const oldPost = (await newPost(author, "Old classic")).body.post._id;
    const newPostId = (await newPost(author, "Fresh")).body.post._id;

    // 5 likes from 20 days ago (outside this week, inside this month).
    const oldFans = await users(5);
    // Raw insert to set an old createdAt, so IDs must be real ObjectIds (Mongoose would convert them).
    const oid = (id) => new mongoose.Types.ObjectId(id);
    await PostActivity.collection.insertMany(oldFans.map((u) => ({ post: oid(oldPost), user: oid(u.id), type: "like", createdAt: daysAgo(20) })));
    for (const u of await users(2)) await like(u, newPostId);

    assert.deepEqual(ids(await trending("?period=week")), [newPostId]); // old likes don't count this week

    for (const u of await users(3)) await like(u, oldPost);               // goes viral today
    const week = await trending("?period=week");
    assert.deepEqual(ids(week), [oldPost, newPostId]);
    assert.deepEqual(week.data[0].trending, { likes: 3, shares: 0, score: 3 });

    const month = await trending("?period=month");
    assert.deepEqual(month.data[0].trending, { likes: 8, shares: 0, score: 8 });
});

test("sharing the same post 100 times counts once", async () => {
    const [author, fan, other] = await users(3);
    const id = (await newPost(author, "Shareable")).body.post._id;

    const first = await share(fan, id);
    assert.deepEqual([first.status, first.body.shares, first.body.counted], [200, 1, true]);
    const repeats = await Promise.all(Array.from({ length: 99 }, () => share(fan, id))); // even all at once
    assert.ok(repeats.every((r) => r.status === 200 && r.body.counted === false));
    assert.equal((await Post.findById(id)).shareCount, 1);

    assert.equal((await share(other, id)).body.shares, 2); // a different person does count
    assert.deepEqual((await trending()).data[0].trending, { likes: 0, shares: 2, score: 6 });
    assert.equal((await share(fan, "6b0000000000000000000000")).status, 404);
});

test("a share is worth three likes", async () => {
    const [author, a, b, c] = await users(4);
    const shared = (await newPost(author, "Shared once")).body.post._id;
    const liked = (await newPost(author, "Liked twice")).body.post._id;
    await share(a, shared);
    await like(b, liked); await like(c, liked);
    assert.deepEqual((await trending()).data.map((p) => p.trending.score), [3, 2]);
    assert.deepEqual(ids(await trending()), [shared, liked]);
});

test("unliking, or switching to dislike, removes the like from trending", async () => {
    const [author, fan] = await users(2);
    const id = (await newPost(author, "Fickle")).body.post._id;
    await like(fan, id);
    assert.deepEqual(ids(await trending()), [id]);
    await like(fan, id);                                                   // unlike
    assert.deepEqual(ids(await trending()), []);
    await like(fan, id);
    await api("POST", `/posts/toggleDislike/${id}`, { user: fan });        // switch to dislike
    assert.deepEqual(ids(await trending()), []);
    assert.equal(await PostActivity.countDocuments({ post: id }), 0);
});

test("drafts never trend, and never take a slot from published posts", async () => {
    const [author, ...fans] = await users(6);
    const draft = (await newPost(author, "Secret draft", "draft")).body.post._id;
    const published = (await newPost(author, "Public")).body.post._id;
    for (const u of fans) await like(u, draft);
    await like(fans[0], published);
    assert.deepEqual(ids(await trending("?limit=1")), [published]);
    assert.deepEqual(ids(await trending("?period=all&limit=1")), [published]);
});

test("deleting a post deletes its activity rows", async () => {
    const [author, fan] = await users(2);
    const id = (await newPost(author, "Doomed")).body.post._id;
    await like(fan, id); await share(fan, id);
    assert.equal(await PostActivity.countDocuments({ post: id }), 2);
    await api("DELETE", `/posts/deleteBlog/${id}`, { user: author });
    assert.equal(await PostActivity.countDocuments({ post: id }), 0);
});

test("period=all ranks by total likes and shares, including likes from before the log existed", async () => {
    const [author, a, b] = await users(3);
    const legacy = (await newPost(author, "Legacy")).body.post._id;
    await Post.updateOne({ _id: legacy }, { $set: { likes: [a.id, b.id] } }); // liked before the log, no rows
    const recent = (await newPost(author, "Recent")).body.post._id;
    await like(a, recent);

    assert.deepEqual(ids(await trending("?period=week")), [recent]);
    const all = await trending("?period=all");
    assert.deepEqual(ids(all), [legacy, recent]);
    assert.equal(all.since, null);
});

test("response: posts look like getAllBlogs items, plus trending stats", async () => {
    const [author, fan] = await users(2);
    const id = (await newPost(author, "Shape")).body.post._id;
    await like(fan, id);
    const body = await trending();
    assert.equal(body.period, "week");
    assert.equal(body.count, 1);
    assert.ok(new Date(body.since) < new Date());
    const [post] = body.data;
    assert.equal(post.id, id);                        // virtuals present, like other endpoints
    assert.equal(post.slug, "shape");
    assert.equal(post.author.username, author.username);
    assert.equal(post.author.password, undefined);
    assert.deepEqual(post.trending, { likes: 1, shares: 0, score: 1 });
});

test("invalid period or limit is rejected", async () => {
    for (const query of ["?period=year", "?limit=51", "?limit=0", "?period=week&period=day"]) {
        assert.equal((await api("GET", `/posts/trending${query}`)).status, 400, query);
    }
});

test("backfill: dry run reports, apply creates rows dated at the post's date, and reruns are safe", async () => {
    const [author, a, b] = await users(3);
    const recent = (await newPost(author, "Recent legacy")).body.post._id;
    const ancient = (await newPost(author, "Ancient legacy")).body.post._id;
    await Post.updateOne({ _id: recent }, { $set: { likes: [a.id, b.id] } });
    await Post.collection.updateOne({ _id: (await Post.findById(ancient))._id }, { $set: { likes: [(await Post.findById(recent)).likes[0]], createdAt: daysAgo(120) } });
    await like(a, recent); // a's like row already exists... but a was already in likes, so this UNLIKES
    await like(a, recent); // like again: now a has a real row dated now
    const quiet = () => {};

    const dry = await backfillLikeActivity({ log: quiet });
    assert.deepEqual(dry, { postsChecked: 1, rowsMissing: 1, rowsCreated: 0, postsTooOld: 1 });
    assert.equal(await PostActivity.countDocuments({ post: recent }), 1); // dry run wrote nothing

    const applied = await backfillLikeActivity({ apply: true, log: quiet });
    assert.equal(applied.rowsCreated, 1);
    const postDate = (await Post.findById(recent)).createdAt.getTime();
    const row = await PostActivity.findOne({ post: recent, user: b.id });
    assert.equal(row.createdAt.getTime(), postDate);                       // dated at the post, not "now"
    assert.equal((await backfillLikeActivity({ apply: true, log: quiet })).rowsCreated, 0);
});

// ---------- Trending writers: GET /api/users/trending ----------

const writers = async (query = "", user) => {
    const res = await api("GET", `/users/trending${query}`, { user });
    assert.equal(res.status, 200);
    return res.body;
};
// Only the trending part: the rest of the list is filled with suggested users.
const writerIds = (body) => body.data.filter((w) => w.source === "trending").map((w) => w.user._id);

test("writers: likes x1 + shares x3 + posts x2, best first, with their top post", async () => {
    const [ana, ben, ...fans] = await users(5);
    const anaHit = (await newPost(ana, "Ana hit")).body.post._id;
    await newPost(ana, "Ana quiet");
    const benPost = (await newPost(ben, "Ben post")).body.post._id;
    await like(fans[0], anaHit); await like(fans[1], anaHit); await share(fans[2], anaHit);
    await like(fans[0], benPost);

    const body = await writers();
    assert.deepEqual(writerIds(body), [ana.id, ben.id]);
    assert.deepEqual(body.data[0].trending, { posts: 2, likes: 2, shares: 1, score: 2 + 3 + 4 });
    assert.deepEqual(body.data[1].trending, { posts: 1, likes: 1, shares: 0, score: 1 + 2 });
    assert.equal(body.data[0].topPost.slug, "ana-hit");
    assert.equal(body.data[0].topPost.title, "Ana hit");
});

test("writers: posting a lot cannot beat real likes (only 5 posts count)", async () => {
    // 20 posts are capped at 5 x 2 = 10 points: posting alone is worth about 8 likes.
    const [spammer, writer, ...fans] = await users(11);
    for (let i = 0; i < 20; i++) await newPost(spammer, `Spam ${i}`);
    const post = (await newPost(writer, "Real one")).body.post._id;
    for (const fan of fans) await like(fan, post);                       // 9 likes

    const body = await writers();
    assert.deepEqual(writerIds(body), [writer.id, spammer.id]);
    assert.deepEqual(body.data[0].trending, { posts: 1, likes: 9, shares: 0, score: 9 + 2 });
    assert.deepEqual(body.data[1].trending, { posts: 20, likes: 0, shares: 0, score: 5 * 2 }); // capped
});

test("self-likes and self-shares count for nobody: not the writer, not the post", async () => {
    const [vain, fan] = await users(2);
    const own = (await newPost(vain, "Look at me")).body.post._id;
    await like(vain, own);
    const selfShare = await share(vain, own);
    assert.deepEqual([selfShare.status, selfShare.body.shares, selfShare.body.counted], [200, 0, false]);

    assert.deepEqual((await writers()).data[0].trending, { posts: 1, likes: 0, shares: 0, score: 2 });
    assert.deepEqual(ids(await trending()), []);                         // post trending ignores it too
    assert.deepEqual(ids(await trending("?period=all")), []);

    await like(fan, own);                                                 // a real like does count
    assert.deepEqual((await writers()).data[0].trending, { posts: 1, likes: 1, shares: 0, score: 3 });
    assert.deepEqual((await trending()).data[0].trending, { likes: 1, shares: 0, score: 1 });
});

test("writers: drafts and deleted posts never count", async () => {
    const [drafter, deleter, fan] = await users(3);
    const draft = (await newPost(drafter, "Hidden", "draft")).body.post._id;
    await like(fan, draft); await share(fan, draft);
    const doomed = (await newPost(deleter, "Doomed")).body.post._id;
    await like(fan, doomed);
    await api("DELETE", `/posts/deleteBlog/${doomed}`, { user: deleter });

    assert.deepEqual(writerIds(await writers()), []);
    assert.deepEqual(writerIds(await writers("?period=all")), []);
});

test("writers: public profile only (full name, bio, picture), nothing private", async () => {
    const [writer, fan] = await users(2);
    await User.updateOne({ _id: writer.id }, { $set: {
        "profileDetail.fullName": "Abebe Kebede", "profileDetail.bio": "I write about Node.js",
        "profileDetail.location": "Addis Ababa", "profileDetail.birthDate": new Date("1990-01-01"),
        followers: [fan.id],
    } });
    await like(fan, (await newPost(writer, "Profile post")).body.post._id);

    const [item] = (await writers()).data;
    assert.equal(item.source, "trending");
    assert.deepEqual(Object.keys(item).sort(), ["isFollowing", "isSelf", "source", "topPost", "trending", "user"]);
    assert.deepEqual(Object.keys(item.user).sort(), ["_id", "followersCount", "id", "profileDetail", "username"]);
    assert.deepEqual(item.user.profileDetail, {
        fullName: "Abebe Kebede", bio: "I write about Node.js", location: "Addis Ababa", profilePic: "default-avatar.png",
    });
    assert.equal(item.user.followersCount, 1);
    assert.equal(item.user.username, writer.username);
});

test("writers: isFollowing for logged-in users, null for visitors, isSelf for yourself", async () => {
    const [followed, other, viewer] = await users(3);
    await like(viewer, (await newPost(followed, "Followed post")).body.post._id);
    await like(viewer, (await newPost(other, "Other post")).body.post._id);
    await like(followed, (await newPost(viewer, "Viewer post")).body.post._id);
    await api("POST", `/users/follow/${followed.id}`, { user: viewer });

    const asViewer = await writers("", viewer);
    assert.equal(asViewer.loggedIn, true);
    const byId = Object.fromEntries(asViewer.data.map((w) => [w.user._id, w]));
    assert.deepEqual([byId[followed.id].isFollowing, byId[followed.id].isSelf], [true, false]);
    assert.deepEqual([byId[other.id].isFollowing, byId[other.id].isSelf], [false, false]);
    assert.deepEqual([byId[viewer.id].isFollowing, byId[viewer.id].isSelf], [false, true]);

    const asVisitor = await writers();
    assert.equal(asVisitor.loggedIn, false);
    assert.ok(asVisitor.data.every((w) => w.isFollowing === null && w.isSelf === false));

    const badCookie = await api("GET", "/users/trending", { user: { cookie: "token=not-a-real-token" } });
    assert.equal(badCookie.status, 200);                                  // public: a bad cookie is just a visitor
    assert.equal(badCookie.body.loggedIn, false);
});

test("writers: period windows use when likes happened; period=all uses totals", async () => {
    const [oldTimer, fan] = await users(2);
    const oldPost = (await newPost(oldTimer, "Old")).body.post._id;
    await Post.collection.updateOne({ _id: new mongoose.Types.ObjectId(oldPost) },
        { $set: { createdAt: daysAgo(60), likes: [new mongoose.Types.ObjectId(fan.id), new mongoose.Types.ObjectId(oldTimer.id)] } });

    assert.deepEqual(writerIds(await writers("?period=month")), []);     // nothing happened this month
    const all = await writers("?period=all");
    assert.deepEqual(writerIds(all), [oldTimer.id]);
    assert.deepEqual(all.data[0].trending, { posts: 1, likes: 1, shares: 0, score: 1 + 2 }); // own like excluded
    assert.equal(all.since, null);
});

test("writers: invalid period or limit is rejected", async () => {
    for (const query of ["?period=year", "?limit=0", "?limit=51"]) {
        assert.equal((await api("GET", `/users/trending${query}`)).status, 400, query);
    }
});

// ---------- Trending writers: suggested users fill the empty slots ----------

test("suggestions: with no posts or likes at all, the list is still full of real users", async () => {
    await users(4);
    const body = await writers("?limit=3");
    assert.equal(body.count, 3);
    assert.deepEqual([body.trendingCount, body.suggestedCount], [0, 3]);
    for (const item of body.data) {
        assert.equal(item.source, "suggested");
        assert.equal(item.trending, null);
        assert.equal(item.topPost, null);
        assert.deepEqual(Object.keys(item.user).sort(), ["_id", "followersCount", "id", "profileDetail", "username"]);
    }
});

test("suggestions: trending writers come first, then suggestions, never the same person twice", async () => {
    const [writer, fan] = await users(2);
    await like(fan, (await newPost(writer, "Only trending post")).body.post._id);
    const body = await writers("?limit=5");
    assert.equal(body.count, 5);
    assert.deepEqual(body.data.map((w) => w.source), ["trending", "suggested", "suggested", "suggested", "suggested"]);
    assert.equal(body.data[0].user._id, writer.id);
    assert.equal(new Set(body.data.map((w) => w.user._id)).size, 5);
});

test("suggestions: most followers first, then the most complete profile, then the newest", async () => {
    const fake = (n) => Array.from({ length: n }, () => new mongoose.Types.ObjectId());
    const [popular, lessPopular, complete, plain] = await users(4); // `plain` is the newest account
    await User.updateOne({ _id: popular.id }, { $set: { followers: fake(50) } });
    await User.updateOne({ _id: lessPopular.id }, { $set: { followers: fake(40) } });
    await User.updateOne({ _id: complete.id }, { $set: {
        "profileDetail.fullName": "Complete Person", "profileDetail.bio": "Hi", "profileDetail.profilePic": "https://img.example/p.png",
    } });

    const order = (await writers("?limit=50")).data.map((w) => w.user._id);
    const at = (u) => order.indexOf(u.id);
    assert.deepEqual([at(popular), at(lessPopular)], [0, 1]);
    assert.ok(at(complete) < at(plain), "a complete profile beats a newer empty one");
});

test("suggestions: never unverified accounts, never yourself, never people you already follow", async () => {
    const [viewer, followed] = await users(2);
    await User.updateOne({ _id: followed.id }, { $set: { followers: Array.from({ length: 60 }, () => new mongoose.Types.ObjectId()) } });
    await api("POST", `/users/follow/${followed.id}`, { user: viewer });
    const ghost = await User.create({ username: "ghost", email: "ghost@example.com", password: "long-enough-password", isverified: false });

    const mine = (await writers("?limit=50", viewer)).data.map((w) => w.user._id);
    assert.ok(!mine.includes(viewer.id), "not yourself");
    assert.ok(!mine.includes(followed.id), "not someone you follow");
    assert.ok(!mine.includes(ghost.id), "not unverified");
    assert.ok((await writers("?limit=50", viewer)).data.every((w) => w.isFollowing === false && w.isSelf === false));

    const visitor = (await writers("?limit=50")).data;
    assert.equal(visitor[0].user._id, followed.id);   // visitors do see them (most followers)
    assert.ok(!visitor.map((w) => w.user._id).includes(ghost.id));
});

test("suggestions: the list never exceeds limit, even with many trending writers", async () => {
    const fans = await users(4);
    for (const writer of fans) await like(fans[0] === writer ? fans[1] : fans[0], (await newPost(writer, `By ${writer.username}`)).body.post._id);
    const body = await writers("?limit=2");
    assert.deepEqual([body.count, body.trendingCount, body.suggestedCount], [2, 2, 0]);
});
