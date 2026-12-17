import mongoose from "mongoose";
import { NOTIFICATION_TYPES } from "../utils/validationRules.js";

const NINETY_DAYS = 90 * 24 * 60 * 60;

// One document = one thing that happened to `recipient`, caused by `actor`.
// We store IDs, not text: "Abebe followed you" is built when it is read, so a
// renamed user or a new profile picture shows up in old notifications too.
const notificationSchema = new mongoose.Schema({
    recipient: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    post: { type: mongoose.Schema.Types.ObjectId, ref: "Post", default: null },
    comment: { type: mongoose.Schema.Types.ObjectId, ref: "Comment", default: null },
    read: { type: Boolean, default: false },
}, { timestamps: true });

// The question we ask most: "my notifications, newest first" (and later: "unread only").
notificationSchema.index({ recipient: 1, read: 1, _id: -1 });
notificationSchema.index({ recipient: 1, _id: -1 });

// One notification per (who, by whom, what, about what). Two concurrent
// "follow" requests can therefore never create two notifications.
notificationSchema.index({ recipient: 1, actor: 1, type: 1, post: 1, comment: 1 }, { unique: true });

// TTL index: MongoDB deletes notifications automatically 90 days after creation.
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: NINETY_DAYS });

const Notification = mongoose.model("Notification", notificationSchema);
export default Notification;
