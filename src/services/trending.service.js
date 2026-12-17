import Post from "../models/post.model.js";
import User from "../models/user.model.js";
import PostActivity from "../models/postActivity.model.js";
import {
    ACTIVITY_TYPE, TRENDING_WEIGHTS, TRENDING_PERIODS, TRENDING_POST_WEIGHT, TRENDING_MAX_COUNTED_POSTS,
} from "../utils/validationRules.js";

const W_LIKE = TRENDING_WEIGHTS[ACTIVITY_TYPE.LIKE];
const W_SHARE = TRENDING_WEIGHTS[ACTIVITY_TYPE.SHARE];
const postScore = (likes, shares) => ({ $add: [{ $multiply: [likes, W_LIKE] }, { $multiply: [shares, W_SHARE] }] });
const countType = (type) => ({ $sum: { $cond: [{ $eq: ["$type", type] }, 1, 0] } });
const POSTS = () => Post.collection.collectionName;
const USERS = () => User.collection.collectionName;

const windowStart = (period, now) => {
    const ms = TRENDING_PERIODS[period];
    return ms === null ? null : new Date(now - ms);
};

/**
 * Activity rows that should count: inside the window, on a post that still
 * exists and is published, and NOT by the post's own author (liking or sharing
 * your own post does not make it, or you, trend).
 * After these stages each row has `post: { _id, author }`.
 */
const countableActivity = (since) => [
    { $match: { createdAt: { $gte: since } } },
    { $lookup: {
        from: POSTS(), localField: "post", foreignField: "_id", as: "post",
        pipeline: [{ $project: { author: 1, status: 1 } }],
    } },
    { $unwind: "$post" },                                        // deleted posts drop out here
    { $match: { "post.status": "published", $expr: { $ne: ["$user", "$post.author"] } } },
];

// For period=all: the post's total likes, minus the author's own like.
const likesWithoutAuthor = { $size: { $setDifference: [{ $ifNull: ["$likes", []] }, ["$author"]] } };

// ---------- Trending posts ----------

async function trendingPostRows(since, limit) {
    if (since) {
        return PostActivity.aggregate([
            ...countableActivity(since),                          // 1. recent, published, not self
            { $group: { _id: "$post._id", likes: countType(ACTIVITY_TYPE.LIKE), shares: countType(ACTIVITY_TYPE.SHARE) } },
            { $addFields: { score: postScore("$likes", "$shares") } },
            { $sort: { score: -1, _id: -1 } },                    // 2. best first; ties: newer post first
            { $limit: limit },                                    // 3. drafts were filtered out already
            { $lookup: { from: POSTS(), localField: "_id", foreignField: "_id", as: "post" } },
            { $unwind: "$post" },                                 // 4. attach the full post
            { $project: { _id: 0, post: 1, likes: 1, shares: 1, score: 1 } },
        ]);
    }
    return Post.aggregate([
        { $match: { status: "published" } },
        { $addFields: { likesCount: likesWithoutAuthor } },
        { $addFields: { score: postScore("$likesCount", "$shareCount") } },
        { $match: { score: { $gt: 0 } } },
        { $sort: { score: -1, _id: -1 } },
        { $limit: limit },
        { $project: { _id: 0, post: "$$ROOT", likes: "$likesCount", shares: "$shareCount", score: 1 } },
    ]);
}

export async function getTrending({ period, limit, now = Date.now() }) {
    const since = windowStart(period, now);
    const rows = await trendingPostRows(since, limit);

    // Aggregation returns plain objects. Turn them back into Post documents so
    // the JSON matches every other post endpoint (virtuals like `id`), then
    // attach the author the same way getAllBlogs does.
    const posts = rows.map((row) => Post.hydrate(row.post));
    await Post.populate(posts, { path: "author", select: "username profileDetail.profilePic" });

    return {
        since,
        posts: posts.map((post, i) => ({
            ...post.toJSON(),
            trending: { likes: rows[i].likes, shares: rows[i].shares, score: rows[i].score },
        })),
    };
}

// ---------- Trending writers ----------

/**
 * One row per author: { author, likes, shares, posts, topPost }.
 * Two sources are merged with $unionWith:
 *   A. likes and shares their published posts RECEIVED in the window (from the activity log)
 *   B. how many posts they PUBLISHED in the window (from the posts collection)
 */
function writerRowsInWindow(since) {
    return [
        // A. Received likes and shares, first per post (to find each writer's best post)...
        ...countableActivity(since),
        { $group: {
            _id: { author: "$post.author", post: "$post._id" },
            likes: countType(ACTIVITY_TYPE.LIKE), shares: countType(ACTIVITY_TYPE.SHARE),
        } },
        { $addFields: { postScore: postScore("$likes", "$shares") } },
        { $sort: { postScore: -1, "_id.post": -1 } },
        // ...then per writer. The first post after the sort is their best one.
        { $group: { _id: "$_id.author", likes: { $sum: "$likes" }, shares: { $sum: "$shares" }, topPost: { $first: "$_id.post" } } },
        { $project: { _id: 0, author: "$_id", likes: 1, shares: 1, posts: { $literal: 0 }, topPost: 1, latestPost: null } },

        // B. Published posts in the window, appended as more rows.
        { $unionWith: { coll: POSTS(), pipeline: [
            { $match: { status: "published", createdAt: { $gte: since } } },
            { $group: { _id: "$author", posts: { $sum: 1 }, latestPost: { $max: "$_id" } } },
            { $project: { _id: 0, author: "$_id", likes: { $literal: 0 }, shares: { $literal: 0 }, posts: 1, topPost: null, latestPost: 1 } },
        ] } },

        // Merge A and B rows of the same writer.
        { $group: {
            _id: "$author",
            likes: { $sum: "$likes" }, shares: { $sum: "$shares" }, posts: { $sum: "$posts" },
            topPost: { $max: "$topPost" }, latestPost: { $max: "$latestPost" }, // $max skips nulls
        } },
        // Writers with posts but no likes yet: show their newest post instead.
        { $addFields: { topPost: { $ifNull: ["$topPost", "$latestPost"] } } },
    ];
}

/** period=all: totals from the posts themselves, without the author's own like. */
function writerRowsAllTime() {
    return [
        { $match: { status: "published" } },
        { $project: { author: 1, likes: likesWithoutAuthor, shares: { $ifNull: ["$shareCount", 0] } } },
        { $addFields: { postScore: postScore("$likes", "$shares") } },
        { $sort: { postScore: -1, _id: -1 } },
        { $group: { _id: "$author", likes: { $sum: "$likes" }, shares: { $sum: "$shares" }, posts: { $sum: 1 }, topPost: { $first: "$_id" } } },
    ];
}

// The PUBLIC profile: the only user fields these endpoints ever send.
// Never email, birth date, tokens or the follower lists themselves.
const PUBLIC_PROFILE = {
    username: 1,
    "profileDetail.fullName": 1, "profileDetail.bio": 1,
    "profileDetail.profilePic": 1, "profileDetail.location": 1,
    followersCount: { $size: { $ifNull: ["$followers", []] } },
};

/** Score, rank, and attach the public profile. */
const rankWriters = (limit) => [
    { $addFields: {
        countedPosts: { $min: ["$posts", TRENDING_MAX_COUNTED_POSTS] },   // anti-spam cap
    } },
    { $addFields: {
        score: { $add: [postScore("$likes", "$shares"), { $multiply: ["$countedPosts", TRENDING_POST_WEIGHT] }] },
    } },
    { $match: { score: { $gt: 0 } } },
    { $sort: { score: -1, _id: -1 } },
    { $lookup: { from: USERS(), localField: "_id", foreignField: "_id", as: "user", pipeline: [
        { $project: PUBLIC_PROFILE },
    ] } },
    { $unwind: "$user" },                                                // deleted accounts drop out
    { $limit: limit },
    { $lookup: { from: POSTS(), localField: "topPost", foreignField: "_id", as: "topPost",
        pipeline: [{ $project: { title: 1, slug: 1 } }] } },
    { $project: {
        _id: 0, user: 1,
        topPost: { $ifNull: [{ $first: "$topPost" }, null] },
        trending: { posts: "$posts", likes: "$likes", shares: "$shares", score: "$score" },
    } },
];

// 1 point each for a full name, a bio and a real picture: complete profiles
// make better suggestions than empty cards.
const filled = (field) => ({ $cond: [{ $gt: [{ $strLenCP: { $ifNull: [field, ""] } }, 0] }, 1, 0] });
const profileCompleteness = {
    $add: [
        filled("$profileDetail.fullName"),
        filled("$profileDetail.bio"),
        { $cond: [{ $in: [{ $ifNull: ["$profileDetail.profilePic", ""] }, ["", "default-avatar.png"]] }, 0, 1] },
    ],
};

/**
 * "Cold start" filler: when fewer writers are trending than `limit`, suggest
 * other users so the section is never empty. Best first: most followers, then
 * the most complete profile, then the newest account. Never unverified
 * accounts, and never anyone in `excludeIds`.
 */
function suggestedUsers(excludeIds, count) {
    return User.aggregate([
        { $match: { isverified: true, _id: { $nin: excludeIds } } },
        { $project: { ...PUBLIC_PROFILE, completeness: profileCompleteness } },
        { $sort: { followersCount: -1, completeness: -1, _id: -1 } },   // _id order = creation order
        { $limit: count },
        { $project: { completeness: 0 } },
    ]);
}

/**
 * Trending writers: score = likes x1 + shares x3 + posts x2 (at most 5 posts
 * counted). If fewer than `limit` writers are trending, the rest of the list is
 * filled with suggested users. Every item says which it is in `source`.
 * `viewerId` (optional) adds isFollowing / isSelf for that user.
 */
export async function getTrendingUsers({ period, limit, viewerId = null, now = Date.now() }) {
    const since = windowStart(period, now);
    const rows = since
        ? await PostActivity.aggregate([...writerRowsInWindow(since), ...rankWriters(limit)])
        : await Post.aggregate([...writerRowsAllTime(), ...rankWriters(limit)]);

    // Who does the viewer follow? One small query, then a quick lookup per row.
    const viewer = viewerId ? await User.findById(viewerId).select("following").lean() : null;
    const followingIds = viewer?.following ?? [];
    const following = new Set(followingIds.map(String));

    // Fill the empty slots. Skip: writers already listed, the viewer, and people
    // the viewer already follows (a suggestion you already follow adds nothing).
    const missing = limit - rows.length;
    const suggested = missing > 0
        ? await suggestedUsers([...rows.map((row) => row.user._id), ...(viewer ? [viewer._id, ...followingIds] : [])], missing)
        : [];

    const item = (user, extra) => {
        const id = String(user._id);
        return {
            user: { ...user, id },
            ...extra,
            isFollowing: viewer ? following.has(id) : null, // null = not logged in
            isSelf: viewer ? id === String(viewerId) : false,
        };
    };
    return {
        since,
        trendingCount: rows.length,
        users: [
            ...rows.map((row) => item(row.user, { source: "trending", topPost: row.topPost, trending: row.trending })),
            ...suggested.map((user) => item(user, { source: "suggested", topPost: null, trending: null })),
        ],
    };
}
