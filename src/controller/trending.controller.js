import { getTrendingUsers } from "../services/trending.service.js";

// GET /api/users/trending?period=day|week|month|all&limit=10
// Public. If the visitor is logged in (optionalAuth), each writer also says
// whether they already follow them (isFollowing) and whether it is them (isSelf).
export const getTrendingWriters = async (req, res, next) => {
    try {
        const period = req.query.period ?? "week";
        const limit = req.query.limit === undefined ? 10 : Number(req.query.limit);
        const { since, trendingCount, users } = await getTrendingUsers({ period, limit, viewerId: req.user?.id ?? null });
        res.status(200).json({
            success: true, period, since, loggedIn: Boolean(req.user),
            count: users.length, trendingCount, suggestedCount: users.length - trendingCount,
            data: users,
        });
    } catch (error) {
        return next(error);
    }
};
