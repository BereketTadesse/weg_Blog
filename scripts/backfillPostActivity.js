// One-time backfill: create activity-log rows for likes that existed before
// the log did. Their real time is unknown, so each row is dated at the POST's
// creation date: old posts stay in old weeks instead of flooding "this week".
//
//   npm run backfill:activity            dry run: only reports what it would do
//   npm run backfill:activity -- --apply writes the rows
//
// Safe to run more than once: rows that already exist are never duplicated.
// Shares cannot be backfilled: we never stored WHO shared, only a number.
import { pathToFileURL } from "node:url";
import Post from "../src/models/post.model.js";
import PostActivity from "../src/models/postActivity.model.js";
import { ACTIVITY_TYPE, ACTIVITY_RETENTION_DAYS } from "../src/utils/validationRules.js";

export async function backfillLikeActivity({ apply = false, now = Date.now(), log = console.log } = {}) {
    // Rows older than the retention period would be deleted by the TTL index
    // right away (and are older than any trending window), so skip those posts.
    const cutoff = new Date(now - ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const summary = { postsChecked: 0, rowsMissing: 0, rowsCreated: 0, postsTooOld: 0 };
    summary.postsTooOld = await Post.countDocuments({ createdAt: { $lt: cutoff }, "likes.0": { $exists: true } });

    const posts = Post.find({ createdAt: { $gte: cutoff }, "likes.0": { $exists: true } })
        .select("likes createdAt").lean().cursor();
    for await (const post of posts) {
        summary.postsChecked++;
        const logged = new Set((await PostActivity.find({ post: post._id, type: ACTIVITY_TYPE.LIKE })
            .distinct("user")).map(String));
        const missing = post.likes.filter((user) => !logged.has(String(user)));
        summary.rowsMissing += missing.length;
        if (!apply || missing.length === 0) continue;

        // Raw driver insert: Mongoose would overwrite createdAt with "now".
        const rows = missing.map((user) => ({ post: post._id, user, type: ACTIVITY_TYPE.LIKE, createdAt: post.createdAt }));
        try {
            summary.rowsCreated += (await PostActivity.collection.insertMany(rows, { ordered: false })).insertedCount;
        } catch (error) {
            if (error?.code !== 11000) throw error;            // a row appeared meanwhile: keep the others
            summary.rowsCreated += error.result?.insertedCount ?? 0;
        }
    }

    log(`${apply ? "APPLIED" : "DRY RUN"}: checked ${summary.postsChecked} post(s) from the last ${ACTIVITY_RETENTION_DAYS} days; ` +
        `${summary.rowsMissing} like row(s) missing; ${summary.rowsCreated} created. ` +
        `Skipped ${summary.postsTooOld} older post(s) with likes.` + (apply ? "" : " Run with --apply to write."));
    return summary;
}

// Run directly from the command line (not when imported by tests).
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    await import("../src/config/env.js");
    const { default: connectDB, disconnectDB } = await import("../src/config/DB.js");
    try {
        await connectDB();
        await backfillLikeActivity({ apply: process.argv.includes("--apply") });
    } finally {
        await disconnectDB();
    }
}
