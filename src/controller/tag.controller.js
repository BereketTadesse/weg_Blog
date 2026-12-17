import { AppError } from "../middleware/errorHandler.js";
import Post from "../models/post.model.js";
import User from "../models/user.model.js";
import { normalizeTag, parseTag } from "../utils/tags.js";
import { MAX_FOLLOWED_TAGS, TRENDING_PERIODS } from "../utils/validationRules.js";

const DEFAULT_POPULAR_LIMIT = 20;
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const tagStats = async (tag, userId) => {
    const [postCount, followerCount, isFollowing] = await Promise.all([
        Post.countDocuments({ tags: tag, status: "published" }),
        User.countDocuments({ followedTags: tag }),
        userId ? User.exists({ _id: userId, followedTags: tag }).then(Boolean) : false,
    ]);
    return { tag, postCount, followerCount, isFollowing };
};

// GET /api/tags/:tag  (login optional)  -  header of a topic page.
// A tag nobody uses yet is still 200 with postCount 0, so the page shows an empty state.
const getTag = async (req, res, next) => {
    try {
        return res.status(200).json({ success: true, data: await tagStats(parseTag(req.params.tag), req.user?.id) });
    } catch (error) { return next(error); }
};

// GET /api/tags/popular?period=all|day|week|month&limit=20&q=re  (public)
// Tags of published posts, most used first. `period` counts posts created in
// that window; `q` keeps tags that start with it (editor autocomplete).
const getPopularTags = async (req, res, next) => {
    try {
        const period = req.query.period ?? "all";
        const limit = req.query.limit === undefined ? DEFAULT_POPULAR_LIMIT : Number(req.query.limit);
        const prefix = req.query.q === undefined ? "" : normalizeTag(req.query.q);

        const match = { status: "published", tags: { $exists: true, $ne: [] } };
        if (TRENDING_PERIODS[period]) match.createdAt = { $gte: new Date(Date.now() - TRENDING_PERIODS[period]) };
        const data = await Post.aggregate([
            { $match: match },
            { $unwind: "$tags" },
            ...(prefix ? [{ $match: { tags: { $regex: `^${escapeRegex(prefix)}` } } }] : []),
            { $group: { _id: "$tags", postCount: { $sum: 1 } } },
            { $sort: { postCount: -1, _id: 1 } },
            { $limit: limit },
            { $project: { _id: 0, tag: "$_id", postCount: 1 } },
        ]);
        return res.status(200).json({ success: true, period, data });
    } catch (error) { return next(error); }
};

// GET /api/tags/following  -  the topics you follow.
const getFollowedTags = async (req, res, next) => {
    try {
        const me = await User.findById(req.user.id).select("followedTags").lean();
        if (!me) return next(new AppError(404, "User not found"));
        return res.status(200).json({ success: true, data: me.followedTags ?? [] });
    } catch (error) { return next(error); }
};

// POST /api/tags/:tag/follow  -  idempotent: following twice is still 200.
const followTag = async (req, res, next) => {
    try {
        const tag = parseTag(req.params.tag);
        // One atomic update that also enforces the limit: it only matches while
        // the user has fewer than MAX_FOLLOWED_TAGS tags (no slot at that index yet).
        const changed = await User.updateOne(
            { _id: req.user.id, followedTags: { $ne: tag }, [`followedTags.${MAX_FOLLOWED_TAGS - 1}`]: { $exists: false } },
            { $push: { followedTags: tag } }
        );
        if (changed.matchedCount === 0) {
            const me = await User.findById(req.user.id).select("followedTags").lean();
            if (!me) return next(new AppError(404, "User not found"));
            if (!me.followedTags.includes(tag)) {
                return next(new AppError(400, `You can follow at most ${MAX_FOLLOWED_TAGS} topics`));
            }
        }
        const { followerCount } = await tagStats(tag);
        return res.status(200).json({ success: true, tag, isFollowing: true, followerCount });
    } catch (error) { return next(error); }
};

// DELETE /api/tags/:tag/follow  -  idempotent: unfollowing twice is still 200.
const unfollowTag = async (req, res, next) => {
    try {
        const tag = parseTag(req.params.tag);
        await User.updateOne({ _id: req.user.id }, { $pull: { followedTags: tag } });
        const { followerCount } = await tagStats(tag);
        return res.status(200).json({ success: true, tag, isFollowing: false, followerCount });
    } catch (error) { return next(error); }
};

export { getTag, getPopularTags, getFollowedTags, followTag, unfollowTag };
