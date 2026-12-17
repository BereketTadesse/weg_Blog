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
};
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
    body: body({ username: string, email, password }, ["username", "email", "password"]),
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
endpoint("Users", "get", "/api/users/followers", "List your followers", { auth: true });
endpoint("Users", "get", "/api/users/following", "List users you follow", { auth: true });
endpoint("Users", "get", "/api/users/profile/{id}", "View a user profile", { auth: true });

endpoint("Posts", "post", "/api/posts/createBlog", "Create a post", {
    auth: true, created: true,
    body: body({ ...postFields, featuredImage: file }, ["title", "content", "category", "status"], true),
});
endpoint("Posts", "put", "/api/posts/updateBlog/{postId}", "Update your post", {
    auth: true, description: "Only the author can update a post. Supply at least one field.",
    body: body({ ...postFields, featuredImage: file }, [], true),
});
endpoint("Posts", "delete", "/api/posts/deleteBlog/{postId}", "Delete your post and its comments", { auth: true });
endpoint("Posts", "get", "/api/posts/getAllBlogs", "List published posts", {
    parameters: [query("limit", { type: "integer", minimum: 1, default: 10 }),
        query("after", string, false, "Use nextcursor from the previous response")],
});
endpoint("Posts", "get", "/api/posts/getdraftBlogs", "List your drafts", { auth: true });
endpoint("Posts", "get", "/api/posts/getdraftBlogs/{authorId}", "List your drafts by author ID", {
    auth: true, description: "authorId must match the signed-in user; other users receive 403.",
});
endpoint("Posts", "get", "/api/posts/user/{authorId}", "List an author's published posts");
endpoint("Posts", "post", "/api/posts/toggleLike/{postId}", "Toggle your like", { auth: true });
endpoint("Posts", "post", "/api/posts/toggleDislike/{postId}", "Toggle your dislike", { auth: true });
endpoint("Posts", "post", "/api/posts/incrementShare/{postId}", "Increment the share count", { auth: true });
endpoint("Posts", "get", "/api/posts/getPostBySlug/{slug}", "Read a published post", {
    description: "Drafts return 404, including when the author is signed in. Use the draft-list endpoint to read your drafts.",
});
endpoint("Posts", "get", "/api/posts/search", "Search published posts", {
    parameters: [query("q", string, true, "Search title, content, and category (plain text, case-insensitive, at most 100 characters)")],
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

// Keep pagination and error contracts consistent across all list operations.
const paginatedPaths = [
    "/api/posts/getAllBlogs", "/api/posts/getdraftBlogs", "/api/posts/getdraftBlogs/{authorId}",
    "/api/posts/user/{authorId}", "/api/posts/search",
    "/api/comments/getCommentsByPost/{postId}", "/api/comments/getRepliesByComment/{commentId}",
    "/api/users/followers", "/api/users/following", "/api/users/profile/{id}",
    "/api/notifications",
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
    ["/api/posts/updateBlog/{postId}", "put"],
]) errorResponse(path, method, "409", "Duplicate unique value or conflicting resource state");

export default {
    openapi: "3.0.3",
    info: {
        title: "Weg Blog API",
        version: "1.0.0",
        description: "Test the API using Try it out. Register and verify your email, then execute POST /api/users/login. The browser sends the resulting cookie automatically for protected endpoints. Requests operate on real data. Uploads accept one JPG, JPEG, or PNG image up to 5 MB.",
    },
    servers: [{ url: "/", description: "This API server" }],
    tags: [{ name: "Users" }, { name: "Posts" }, { name: "Comments" }, { name: "Notifications" }],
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
