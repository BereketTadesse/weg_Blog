# Trending posts and shares: frontend integration guide

How the Weg Blog backend ranks trending posts, and what a frontend needs to do
to show a "Trending" section and to share posts correctly.

Everything here matches the backend as implemented and tested
(`tests/integration/trending.test.js`). The JSON examples are real responses
captured from the running app.

---

## 1. How trending works

Each post gets a **score** for a time period:

```
score = (likes in the period × 1) + (shares in the period × 3)
```

A share is worth 3 likes, because sharing shows the post to other people.

The period matters: **only likes and shares that happened inside the period
count**. The backend records the time of every like and share (an activity
log), so:

- `period=week` means "posts that got the most likes and shares **in the last 7
  days**", not "posts created this week".
- An old post that suddenly gets lots of likes today **does** trend today.
- A post that was popular a month ago, but quiet now, drops out of `week`.

| `period` | Counts likes and shares from |
|---|---|
| `day` | the last 24 hours |
| `week` | the last 7 days (**default**) |
| `month` | the last 30 days |
| `all` | all time: the post's total likes and total shares |

Other rules, all handled by the backend:
- Only **published** posts trend. Drafts never appear.
- An **unlike**, or switching from like to dislike, removes that like from the score.
- **Liking or sharing your own post never counts.**
- Each person's **share counts once** per post (see section 4).
- Dislikes don't affect the score.
- Posts with a score of 0 are not included, so the list can be shorter than
  `limit`, or empty.
- Ties: the newer post comes first.

---

## 2. The endpoint

```
GET /api/posts/trending?period=week&limit=10
```

- **Public:** no login needed. It works for visitors. Sending the cookie
  (`credentials: "include"`) is harmless but not required.
- `period`: `day`, `week`, `month` or `all`. Optional, default `week`.
- `limit`: 1–50. Optional, default `10`.
- **Not paginated.** It returns the top `limit` posts. There is no `nextcursor`,
  because scores change all the time and pages would repeat or skip posts. If you
  want more, ask for a bigger `limit` (max 50).

### Response (real example)

```json
{
  "success": true,
  "period": "week",
  "since": "2026-12-10T10:57:24.873Z",
  "count": 1,
  "data": [
    {
      "_id": "6b23c014f1df32f7e642d604",
      "id": "6b23c014f1df32f7e642d604",
      "title": "Getting started with Node.js",
      "slug": "getting-started-with-node-js",
      "content": "Body text",
      "featuredImage": "https://via.placeholder.com/1200x600?text=No+Image+Provided",
      "category": "Other",
      "status": "published",
      "author": {
        "_id": "6b23c014f1df32f7e642d5ff",
        "id": "6b23c014f1df32f7e642d5ff",
        "username": "user1",
        "profileDetail": { "profilePic": "default-avatar.png" },
        "followersCount": 0,
        "followingCount": 0
      },
      "likes": ["6b23c014f1df32f7e642d601"],
      "dislikes": [],
      "shareCount": 1,
      "views": 0,
      "createdAt": "2026-12-17T10:57:24.840Z",
      "updatedAt": "2026-12-17T10:57:24.863Z",
      "__v": 0,
      "trending": { "likes": 1, "shares": 1, "score": 4 }
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `period` | The period used (the default `week` if you didn't send one) |
| `since` | Start of the period (ISO date). `null` for `period=all` |
| `count` | Number of posts returned |
| `data` | The posts, **best first**. The array order *is* the ranking: item 0 is #1 |

Each item in `data` is a **normal post object**: the same shape as the items of
`GET /api/posts/getAllBlogs`, so existing post-card components can render it.
It has one extra field:

| Field | Meaning |
|---|---|
| `trending.likes` | Likes **in this period** |
| `trending.shares` | Shares **in this period** |
| `trending.score` | `likes × 1 + shares × 3` for this period |

### ⚠️ Two different "likes" numbers

| | Meaning | Use it for |
|---|---|---|
| `post.likes.length` | **All-time** total likes | The normal like counter on the card |
| `post.trending.likes` | Likes **in the selected period** | Trending badges, e.g. "🔥 24 likes this week" |

The same goes for shares: `post.shareCount` (all time) vs
`post.trending.shares` (this period). Don't mix them up. For `period=all` they
are equal.

### Notes on the post fields
- `content` is the **full** post body. For a trending card, show a short preview
  (strip formatting and cut it to about 150 characters) rather than the whole text.
- `author.profileDetail.profilePic` can be `"default-avatar.png"`, which is not
  a URL. Show a fallback avatar when the value doesn't start with `http`.
- Ignore `author.followersCount` and `author.followingCount` here: they are
  always `0`, because the follower lists are not loaded.
- `views` is always `0` (nothing counts views yet). Don't display it.
- Link to the post with its `slug`. Slugs can contain non-Latin letters (e.g.
  Amharic): wrap them in `encodeURIComponent(slug)` when building a **backend**
  URL (`/api/posts/getPostBySlug/${encodeURIComponent(slug)}`). React Router
  links handle encoding themselves.

### Errors
```json
{ "success": false, "message": "period must be one of: day, week, month, all" }
```
`400` for an unknown `period`, or a `limit` outside 1–50. Sending the same
parameter twice (`?period=week&period=day`) is also a 400.

### TypeScript types
```ts
export type TrendingPeriod = "day" | "week" | "month" | "all";

export interface TrendingStats {
  likes: number;   // in the period
  shares: number;  // in the period
  score: number;   // likes * 1 + shares * 3
}

// Post = the same post type the app already uses for getAllBlogs items.
export type TrendingPost = Post & { trending: TrendingStats };

export interface TrendingResponse {
  success: true;
  period: TrendingPeriod;
  since: string | null;
  count: number;
  data: TrendingPost[];
}
```

---

## 3. Showing it in the UI

### Fetching (TanStack Query example)
```ts
export function useTrending(period: TrendingPeriod = "week", limit = 10) {
  return useQuery({
    queryKey: ["posts", "trending", period, limit],
    queryFn: async () => {
      const res = await fetch(`${import.meta.env.VITE_API_URL}/api/posts/trending?period=${period}&limit=${limit}`);
      if (!res.ok) throw new Error((await res.json()).message);
      return (await res.json()) as TrendingResponse;
    },
    staleTime: 60_000, // trending doesn't need to be newer than a minute
  });
}
```

Use `staleTime` (about 60 seconds) so switching pages doesn't re-download
trending every time. Trending is a ranking, not live data.

### UI ideas
- **Tabs or a dropdown:** Today / This week / This month / All time, mapped to
  `day` / `week` / `month` / `all`. Default to "This week".
- **Rank numbers:** `#1`, `#2`, … from the array index.
- **A small stats line from `trending`**, for example `🔥 24 likes · 5 shares this week`.
  For `period=all` say "all time" instead of "this week".
- **An empty state:** `data` can be empty, for example on a quiet day. Show
  "Nothing trending yet today. Check back later" or switch to a longer period.
  Don't show an error.
- **A compact list** (title, author and score) for a sidebar widget, and full
  post cards for a "Trending" page.

### Refreshing after the user acts
After the user likes or shares a post, trending may change. Invalidate it:
```ts
queryClient.invalidateQueries({ queryKey: ["posts", "trending"] });
```
That isn't required; `staleTime` refreshes it within a minute anyway.

---

## 4. Shares: what changed for the share button

```
POST /api/posts/incrementShare/:postId      (login required: send credentials)
```

**Each user's share of a post counts once.** Real responses:

First share:
```json
{ "success": true, "shares": 1, "counted": true }
```
The same user shares the same post again:
```json
{ "success": true, "shares": 1, "counted": false }
```

| Field | Meaning |
|---|---|
| `shares` | The post's total share count after this request: show it on the share counter |
| `counted` | `true`: this share was new and counted. `false`: this user had already shared this post, **or it's their own post** (authors' own shares never count), so nothing changed |

Both are `200`. A repeat is **not an error**: still let the user share (copy the
link, open the share sheet). Just update the counter from `shares`. Optionally,
show "You've already shared this" when `counted` is `false`.

Errors: `401` when not logged in, `404` when the post doesn't exist.

### Recommended share flow
```ts
async function sharePost(post: Post) {
  const url = `${window.location.origin}/post/${post.slug}`; // the frontend's own post route

  // 1. Do the actual sharing (Web Share API on phones, clipboard elsewhere).
  if (navigator.share) await navigator.share({ title: post.title, url }).catch(() => {});
  else await navigator.clipboard.writeText(url);

  // 2. Tell the backend, if logged in. Update the counter from the response.
  const res = await fetch(`${API_URL}/api/posts/incrementShare/${post._id}`, {
    method: "POST",
    credentials: "include",
  });
  if (res.ok) {
    const { shares } = await res.json();
    updateShareCount(post._id, shares);
  }
}
```
Visitors who aren't logged in can still share the link. The backend just
doesn't count it (it returns 401), so skip step 2 for them.

Note: `navigator.share()` rejects if the user closes the share sheet. Decide
whether a cancelled share should still be counted. The example above counts it.

---

## 5. Likes: nothing changes in the frontend

Liking, unliking and disliking work exactly as before (`toggleLike` and
`toggleDislike`). The backend records their timing for trending automatically.
The only frontend step is the optional trending refresh from section 3.

---

## 6. Testing the integration

1. Start the backend with `npm run dev`.
2. Log in to the frontend as a few different users. Use different browsers or
   private windows: cookies are per browser.
3. Like and share some posts. Each share by the same user should leave the
   counter unchanged after the first time.
4. Open the trending section:
   - The post with the most likes and shares this week is first.
   - One share puts a post above a post with two likes (3 > 2).
   - Unliking a post lowers its score, or removes it from the list.
   - Drafts never appear.
5. Compare with Swagger at `http://localhost:5000/api/docs`, under
   **Posts → GET /api/posts/trending**.

If trending shows nothing for `week` but `all` has posts, that's expected for
older data: likes from before this feature have no time, so they only count in
`all` until the backend's one-time backfill (`npm run backfill:activity`) has
been run.
