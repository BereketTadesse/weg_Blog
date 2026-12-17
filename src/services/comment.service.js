import Comment from "../models/comment.model.js";

/**
 * Delete a comment and every reply under it (replies of replies too).
 * Returns the IDs of everything deleted, so callers can clean up notifications.
 * Pass a session to make it part of a transaction.
 */
export async function deleteCommentThread(commentId, session) {
    const idsToDelete = [commentId];
    let cursor = 0;

    while (cursor < idsToDelete.length) {
        const currentId = idsToDelete[cursor];
        const childComments = await Comment.find({ parentComment: currentId }).select("_id").session(session);
        idsToDelete.push(...childComments.map((child) => child._id));
        cursor += 1;
    }

    await Comment.deleteMany({ _id: { $in: idsToDelete } }, { session });
    return idsToDelete; // the comment and every reply under it
}
