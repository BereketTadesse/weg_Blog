import { findPage } from "../utils/pagination.js";
import { AppError } from "../middleware/errorHandler.js";
import Post from "../models/post.model.js";
import Comment from "../models/comment.model.js";
import mongoose from "mongoose";
import { getUploadedFileUrl } from "../config/cloudinary.js";
import { notify, removeNotification, removePostNotifications, NOTIFICATION_TYPE } from "../services/notification.service.js";

// Post lists: plain objects plus each post's author name and picture.
const LIST_OPTIONS = { populate: ["author", "username profileDetail.profilePic"], lean: true };

/**
 * Adds `commentsCount` (comments and replies) to each post with one grouped
 * query, so clients don't need a comments request per post just for the number.
 */
const withCommentCounts = async (posts) => {
    if (posts.length === 0) return posts;
    const counts = await Comment.aggregate([
        { $match: { post: { $in: posts.map((post) => post._id) } } },
        { $group: { _id: "$post", count: { $sum: 1 } } },
    ]);
    const byPost = new Map(counts.map(({ _id, count }) => [_id.toString(), count]));
    return posts.map((post) => ({ ...post, commentsCount: byPost.get(post._id.toString()) ?? 0 }));
};


const createPost = async (req, res, next) => {
try {
    const { title, content, category, status } = req.body;
    const authorId = req.user.id; // JWT stores the user id as `id`

    if (!title || !content || !category|| !status) {
        return next(new AppError(400, "All fields are required"));
    }
    const featuredImageURL = getUploadedFileUrl(req.file);
    const post = new Post({
        title,
        content,
        category,
        status,
        author: authorId,
        featuredImage: featuredImageURL || undefined
    });

    await post.saveWithUniqueSlug();
    res.status(201).json({ message: "Post created successfully", post });

} catch (error) {
        return next(error);
    }
};

const updatePost= async (req, res, next) =>{
    try {
        const { postId } = req.params;
        const { title, content, category,status} = req.body || {};
        const authorId = req.user.id; // JWT stores the user id as `id`

        const post = await Post.findById(postId);
        if (!post) {
            return next(new AppError(404, "Post not found"));
        }
        if (post.author.toString() !== authorId) {
            return next(new AppError(403, "You are not authorized to update this post"));
        }
        if (!title && !content && !category && !status && !req.file) {
            return next(new AppError(400, "Provide at least one field to update"));
        }
        
        // Update fields if they are provided. The slug is intentionally kept,
        // so existing links to this post keep working after a title edit.
        if (title) post.title = title;
        if (content) post.content = content;
        if (category) post.category = category;
        if (status) post.status = status;
        const featuredImageURL = getUploadedFileUrl(req.file);
        if (featuredImageURL) {
            post.featuredImage = featuredImageURL;
        }
        
        await post.save();
        res.status(200).json({ message: "Post updated successfully", post });
        
    } catch (error) {
        return next(error);
    }
}; 

const deletePost = async (req, res, next) => {
    try {
        const { postId } = req.params;
        const authorId = req.user.id; // JWT stores the user id as `id`
        const post = await Post.findById(postId);
        if (!post) {
            return next(new AppError(404, "Post not found"));
        }
        if (post.author.toString() !== authorId) {
            return next(new AppError(403, "You are not authorized to delete this post"));
        }
        await post.deleteOne();
        // Also delete all comments associated with this post
        await Comment.deleteMany({ post: postId });
        // And every notification about it: likes, comments and replies.
        await removePostNotifications(postId);
        res.status(200).json({ message: "Post and associated comments deleted successfully" });
    } catch (error) {
        return next(error);
    }
};

const getAllPosts = async (req, res, next) => {
    try {
        const { items, pagination } = await findPage(Post, { status: "published" }, req.query, LIST_OPTIONS);
        return res.status(200).json({ success: true, data: await withCommentCounts(items), ...pagination });
    } catch (error) { return next(error); }
};

const getdraftPosts = async (req, res, next) => {
    try {
        const authorId = req.user.id;
        if (req.params.authorId && req.params.authorId.toLowerCase() !== authorId.toString().toLowerCase()) {
            return next(new AppError(403, "You are not authorized to view these drafts"));
        }
        const { items, pagination } = await findPage(Post, { author: authorId, status: "draft" }, req.query, LIST_OPTIONS);
        return res.status(200).json({ success: true, count: items.length, posts: await withCommentCounts(items), ...pagination });
    } catch (error) { return next(error); }
};

const getPostsByAuthor = async (req, res, next) => {
    try {
        const { items, pagination } = await findPage(Post,
            { author: req.params.authorId, status: "published" }, req.query, LIST_OPTIONS);
        return res.status(200).json({ success: true, count: items.length, posts: await withCommentCounts(items), ...pagination });
    } catch (error) { return next(error); }
};

const getPostBySlug = async (req, res, next) => {
    try {
        const slug = req.params.slug.normalize("NFKC").toLowerCase();
        const post = await Post.findOne({ slug, status: "published" }).populate("author", "username profileDetail.profilePic");
        if (!post) {
            return next(new AppError(404, "Post not found"));
        }
        res.status(200).json({ post });
    } catch (error) {
        return next(error);
    }
};  
// Atomic toggles: concurrent clicks cannot add a user twice or lose another
// user's reaction, because MongoDB applies each change in a single update.
const toggleReaction = (field, opposite, labels) => async (req, res, next) => {
    try {
        const { postId } = req.params;
        const userId = req.user.id;

        let removed = true;
        let post = await Post.findOneAndUpdate(
            { _id: postId, [field]: userId },
            { $pull: { [field]: userId } },
            { returnDocument: "after" }
        );
        if (!post) {
            removed = false;
            post = await Post.findByIdAndUpdate(
                postId,
                { $addToSet: { [field]: userId }, $pull: { [opposite]: userId } },
                { returnDocument: "after" }
            );
        }
        if (!post) {
            return next(new AppError(404, "Post not found"));
        }

        // The like request only names the post, so the recipient is its author.
        const likeEvent = { recipient: post.author, actor: userId, type: NOTIFICATION_TYPE.LIKE, post: post._id };
        if (field === "likes" && !removed) {
            await notify(likeEvent);                 // liked
        } else if (field === "likes" || !removed) {
            await removeNotification(likeEvent);     // unliked, or switched to dislike
        }

        res.status(200).json({
            message: removed ? labels.removed : labels.added,
            likesCount: post.likes.length,
            dislikesCount: post.dislikes.length
        });
    } catch (error) {
        return next(error);
    }
};

const toggleLike = toggleReaction("likes", "dislikes", { added: "Post liked", removed: "Like removed" });
const toggleDislike = toggleReaction("dislikes", "likes", { added: "Post disliked", removed: "Dislike removed" });

const incrementShare = async (req, res, next) => {
    try {
        const { postId } = req.params;
        const post = await Post.findByIdAndUpdate(
            postId, 
            { $inc: { shareCount: 1 } }, // Increases count by 1
            { returnDocument: "after" }
        );
        if (!post) return next(new AppError(404, "Post not found"));
        res.status(200).json({ success: true, shares: post.shareCount });
    } catch (error) {
        return next(error);
    }
};

const searchPosts = async (req, res, next) => {
  try {
    const { q } = req.query;

    if (!q) return next(new AppError(400, "Search query is required"));

    // Plain-text, case-insensitive substring search: "cod" matches "coding".
    // Special characters are escaped, so user input can never run as a
    // (potentially very slow) regular expression.
    const escaped = q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const searchRegex = new RegExp(escaped, 'i');

    const { items: posts, pagination } = await findPage(Post, {
      status: 'published',
      $or: [
        { title: { $regex: searchRegex } },
        { content: { $regex: searchRegex } },
        { category: { $regex: searchRegex } }
      ]
    }, req.query, LIST_OPTIONS);

    res.status(200).json({
      count: posts.length,
      results: await withCommentCounts(posts),
      ...pagination
    });
  } catch (error) {
        return next(error);
    }
};
const checkNewPosts = async (req, res, next) => {
    try {
        const { latestid } = req.query;

        if (!latestid) {
           return next(new AppError(400, "Missing latestid query parameter"));
        }

        if (!mongoose.Types.ObjectId.isValid(latestid)) {
            return next(new AppError(400, "Invalid latestid"));
        }

        // Count only published posts that are newer than the provided post ID.
        const newCount = await Post.countDocuments({
            _id: { $gt: latestid },
            status: "published"
        });

        res.status(200).json({
            success: true,
            newPostsCount: newCount,
            hasUpdates: newCount > 0
        });
    } catch (error) {
        return next(error);
    }
};
export { createPost, updatePost, deletePost, getAllPosts, getPostsByAuthor, toggleLike, incrementShare ,
    getPostBySlug,
    searchPosts,
    getdraftPosts,
    checkNewPosts,
    toggleDislike
        
};
