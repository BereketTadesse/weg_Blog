// Finds usernames that cannot be used in profile links (/@username):
//  - names that break the rule (3-30 letters, numbers or _), e.g. "abebe kebede"
//  - names that are the same ignoring upper/lower case, e.g. "Abebe" and "abebe"
//
//   npm run check:usernames             dry run: lists them and the suggested new names
//   npm run check:usernames -- --apply  renames them
//
// Renaming is safe for logins (people log in with their email), but old
// links with the old name stop working. Safe to run more than once.
import { pathToFileURL } from "node:url";
import User from "../src/models/user.model.js";
import { USERNAME_PATTERN } from "../src/utils/validationRules.js";

/** "abebe kebede!" -> "abebe_kebede"; too short gets padded: "ab" -> "ab_user". */
export function suggestUsername(name) {
    let base = String(name ?? "").normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")        // é -> e
        .replace(/[\s.\-]+/g, "_")
        .replace(/[^A-Za-z0-9_]/g, "")
        .replace(/_+/g, "_")
        .replace(/^_|_$/g, "")
        .slice(0, 30);
    if (base.length < 3) base = `${base ? `${base}_` : ""}user`;
    return base;
}

export async function checkUsernames({ apply = false, log = console.log } = {}) {
    const users = await User.find().select("username").sort({ _id: 1 }).lean(); // oldest keeps its name
    const taken = new Set();
    const renames = [];
    // First pass: valid names keep their name (the oldest one wins a case clash).
    for (const user of users) {
        const key = user.username.toLowerCase();
        if (USERNAME_PATTERN.test(user.username) && !taken.has(key)) taken.add(key);
        else renames.push({ id: user._id, from: user.username });
    }
    // Second pass: pick a free name for everyone else ("abebe_2", "abebe_3", ...).
    for (const rename of renames) {
        const base = suggestUsername(rename.from);
        let candidate = base;
        for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
            candidate = `${base.slice(0, 30 - String(n).length - 1)}_${n}`;
        }
        taken.add(candidate.toLowerCase());
        rename.to = candidate;
    }

    for (const { from, to } of renames) log(`  "${from}" -> "${to}"`);
    if (apply) {
        for (const { id, to } of renames) await User.updateOne({ _id: id }, { $set: { username: to } });
    }
    log(`${apply ? "APPLIED" : "DRY RUN"}: ${users.length} user(s) checked, ${renames.length} need a new username` +
        (apply ? "; renamed." : ". Run with --apply to rename."));
    return renames;
}

// Run directly from the command line (not when imported by tests).
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    await import("../src/config/env.js");
    const { default: connectDB, disconnectDB } = await import("../src/config/DB.js");
    try {
        await connectDB();
        await checkUsernames({ apply: process.argv.includes("--apply") });
    } finally {
        await disconnectDB();
    }
}
