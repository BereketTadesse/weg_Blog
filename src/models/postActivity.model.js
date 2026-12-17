import mongoose from "mongoose";
import { ACTIVITY_TYPES, ACTIVITY_RETENTION_DAYS } from "../utils/validationRules.js";

// One document = one person liked or shared one post, at one moment.
// The post's own `likes` list and `shareCount` stay the source of truth for
// totals; this log adds the missing piece: WHEN it happened. Trending counts
// only the rows inside its time window.
const postActivitySchema = new mongoose.Schema({
    post: { type: mongoose.Schema.Types.ObjectId, ref: "Post", required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, enum: ACTIVITY_TYPES, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });

// One like row and one share row per person per post. This is what stops
// "share 1,000 times": the second share finds the existing row.
// It also serves "delete all rows of a post" (post is the first field).
postActivitySchema.index({ post: 1, user: 1, type: 1 }, { unique: true });

// Two jobs in one index: trending's "rows since <date>" range query, and the
// TTL cleanup that deletes rows older than the retention period.
postActivitySchema.index({ createdAt: 1 }, { expireAfterSeconds: ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 });

const PostActivity = mongoose.model("PostActivity", postActivitySchema);
export default PostActivity;
