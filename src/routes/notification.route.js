import express from "express";
import protect from "../middleware/auth.js";
import { validateNotificationList, validateObjectId } from "../middleware/validate.js";
import { listNotifications, getUnreadCount, markAsRead, markAllAsRead, streamNotifications } from "../controller/notification.controller.js";

const router = express.Router();

router.param("notificationId", validateObjectId);

router.route("/").get(protect, validateNotificationList, listNotifications);
router.route("/unread-count").get(protect, getUnreadCount);
router.route("/stream").get(protect, streamNotifications);
router.route("/read-all").patch(protect, markAllAsRead);
router.route("/:notificationId/read").patch(protect, markAsRead);

export default router;
