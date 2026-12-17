# Weg Blog API

Express and MongoDB backend for Weg Blog.

## Run locally

Use Node.js 20.19 or newer (required by the locked Mongoose version).

1. Run `npm ci`.
2. Copy `src/.env.example` to `src/.env` and fill in every value. The comments in
   that file explain where each one comes from. The database must be a replica set
   (MongoDB Atlas is), because follows and replies use transactions.
3. Run `npm run dev` while developing (restarts on file changes), or `npm start`
   in production.

The server checks the required variables at startup and names any that are
missing. Configuration is loaded only by `src/config/env.js`, which `index.js`
imports first; variables set by your host take precedence over `src/.env`.

| Script | Purpose |
|---|---|
| `npm run dev` | Development server with automatic restarts (nodemon) |
| `npm start` | Production server (plain `node`) |
| `npm test` | Fast unit tests, no database needed |
| `npm run test:integration` | Real app against an in-memory MongoDB replica set |

## Test in Swagger UI

Open **http://localhost:5000/api/docs** (adjust the port if configured).
The OpenAPI document is available at `/api/docs/openapi.json`.

1. Expand an endpoint and select **Try it out**.
2. Register an account and verify it using the token sent by email, or use an
   existing verified account.
3. Execute `POST /api/users/login` with your email and password.
4. Execute `GET /api/users/me` to check authentication, then test protected routes.

The browser manages the HttpOnly authentication cookie. Do not paste a JWT into
the Authorize dialog. Open the documentation on the API's own origin; login sets
a Secure cookie, so use HTTPS outside localhost. If protected requests return
401 after login, check whether your browser accepted the cookie.

Image fields use file pickers. Testing creates, changes, or deletes real data
and can send emails or upload files to Cloudinary.

If verification email delivery failed or the link expired, execute
`POST /api/users/resendVerification` with `{"email":"reader@example.com"}`.
The new link expires in one hour and replaces the previous link. Requests have
a 60-second cooldown; a failed delivery releases the cooldown for immediate retry.
Unknown, already-verified, and cooldown-limited accounts receive a generic 200
response without sending another email. Delivery failures return 503.

Registration saves the user inside a MongoDB transaction and commits only after
Brevo accepts the verification email. If sending fails, the transaction is
aborted and the endpoint returns 503; retry registration with the same email.
This requires MongoDB Atlas or a replica set/sharded cluster, not a standalone
local MongoDB server. Existing unverified accounts can still use resend.

Email delivery is external to MongoDB: Brevo acceptance does not guarantee inbox
delivery, and an email already accepted cannot be recalled if the database commit
fails. A commit network error can also have an uncertain outcome. The server does
not automatically rerun registration and send duplicate emails.

Password resets consume the reset link once and invalidate all existing login
sessions. Log in again after resetting. `POST /api/users/logout` needs no request
body and clears the browser cookie even if the session is already expired.
Existing accounts and JWTs use session version zero until their first password
reset; no data migration is required. Protected requests now check the account
in MongoDB to enforce session revocation.

Swagger UI assets use the pinned `swagger-ui-dist@5.11.0` CDN distribution,
following the [official installation example](https://swagger.io/docs/open-source-tools/swagger-ui/usage/installation/).
An internet connection to `unpkg.com` is required to load the UI. The specification
is served locally and the external specification validator is disabled.
To document API changes, edit `src/docs/openapi.js`.

## API errors

API errors use `{ "success": false, "message": "..." }`. Expected errors keep
their public explanation; unexpected failures return `Internal server error`.
Stack traces, database details, and provider errors are not returned to clients.
The final error middleware also handles malformed JSON, upload errors, and
unknown routes. Existing success responses are unchanged.

## Request validation

Invalid inputs return HTTP 400 through the shared error handler before reaching
controllers. Body fields must have the expected types; MongoDB IDs must contain
24 hexadecimal characters, and verification/reset tokens must contain 64 lowercase
hexadecimal characters. Email addresses are trimmed and lowercased.

New passwords require at least 8 characters and at most 72 UTF-8 bytes (bcrypt's
limit). Existing login passwords are not trimmed or subject to the new-password
length limits. Titles allow up to 100 characters, comments and profile bios up to
500. Post category/status values must match the documented enums. Profile dates
use valid `YYYY-MM-DD` dates; an empty string or null clears the date.

Post updates can contain only an uploaded image. Empty updates and blank required
text are rejected. Multipart text validation runs after Multer parses/uploads
the request; route IDs are checked before uploads. List limits must be positive
integers and cursors must be MongoDB IDs. Search `q` is plain text of at most
100 characters; special characters are matched literally, not as a regex.
List pages default to 10 items and accept at most 50.

Image uploads (`profilePic`, `featuredImage`) accept one JPG/JPEG or PNG file up
to 5 MB. Larger files return 413; other file types or unreadable images return
415; extra files or a wrong field name return 400.

## Regression tests

Run `npm test` for the unit tests. They mock database writes and email/image
services and do not require live service credentials.

Run `npm run test:integration` for the integration tests in
`tests/integration/`. They start the real Express app (`src/app.js`) against an
in-memory MongoDB replica set and check Unicode and duplicate slugs, stable
pagination, and concurrent follows, replies, and likes. The first run downloads a
MongoDB binary (cached afterwards); no `.env` is needed.

GitHub Actions (`.github/workflows/ci.yml`) runs both suites on Node 20 and 22
for every push to `main` and every pull request.

## Posts and data consistency

- Slugs keep letters from any language: `ሰላም ዓለም` becomes `ሰላም-ዓለም`.
  Duplicate titles get a short random suffix (`same-title-3fa9c1`).
- A slug is set once, when the post is created. Editing the title keeps it, so
  shared links keep working.
- Follow/unfollow update both users in one transaction. Replies and reply
  deletions update the parent's `replyCount` in the same transaction, and likes
  and dislikes use single atomic updates, so concurrent requests keep counts and
  relationships correct.

## Trending posts

Frontend developers: see [docs/frontend-trending.md](docs/frontend-trending.md).

`GET /api/posts/trending?period=week&limit=10` (public) returns the top published
posts by **score = likes x 1 + shares x 3**. `period` is `day` (24 h), `week`
(7 days, default), `month` (30 days) or `all`; `limit` is 1-50. Each item is a
post, as in `getAllBlogs`, plus `trending: { likes, shares, score }` for the period.

For `day`/`week`/`month`, only likes and shares that **happened** in the window
count, so an older post that goes viral today trends today. This uses the
activity log (`postactivities` collection): one row per like or share, with
its time. The post's `likes` list and `shareCount` remain the totals, and
`period=all` uses them. Rows are removed on unlike, on switching to dislike, and
when the post is deleted, and expire after 90 days. Weights and periods are in
`src/utils/validationRules.js`.

**Trending writers:** `GET /api/users/trending?period=week&limit=10` (public;
login optional) ranks users by likes x 1 + shares x 3 received in the period, plus
posts x 2 published in it (at most 5 posts count, so posting alone can't beat
real engagement). Each item has the public profile (username, full name, bio,
picture, location, follower count), the writer's top post, their stats, and,
for logged-in viewers, `isFollowing` and `isSelf`. If fewer writers are trending than `limit`,
the rest is filled with suggested users (`source: "suggested"`): most followers,
then most complete profile, then newest; verified accounts only, and never the
viewer or people they already follow. Frontend guide:
[docs/frontend-trending-users.md](docs/frontend-trending-users.md).

Self-likes and self-shares never count for trending posts or writers, and
drafts and deleted posts never count. Shares count **once per user per post**,
and never for the post's own author: `POST /api/posts/incrementShare/:postId`
returns `{ shares, counted }`, and `counted` is `false` when you had already
shared the post.

**Existing likes** from before the log was added have no time. Run
`npm run backfill:activity` (dry run: reports only), then
`npm run backfill:activity -- --apply` to create their rows, dated at each
post's creation date. Only posts from the last 90 days are included; rerunning is
safe. Shares from before the change cannot be backfilled, because only their
total was stored; they still count in `period=all`.

## Notifications

Frontend developers: see [docs/frontend-notifications.md](docs/frontend-notifications.md)
for the full integration guide (data shapes, SSE events, React structure).

Users are notified when someone **follows** them, **likes** their post,
**comments** on their post, or **replies** to their comment. Notifications are
stored in MongoDB first and then pushed live to open browser tabs with
Server-Sent Events (SSE), so users who were offline see them on their next visit.

| Endpoint | Purpose |
|---|---|
| `GET /api/notifications` | Your notifications, newest first (`?unread=true` for unread only; cursor pagination) |
| `GET /api/notifications/unread-count` | `{ count }` for the bell |
| `PATCH /api/notifications/:notificationId/read` | Mark one as read (returns the new `unreadCount`) |
| `PATCH /api/notifications/read-all` | Mark all as read |
| `GET /api/notifications/stream` | Live SSE stream (see below) |

**Rules.** Your own actions never notify you. Undoing an action removes its
notification: unfollow, unlike or switching to dislike, deleting a comment (with
its whole reply thread), or deleting a post (all its notifications). Likes and
follows produce at most one notification per person; each comment or reply
produces its own. Only the author of the replied-to comment is notified of a
reply. Notifications expire automatically after 90 days (TTL index). Types are
defined once in `NOTIFICATION_TYPE` (`src/utils/validationRules.js`).

**Live stream.** In the browser:

```js
const source = new EventSource(`${API}/api/notifications/stream`, { withCredentials: true });
source.addEventListener("unread-count", (e) => setBell(JSON.parse(e.data).count));
source.addEventListener("notification", (e) => {
  const { notification, unreadCount } = JSON.parse(e.data); // same shape as the list endpoint
});
```

`unread-count` is sent on connect and whenever the count changes (undo, read,
deletions); `notification` is sent for each new notification. The browser
reconnects automatically. The server sends a heartbeat every 25 seconds, ends
each stream after one hour (the reconnect re-checks the login), hangs up all of
a user's streams when their password is reset, and allows at most 5 streams per
account (`429` beyond that). On `SIGTERM`/`SIGINT` the server closes all streams,
finishes current requests and disconnects from MongoDB.

To watch it work, set `NOTIFY_TRACE=true` in `src/.env`, run `npm run dev`, open
`http://localhost:5000/api/docs/live.html` as the recipient, and act as another
user from Swagger in a different browser or private window. The server log shows
each `[notify]` and `[stream]` step.

**Known limits.** Open streams are tracked in the memory of one server process.
With several instances, add a shared channel (e.g. Redis pub/sub) so every
instance hears every event. Hosting must allow long-lived HTTP connections
(serverless functions usually do not).

## Following feed, saved posts, views and settings

Frontend developers: see [docs/frontend-feeds-saved-settings.md](docs/frontend-feeds-saved-settings.md).

- **Following feed:** `GET /api/posts/following?limit&after` (login) lists published
  posts by people you follow, newest first, in the same shape as `getAllBlogs`.
- **Saved posts:** `POST` / `DELETE /api/posts/save/:postId` save or unsave a
  published post (both are safe to repeat). `GET /api/posts/saved` lists
  `{ savedAt, post }`, most recently saved first, and hides posts that became
  drafts. `GET /api/posts/saved/ids` returns the IDs (up to 1000) for bookmark icons.
  Deleting a post removes its saved entries.
- **Views:** every `GET /api/posts/getPostBySlug/:slug` adds 1 to `views` with
  one atomic update. It does not change `updatedAt`, and drafts are not counted.
- **Change password:** `PUT /api/users/changePassword` `{ currentPassword, newPassword }`.
  A wrong current password returns 400. Other devices are logged out; this one gets a new cookie.
- **Change email:** `POST /api/users/changeEmail` `{ newEmail, password }` sends
  a confirmation link (valid 1 hour) to the new address and a notice to the old one.
  The email changes only when the frontend calls `GET /api/users/confirmEmail/:token`.
  Until then, `GET /api/users/me` shows `pendingEmail`.
- **Delete account:** `DELETE /api/users/me` `{ password }` deletes the user and
  everything they made, in one transaction: posts (with their comments), comments
  and replies (with the replies under them), likes, follows, saved posts,
  notifications and activity rows. `replyCount`, `shareCount` and follower lists
  on other people's content are corrected. Not deleted: images on Cloudinary.
  Limitation: a share is undone only if its activity row still exists, so shares
  older than 90 days, or made before the activity log, stay in that post's `shareCount`.

For tests, `EMAIL_DRY_RUN=true` makes `sendEmail` record emails in memory
(`sentEmails`) instead of sending them. Never set it in production.

## Tags, topic pages and post images

Frontend developers: see [docs/frontend-tags-and-images.md](docs/frontend-tags-and-images.md).

- **Tags:** posts have an optional `tags` list (at most 5, each 1-30 characters).
  `createBlog` and `updateBlog` accept an array, a JSON array string or
  `"react, web-dev"`. The backend normalises tags (`src/utils/tags.js`):
  `"React JS"` becomes `react-js` and `"#Node.js"` becomes `nodejs`. Only
  `a-z`, `0-9` and `-` are kept. Every post response includes `tags`; old posts get `[]`.
- **Topic pages:** `GET /api/posts/getAllBlogs?tag=react` filters by tag, and
  `GET /api/posts/search` also matches an exact tag. `GET /api/tags/:tag` returns
  `{ tag, postCount, followerCount, isFollowing }`.
  `GET /api/tags/popular?period&limit&q` lists the most used tags.
- **Follow a topic:** `POST` / `DELETE /api/tags/:tag/follow` (safe to repeat,
  at most 100 per user) and `GET /api/tags/following`. `followedTags` is also
  in `GET /api/users/me`. The following feed includes posts with followed tags.
- **Post images:** `POST /api/posts/uploadImage` (field `image`) returns
  `{ url, width, height }` for pictures inside a post. Post images (this upload
  and `featuredImage`) go to the Cloudinary folder `weg_blog_posts`. They may be
  JPG, PNG, WebP or GIF, are never cropped (only shrunk to 1600px wide), and
  are delivered with `f_auto,q_auto`. Profile pictures keep their 500x500 square crop.

## Share previews, sitemap, RSS and /@username

Frontend developers: see [docs/frontend-share-seo.md](docs/frontend-share-seo.md).

Link-preview robots (Telegram, WhatsApp, X, ...) and feed readers do not run
JavaScript, so the backend serves ready-made pages for them, at the root (not under `/api`):

| Path | What |
|---|---|
| `GET /share/post/:slug` | HTML with the post's title, summary, cover (1200x630) and link (`og:` and `twitter:` tags). Does not count a view. |
| `GET /share/profile/:username` | The same for a profile |
| `GET /sitemap.xml` | Published posts, their writers' profiles and their topics |
| `GET /rss.xml`, `/rss/tag/:tag`, `/rss/user/:username` | The 20 newest posts (site, topic, writer) |

The frontend's `vercel.json` forwards these from its own domain. Links point to
the frontend routes set in `src/config/site.js` (`/post/:slug`, `/@username`,
`/tag/:tag`). Set `SITE_URL` in `.env` if the domain changes.

Posts accept an optional `summary` (at most 200 characters). Without one, a
summary is made from the start of the content, with the Markdown removed.

**Usernames** must now be 3-30 letters, numbers or `_`, and are unique ignoring
case (409 at registration). `GET /api/users/by-username/:username` (login
optional) returns the same profile as `/api/users/profile/:id`. Older accounts
may have names that break the rule: run `npm run check:usernames` (dry run,
lists them), then `npm run check:usernames -- --apply` to rename them
(`abebe kebede` becomes `abebe_kebede`; on a case clash the oldest account keeps the name).

## Status codes and pagination

Validation/schema/casting failures return 400; invalid login credentials return
401; a correct password for an unverified account returns 403. Missing resources
return 404, unique-key and relationship-state conflicts return 409, and recognized
database connectivity or email-service failures return 503. Unknown errors remain
500. Invalid/expired verification and reset tokens return 400.

Post feeds, drafts, author posts, search, comments, replies, followers, following,
and the connection lists embedded in profiles accept `limit` (default 10, maximum
50) and `after` (a MongoDB ID). Limits outside 1–50 are rejected, not silently capped.
Existing array keys are preserved. Clients must request subsequent pages to obtain
all records; previously unpaginated endpoints now return only the first page.

Responses add `limit`, `nextcursor`, and `hasnextpage`. Use `nextcursor` as `after`
for the next request with the same filters. The final page has `nextcursor: null`.
Ordering is by `_id` descending, except replies which use `_id` ascending. This is
ID order, not an exact guarantee of creation-time order across database clients.

Profile responses use separate `followersPagination` and `followingPagination`
objects. Send the cursor for the desired connection list as `after`; that cursor
filters both embedded lists. Profile statistics and follower/following totals
remain full totals. Comment `count` remains the total number of top-level comments;
post/search `count` is the number of results on the current page. Empty collections
return 200 with empty arrays. Existing relationship ID arrays are still stored on
user documents; this change bounds returned pages, not the stored arrays.
