# Tags, topic pages and post images: backend answer to "Writing quality"

This answers the frontend's "Writing quality: what the frontend needs from the
backend" document. **Everything on its checklist is built**, including item 5
(followed topics in the Following feed). Where the backend differs from the
request, the section says so in a **Differences** line. The main ones:
upload errors use 413/415 instead of 400, there is no rate limit and no cache, and
tags keep only `a-z`, `0-9` and `-`.

Tested in `tests/integration/tags.test.js` and `tests/tags.test.js`.

---

## 0. Kept as requested

- `content` is stored exactly as sent: no trimming, stripping or escaping
  (tested with leading spaces and blank lines).
- No new endpoint for drafts or autosave.

---

## 1. Image upload for post bodies

```
POST /api/posts/uploadImage        (login required)
Content-Type: multipart/form-data
field: image  (one file)
```

**201**

```json
{
  "success": true,
  "url": "https://res.cloudinary.com/<cloud>/image/upload/f_auto,q_auto/v1/weg_blog_posts/abc123",
  "width": 1600,
  "height": 900
}
```

- `width` and `height` are the size of the **stored** image (after shrinking),
  so use them for the aspect ratio. In rare cases they are `null`; handle that.
- Accepted: **JPG, PNG, WebP, GIF**, up to **5 MB**. Images are **never
  cropped**: wider than 1600px is scaled down, smaller images are untouched.
- The URL contains `f_auto,q_auto`, so Cloudinary sends WebP/AVIF to browsers
  that support it. It is a permanent public URL.

| Status | When |
|---|---|
| 400 | no file in the `image` field (`Choose an image to upload in the "image" field`), or the file was sent in another field |
| 401 | not logged in |
| **413** | file larger than 5 MB |
| **415** | not a JPG, PNG, WebP or GIF, or the file is not a readable image |

**Differences:** too large returns **413** and the wrong type returns **415**
(not 400), the same as the existing `featuredImage` and profile-picture uploads.
So check `status >= 400` and show `message`. **No rate limit** yet (the 429 was
optional).

**`featuredImage` uses this storage too** (on `createBlog` / `updateBlog`). You
were right that it was being cropped to a 500x500 square. New featured images
are no longer cropped and may also be WebP or GIF. Images uploaded **before**
this change stay cropped; re-upload to fix one. Profile pictures still use the
square crop.

---

## 2. Tags on posts

### Create / update

`POST /api/posts/createBlog` and `PUT /api/posts/updateBlog/:postId` accept an
optional `tags` field in any of these forms:

```
tags: ["react","web-dev","hooks"]      (JSON string, from multipart forms)
tags: react, web-dev, hooks             (comma-separated string)
tags: ["react", "web-dev"]              (a real array, in JSON requests)
```

On update: sending `tags` **replaces** the list, `[]` or `""` removes all tags,
and leaving it out keeps them. Sending only `tags` is a valid update.

### Normalisation (done by the backend, as specified)

trim and lowercase → spaces and underscores become `-` → remove anything not
`a-z`, `0-9` or `-` → collapse repeated `-` and trim `-` at the ends → drop empty
tags and duplicates → at most **5 tags**, each **1-30 characters**, otherwise 400:

```json
{ "success": false, "message": "Tags must be 1-30 characters, at most 5 per post" }
```

`"React JS"` → `react-js`, `"#Node.js"` → `nodejs`, `"  AI  "` → `ai`,
`"web_dev"` → `web-dev`, `"C++"` → `c`.

Note: a tag written only in other alphabets, for example Amharic `ቡና`, becomes
empty and is **dropped**. This follows the rule above. Tell the backend if
Amharic tags should be allowed; it is a small change.

### Response

Every endpoint that returns posts includes `tags`. Posts created before tags
existed return `"tags": []`, so your fallback to `category` works.

```json
{ "_id": "…", "title": "…", "category": "Coding", "tags": ["react", "hooks"], "…": "…" }
```

### Search

`GET /api/posts/search?q=React JS` now also matches posts tagged `react-js`
(`q` is normalised, then matched exactly against tags), in addition to the
existing title, content and category search.

---

## 3. Topic pages

### Posts with a tag

```
GET /api/posts/getAllBlogs?tag=react&limit=10&after=<cursor>
```

Same endpoint and response as today. Published posts only, newest first. `tag`
is normalised (`?tag=React_JS` equals `?tag=react-js`). No matches gives
`data: []`. A tag that normalises to nothing (`?tag=!!!`) gives 400.

### Tag info (page header)

```
GET /api/tags/:tag            (login optional)
```

```json
{ "success": true, "data": { "tag": "react", "postCount": 42, "followerCount": 120, "isFollowing": false } }
```

Unused tags return 200 with `postCount: 0`. `isFollowing` is `false` when not
logged in. **Use `data.tag` from the response** as the canonical name (for
example `/tag/React%20JS` returns `"tag": "react-js"`), and redirect to it if
you want clean URLs.

### Popular tags

```
GET /api/tags/popular?limit=20&period=week&q=re      (no login)
```

```json
{ "success": true, "period": "week", "data": [ { "tag": "react", "postCount": 42 }, { "tag": "redux", "postCount": 7 } ] }
```

- `period`: `day | week | month | all` (default `all`). It counts posts
  **created** in that window. Other values give 400.
- `limit`: 1-50 (default 20).
- `q` (optional): tags that **start with** `q` (normalised), for editor
  autocomplete. Debounce it (around 200 ms).
- Published posts only. Ties are sorted alphabetically.

**Difference:** results are not cached yet, so each call is a fresh database
query. This is fine at the current size.

---

## 4. Follow a topic

| Action | Request | Response |
|---|---|---|
| Follow | `POST /api/tags/:tag/follow` | `{ "success": true, "tag": "react", "isFollowing": true, "followerCount": 121 }` |
| Unfollow | `DELETE /api/tags/:tag/follow` | `{ "success": true, "tag": "react", "isFollowing": false, "followerCount": 120 }` |
| My topics | `GET /api/tags/following` | `{ "success": true, "data": ["react", "ai"] }` |

- All require login (401 otherwise).
- Both actions are safe to repeat (always 200). `:tag` is normalised; an
  unusable tag gives 400.
- At most **100** followed topics. One more gives 400 with
  `"You can follow at most 100 topics"`. Following one you already follow is
  still 200.
- `GET /api/users/me` now includes `user.followedTags`.

---

## 5. Followed topics in the Following feed (done)

`GET /api/posts/following` now returns published posts that are **by people you
follow or have a tag you follow**: newest first, each post once, with the same
response and pagination. After a topic follow or unfollow, refetch the feed.

---

## Checklist

- [x] `POST /api/posts/uploadImage` with non-cropping post-image storage (also used for `featuredImage`)
- [x] `tags` on Post with normalisation and the 5-tag limit; accepted by create/update; returned everywhere
- [x] search matches tags
- [x] `?tag=` filter on `GET /api/posts/getAllBlogs`
- [x] `GET /api/tags/:tag`
- [x] `GET /api/tags/popular` (with `q` prefix)
- [x] `followedTags` on User; `POST` / `DELETE /api/tags/:tag/follow`; `GET /api/tags/following`; `followedTags` in `/api/users/me`
- [x] followed tags in `GET /api/posts/following`
- [ ] not done: upload rate limit (429), popular-tags cache, Amharic tags

All endpoints are in Swagger UI at `/api/docs` (new **Tags** section).
