import mongoose from "mongoose";
import User from "../models/user.model.js";
import Post from "../models/post.model.js";
import Comment from "../models/comment.model.js";
import Notification from "../models/notification.model.js";
import PostActivity from "../models/postActivity.model.js";
import SavedPost from "../models/savedPost.model.js";
import { deleteCommentThread } from "./comment.service.js";
import { ACTIVITY_TYPE } from "../utils/validationRules.js";

/**
 * Delete a user and everything that belongs to them, in ONE transaction:
 * either all of it is gone, or (on any error) nothing changed.
 *
 * Returns `{ recipients }`: other users who lost notifications, so the caller
 * can refresh their bell count after the commit.
 *
 * Not deleted: images on Cloudinary (profile picture, post images).
 */
export async function deleteAccount(userId) {
    const id = new mongoose.Types.ObjectId(String(userId));
    const session = await mongoose.startSession();
    try {
        let recipients = [];
        // withTransaction may re-run this function if MongoDB asks for a retry,
        // so it only touches the database (no emails, no live pushes).
        await session.withTransaction(async () => {
            const s = { session };

            // 1. Their posts, and every comment written on them.
            const postIds = (await Post.find({ author: id }).select("_id").session(session).lean()).map((p) => p._id);
            const commentsOnTheirPosts = (await Comment.find({ post: { $in: postIds } }).select("_id").session(session).lean())
                .map((c) => c._id);

            // 2. Their comments on OTHER people's posts, each with its reply thread.
            //    A deleted reply lowers its parent's replyCount (if the parent stays).
            const deletedComments = new Set();
            const ownComments = await Comment.find({ author: id, post: { $nin: postIds } })
                .select("_id parentComment").sort({ _id: 1 }).session(session).lean();
            for (const comment of ownComments) {
                if (deletedComments.has(String(comment._id))) continue; // already gone with an earlier thread
                const ids = await deleteCommentThread(comment._id, session);
                ids.forEach((commentId) => deletedComments.add(String(commentId)));
                if (comment.parentComment && !deletedComments.has(String(comment.parentComment))) {
                    await Comment.updateOne(
                        { _id: comment.parentComment, replyCount: { $gt: 0 } }, { $inc: { replyCount: -1 } }, s
                    );
                }
            }
            const allDeletedComments = [...commentsOnTheirPosts, ...[...deletedComments].map((c) => new mongoose.Types.ObjectId(c))];

            // 3. Notifications: to them, by them, or about their posts and deleted comments.
            const notificationFilter = { $or: [
                { recipient: id }, { actor: id },
                { post: { $in: postIds } }, { comment: { $in: allDeletedComments } },
            ] };
            recipients = (await Notification.distinct("recipient", { ...notificationFilter, read: false }).session(session))
                .filter((recipient) => !recipient.equals(id));
            await Notification.deleteMany(notificationFilter, s);

            // 4. Undo their counted shares on other people's posts (one activity row = one counted share).
            const sharedPosts = await PostActivity.distinct("post",
                { user: id, type: ACTIVITY_TYPE.SHARE, post: { $nin: postIds } }).session(session);
            await Post.updateMany({ _id: { $in: sharedPosts }, shareCount: { $gt: 0 } },
                { $inc: { shareCount: -1 } }, { ...s, timestamps: false });

            // 5. Their likes and dislikes on posts and comments.
            await Post.updateMany({ $or: [{ likes: id }, { dislikes: id }] },
                { $pull: { likes: id, dislikes: id } }, { ...s, timestamps: false });
            await Comment.updateMany({ likes: id }, { $pull: { likes: id } }, { ...s, timestamps: false });

            // 6. Follows in both directions.
            await User.updateMany({ $or: [{ followers: id }, { following: id }] },
                { $pull: { followers: id, following: id } }, { ...s, timestamps: false });

            // 7. Activity rows and saved entries (theirs, and others' on their posts).
            await PostActivity.deleteMany({ $or: [{ user: id }, { post: { $in: postIds } }] }, s);
            await SavedPost.deleteMany({ $or: [{ user: id }, { post: { $in: postIds } }] }, s);

            // 8. The posts with their comments, then the user.
            await Comment.deleteMany({ post: { $in: postIds } }, s);
            await Post.deleteMany({ _id: { $in: postIds } }, s);
            await User.deleteOne({ _id: id }, s);
        });
        return { recipients };
    } finally {
        await session.endSession();
    }
}
