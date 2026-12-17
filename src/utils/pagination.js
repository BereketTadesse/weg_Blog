import { AppError } from "../middleware/errorHandler.js";

export const DEFAULT_PAGE_SIZE = 10;
export const MAX_PAGE_SIZE = 50;

export function pageOptions(query = {}) {
    const { limit, after } = query;
    if (limit !== undefined && (typeof limit !== "string" || !/^[1-9]\d*$/.test(limit) ||
        !Number.isSafeInteger(Number(limit)) || Number(limit) > MAX_PAGE_SIZE)) {
        throw new AppError(400, `limit must be an integer between 1 and ${MAX_PAGE_SIZE}`);
    }
    if (after !== undefined && (typeof after !== "string" || !/^[a-fA-F0-9]{24}$/.test(after))) {
        throw new AppError(400, "after must be a valid MongoDB ID");
    }
    return { limit: limit === undefined ? DEFAULT_PAGE_SIZE : Number(limit), after };
}

export function pageResult(rows, limit) {
    const hasnextpage = rows.length > limit;
    const items = rows.slice(0, limit);
    return {
        items,
        pagination: {
            limit,
            nextcursor: hasnextpage ? items[items.length - 1]._id.toString() : null,
            hasnextpage,
        },
    };
}

// `lean: true` returns plain objects (faster: no Mongoose documents, no virtuals).
export async function findPage(model, filter, query, { direction = -1, populate, select, lean = false } = {}) {
    const { limit, after } = pageOptions(query);
    const cursor = after ? { _id: { [direction === 1 ? "$gt" : "$lt"]: after } } : null;
    // $and preserves existing _id filters, e.g. a user's follower IDs.
    let request = model.find(cursor ? { $and: [filter, cursor] } : filter)
        .sort({ _id: direction }).limit(limit + 1);
    if (populate) request = request.populate(...populate);
    if (select) request = request.select(select);
    if (lean) request = request.lean();
    return pageResult(await request, limit);
}
