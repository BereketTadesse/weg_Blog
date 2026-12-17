import PostActivity from "../models/postActivity.model.js";

const key = ({ post, user, type }) => ({ post, user, type });

/**
 * Write "user did type to post, now". Returns true if this created a new row,
 * false if the row already existed (e.g. the same user sharing again).
 * Throws on database errors: callers decide whether that matters.
 */
export async function recordActivity(event) {
    const result = await PostActivity.findOneAndUpdate(
        key(event), { $setOnInsert: key(event) },
        { upsert: true, runValidators: true, includeResultMetadata: true }
    ).catch((error) => {
        if (error?.code === 11000) return { lastErrorObject: { updatedExisting: true } }; // concurrent duplicate
        throw error;
    });
    return !result.lastErrorObject?.updatedExisting;
}

/** Remove a row (unlike, or switch to dislike), so it stops counting for trending. */
export const removeActivity = (event) => PostActivity.deleteOne(key(event));

/** A post was deleted: its activity no longer means anything. */
export const removePostActivity = (postId) => PostActivity.deleteMany({ post: postId });

/**
 * For likes the post's `likes` list is the truth and the log is analytics, so
 * a failed log write must not fail the like: log it and move on.
 */
export async function bestEffort(promise, what) {
    try {
        return await promise;
    } catch (error) {
        console.error(`Failed to ${what}:`, error.message);
        return null;
    }
}
