import Notification from "../models/notification.model.js";
import { NOTIFICATION_TYPE, NOTIFICATION_TYPES } from "../utils/validationRules.js";
import { openTabs, publish, disconnectUser } from "./notification.stream.js";

export { NOTIFICATION_TYPE, disconnectUser }; // controllers need only this one import

// Set NOTIFY_TRACE=true in src/.env to watch each notification move through
// the system in the server log. Steps are numbered in the order they happen.
const trace = (step, message) => {
    if (process.env.NOTIFY_TRACE === "true") console.log(`[notify] ${step} ${message}`);
};

const key = ({ recipient, actor, type, post = null, comment = null }) =>
    ({ recipient, actor, type, post, comment });

// What the frontend needs to SHOW a notification: who did it, and where it
// links to (posts are opened by slug). Used by the list endpoint and the live
// stream, so both send exactly the same shape.
export const NOTIFICATION_POPULATE = [
    { path: "actor", select: "username profileDetail.profilePic" },
    { path: "post", select: "slug title" },
];

export const countUnread = (recipient) => Notification.countDocuments({ recipient, read: false });

/** Push the latest bell number to the recipient's open tabs (e.g. after an undo or "mark read"). */
export async function pushUnreadCount(recipient) {
    if (!openTabs(recipient)) return; // nobody listening: skip the database query
    publish(recipient, "unread-count", { count: await countUnread(recipient) });
}

/**
 * Record that `actor` did `type` to `recipient`, then deliver it live.
 * Called by controllers AFTER their own work succeeded. It is best-effort:
 * if saving or pushing fails we log it and move on, because a missing
 * notification must never make the follow / like / comment itself fail.
 */
export async function notify(event) {
    const { recipient, actor, type } = event;
    trace("1/3 event   ", `${type}: actor=${actor} -> recipient=${recipient}`);

    if (!NOTIFICATION_TYPES.includes(type)) {
        console.error(`notify() called with unknown type "${type}". Use NOTIFICATION_TYPE.`);
        return null;
    }
    if (String(recipient) === String(actor)) {
        trace("   skipped  ", "actor is the recipient (no self-notifications)");
        return null;
    }
    try {
        // Upsert: creates it the first time, does nothing if it already exists.
        // includeResultMetadata tells us which of the two happened.
        const result = await Notification.findOneAndUpdate(
            key(event), { $setOnInsert: { read: false } },
            // runValidators: updates skip schema checks (like enum) unless asked.
            { upsert: true, returnDocument: "after", runValidators: true, includeResultMetadata: true }
        );
        const notification = result.value;
        if (result.lastErrorObject?.updatedExisting) {
            trace("2/3 exists  ", `notification ${notification._id} already stored, nothing to deliver`);
            return notification;
        }
        trace("2/3 stored  ", `notification ${notification._id}`);
        await deliver(notification);
        return notification;
    } catch (error) {
        if (error?.code === 11000) return null; // a concurrent request already stored it
        console.error("Failed to store notification:", error.message);
        return null;
    }
}

async function deliver(notification) {
    const recipient = notification.recipient;
    if (!openTabs(recipient)) {
        trace("3/3 deliver ", "recipient is offline: stored, they will see it on their next visit");
        return;
    }
    // Same shape as GET /api/notifications, so the frontend can reuse its code.
    await notification.populate(NOTIFICATION_POPULATE);
    const tabs = publish(recipient, "notification", { notification, unreadCount: await countUnread(recipient) });
    trace("3/3 deliver ", `pushed live to ${tabs} open tab(s)`);
}

/**
 * Comments were deleted (a comment and maybe its whole reply thread), so every
 * notification pointing at one of them goes too. Otherwise people would click
 * a notification and find nothing there.
 */
export async function removeCommentNotifications(commentIds) {
    try {
        const filter = { comment: { $in: commentIds } };
        const recipients = await Notification.distinct("recipient", filter); // who must hear about it
        const { deletedCount } = await Notification.deleteMany(filter);
        trace("undo        ", `${commentIds.length} deleted comment(s) -> removed ${deletedCount} notification(s)`);
        await Promise.all(recipients.map(pushUnreadCount));
    } catch (error) {
        console.error("Failed to remove comment notifications:", error.message);
    }
}

/**
 * A post was deleted: remove every notification about it (likes, comments and
 * replies all store the post ID), so nobody clicks through to a 404.
 */
export async function removePostNotifications(postId) {
    try {
        const filter = { post: postId };
        const recipients = await Notification.distinct("recipient", filter);
        const { deletedCount } = await Notification.deleteMany(filter);
        trace("undo        ", `post ${postId} deleted -> removed ${deletedCount} notification(s)`);
        await Promise.all(recipients.map(pushUnreadCount));
    } catch (error) {
        console.error("Failed to remove post notifications:", error.message);
    }
}

/** Undo: the actor took the action back (unfollow, unlike), so the notification goes too. */
export async function removeNotification(event) {
    try {
        const { deletedCount } = await Notification.deleteOne(key(event));
        trace("undo        ", `${event.type}: actor=${event.actor} -> recipient=${event.recipient} (removed ${deletedCount})`);
        if (deletedCount) await pushUnreadCount(event.recipient);
    } catch (error) {
        console.error("Failed to remove notification:", error.message);
    }
}
