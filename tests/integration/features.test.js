// Following feed, saved posts, view counts and account settings.
// Run with `npm run test:integration`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { useTestServer, createUser, api, newPost, openStream, Post, User, Comment, Notification, sentEmails } from "./helpers.js";
import SavedPost from "../../src/models/savedPost.model.js";
import PostActivity from "../../src/models/postActivity.model.js";

useTestServer();
const users = async (n) => Promise.all(Array.from({ length: n }, () => createUser()));

// ---------- 1. Following feed ----------

test("feed: only published posts from people you follow, each exactly once across pages", async () => {
    const [me, followed, stranger] = await users(3);
    await api("POST", `/users/follow/${followed.id}`, { user: me });
    const a = (await newPost(followed, "Followed one")).body.post._id;
    const b = (await newPost(followed, "Followed two")).body.post._id;
    await newPost(followed, "Followed draft", "draft");
    await newPost(stranger, "Stranger post");

    const seen = [];
    let cursor;
    do {
        const page = await api("GET", `/posts/following?limit=1${cursor ? `&after=${cursor}` : ""}`, { user: me });
        assert.equal(page.status, 200);
        seen.push(...page.body.data.map((p) => p._id));
        cursor = page.body.nextcursor;
    } while (cursor);
    assert.deepEqual(seen, [b, a]); // newest first, no drafts, no strangers

    const [first] = (await api("GET", "/posts/following", { user: me })).body.data;
    assert.equal(first.author.username, followed.username);
    assert.equal(first.commentsCount, 0);
});

test("feed: following nobody gives an empty list; login required", async () => {
    const [loner] = await users(1);
    const res = await api("GET", "/posts/following", { user: loner });
    assert.deepEqual([res.status, res.body.data, res.body.hasnextpage], [200, [], false]);
    assert.equal((await api("GET", "/posts/following")).status, 401);
});

// ---------- 2. Saved posts ----------

test("saved: save is idempotent, list shows newest saved first with the post, ids match, unsave is idempotent", async () => {
    const [author, me] = await users(2);
    const first = (await newPost(author, "Saved first")).body.post._id;
    const second = (await newPost(author, "Saved second")).body.post._id;

    for (let i = 0; i < 3; i++) {
        const res = await api("POST", `/posts/save/${first}`, { user: me });
        assert.deepEqual([res.status, res.body.saved], [200, true]);
    }
    await api("POST", `/posts/save/${second}`, { user: me });
    assert.equal(await SavedPost.countDocuments({ user: me.id }), 2);

    const list = await api("GET", "/posts/saved", { user: me });
    assert.deepEqual(list.body.data.map((item) => item.post._id), [second, first]);
    assert.ok(new Date(list.body.data[0].savedAt) <= new Date());
    assert.equal(list.body.data[0].post.author.username, author.username);
    assert.equal(list.body.data[0].post.commentsCount, 0);

    const ids = await api("GET", "/posts/saved/ids", { user: me });
    assert.deepEqual(ids.body.ids, [second, first]);

    for (let i = 0; i < 2; i++) {
        const res = await api("DELETE", `/posts/save/${first}`, { user: me });
        assert.deepEqual([res.status, res.body.saved], [200, false]);
    }
    assert.deepEqual((await api("GET", "/posts/saved/ids", { user: me })).body.ids, [second]);
});

test("saved: drafts and missing posts cannot be saved; posts turned into drafts are hidden; deleting a post removes its saves", async () => {
    const [author, me] = await users(2);
    const draft = (await newPost(author, "A draft", "draft")).body.post._id;
    assert.equal((await api("POST", `/posts/save/${draft}`, { user: me })).status, 404);
    assert.equal((await api("POST", "/posts/save/6b0000000000000000000000", { user: me })).status, 404);
    assert.equal((await api("POST", "/posts/save/not-an-id", { user: me })).status, 400);
    assert.equal((await api("GET", "/posts/saved")).status, 401);

    const hidden = (await newPost(author, "Will be unpublished")).body.post._id;
    const doomed = (await newPost(author, "Will be deleted")).body.post._id;
    await api("POST", `/posts/save/${hidden}`, { user: me });
    await api("POST", `/posts/save/${doomed}`, { user: me });

    await api("PUT", `/posts/updateBlog/${hidden}`, { user: author, body: { status: "draft" } });
    assert.deepEqual((await api("GET", "/posts/saved", { user: me })).body.data.map((i) => i.post._id), [doomed]);

    await api("DELETE", `/posts/deleteBlog/${doomed}`, { user: author });
    assert.equal(await SavedPost.countDocuments({ post: doomed }), 0);
});

// ---------- 3. View counts ----------

test("views: every page load counts one view, without changing updatedAt; drafts are not counted", async () => {
    const [author] = await users(1);
    const { slug, _id } = (await newPost(author, "Count my views")).body.post;
    const updatedAt = (await Post.findById(_id)).updatedAt.getTime();

    for (let i = 1; i <= 3; i++) {
        const res = await api("GET", `/posts/getPostBySlug/${encodeURIComponent(slug)}`);
        assert.equal(res.status, 200);
        assert.equal(res.body.post.views, i);
    }
    const stored = await Post.findById(_id);
    assert.equal(stored.views, 3);
    assert.equal(stored.updatedAt.getTime(), updatedAt);

    const draft = (await newPost(author, "Draft views", "draft")).body.post;
    assert.equal((await api("GET", `/posts/getPostBySlug/${draft.slug}`)).status, 404);
    assert.equal((await Post.findById(draft._id)).views, 0);
});

// ---------- 4. Settings ----------

const PASSWORD = "long-enough-password"; // what createUser() uses
const cookieFrom = (res) => res.headers.get("set-cookie")?.match(/token=([^;]*)/)?.[1];
const login = (email, password = PASSWORD) => api("POST", "/users/login", { body: { email, password } });
const emailOf = async (user) => (await User.findById(user.id)).email;

test("change password: checks the current one, logs out other devices, keeps this one logged in", async () => {
    const [me] = await users(1);
    const change = (body) => api("PUT", "/users/changePassword", { user: me, body });

    assert.equal((await change({ currentPassword: "wrong-password", newPassword: "brand-new-password" })).status, 400);
    assert.equal((await change({ currentPassword: PASSWORD, newPassword: PASSWORD })).status, 400);
    assert.equal((await change({ currentPassword: PASSWORD, newPassword: "short" })).status, 400);
    assert.equal((await api("PUT", "/users/changePassword", { body: { currentPassword: PASSWORD, newPassword: "x".repeat(9) } })).status, 401);

    const stream = await openStream(me);
    const res = await change({ currentPassword: PASSWORD, newPassword: "brand-new-password" });
    assert.equal(res.status, 200);
    assert.equal(await stream.closedWithin(), true);                       // live stream hung up

    assert.equal((await api("GET", "/users/me", { user: me })).status, 401); // old login is dead
    const fresh = { ...me, cookie: `token=${cookieFrom(res)}` };
    assert.equal((await api("GET", "/users/me", { user: fresh })).status, 200); // this device stays in

    const email = await emailOf(me);
    assert.equal((await login(email)).status, 401);
    assert.equal((await login(email, "brand-new-password")).status, 200);
});

test("change email: nothing changes until the link is opened; the link works once", async () => {
    const [me] = await users(1);
    const oldEmail = await emailOf(me);
    const newEmail = "New.Address@Example.com";
    sentEmails.length = 0;

    const res = await api("POST", "/users/changeEmail", { user: me, body: { newEmail, password: PASSWORD } });
    assert.equal(res.status, 200);
    assert.equal(res.body.pendingEmail, "new.address@example.com");

    const confirmMail = sentEmails.find((mail) => mail.email === "new.address@example.com");
    const notice = sentEmails.find((mail) => mail.email === oldEmail);
    assert.ok(confirmMail && notice, "one email to the new address, one notice to the old");
    const token = confirmMail.text.match(/confirm-email\/([a-f0-9]{64})/)[1];

    // Before confirming: old email still logs in, /me shows the pending one, without the token.
    assert.equal((await login(oldEmail)).status, 200);
    const meBefore = (await api("GET", "/users/me", { user: me })).body.user;
    assert.deepEqual([meBefore.email, meBefore.pendingEmail], [oldEmail, "new.address@example.com"]);
    assert.equal(meBefore.emailChangeToken, undefined);

    const confirmed = await api("GET", `/users/confirmEmail/${token}`);
    assert.deepEqual([confirmed.status, confirmed.body.email], [200, "new.address@example.com"]);
    assert.equal((await api("GET", `/users/confirmEmail/${token}`)).status, 400); // used up
    assert.equal((await login(oldEmail)).status, 401);
    assert.equal((await login("new.address@example.com")).status, 200);
    assert.equal((await api("GET", "/users/me", { user: me })).body.user.pendingEmail, undefined);
});

test("change email: wrong password, same email, taken email, expired link, address taken before confirming", async () => {
    const [me, other] = await users(2);
    const change = (body) => api("POST", "/users/changeEmail", { user: me, body });
    const otherEmail = await emailOf(other);

    assert.equal((await change({ newEmail: "fresh@example.com", password: "wrong-password" })).status, 400);
    assert.equal((await change({ newEmail: await emailOf(me), password: PASSWORD })).status, 400);
    assert.equal((await change({ newEmail: otherEmail, password: PASSWORD })).status, 409);
    assert.equal((await change({ newEmail: "not-an-email", password: PASSWORD })).status, 400);

    // Expired link.
    sentEmails.length = 0;
    await change({ newEmail: "late@example.com", password: PASSWORD });
    const lateToken = sentEmails[0].text.match(/confirm-email\/([a-f0-9]{64})/)[1];
    await User.updateOne({ _id: me.id }, { emailChangeExpires: new Date(Date.now() - 1000) });
    assert.equal((await api("GET", `/users/confirmEmail/${lateToken}`)).status, 400);

    // Someone registers the address between request and confirm.
    sentEmails.length = 0;
    await change({ newEmail: "contested@example.com", password: PASSWORD });
    const token = sentEmails[0].text.match(/confirm-email\/([a-f0-9]{64})/)[1];
    await User.create({ username: "squatter", email: "contested@example.com", password: PASSWORD, isverified: true });
    assert.equal((await api("GET", `/users/confirmEmail/${token}`)).status, 409);
    const after = await User.findById(me.id);
    assert.equal(after.email.startsWith("user"), true);
    assert.equal(after.pendingEmail, undefined);
});

test("delete account: removes everything of theirs and fixes other people's counts", async () => {
    const [victim, alice, bob] = await users(3);

    // Follows both ways.
    await api("POST", `/users/follow/${alice.id}`, { user: victim });
    await api("POST", `/users/follow/${victim.id}`, { user: bob });

    // The victim's own post, with activity from others.
    const own = (await newPost(victim, "Victim post")).body.post._id;
    await api("POST", `/comments/createComment/${own}`, { user: alice, body: { content: "On victim post" } });
    await api("POST", `/posts/toggleLike/${own}`, { user: bob });
    await api("POST", `/posts/incrementShare/${own}`, { user: bob });
    await api("POST", `/posts/save/${own}`, { user: bob });

    // The victim's activity on Alice's post.
    const alicePost = (await newPost(alice, "Alice post")).body.post._id;
    await api("POST", `/posts/toggleLike/${alicePost}`, { user: victim });
    await api("POST", `/posts/incrementShare/${alicePost}`, { user: victim });
    await api("POST", `/posts/save/${alicePost}`, { user: victim });
    const victimComment = (await api("POST", `/comments/createComment/${alicePost}`, { user: victim, body: { content: "Victim comment" } })).body.comment._id;
    const aliceReply = (await api("POST", `/comments/replyToComment/${victimComment}`, { user: alice, body: { content: "Reply to victim" } })).body.comment._id;
    const bobComment = (await api("POST", `/comments/createComment/${alicePost}`, { user: bob, body: { content: "Bob comment" } })).body.comment._id;
    await api("POST", `/comments/replyToComment/${bobComment}`, { user: victim, body: { content: "Victim reply" } });
    await Comment.updateOne({ _id: bobComment }, { $push: { likes: victim.id } }); // no endpoint for comment likes
    assert.equal((await Comment.findById(bobComment)).replyCount, 1);
    assert.equal((await Post.findById(alicePost)).shareCount, 1);

    // Wrong password: nothing happens.
    assert.equal((await api("DELETE", "/users/me", { user: victim, body: { password: "wrong-password" } })).status, 400);
    assert.ok(await User.exists({ _id: victim.id }));

    const aliceStream = await openStream(alice);
    await aliceStream.next("unread-count");                    // the count sent on connect
    const res = await api("DELETE", "/users/me", { user: victim, body: { password: PASSWORD } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("set-cookie"), /token=;/);    // cookie cleared
    const pushed = await aliceStream.next("unread-count");     // Alice's bell updates live
    aliceStream.close();

    // Gone: the user, their post and its comments, their comment thread, their reply.
    assert.equal(await User.exists({ _id: victim.id }), null);
    assert.equal(await Post.exists({ _id: own }), null);
    assert.equal(await Comment.countDocuments({ post: own }), 0);
    assert.equal(await Comment.exists({ _id: victimComment }), null);
    assert.equal(await Comment.exists({ _id: aliceReply }), null); // reply under the victim's comment
    assert.equal(await Comment.countDocuments({ author: victim.id }), 0);
    assert.equal(await Notification.countDocuments({ $or: [{ actor: victim.id }, { recipient: victim.id }, { post: own }] }), 0);
    assert.equal(await PostActivity.countDocuments({ $or: [{ user: victim.id }, { post: own }] }), 0);
    assert.equal(await SavedPost.countDocuments({ $or: [{ user: victim.id }, { post: own }] }), 0);

    // Fixed: counts on content that stays.
    const bobsComment = await Comment.findById(bobComment);
    assert.deepEqual([bobsComment.replyCount, bobsComment.likes.length], [0, 0]);
    const alicesPost = await Post.findById(alicePost);
    assert.deepEqual([alicesPost.likes.length, alicesPost.shareCount], [0, 0]);
    assert.equal((await User.findById(alice.id)).followers.length, 0);
    assert.equal((await User.findById(bob.id)).following.length, 0);
    assert.equal(pushed.count, await Notification.countDocuments({ recipient: alice.id, read: false }));

    // The old cookie no longer works.
    assert.equal((await api("GET", "/users/me", { user: victim })).status, 401);
});
