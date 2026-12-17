import { findPage } from "../utils/pagination.js";
import { AppError } from "../middleware/errorHandler.js";
import Notification from "../models/notification.model.js";
import { countUnread, pushUnreadCount, NOTIFICATION_POPULATE } from "../services/notification.service.js";
import { subscribe, MAX_TABS_PER_USER } from "../services/notification.stream.js";

// Every query below starts with { recipient: req.user.id }: you can only ever
// see or change YOUR notifications. Someone else's ID simply is not found.
const mine = (req) => ({ recipient: req.user.id });
const unreadCount = (req) => countUnread(req.user.id);

// GET /api/notifications?unread=true  -  newest first; unread=true for a "New" tab.
export const listNotifications = async (req, res, next) => {
    try {
        const filter = req.query.unread === "true" ? { ...mine(req), read: false } : mine(req);
        const { items, pagination } = await findPage(Notification, filter, req.query, {
            // Turn stored IDs into what the UI shows: actor details, post slug + title.
            populate: [NOTIFICATION_POPULATE],
        });
        return res.status(200).json({ success: true, notifications: items, ...pagination });
    } catch (error) {
        return next(error);
    }
};

// GET /api/notifications/unread-count  -  the number on the bell. Counts only,
// never loads documents, and uses the { recipient, read } index: very cheap.
export const getUnreadCount = async (req, res, next) => {
    try {
        return res.status(200).json({ success: true, count: await unreadCount(req) });
    } catch (error) {
        return next(error);
    }
};

// PATCH /api/notifications/:notificationId/read  -  one notification was opened.
// Safe to repeat: marking an already-read notification read changes nothing.
export const markAsRead = async (req, res, next) => {
    try {
        const notification = await Notification.findOneAndUpdate(
            { _id: req.params.notificationId, ...mine(req) },
            { $set: { read: true } },
            { returnDocument: "after" }
        );
        if (!notification) return next(new AppError(404, "Notification not found"));
        // Return the new count too, so the frontend can update the bell right away,
        // and push it to the user's other open tabs so they stay in sync.
        const count = await unreadCount(req);
        await pushUnreadCount(req.user.id);
        return res.status(200).json({ success: true, notification, unreadCount: count });
    } catch (error) {
        return next(error);
    }
};

// PATCH /api/notifications/read-all  -  the "Mark all as read" button.
export const markAllAsRead = async (req, res, next) => {
    try {
        const { modifiedCount } = await Notification.updateMany({ ...mine(req), read: false }, { $set: { read: true } });
        if (modifiedCount) await pushUnreadCount(req.user.id);
        return res.status(200).json({ success: true, updated: modifiedCount, unreadCount: 0 });
    } catch (error) {
        return next(error);
    }
};

// GET /api/notifications/stream  -  Server-Sent Events. The browser keeps this
// one request open; the server writes "notification" and "unread-count" events
// to it as they happen. In the browser: new EventSource(url, { withCredentials: true }).
export const streamNotifications = async (req, res, next) => {
    try {
        const count = await unreadCount(req);
        if (!subscribe(req.user.id, res, count)) {
            return next(new AppError(429, `Too many open notification streams (max ${MAX_TABS_PER_USER}). Close a tab and retry.`));
        }
        // Do not call res.end(): the response stays open until the browser leaves.
    } catch (error) {
        return next(error);
    }
};
