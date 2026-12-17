# Following feed, saved posts, view counts and settings: frontend integration guide

What the Weg Blog backend offers for four frontend features, and how to use it:

1. a **Following** tab: posts only from people you follow
2. **Save for later**: the bookmark button and a "Saved" page
3. **View counts** on posts
4. a **Settings** page: change password, change email, delete account

Everything here matches the backend as implemented and tested
(`tests/integration/features.test.js`). The JSON examples are real responses
captured from the running app.

All requests use the login cookie, so send them with `credentials: "include"`
(fetch) or `withCredentials: true` (axios), as for the rest of the API.

---

## 1. Following feed

```
GET /api/posts/following?limit=10&after=<cursor>      (login required)
```

Published posts by people the logged-in user follows, **newest first**. Drafts
are never included. If the user follows nobody, `data` is `[]`: show an empty
state such as "Follow writers to see their posts here".

Each item has the **same shape as `GET /api/posts/getAllBlogs`**, so the existing
post card works unchanged. Pagination is the usual cursor pagination: pass
`nextcursor` as `after` to load the next page, and stop when `hasnextpage` is `false`.

```json
{
  "success": true,
  "data": [
    {
      "_id": "6b23cde3cd72c4702bf8c722",
      "title": "Hello feed",
      "content": "Body text",
      "featuredImage": "https://via.placeholder.com/1200x600?text=No+Image+Provided",
      "author": {
        "_id": "6b23cde3cd72c4702bf8c719",
        "username": "user2",
        "profileDetail": { "profilePic": "default-avatar.png" }
      },
      "category": "Other",
      "likes": [],
      "dislikes": [],
      "status": "published",
      "views": 0,
      "shareCount": 0,
      "slug": "hello-feed",
      "createdAt": "2026-12-17T11:56:20.006Z",
      "updatedAt": "2026-12-17T11:56:20.006Z",
      "__v": 0,
      "commentsCount": 0
    }
  ],
  "limit": 1,
  "nextcursor": null,
  "hasnextpage": false
}
```

After the user follows or unfollows someone, refetch (or invalidate) the feed.

---

## 2. Saved posts

| Action | Request | Response |
|---|---|---|
| Save | `POST /api/posts/save/:postId` | `{ "success": true, "saved": true }` |
| Unsave | `DELETE /api/posts/save/:postId` | `{ "success": true, "saved": false }` |
| Saved page | `GET /api/posts/saved?limit=10&after=<cursor>` | list, see below |
| Which are saved? | `GET /api/posts/saved/ids` | `{ "success": true, "ids": ["6b23..."] }` |

All need login (401 without it).

- **Save and unsave are safe to repeat.** Saving twice still gives one saved
  entry, and unsaving something that isn't saved still returns 200. This makes
  optimistic UI easy: flip the icon first, then send the request, and flip it
  back only if the request fails.
- Only **published** posts can be saved: a draft or deleted post returns 404.
  An invalid ID returns 400.

### Filling in the bookmark icons

Call `GET /api/posts/saved/ids` once after login (it returns up to the 1000 most
recent IDs). Keep them in a `Set`, and on every post card show a filled bookmark
when `savedIds.has(post._id)`. Update the set after each save or unsave.

```js
const { ids } = await fetch(`${API}/api/posts/saved/ids`, { credentials: "include" }).then((r) => r.json());
const savedIds = new Set(ids);

async function toggleSave(postId) {
  const saving = !savedIds.has(postId);
  saving ? savedIds.add(postId) : savedIds.delete(postId);      // optimistic
  const res = await fetch(`${API}/api/posts/save/${postId}`, {
    method: saving ? "POST" : "DELETE",
    credentials: "include",
  });
  if (!res.ok) saving ? savedIds.delete(postId) : savedIds.add(postId); // undo
}
```

### The Saved page

`GET /api/posts/saved` returns `{ savedAt, post }` items, **most recently saved
first**. `post` has the same shape as a feed item.

```json
{
  "success": true,
  "data": [
    {
      "savedAt": "2026-12-17T11:56:20.079Z",
      "post": {
        "_id": "6b23cde3cd72c4702bf8c722",
        "title": "Hello feed",
        "author": { "_id": "6b23cde3cd72c4702bf8c719", "username": "user2", "profileDetail": { "profilePic": "default-avatar.png" } },
        "slug": "hello-feed",
        "views": 0,
        "commentsCount": 0,
        "...": "same fields as the feed"
      }
    }
  ],
  "limit": 1,
  "nextcursor": null,
  "hasnextpage": false
}
```

- If a saved post's author turns it back into a draft, it is **hidden** from this
  list (it reappears if published again). So a page can contain **fewer than
  `limit` items** even when `hasnextpage` is `true`. Keep loading with
  `nextcursor`; don't treat a short page as the end.
- If the author deletes the post, the saved entry is deleted too.

---

## 3. View counts

Every post already has a `views` number (on cards, in lists, and on the post page).

**Each call to `GET /api/posts/getPostBySlug/:slug` adds 1 view**, and the
response already includes the new number. Nothing else counts as a view: lists,
the feed, trending and saved don't. Drafts are never counted.

Because every page load counts, **avoid fetching the post page twice**:

- **React StrictMode** (development only) runs effects twice, so each visit
  counts 2 views in development. Production is not affected.
- **React Query / SWR** refetch when the window regains focus. Turn that off for
  the post page, or every tab switch counts a view:

```js
useQuery({
  queryKey: ["post", slug],
  queryFn: () => fetchPostBySlug(slug),
  refetchOnWindowFocus: false,
  staleTime: 5 * 60 * 1000,
});
```

- After a like or comment on the post page, update the local data (or refetch
  only the part that changed) instead of calling `getPostBySlug` again.

---

## 4. Settings page

Every settings action asks for the user's **current password**. A wrong password
returns **400** with `"message": "Current password is incorrect"`. It is
deliberately **not 401**, so your "logged out, redirect to login" handling won't
fire: show the message next to the password field.

Error responses always have this shape:

```json
{ "success": false, "message": "Current password is incorrect" }
```

### 4.1 Change password

```
PUT /api/users/changePassword
{ "currentPassword": "...", "newPassword": "..." }
```

| Status | Meaning |
|---|---|
| 200 | `{ "success": true, "message": "Password changed. Other devices have been logged out." }` |
| 400 | wrong current password; new password the same as the current one; new password shorter than 8 characters or longer than 72 bytes |
| 409 | the password was changed by another request at the same moment; try again |

After a 200:
- **This browser stays logged in.** The response sets a new login cookie
  automatically, so you don't need to do anything.
- **All other devices are logged out** (their next request gets 401).
- The live notification stream (`/api/notifications/stream`) is closed, in this
  tab too. `EventSource` reconnects by itself and now uses the new cookie.
  If your code closes the `EventSource` on error, open it again here.
- Any password-reset link the user requested earlier stops working.

### 4.2 Change email (two steps)

The email changes **only after the user clicks a link sent to the new address**,
so a typo can never lock someone out.

**Step 1.** On the Settings page:

```
POST /api/users/changeEmail
{ "newEmail": "new@example.com", "password": "..." }
```

| Status | Meaning |
|---|---|
| 200 | `{ "success": true, "message": "We sent a confirmation link to new@example.com. Your email changes after you click it.", "pendingEmail": "new@example.com" }` |
| 400 | wrong password; not a valid email; the same as the current email |
| 409 | another account already uses this email |
| 503 | the email could not be sent; nothing changed, so the user can try again |

The backend emails a **confirmation link to the new address** (valid **1 hour**)
and a short **notice to the old address**. Until the link is clicked:
- the user still logs in with the **old** email;
- `GET /api/users/me` returns `user.email` (old) **and** `user.pendingEmail`
  (new). Show something like "Waiting for confirmation of new@example.com";
- sending step 1 again (for example "Resend") replaces the earlier link: only
  the newest link works.

**Step 2.** The link opens a frontend page:

```
https://weg-blog-nine.vercel.app/confirm-email/<token>
```

**The frontend must add this route** (`/confirm-email/:token`). It works like
the existing `/verify/:token` page. On load, call:

```
GET /api/users/confirmEmail/<token>          (no login needed)
```

| Status | Meaning | Show |
|---|---|---|
| 200 | `{ "success": true, "message": "Email changed successfully", "email": "new@example.com" }` | "Your email is now new@example.com". If the user is logged in, refetch `/api/users/me` |
| 400 | link expired, already used, or replaced by a newer one | "This link is no longer valid. Request a new one in Settings." |
| 409 | someone else registered this email in the meantime | "This email is now used by another account." |

Call it **once** (watch out for StrictMode double effects here too): the second
call gets 400 because the link was used up. The user stays logged in after the
change; their next login uses the new email.

### 4.3 Delete account

```
DELETE /api/users/me
{ "password": "..." }
```

Send the password as the **JSON body** of the DELETE request:

```js
await fetch(`${API}/api/users/me`, {
  method: "DELETE",
  credentials: "include",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ password }),
});
```

(With axios: `axios.delete(url, { data: { password }, withCredentials: true })`.)

| Status | Meaning |
|---|---|
| 200 | `{ "success": true, "message": "Your account and all its data were deleted." }` |
| 400 | wrong password; nothing was deleted |

**This cannot be undone.** Show a confirmation dialog first (for example, ask
the user to type their username or "DELETE", plus their password).

What is deleted, all at once (either everything or, on an error, nothing):
- the account;
- their posts, and all comments on those posts;
- their comments and replies elsewhere, with the replies under them;
- their likes, dislikes, shares, follows (both directions) and saved posts;
- notifications sent to them, sent by them, or about their deleted content.

Other people's counts are corrected (reply counts, share counts, follower lists),
and their notification bells update live.

After a 200, the login cookie is already cleared. Clear your client state
(user, saved IDs, cached queries), close the notification `EventSource`, and
navigate to the home page or a "Your account was deleted" page.

---

## 5. Quick reference

| Feature | Method and path | Login |
|---|---|---|
| Following feed | `GET /api/posts/following?limit&after` | yes |
| Save a post | `POST /api/posts/save/:postId` | yes |
| Unsave a post | `DELETE /api/posts/save/:postId` | yes |
| Saved posts page | `GET /api/posts/saved?limit&after` | yes |
| Saved post IDs | `GET /api/posts/saved/ids` | yes |
| Open a post (+1 view) | `GET /api/posts/getPostBySlug/:slug` | no |
| Change password | `PUT /api/users/changePassword` | yes |
| Change email (step 1) | `POST /api/users/changeEmail` | yes |
| Confirm email (step 2) | `GET /api/users/confirmEmail/:token` | no |
| Delete account | `DELETE /api/users/me` | yes |

New frontend route needed: **`/confirm-email/:token`** (section 4.2).

All endpoints are also in Swagger UI at `/api/docs`.
