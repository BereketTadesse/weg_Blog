import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "../utils/pagination.js";
const string = { type: "string" };
const email = { type: "string", format: "email", maxLength: 254, description: "Trimmed and converted to lowercase", example: "reader@example.com" };
const password = { type: "string", format: "password", minLength: 8, description: "New passwords must not exceed 72 UTF-8 bytes. Passwords are not trimmed." };
const file = { type: "string", format: "binary" };
const content = { type: "string", maxLength: 500, example: "Thanks for sharing!" };
const postFields = {
    title: { type: "string", maxLength: 100, example: "My first blog post" },
    content: { type: "string", example: "Welcome to my blog." },
    category: { type: "string", enum: ["Technology", "Lifestyle", "Business", "Coding", "Other"] },
    status: { type: "string", enum: ["draft", "published"] },
    summary: { type: "string", maxLength: 200, description: "Optional short summary for link previews and RSS. Empty: made from the start of the content." },
    tags: { type: "string", example: '["react","web-dev"]', description: 'Optional. A JSON array string or "react, web-dev". Normalised: lowercase, a-z 0-9 and -, spaces/underscores become -. At most 5 tags of 1-30 characters. On update, sending tags replaces the list ([] removes all); leaving it out keeps them.' },
};
const tagParam = { type: "string", minLength: 1, maxLength: 30 };
const paths = {};

function body(properties, required = [], multipart = false) {
    return {
        required: true,
        content: {
            [multipart ? "multipart/form-data" : "application/json"]: {
                schema: { type: "object", properties, ...(required.length ? { required } : {}) },
            },
        },
    };
}

function query(name, schema = string, required = false, description = "") {
    return { name, in: "query", required, schema, description };
}

function endpoint(tag, method, path, summary, options = {}) {
    const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
        name, in: "path", required: true, schema: {
            type: "string",
            ...(name.endsWith("Id") || name === "id" ? { pattern: "^[a-fA-F0-9]{24}$" } :
                name === "token" || name === "verificationToken" ? { pattern: "^[a-f0-9]{64}$" } : { minLength: 1 }),
        },
        description: name.endsWith("Id") || name === "id" ? "MongoDB document ID" : name,
    }));
    const responses = {
        [options.created ? "201" : "200"]: { description: "Successful response" },
        "400": { description: "Invalid request" },
        "404": { description: "Resource not found" },
        "500": { description: "Server error" },
    };
    if (options.auth) {
        responses["401"] = { description: "Missing, invalid, or expired login cookie" };
        responses["403"] = { description: "Not authorized to access this resource" };
    }
    for (const [status, response] of Object.entries(responses)) {
        if (Number(status) >= 400) {
            response.content = { "application/json": { schema: { $ref: "#/components/schemas/Error" } } };
        }
    }
    paths[path] ??= {};
    paths[path][method] = {
        tags: [tag], summary,
        operationId: `${method}_${path.replace(/[^a-zA-Z0-9]+/g, "_")}`,
        security: options.auth ? [{ cookieAuth: [] }] : [],
        parameters: [...parameters, ...(options.parameters || [])],
        responses,
        ...(options.description ? { description: options.description } : {}),
        ...(options.body ? { requestBody: options.body } : {}),
    };
}

endpoint("Users", "post", "/api/users/register", "Register an account", {
    created: true,
    description: "Creates a user in a MongoDB transaction and commits only after Brevo accepts the verification email. A send failure aborts registration; retry registration. Role is assigned by the server. Verify your email before logging in.",
    body: body({ username: { type: "string", pattern: "^[A-Za-z0-9_]{3,30}$", description: "3-30 letters, numbers or _. Unique ignoring upper/lower case (409 if taken).", example: "abebe_k" }, email, password }, ["username", "email", "password"]),
});
endpoint("Users", "post", "/api/users/login", "Log in and set the authentication cookie", {
    description: "Use a verified account. The browser stores the HttpOnly token cookie and sends it on subsequent requests. No bearer token or manual Authorize entry is needed. The cookie is Secure; use HTTPS outside localhost.",
    body: body({ email, password: { type: "string", format: "password", minLength: 1 } }, ["email", "password"]),
});
endpoint("Users", "post", "/api/users/resendVerification", "Resend a verification email", {
    description: "For unverified accounts, sends a fresh token valid for one hour and replaces the old token. A 60-second cooldown applies, including after registration. Unknown, verified, and cooldown-limited accounts receive the same generic 200 response. Delivery failure returns 503 and allows immediate retry.",
    body: body({ email }, ["email"]),
});
paths["/api/users/resendVerification"].post.responses["503"] = { description: "Email delivery failed; retry is allowed" };
paths["/api/users/resendVerification"].post.responses["503"].content = {
    "application/json": { schema: { $ref: "#/components/schemas/Error" } },
};
endpoint("Users", "post", "/api/users/logout", "Log out", {
    description: "Clears the browser authentication cookie. No request body or valid session is required. Repeated logout requests succeed.",
});
endpoint("Users", "get", "/api/users/me", "Get your account", { auth: true });
endpoint("Users", "get", "/api/users/verify/{verificationToken}", "Verify an email address", {
    description: "Use the verification token from the email. Tokens expire after one hour.",
});
endpoint("Users", "post", "/api/users/forgotPassword", "Send a password reset email", {
    body: body({ email }, ["email"]),
});
endpoint("Users", "post", "/api/users/resetPassword/{token}", "Reset your password", {
    description: "Use the reset token from the email. Tokens expire after one hour and can be used only once. A successful reset invalidates all existing sessions and clears the browser cookie. Log in again with the new password.",
    body: body({ password }, ["password"]),
});
endpoint("Users", "put", "/api/users/changePassword", "Change your password (Settings)", {
    auth: true,
    description: "Needs the current password (wrong one: 400, not 401). The new password must differ from the current one. Other devices are logged out and their notification streams closed; this browser receives a fresh login cookie, so it stays logged in.",
    body: body({ currentPassword: { type: "string", format: "password", minLength: 1 }, newPassword: password }, ["currentPassword", "newPassword"]),
});
endpoint("Users", "post", "/api/users/changeEmail", "Start changing your email (Settings)", {
    auth: true,
    description: "Needs your password. Emails a confirmation link (valid 1 hour) to the NEW address and a notice to the current one. Nothing changes until the link is opened: log in with the current email until then. GET /api/users/me shows pendingEmail meanwhile. A new request replaces the previous link. 409: the address belongs to another account. 503: the email could not be sent and nothing was changed.",
    body: body({ newEmail: email, password: { type: "string", format: "password", minLength: 1 } }, ["newEmail", "password"]),
});
endpoint("Users", "get", "/api/users/confirmEmail/{token}", "Confirm a new email address", {
    description: "Use the token from the confirmation email. Works once, within one hour. Also cancels any open password reset link, because that one went to the old address. 409: someone else registered the address in the meantime.",
});
endpoint("Users", "delete", "/api/users/me", "Delete your account and all its data", {
    auth: true,
    description: "Needs your password. In one transaction deletes your account, your posts (with their comments), your comments and replies (with the replies under them), your likes, shares, follows, saved posts and notifications. Counts on other people's content (replyCount, shareCount, followers) are corrected. Clears the login cookie. Images on Cloudinary are not deleted. Cannot be undone.",
    body: body({ password: { type: "string", format: "password", minLength: 1 } }, ["password"]),
});
paths["/api/users/register"].post.responses["503"] = {
    description: "Verification email failed; registration was aborted. Retry registration.",
    content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
};
endpoint("Users", "put", "/api/users/updateProfile", "Update your profile", {
    auth: true,
    body: body({ fullName: string, bio: { type: "string", maxLength: 500 }, birthDate: { type: "string", format: "date", nullable: true, description: "YYYY-MM-DD; null or an empty string clears the date" },
        location: string, aboutMe: string, profilePic: file }, [], true),
});
for (const action of ["follow", "unfollow"]) {
    endpoint("Users", "post", `/api/users/${action}/{targetUserId}`, `${action} a user`, { auth: true });
}
endpoint("Users", "get", "/api/users/trending", "Trending writers", {
    parameters: [
        query("period", { type: "string", enum: ["day", "week", "month", "all"], default: "week" }, false,
            "Count likes/shares received and posts published in the last day/week (7 days)/month (30 days), or all time"),
        query("limit", { type: "integer", minimum: 1, maximum: 50, default: 10 }),
    ],
    description: "Public; login is optional. Score = likes x 1 + shares x 3 + posts x 2 (at most 5 posts counted). Self-likes/shares, drafts and deleted posts never count. If fewer writers are trending than `limit`, the rest is filled with suggested users (most followers, then most complete profile, then newest; verified only; never yourself or people you follow). Each item: source (\"trending\" or \"suggested\"), user (username, profileDetail.fullName/bio/profilePic/location, followersCount), topPost {title, slug} or null, trending {posts, likes, shares, score} or null for suggested users, isFollowing (null when not logged in) and isSelf. The response also has trendingCount and suggestedCount.",
});
endpoint("Users", "get", "/api/users/followers", "List your followers", { auth: true });
endpoint("Users", "get", "/api/users/following", "List users you follow", { auth: true });
endpoint("Users", "get", "/api/users/profile/{id}", "View a user profile", { auth: true });
endpoint("Users", "get", "/api/users/by-username/{username}", "View a user profile by username (/@username links)", {
    description: "Login optional, so shared profile links work for everyone. Same response as /api/users/profile/{id}; isFollowing is false when not logged in. Upper/lower case does not matter. Usernames that break the rule (3-30 letters, numbers, _) return 404.",
});

endpoint("Posts", "post", "/api/posts/createBlog", "Create a post", {
    auth: true, created: true,
    description: "featuredImage may be JPG, PNG, WebP or GIF (max 5 MB). It is never cropped; wider than 1600px is scaled down.",
    body: body({ ...postFields, featuredImage: file }, ["title", "content", "category", "status"], true),
});
endpoint("Posts", "post", "/api/posts/uploadImage", "Upload a picture for inside a post", {
    auth: true, created: true,
    description: "For the Markdown editor's ![alt](url). One JPG, PNG, WebP or GIF up to 5 MB in the `image` field. Response: {success, url, width, height}. Never cropped; wider than 1600px is scaled down. 413: too large, 415: not a supported image.",
    body: body({ image: file }, ["image"], true),
});
endpoint("Posts", "put", "/api/posts/updateBlog/{postId}", "Update your post", {
    auth: true, description: "Only the author can update a post. Supply at least one field.",
    body: body({ ...postFields, featuredImage: file }, [], true),
});
endpoint("Posts", "delete", "/api/posts/deleteBlog/{postId}", "Delete your post and its comments", { auth: true });
endpoint("Posts", "get", "/api/posts/getAllBlogs", "List published posts", {
    description: "With ?tag=react, only posts with that tag (a topic page). The tag is normalised like post tags; no matches gives data: [].",
    parameters: [query("tag", tagParam, false, "Only posts with this tag"),
        query("limit", { type: "integer", minimum: 1, default: 10 }),
        query("after", string, false, "Use nextcursor from the previous response")],
});
endpoint("Posts", "get", "/api/posts/trending", "Trending published posts", {
    parameters: [
        query("period", { type: "string", enum: ["day", "week", "month", "all"], default: "week" }, false,
            "Count likes and shares that happened in the last day/week (7 days)/month (30 days), or all-time totals"),
        query("limit", { type: "integer", minimum: 1, maximum: 50, default: 10 }),
    ],
    description: "Score = likes x 1 + shares x 3. Each item is a post (as in getAllBlogs) plus trending: {likes, shares, score} for the period. Not paginated: returns the top `limit` posts.",
});
endpoint("Posts", "get", "/api/posts/following", "Posts from people and topics you follow", {
    auth: true, description: "Published posts by the users you follow OR with a tag you follow, newest first, each post once. Empty when you follow nothing.",
});
endpoint("Posts", "get", "/api/posts/saved", "Your saved posts", {
    auth: true, description: "Items: {savedAt, post}, most recently saved first. Posts that became drafts are hidden, so a page can hold fewer than limit items.",
});
endpoint("Posts", "get", "/api/posts/saved/ids", "IDs of your saved posts", {
    auth: true, description: "{ids: [postId, ...]} (most recent 1000), to show which bookmark icons are filled.",
});
endpoint("Posts", "post", "/api/posts/save/{postId}", "Save a post for later", {
    auth: true, description: "Published posts only. Saving twice is harmless. Response: {saved: true}.",
});
endpoint("Posts", "delete", "/api/posts/save/{postId}", "Remove a saved post", {
    auth: true, description: "Removing twice is harmless. Response: {saved: false}.",
});
endpoint("Posts", "get", "/api/posts/getdraftBlogs", "List your drafts", { auth: true });
endpoint("Posts", "get", "/api/posts/getdraftBlogs/{authorId}", "List your drafts by author ID", {
    auth: true, description: "authorId must match the signed-in user; other users receive 403.",
});
endpoint("Posts", "get", "/api/posts/user/{authorId}", "List an author's published posts");
endpoint("Posts", "post", "/api/posts/toggleLike/{postId}", "Toggle your like", { auth: true });
endpoint("Posts", "post", "/api/posts/toggleDislike/{postId}", "Toggle your dislike", { auth: true });
endpoint("Posts", "post", "/api/posts/incrementShare/{postId}", "Record your share of a post", {
    auth: true, description: "Counts once per user per post, and never for your own post. Response: {shares, counted}; counted is false when you had already shared it or it is your post.",
});
endpoint("Posts", "get", "/api/posts/getPostBySlug/{slug}", "Read a published post", {
    description: "Drafts return 404, including when the author is signed in. Use the draft-list endpoint to read your drafts. Every successful request counts one view (views + 1).",
});
endpoint("Posts", "get", "/api/posts/search", "Search published posts", {
    parameters: [query("q", string, true, "Search title, content, and category (plain text, case-insensitive, at most 100 characters), plus an exact tag match")],
});
endpoint("Posts", "get", "/api/posts/checkNewPosts", "Check for newer published posts", {
    auth: true, parameters: [query("latestid", string, true, "MongoDB ID of the latest post you have")],
});

endpoint("Comments", "post", "/api/comments/createComment/{postId}", "Add a comment", {
    auth: true, created: true, body: body({ content }, ["content"]),
});
endpoint("Comments", "get", "/api/comments/getcomment/{commentId}", "Read a comment", { auth: true });
endpoint("Comments", "get", "/api/comments/getCommentsByPost/{postId}", "List top-level comments for a post", { auth: true });
endpoint("Comments", "post", "/api/comments/replyToComment/{commentId}", "Reply to a comment", {
    auth: true, created: true, body: body({ content }, ["content"]),
});
endpoint("Comments", "get", "/api/comments/getRepliesByComment/{commentId}", "List replies to a comment", { auth: true });
for (const kind of ["Comment", "Reply"]) {
    endpoint("Comments", "put", `/api/comments/edit${kind}/{commentId}`, `Edit your ${kind.toLowerCase()}`, {
        auth: true, body: body({ content }, ["content"]),
    });
    endpoint("Comments", "delete", `/api/comments/delete${kind}/{commentId}`, `Delete your ${kind.toLowerCase()} and its thread`, { auth: true });
}

endpoint("Notifications", "get", "/api/notifications", "List your notifications, newest first", {
    auth: true, parameters: [query("unread", { type: "string", enum: ["true", "false"] }, false, "true: only unread notifications")],
});
endpoint("Notifications", "get", "/api/notifications/unread-count", "Count your unread notifications (the bell number)", { auth: true });
endpoint("Notifications", "get", "/api/notifications/stream", "Live notifications (Server-Sent Events)", {
    auth: true,
    description: "Keeps the connection open and sends `unread-count` ({count}) on connect and on changes, and `notification` ({notification, unreadCount}) when something new happens. Swagger cannot display a never-ending response: use new EventSource('/api/notifications/stream', { withCredentials: true }) or open /api/docs/live.html. 429 when more than 5 streams are open for one account.",
});
endpoint("Notifications", "patch", "/api/notifications/read-all", "Mark all your notifications as read", { auth: true });
endpoint("Notifications", "patch", "/api/notifications/{notificationId}/read", "Mark one notification as read", {
    auth: true, description: "Returns 404 for notifications that are not yours. Repeating it is harmless.",
});

endpoint("Tags", "get", "/api/tags/popular", "Most used tags", {
    description: "Tags of published posts, most posts first. period counts posts created in the window (default all). q keeps tags starting with it (autocomplete). Response: {success, period, data: [{tag, postCount}]}.",
    parameters: [query("period", { type: "string", enum: ["day", "week", "month", "all"], default: "all" }),
        query("limit", { type: "integer", minimum: 1, maximum: 50, default: 20 }),
        query("q", { type: "string", maxLength: 30 }, false, "Tag prefix, e.g. re")],
});
endpoint("Tags", "get", "/api/tags/following", "Topics you follow", {
    auth: true, description: "Response: {success, data: [\"react\", \"ai\"]}. Also in GET /api/users/me as followedTags.",
});
endpoint("Tags", "get", "/api/tags/{tag}", "Topic page header", {
    description: "Login optional. Response: {success, data: {tag, postCount, followerCount, isFollowing}}. Unused tags give 200 with postCount 0. isFollowing is false when not logged in.",
});
endpoint("Tags", "post", "/api/tags/{tag}/follow", "Follow a topic", {
    auth: true, description: "Safe to repeat. Response: {success, tag, isFollowing: true, followerCount}. Posts with followed tags appear in GET /api/posts/following. At most 100 topics (then 400).",
});
endpoint("Tags", "delete", "/api/tags/{tag}/follow", "Unfollow a topic", {
    auth: true, description: "Safe to repeat. Response: {success, tag, isFollowing: false, followerCount}.",
});

// Keep pagination and error contracts consistent across all list operations.
const paginatedPaths = [
    "/api/posts/getAllBlogs", "/api/posts/getdraftBlogs", "/api/posts/getdraftBlogs/{authorId}",
    "/api/posts/user/{authorId}", "/api/posts/search",
    "/api/comments/getCommentsByPost/{postId}", "/api/comments/getRepliesByComment/{commentId}",
    "/api/users/followers", "/api/users/following", "/api/users/profile/{id}", "/api/users/by-username/{username}",
    "/api/notifications", "/api/posts/following", "/api/posts/saved",
];
for (const path of paginatedPaths) {
    const operation = paths[path].get;
    operation.parameters = operation.parameters.filter((p) => !["limit", "after"].includes(p.name));
    operation.parameters.push(
        query("limit", { type: "integer", minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE }),
        query("after", { type: "string", pattern: "^[a-fA-F0-9]{24}$" }, false, "Use nextcursor from the previous page"),
    );
    operation.description = (operation.description || "") +
        " Results use _id cursor ordering (descending, except replies ascending). Responses include limit, nextcursor, and hasnextpage; nextcursor is null at the end. Profile responses instead include followersPagination and followingPagination; use the cursor for the list you want to advance as after (it applies to both lists).";
}
function errorResponse(path, method, status, description) {
    paths[path][method].responses[status] = {
        description, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
    };
}
for (const [path, methods] of Object.entries(paths)) {
    for (const method of Object.keys(methods)) {
        if (!methods[method].responses["503"]) errorResponse(path, method, "503", "Database or email service temporarily unavailable");
    }
}
errorResponse("/api/users/login", "post", "401", "Invalid email or password");
errorResponse("/api/users/login", "post", "403", "Account email is not verified");
for (const [path, method] of [
    ["/api/users/register", "post"], ["/api/users/follow/{targetUserId}", "post"],
    ["/api/users/unfollow/{targetUserId}", "post"], ["/api/posts/createBlog", "post"],
    ["/api/posts/updateBlog/{postId}", "put"], ["/api/users/changePassword", "put"],
    ["/api/users/changeEmail", "post"], ["/api/users/confirmEmail/{token}", "get"],
]) errorResponse(path, method, "409", "Duplicate unique value or conflicting resource state");

export default {
    openapi: "3.0.3",
    info: {
        title: "Weg Blog API",
        version: "1.0.0",
        description: "Test the API using Try it out. Register and verify your email, then execute POST /api/users/login. The browser sends the resulting cookie automatically for protected endpoints. Requests operate on real data. Uploads accept one JPG, JPEG, or PNG image up to 5 MB.",
    },
    servers: [{ url: "/", description: "This API server" }],
    tags: [{ name: "Users" }, { name: "Posts" }, { name: "Comments" }, { name: "Notifications" }, { name: "Tags" }],
    components: {
        schemas: {
            Error: {
                type: "object", required: ["success", "message"], additionalProperties: false,
                properties: { success: { type: "boolean", enum: [false] }, message: { type: "string" } },
                example: { success: false, message: "Internal server error" },
            },
        },
        securitySchemes: {
            cookieAuth: { type: "apiKey", in: "cookie", name: "token",
                description: "Set by POST /api/users/login. Use login rather than entering a cookie manually in Authorize." },
        },
    },
    paths,
};
