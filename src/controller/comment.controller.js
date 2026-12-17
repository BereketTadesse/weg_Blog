import { findPage } from "../utils/pagination.js";
import { AppError } from "../middleware/errorHandler.js";
import commentModel from "../models/comment.model.js";
import Post from "../models/post.model.js";
import { notify, removeCommentNotifications, NOTIFICATION_TYPE } from "../services/notification.service.js";

const deleteCommentThread = async (commentId, session) => {
    const idsToDelete = [commentId];
    let cursor = 0;

    while (cursor < idsToDelete.length) {
        const currentId = idsToDelete[cursor];
        const childComments = await commentModel.find({ parentComment: currentId }).select("_id").session(session);
        idsToDelete.push(...childComments.map((child) => child._id));
        cursor += 1;
    }

    await commentModel.deleteMany({ _id: { $in: idsToDelete } }, { session });
    return idsToDelete; // the comment and every reply under it
};

// Runs `work` in a MongoDB transaction so a comment change and its parent's
// replyCount update are saved together or not at all.
const inTransaction = async (work) => {
    const session = await commentModel.startSession();
    try {
        return await session.withTransaction(() => work(session));
    } finally {
        await session.endSession();
    }
};

const createComment = async (req, res, next) => {
    try {
        const { content } = req.body;
        const {postId} = req.params;
        const authorId = req.user.id; // JWT stores the user id as `id`
            if(!content){
                return next(new AppError(400, "Content is required"));
            }
            const post = await Post.findById(postId);
            if(!post){
                return next(new AppError(404, "Post not found"));
            }
            const comment = new commentModel({
                content,
                author: authorId,
                post: postId
            });
            await comment.save();
            await notify({
                recipient: post.author, actor: authorId, type: NOTIFICATION_TYPE.COMMENT,
                post: post._id, comment: comment._id,   // one notification per comment
            });
            res.status(201).json({ message: "Comment created successfully", comment });
    } catch (error) {
        return next(error);
    }
};

const getcomment = async (req, res, next) => {
    try {
        const { commentId } = req.params;
        const comment = await commentModel
            .findById(commentId)
            .populate("author", "username");
        if (!comment) {
            return next(new AppError(404, "Comment not found"));
        }
        res.status(200).json({ comment });
        
    } catch (error) {
        return next(error);
    }
};
const getCommentsByPost = async (req, res, next) => {
    try {
        const { postId } = req.params;
        // Independent queries, so run them together instead of one after another.
        const [postExists, page, count, totalCount] = await Promise.all([
            Post.exists({ _id: postId }),
            findPage(commentModel, { post: postId, parentComment: null }, req.query,
                { populate: ["author", "username"], lean: true }),
            commentModel.countDocuments({ post: postId, parentComment: null }),
            commentModel.countDocuments({ post: postId }),
        ]);
        if (!postExists) {
            return next(new AppError(404, "Post not found"));
        }
        // count: top-level comments; totalCount: comments and replies.
        res.status(200).json({ comments: page.items, count, totalCount, ...page.pagination });
    } catch (error) {
        return next(error);
    }       
};
const getRepliesByComment = async (req, res, next) => {
    try {
        const { commentId } = req.params;

        const [parentExists, { items: replies, pagination }] = await Promise.all([
            commentModel.exists({ _id: commentId }),
            findPage(commentModel, { parentComment: commentId }, req.query,
                { direction: 1, populate: ["author", "username"], lean: true }),
        ]);
        if (!parentExists) {
            return next(new AppError(404, "Comment not found"));
        }

        res.status(200).json({ replies, ...pagination });
    } catch (error) {
        return next(error);
    }
};
const editComment = async (req, res, next) => {
    try {
        const { commentId } = req.params;
        const { content } = req.body;
        const authorId = req.user.id; // JWT stores the user id as `id`

        if (!content) {
            return next(new AppError(400, "Content is required"));
        }

        const comment = await commentModel.findById(commentId);
        if (!comment) {
            return next(new AppError(404, "Comment not found"));
        }
        if (comment.author.toString() !== authorId) {
            return next(new AppError(403, "Unauthorized to edit this comment"));
        }
        comment.content = content;
        await comment.save();
        const itemType = comment.parentComment ? "Reply" : "Comment";
        res.status(200).json({ message: `${itemType} updated successfully`, comment });
    } catch (error) {
        return next(error);
    }
};
const deleteComment = async (req, res, next) => {
    try {
        const { commentId } = req.params;
        const authorId = req.user.id; // JWT stores the user id as `id`
        const comment = await commentModel.findById(commentId);
        if (!comment) {
            return next(new AppError(404, "Comment not found"));
        }   
        if (comment.author.toString() !== authorId) {
            return next(new AppError(403, "Unauthorized to delete this comment"));
        }

        const deletedIds = await inTransaction(async (session) => {
            if (comment.parentComment) {
                // Atomic decrement that never goes below zero.
                await commentModel.updateOne(
                    { _id: comment.parentComment, replyCount: { $gt: 0 } },
                    { $inc: { replyCount: -1 } },
                    { session }
                );
            }
            return deleteCommentThread(comment._id, session);
        });
        // After the delete committed: drop notifications for the comment and its whole thread.
        await removeCommentNotifications(deletedIds);

        const itemType = comment.parentComment ? "Reply" : "Comment";
        res.status(200).json({ message: `${itemType} deleted successfully` });
    } catch (error) {
        return next(error);
    }    };   

const replyToComment = async (req, res, next) => {
    try {
        const { commentId } = req.params;
        const { content } = req.body;
        const authorId = req.user.id;
        if (!content) {
            return next(new AppError(400, "Content is required"));
        }

        const { reply: comment, parentComment } = await inTransaction(async (session) => {
            const parentComment = await commentModel.findById(commentId).select("post author").session(session);
            if (!parentComment) throw new AppError(404, "Parent comment not found");

            const [reply] = await commentModel.create([{
                content,
                author: authorId,
                post: parentComment.post,
                parentComment: commentId,
            }], { session });
            // $inc is atomic: concurrent replies cannot overwrite each other's count.
            await commentModel.updateOne({ _id: commentId }, { $inc: { replyCount: 1 } }, { session });
            return { reply, parentComment };
        });
        // Only the person replied to is notified, not the post author.
        await notify({
            recipient: parentComment.author, actor: authorId, type: NOTIFICATION_TYPE.REPLY,
            post: parentComment.post, comment: comment._id,
        });
        res.status(201).json({ message: "Reply created successfully", comment });
    } catch (error) {
        return next(error);
    }   

        };

const editReply = async (req, res, next) => {
    try {
        const { commentId } = req.params;
        const reply = await commentModel.findById(commentId);

        if (!reply || !reply.parentComment) {
            return next(new AppError(404, "Reply not found"));
        }

        return editComment(req, res, next);
    } catch (error) {
        return next(error);
    }
};

const deleteReply = async (req, res, next) => {
    try {
        const { commentId } = req.params;
        const reply = await commentModel.findById(commentId);

        if (!reply || !reply.parentComment) {
            return next(new AppError(404, "Reply not found"));
        }

        return deleteComment(req, res, next);
    } catch (error) {
        return next(error);
    }
};

export {
    createComment,
    getcomment,
    editComment,
    deleteComment,
    getCommentsByPost,
    getRepliesByComment,
    replyToComment,
    editReply,
    deleteReply
};
