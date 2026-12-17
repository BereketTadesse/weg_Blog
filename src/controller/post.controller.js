import { findPage } from "../utils/pagination.js";
import { AppError } from "../middleware/errorHandler.js";
import Post from "../models/post.model.js";
import Comment from "../models/comment.model.js";
import User from "../models/user.model.js";
import SavedPost from "../models/savedPost.model.js";
import mongoose from "mongoose";
import { getUploadedFileUrl } from "../config/cloudinary.js";
import { notify, removeNotification, removePostNotifications, NOTIFICATION_TYPE } from "../services/notification.service.js";
import { recordActivity, removeActivity, removePostActivity, bestEffort } from "../services/activity.service.js";
import { getTrending } from "../services/trending.service.js";
import { ACTIVITY_TYPE } from "../utils/validationRules.js";
import { normalizeTag, parseTag } from "../utils/tags.js";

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
    // Posts from before tags existed have no `tags` field: always send a list.
    return posts.map((post) => ({ ...post, tags: post.tags ?? [], commentsCount: byPost.get(post._id.toString()) ?? 0 }));
};


const createPost = async (req, res, next) => {
try {
    const { title, content, category, status, tags, summary } = req.body; // tags: already normalised by validateCreatePost
    const authorId = req.user.id; // JWT stores the user id as `id`

    if (!title || !content || !category|| !status) {
        return next(new AppError(400, "All fields are required"));
    }
    const featuredImageURL = getUploadedFileUrl(req.file, { optimize: true });
    const post = new Post({
        title,
        content,
        category,
        status,
        tags: tags ?? [],
        summary: summary ?? "",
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
        const { title, content, category, status, tags, summary } = req.body || {};
        const authorId = req.user.id; // JWT stores the user id as `id`

        const post = await Post.findById(postId);
        if (!post) {
            return next(new AppError(404, "Post not found"));
        }
        if (post.author.toString() !== authorId) {
            return next(new AppError(403, "You are not authorized to update this post"));
        }
        if (!title && !content && !category && !status && tags === undefined && summary === undefined && !req.file) {
            return next(new AppError(400, "Provide at least one field to update"));
        }
        
        // Update fields if they are provided. The slug is intentionally kept,
        // so existing links to this post keep working after a title edit.
        if (title) post.title = title;
        if (content) post.content = content;
        if (category) post.category = category;
        if (status) post.status = status;
        if (tags !== undefined) post.tags = tags; // sending tags replaces the whole list; [] removes all
        if (summary !== undefined) post.summary = summary; // "" goes back to the automatic summary
        const featuredImageURL = getUploadedFileUrl(req.file, { optimize: true });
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
        // And every notification and activity row about it.
        await Promise.all([
            removePostNotifications(postId),
            bestEffort(removePostActivity(postId), "remove post activity"),
            bestEffort(SavedPost.deleteMany({ post: postId }), "remove saved entries"),
        ]);
        res.status(200).json({ message: "Post and associated comments deleted successfully" });
    } catch (error) {
        return next(error);
    }
};

// POST /api/posts/uploadImage  -  a picture for inside a post body. The editor
// inserts ![alt](url); width/height let the page reserve space for it.
const uploadPostImage = async (req, res, next) => {
    try {
        if (!req.file) return next(new AppError(400, 'Choose an image to upload in the "image" field'));
        return res.status(201).json({
            success: true,
            url: getUploadedFileUrl(req.file, { optimize: true }),
            width: req.file.width ?? null,
            height: req.file.height ?? null,
        });
    } catch (error) { return next(error); }
};

// GET /api/posts/getAllBlogs?tag=react  -  all published posts, or only those with a tag (topic page).
const getAllPosts = async (req, res, next) => {
    try {
        const filter = { status: "published" };
        if (req.query.tag !== undefined) filter.tags = parseTag(req.query.tag);
        const { items, pagination } = await findPage(Post, filter, req.query, LIST_OPTIONS);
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

// GET /api/posts/following  -  published posts from the people AND topics you
// follow, newest first. One query, so a post matching both appears once.
const getFollowingFeed = async (req, res, next) => {
    try {
        const me = await User.findById(req.user.id).select("following followedTags").lean();
        if (!me) return next(new AppError(404, "User not found"));
        const { items, pagination } = await findPage(Post, {
            status: "published",
            $or: [{ author: { $in: me.following ?? [] } }, { tags: { $in: me.followedTags ?? [] } }],
        }, req.query, LIST_OPTIONS);
        return res.status(200).json({ success: true, data: await withCommentCounts(items), ...pagination });
    } catch (error) { return next(error); }
};

// POST /api/posts/save/:postId  -  bookmark a published post. Saving twice is fine (one entry).
const savePost = async (req, res, next) => {
    try {
        const { postId } = req.params;
        if (!(await Post.exists({ _id: postId, status: "published" }))) {
            return next(new AppError(404, "Post not found"));
        }
        const entry = { user: req.user.id, post: postId };
        await SavedPost.updateOne(entry, { $setOnInsert: entry }, { upsert: true }).catch((error) => {
            if (error?.code !== 11000) throw error; // a concurrent save already created it
        });
        return res.status(200).json({ success: true, saved: true });
    } catch (error) { return next(error); }
};

// DELETE /api/posts/save/:postId  -  remove the bookmark. Removing twice is fine.
const unsavePost = async (req, res, next) => {
    try {
        await SavedPost.deleteOne({ user: req.user.id, post: req.params.postId });
        return res.status(200).json({ success: true, saved: false });
    } catch (error) { return next(error); }
};

// GET /api/posts/saved  -  your saved posts, most recently saved first.
// Posts that became drafts are hidden (a page can then hold fewer than `limit`).
const getSavedPosts = async (req, res, next) => {
    try {
        const { items, pagination } = await findPage(SavedPost, { user: req.user.id }, req.query, {
            populate: [{
                path: "post", match: { status: "published" },
                populate: { path: "author", select: "username profileDetail.profilePic" },
            }],
            lean: true,
        });
        const visible = items.filter((entry) => entry.post);
        const posts = await withCommentCounts(visible.map((entry) => entry.post));
        return res.status(200).json({
            success: true,
            data: visible.map((entry, i) => ({ savedAt: entry.createdAt, post: posts[i] })),
            ...pagination,
        });
    } catch (error) { return next(error); }
};

// GET /api/posts/saved/ids  -  IDs of your saved posts, to fill bookmark icons on any list.
const MAX_SAVED_IDS = 1000;
const getSavedPostIds = async (req, res, next) => {
    try {
        const saved = await SavedPost.find({ user: req.user.id }).sort({ _id: -1 }).limit(MAX_SAVED_IDS).select("post").lean();
        return res.status(200).json({ success: true, ids: saved.map((entry) => String(entry.post)) });
    } catch (error) { return next(error); }
};

const getPostBySlug = async (req, res, next) => {
    try {
        const slug = req.params.slug.normalize("NFKC").toLowerCase();
        // Opening a post counts one view (every page load). One atomic update
        // reads and counts at once; timestamps: false so a view does not
        // change the post's updatedAt.
        const post = await Post.findOneAndUpdate(
            { slug, status: "published" },
            { $inc: { views: 1 } },
            { returnDocument: "after", timestamps: false }
        ).populate("author", "username profileDetail.profilePic");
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
        const likeActivity = { post: post._id, user: userId, type: ACTIVITY_TYPE.LIKE };
        // Notification and activity log do not depend on each other, so both
        // database writes travel at the same time: one wait instead of two.
        if (field === "likes" && !removed) {                       // liked
            await Promise.all([notify(likeEvent), bestEffort(recordActivity(likeActivity), "record like")]);
        } else if (field === "likes" || !removed) {                // unliked, or switched to dislike
            await Promise.all([removeNotification(likeEvent), bestEffort(removeActivity(likeActivity), "remove like")]);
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

// Each person's share of a post counts once. The activity row is the proof:
// only a NEW row increases shareCount, so calling this 1,000 times adds 1.
// Sharing your OWN post is allowed but never counted, so authors cannot
// raise their own post (or themselves) in trending.
const incrementShare = async (req, res, next) => {
    try {
        const { postId } = req.params;
        const existing = await Post.findById(postId).select("author shareCount");
        if (!existing) return next(new AppError(404, "Post not found"));
        if (String(existing.author) === String(req.user.id)) {
            return res.status(200).json({ success: true, shares: existing.shareCount, counted: false });
        }

        // Not best-effort here: the row decides whether the share counts.
        const counted = await recordActivity({ post: postId, user: req.user.id, type: ACTIVITY_TYPE.SHARE });
        const post = counted
            ? await Post.findByIdAndUpdate(postId, { $inc: { shareCount: 1 } }, { returnDocument: "after" })
            : await Post.findById(postId).select("shareCount");
        if (!post) return next(new AppError(404, "Post not found")); // deleted in the meantime
        res.status(200).json({ success: true, shares: post.shareCount, counted });
    } catch (error) {
        return next(error);
    }
};

// GET /api/posts/trending?period=day|week|month|all&limit=10  (public)
const getTrendingPosts = async (req, res, next) => {
    try {
        const period = req.query.period ?? "week";
        const limit = req.query.limit === undefined ? 10 : Number(req.query.limit);
        const { since, posts } = await getTrending({ period, limit });
        res.status(200).json({ success: true, period, since, count: posts.length, data: posts });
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
        { category: { $regex: searchRegex } },
        ...(normalizeTag(q) ? [{ tags: normalizeTag(q) }] : []), // exact tag: "React" finds #react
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
export { createPost, updatePost, uploadPostImage, deletePost, getAllPosts, getPostsByAuthor, toggleLike, incrementShare, getTrendingPosts,
    getFollowingFeed, savePost, unsavePost, getSavedPosts, getSavedPostIds,
    getPostBySlug,
    searchPosts,
    getdraftPosts,
    checkNewPosts,
    toggleDislike
        
};
