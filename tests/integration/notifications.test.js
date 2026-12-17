// Notification system, built step by step. Run with `npm run test:integration`.
import assert from "node:assert/strict";
import { test } from "node:test";
import crypto from "node:crypto";
import { useTestServer, createUser, api, newPost, openStream, Notification, User } from "./helpers.js";
import { openTabs, closeAllStreams } from "../../src/services/notification.stream.js";
import { notify, NOTIFICATION_TYPE } from "../../src/services/notification.service.js";

process.env.NOTIFY_TRACE = "true"; // show the [notify] flow in the test output
useTestServer();

// ---------- Step 1: store ----------

test("step 1: following someone stores a notification they can list", async () => {
    const [abebe, sara] = [await createUser(), await createUser()];

    assert.equal((await api("POST", `/users/follow/${sara.id}`, { user: abebe })).status, 200);

    const list = await api("GET", "/notifications", { user: sara });
    assert.equal(list.status, 200);
    assert.equal(list.body.notifications.length, 1);
    const [n] = list.body.notifications;
    assert.equal(n.type, "follow");
    assert.equal(n.read, false);
    assert.equal(n.actor.username, abebe.username); // ID turned into user details

    // Abebe did the action, so Abebe gets nothing.
    assert.equal((await api("GET", "/notifications", { user: abebe })).body.notifications.length, 0);
});

test("step 1: unfollowing removes the notification; follow spam never duplicates it", async () => {
    const [abebe, sara] = [await createUser(), await createUser()];
    await api("POST", `/users/follow/${sara.id}`, { user: abebe });
    await api("POST", `/users/unfollow/${sara.id}`, { user: abebe });
    assert.equal(await Notification.countDocuments({ recipient: sara.id }), 0);

    for (let i = 0; i < 3; i++) {
        await api("POST", `/users/follow/${sara.id}`, { user: abebe });
        await api("POST", `/users/unfollow/${sara.id}`, { user: abebe });
    }
    await api("POST", `/users/follow/${sara.id}`, { user: abebe });
    assert.equal(await Notification.countDocuments({ recipient: sara.id }), 1);
});

test("step 1: notifications require sign-in", async () => {
    assert.equal((await api("GET", "/notifications")).status, 401);
});

test("step 1: unknown notification types are rejected, never stored", async (t) => {
    const [a, b] = [await createUser(), await createUser()];
    const log = t.mock.method(console, "error", () => {});
    assert.equal(await notify({ recipient: b.id, actor: a.id, type: "folow" }), null);
    assert.equal(await Notification.countDocuments({ recipient: b.id }), 0);
    assert.match(log.mock.calls[0].arguments[0], /unknown type "folow"/);
    assert.ok(await notify({ recipient: b.id, actor: a.id, type: NOTIFICATION_TYPE.FOLLOW }));
});

// ---------- Step 2: likes, comments, replies ----------

const notificationsOf = async (user) => (await api("GET", "/notifications", { user })).body.notifications;

test("step 2: liking a post notifies its author once; unlike or dislike removes it", async () => {
    const [sara, abebe] = [await createUser(), await createUser()];
    const postId = (await newPost(sara, "Sara's post")).body.post._id;

    for (let i = 0; i < 5; i++) await api("POST", `/posts/toggleLike/${postId}`, { user: abebe }); // like x3, unlike x2
    let list = await notificationsOf(sara);
    assert.equal(list.length, 1);
    assert.equal(list[0].type, NOTIFICATION_TYPE.LIKE);
    assert.equal(list[0].post._id, postId);
    assert.equal(list[0].post.slug, "saras-post"); // the frontend links with the slug
    assert.equal(list[0].actor.username, abebe.username);

    await api("POST", `/posts/toggleLike/${postId}`, { user: abebe });    // unlike
    assert.equal((await notificationsOf(sara)).length, 0);

    await api("POST", `/posts/toggleLike/${postId}`, { user: abebe });    // like again
    await api("POST", `/posts/toggleDislike/${postId}`, { user: abebe }); // switch to dislike
    assert.equal((await notificationsOf(sara)).length, 0);
});

test("step 2: every comment notifies the post author; deleting it removes only its notification", async () => {
    const [sara, abebe] = [await createUser(), await createUser()];
    const postId = (await newPost(sara, "Discuss")).body.post._id;

    const ids = [];
    for (const text of ["one", "two", "three"]) {
        ids.push((await api("POST", `/comments/createComment/${postId}`, { user: abebe, body: { content: text } })).body.comment._id);
    }
    let list = await notificationsOf(sara);
    assert.equal(list.length, 3);
    assert.ok(list.every((n) => n.type === NOTIFICATION_TYPE.COMMENT && n.post._id === postId));

    await api("PUT", `/comments/editComment/${ids[0]}`, { user: abebe, body: { content: "edited" } });
    assert.equal((await notificationsOf(sara)).length, 3); // editing changes nothing

    await api("DELETE", `/comments/deleteComment/${ids[0]}`, { user: abebe });
    list = await notificationsOf(sara);
    assert.deepEqual(list.map((n) => n.comment).sort(), [ids[1], ids[2]].sort());
});

test("step 2: a reply notifies only the comment's author", async () => {
    const [postAuthor, sara, abebe] = [await createUser(), await createUser(), await createUser()];
    const postId = (await newPost(postAuthor, "Thread")).body.post._id;
    const commentId = (await api("POST", `/comments/createComment/${postId}`, { user: sara, body: { content: "hi" } })).body.comment._id;
    const before = (await notificationsOf(postAuthor)).length; // Sara's comment

    const reply = await api("POST", `/comments/replyToComment/${commentId}`, { user: abebe, body: { content: "hello" } });
    const [n] = await notificationsOf(sara);
    assert.equal(n.type, NOTIFICATION_TYPE.REPLY);
    assert.equal(n.comment, reply.body.comment._id);
    assert.equal(n.post._id, postId);
    assert.equal((await notificationsOf(postAuthor)).length, before); // post author not notified of replies
});

test("step 2: deleting a comment removes the notifications of its whole reply thread", async () => {
    const [sara, abebe, kebede] = [await createUser(), await createUser(), await createUser()];
    const postId = (await newPost(sara, "Long thread")).body.post._id;
    const top = (await api("POST", `/comments/createComment/${postId}`, { user: abebe, body: { content: "top" } })).body.comment._id;
    const reply = (await api("POST", `/comments/replyToComment/${top}`, { user: kebede, body: { content: "r1" } })).body.comment._id;
    await api("POST", `/comments/replyToComment/${reply}`, { user: abebe, body: { content: "r2" } });
    assert.equal(await Notification.countDocuments({ post: postId }), 3); // sara: comment, abebe: reply, kebede: reply

    await api("DELETE", `/comments/deleteComment/${top}`, { user: abebe });
    assert.equal(await Notification.countDocuments({ post: postId }), 0);
});

test("step 2: your own likes, comments and replies never notify you", async () => {
    const sara = await createUser();
    const postId = (await newPost(sara, "Mine")).body.post._id;
    await api("POST", `/posts/toggleLike/${postId}`, { user: sara });
    const commentId = (await api("POST", `/comments/createComment/${postId}`, { user: sara, body: { content: "me" } })).body.comment._id;
    await api("POST", `/comments/replyToComment/${commentId}`, { user: sara, body: { content: "me again" } });
    assert.equal((await notificationsOf(sara)).length, 0);
});

// ---------- Step 3: read state ----------

const bell = async (user) => (await api("GET", "/notifications/unread-count", { user })).body.count;

test("step 3: the bell counts unread; opening one lowers it; repeating is harmless", async () => {
    const [sara, abebe, kebede, lemlem] = [await createUser(), await createUser(), await createUser(), await createUser()];
    for (const fan of [abebe, kebede, lemlem]) await api("POST", `/users/follow/${sara.id}`, { user: fan });
    assert.equal(await bell(sara), 3);

    const [newest] = await notificationsOf(sara);
    const opened = await api("PATCH", `/notifications/${newest._id}/read`, { user: sara });
    assert.equal(opened.status, 200);
    assert.equal(opened.body.notification.read, true);
    assert.equal(opened.body.unreadCount, 2);
    assert.equal(await bell(sara), 2);

    const again = await api("PATCH", `/notifications/${newest._id}/read`, { user: sara });
    assert.equal(again.status, 200);
    assert.equal(await bell(sara), 2);
});

test("step 3: ?unread=true lists only unread; mark all as read empties the bell", async () => {
    const [sara, abebe, kebede] = [await createUser(), await createUser(), await createUser()];
    await api("POST", `/users/follow/${sara.id}`, { user: abebe });
    await api("POST", `/users/follow/${sara.id}`, { user: kebede });
    const [newest] = await notificationsOf(sara);
    await api("PATCH", `/notifications/${newest._id}/read`, { user: sara });

    const unread = await api("GET", "/notifications?unread=true", { user: sara });
    assert.equal(unread.body.notifications.length, 1);
    assert.equal(unread.body.notifications[0].read, false);
    assert.equal((await notificationsOf(sara)).length, 2); // the full list still has both

    const all = await api("PATCH", "/notifications/read-all", { user: sara });
    assert.deepEqual([all.status, all.body.updated, all.body.unreadCount], [200, 1, 0]);
    assert.equal(await bell(sara), 0);
    assert.equal((await api("GET", "/notifications?unread=yes", { user: sara })).status, 400);
});

test("step 3: you cannot read or mark someone else's notifications", async () => {
    const [sara, abebe] = [await createUser(), await createUser()];
    await api("POST", `/users/follow/${sara.id}`, { user: abebe });
    const [sarasNotification] = await notificationsOf(sara);

    const attempt = await api("PATCH", `/notifications/${sarasNotification._id}/read`, { user: abebe });
    assert.equal(attempt.status, 404); // not "403": we do not even confirm it exists
    await api("PATCH", "/notifications/read-all", { user: abebe });
    assert.equal(await bell(sara), 1); // Sara's stays unread
    assert.equal((await api("PATCH", "/notifications/not-an-id/read", { user: sara })).status, 400);
});

// ---------- Step 4: live delivery (SSE) ----------

test("step 4: the stream sends the bell count on connect, then pushes new notifications live", async (t) => {
    const [sara, abebe, kebede] = [await createUser(), await createUser(), await createUser()];
    await api("POST", `/users/follow/${sara.id}`, { user: kebede }); // happened while Sara was offline

    const stream = await openStream(sara);
    t.after(stream.close);
    assert.equal(stream.status, 200);
    assert.deepEqual(await stream.next("unread-count"), { count: 1 }); // in sync immediately

    await api("POST", `/users/follow/${sara.id}`, { user: abebe });
    const live = await stream.next("notification");
    assert.equal(live.notification.type, NOTIFICATION_TYPE.FOLLOW);
    assert.equal(live.notification.actor.username, abebe.username); // same shape as the list endpoint
    assert.equal(live.unreadCount, 2);
});

test("contract: list items and live events have the same shape, with the post slug for links", async (t) => {
    const [sara, abebe] = [await createUser(), await createUser()];
    const postId = (await newPost(sara, "ሰላም ዓለም")).body.post._id;
    const stream = await openStream(sara);
    t.after(stream.close);
    await stream.next("unread-count");

    await api("POST", `/posts/toggleLike/${postId}`, { user: abebe });
    const live = (await stream.next("notification")).notification;
    const [listed] = await notificationsOf(sara);
    assert.deepEqual(Object.keys(live).sort(), Object.keys(listed).sort());
    assert.deepEqual(live.post, { _id: postId, slug: "ሰላም-ዓለም", title: "ሰላም ዓለም", id: postId });
    console.log("SAMPLE_NOTIFICATION " + JSON.stringify(listed));
});

test("step 4: undo and mark-as-read push the new count to every open tab", async (t) => {
    const [sara, abebe] = [await createUser(), await createUser()];
    const [tab1, tab2] = [await openStream(sara), await openStream(sara)];
    t.after(() => { tab1.close(); tab2.close(); });
    await Promise.all([tab1.next("unread-count"), tab2.next("unread-count")]);

    const postId = (await newPost(sara, "Live")).body.post._id;
    await api("POST", `/posts/toggleLike/${postId}`, { user: abebe });
    assert.equal((await tab1.next("notification")).unreadCount, 1);
    assert.equal((await tab2.next("notification")).unreadCount, 1);

    await api("POST", `/posts/toggleLike/${postId}`, { user: abebe });       // unlike
    assert.deepEqual(await tab1.next("unread-count"), { count: 0 });
    assert.deepEqual(await tab2.next("unread-count"), { count: 0 });

    await api("POST", `/posts/toggleLike/${postId}`, { user: abebe });       // like again
    await tab1.next("notification"); await tab2.next("notification");
    await api("PATCH", "/notifications/read-all", { user: sara });           // read in one tab...
    assert.deepEqual(await tab2.next("unread-count"), { count: 0 });         // ...the other tab follows
});

test("step 4: only the recipient hears it, and repeated upserts do not re-push", async (t) => {
    const [sara, abebe, eavesdropper] = [await createUser(), await createUser(), await createUser()];
    const [saraTab, otherTab] = [await openStream(sara), await openStream(eavesdropper)];
    t.after(() => { saraTab.close(); otherTab.close(); });
    await Promise.all([saraTab.next("unread-count"), otherTab.next("unread-count")]);

    await api("POST", `/users/follow/${sara.id}`, { user: abebe });
    await saraTab.next("notification");
    assert.ok(await otherTab.silent("notification"));

    // The same follow notification already exists: notify() finds it and pushes nothing.
    await notify({ recipient: sara.id, actor: abebe.id, type: NOTIFICATION_TYPE.FOLLOW });
    assert.ok(await saraTab.silent("notification"));
});

test("step 4: the stream requires sign-in, limits tabs, and forgets closed tabs", async () => {
    assert.equal((await openStream()).status, 401);

    const sara = await createUser();
    const tabs = [];
    for (let i = 0; i < 5; i++) tabs.push(await openStream(sara));
    await Promise.all(tabs.map((tab) => tab.next("unread-count")));
    assert.equal(openTabs(sara.id), 5);

    const sixth = await openStream(sara);
    assert.equal(sixth.status, 429);

    tabs.forEach((tab) => tab.close());
    for (let i = 0; i < 50 && openTabs(sara.id) > 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(openTabs(sara.id), 0); // the server noticed the tabs closing
});

// ---------- Step 5: hardening ----------

test("step 5: deleting a post removes every notification about it and updates the bell live", async (t) => {
    const [sara, abebe, kebede] = [await createUser(), await createUser(), await createUser()];
    const postId = (await newPost(sara, "Soon deleted")).body.post._id;
    const keepId = (await newPost(sara, "Stays")).body.post._id;
    await api("POST", `/posts/toggleLike/${postId}`, { user: abebe });
    await api("POST", `/posts/toggleLike/${keepId}`, { user: abebe });
    const commentId = (await api("POST", `/comments/createComment/${postId}`, { user: abebe, body: { content: "hi" } })).body.comment._id;
    await api("POST", `/comments/replyToComment/${commentId}`, { user: kebede, body: { content: "yo" } });
    assert.equal(await Notification.countDocuments({ post: postId }), 3); // sara: like + comment, abebe: reply

    const [saraTab, abebeTab] = [await openStream(sara), await openStream(abebe)];
    t.after(() => { saraTab.close(); abebeTab.close(); });
    assert.deepEqual(await saraTab.next("unread-count"), { count: 3 });
    assert.deepEqual(await abebeTab.next("unread-count"), { count: 1 });

    assert.equal((await api("DELETE", `/posts/deleteBlog/${postId}`, { user: sara })).status, 200);
    assert.equal(await Notification.countDocuments({ post: postId }), 0);
    assert.equal(await Notification.countDocuments({ post: keepId }), 1); // other posts untouched
    assert.deepEqual(await saraTab.next("unread-count"), { count: 1 });
    assert.deepEqual(await abebeTab.next("unread-count"), { count: 0 });
});

test("step 5: a password reset hangs up the user's streams, and old logins cannot reconnect", async () => {
    const sara = await createUser();
    const [tab1, tab2] = [await openStream(sara), await openStream(sara)];
    await Promise.all([tab1.next("unread-count"), tab2.next("unread-count")]);

    const token = crypto.randomBytes(32).toString("hex");
    await User.updateOne({ _id: sara.id }, { resetPasswordToken: token, resetPasswordExpires: Date.now() + 60_000 });
    assert.equal((await api("POST", `/users/resetPassword/${token}`, { body: { password: "a-brand-new-password" } })).status, 200);

    assert.equal(await tab1.closedWithin(), true);
    assert.equal(await tab2.closedWithin(), true);
    assert.equal(openTabs(sara.id), 0);
    assert.equal((await openStream(sara)).status, 401); // the old cookie is no longer accepted
});

test("step 5: streams end after their maximum lifetime so the browser re-authenticates", async (t) => {
    process.env.NOTIFY_STREAM_MAX_MS = "200";
    t.after(() => { delete process.env.NOTIFY_STREAM_MAX_MS; });
    const sara = await createUser();
    const tab = await openStream(sara);
    await tab.next("unread-count");
    assert.equal(await tab.closedWithin(2000), true);
    assert.equal(openTabs(sara.id), 0); // and the server forgot it
});

test("step 5: shutdown hangs up every open stream", async () => {
    const [sara, abebe] = [await createUser(), await createUser()];
    const tabs = [await openStream(sara), await openStream(sara), await openStream(abebe)];
    await Promise.all(tabs.map((tab) => tab.next("unread-count")));
    assert.ok(closeAllStreams() >= 3);
    for (const tab of tabs) assert.equal(await tab.closedWithin(), true);
    assert.equal(openTabs(sara.id) + openTabs(abebe.id), 0);
});
