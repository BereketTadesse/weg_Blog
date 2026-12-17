# Trending writers: frontend integration guide

How the Weg Blog backend ranks trending **writers** (users), and what a frontend
needs to do to show a "Trending writers" section with profiles and Follow
buttons.

Everything here matches the backend as implemented and tested
(`tests/integration/trending.test.js`). The JSON examples are real responses
captured from the running app. For trending **posts**, see
`docs/frontend-trending.md`.

---

## 1. How writers are ranked

Each writer gets a score for a time period:

```
score = likes their posts received × 1
      + shares their posts received × 3
      + posts they published × 2      (at most 5 posts counted)
```

| `period` | Counts |
|---|---|
| `day` | likes and shares **received** in the last 24 hours, and posts **published** in them |
| `week` | the same for the last 7 days (**default**) |
| `month` | the same for the last 30 days |
| `all` | all-time totals |

Rules, all handled by the backend:
- **Posting a lot is capped.** Only 5 posts per period count (max 10 points), so
  20 empty posts can't beat a writer whose post people actually like.
- **Self-likes and self-shares never count.** Liking or sharing your own post
  doesn't raise your score (or the post's).
- **Drafts and deleted posts never count**, neither as posts nor for their likes.
- **The list is never empty.** If fewer writers are trending than `limit`
  (for example on a new site, or on a quiet day), the remaining slots are
  filled with **suggested users** (see section 1b). Every item says which kind it
  is in `source`.

### 1b. Suggested users (filling the empty slots)

Trending writers always come first. Then, up to `limit`, the backend adds
suggested users, best first:
1. most followers,
2. then the most complete profile (full name, bio, real picture),
3. then the newest account.

Suggested users are never: unverified accounts, the logged-in user themself,
people the logged-in user already follows, or anyone already in the trending
part. So for a logged-in user, the suggestions work as "people you might want to
follow". Suggested users have `trending: null` and `topPost: null`.

---

## 2. The endpoint

```
GET /api/users/trending?period=week&limit=10
```

- **Public:** visitors can see it without logging in.
- **Login is optional but useful:** send the login cookie
  (`credentials: "include"` / `withCredentials: true`) so each writer includes
  `isFollowing` and `isSelf` for the current user. Without the cookie these are
  `null` and `false`. An expired or invalid cookie is treated as a visitor,
  **never** a 401.
- `period`: `day`, `week`, `month` or `all`. Optional, default `week`.
- `limit`: 1–50. Optional, default `10`.
- **Not paginated:** it returns the top `limit` writers.

### Response when logged in (real example)
```json
{
  "success": true,
  "period": "week",
  "since": "2026-12-10T11:23:52.334Z",
  "loggedIn": true,
  "count": 2,
  "trendingCount": 1,
  "suggestedCount": 1,
  "data": [
    {
      "source": "trending",
      "user": {
        "_id": "6b23c647539c345451099263",
        "id": "6b23c647539c345451099263",
        "username": "abebe",
        "profileDetail": {
          "fullName": "Abebe Kebede",
          "bio": "I write about Node.js",
          "profilePic": "default-avatar.png",
          "location": "Addis Ababa"
        },
        "followersCount": 1
      },
      "topPost": {
        "_id": "6b23c648539c34545109926b",
        "title": "Getting started with Node.js",
        "slug": "getting-started-with-node-js"
      },
      "trending": { "posts": 1, "likes": 1, "shares": 1, "score": 6 },
      "isFollowing": true,
      "isSelf": false
    },
    {
      "source": "suggested",
      "user": {
        "_id": "6b23c647539c345451099265",
        "id": "6b23c647539c345451099265",
        "username": "sara",
        "profileDetail": { "fullName": "", "bio": "", "profilePic": "default-avatar.png" },
        "followersCount": 0
      },
      "topPost": null,
      "trending": null,
      "isFollowing": false,
      "isSelf": false
    }
  ]
}
```

### The same request as a visitor
Identical, except `"loggedIn": false`, and every writer has
`"isFollowing": null` and `"isSelf": false`.

### Fields

| Field | Meaning |
|---|---|
| `period`, `since` | The period used and its start (`since` is `null` for `all`) |
| `loggedIn` | Whether the backend recognized a login. Use it to decide how Follow buttons behave |
| `count` | Number of users returned (trending + suggested; at most `limit`) |
| `trendingCount` / `suggestedCount` | How many of each. If `trendingCount` is 0, you might title the section "Writers to follow" instead of "Trending" |
| `data` | Trending writers first (best first), then suggested users |

Each writer:

| Field | Meaning | Notes |
|---|---|---|
| `source` | `"trending"` or `"suggested"` | Show 🔥 stats for trending, a small "Suggested" label for the others. Don't call suggested users "trending" |
| `user._id` / `user.id` | User ID (the same value) | Use it for profile links and follow requests |
| `user.username` | Username | Always present |
| `user.profileDetail.fullName` | Full name | Can be `""` (empty) if never set: show `username` instead |
| `user.profileDetail.bio` | Short bio (max 500 characters) | Can be `""`: hide the bio line then |
| `user.profileDetail.profilePic` | Picture URL | Can be `"default-avatar.png"`, which is **not a URL**: show a fallback avatar when it doesn't start with `http` |
| `user.profileDetail.location` | Location | **May be missing** entirely if never set |
| `user.followersCount` | Number of followers | A real count (not the always-0 one that some other endpoints show) |
| `topPost` | `{ _id, title, slug }` or `null` | The writer's best post in the period (or newest, if none was liked). Link it with `slug`. Always `null` for suggested users |
| `trending` | Stats object, or `null` | `null` for suggested users: check `source` (or `trending !== null`) before reading it |
| `trending.posts` | Posts published in the period | The real number; the score counts at most 5 |
| `trending.likes` / `trending.shares` | Received in the period | Not counting their own |
| `trending.score` | The ranking score | |
| `isFollowing` | `true` / `false` when logged in, `null` for visitors | Drives the Follow button |
| `isSelf` | `true` if this writer is the logged-in user | Hide the Follow button for yourself |

Privacy: the backend sends only these public fields: never email, birth date,
or follower lists. Don't expect more.

### Errors
```json
{ "success": false, "message": "period must be one of: day, week, month, all" }
```
`400` for an unknown `period`, or a `limit` outside 1–50.

### TypeScript types
```ts
export type TrendingPeriod = "day" | "week" | "month" | "all";

export interface TrendingWriter {
  source: "trending" | "suggested";
  user: {
    _id: string;
    id: string;
    username: string;
    profileDetail: { fullName?: string; bio?: string; profilePic?: string; location?: string };
    followersCount: number;
  };
  topPost: { _id: string; title: string; slug: string } | null;        // null for suggested
  trending: { posts: number; likes: number; shares: number; score: number } | null; // null for suggested
  isFollowing: boolean | null; // null = not logged in
  isSelf: boolean;
}

export interface TrendingWritersResponse {
  success: true;
  period: TrendingPeriod;
  since: string | null;
  loggedIn: boolean;
  count: number;
  trendingCount: number;
  suggestedCount: number;
  data: TrendingWriter[];
}
```

---

## 3. Showing it in the UI

### Fetching
```ts
export function useTrendingWriters(period: TrendingPeriod = "week", limit = 10) {
  return useQuery({
    queryKey: ["users", "trending", period, limit],
    queryFn: async () => {
      const res = await fetch(
        `${import.meta.env.VITE_API_URL}/api/users/trending?period=${period}&limit=${limit}`,
        { credentials: "include" }, // so isFollowing / isSelf are filled in
      );
      if (!res.ok) throw new Error((await res.json()).message);
      return (await res.json()) as TrendingWritersResponse;
    },
    staleTime: 60_000,
  });
}
```
Include the user's login state in the query key (or invalidate this query on
login and logout), because the response changes when the user logs in.

### A writer card
- Avatar (`profilePic`, with a fallback), **full name** (or `username` if
  `fullName` is empty), `@username`, and the **bio** (one or two lines,
  truncated).
- Optional: location, "120 followers", and "Known for: *topPost.title*" linking
  to the post.
- For `source: "trending"`: stats, e.g. `🔥 45 likes · 4 shares · 3 posts this week`,
  and a rank number (#1, #2, …).
- For `source: "suggested"`: no stats and no rank. Show a small "Suggested"
  label instead, or put them under a "More writers to follow" sub-heading.
- The whole card links to the writer's profile page (the frontend's own route,
  using `user._id`).

### The Follow button

| Response values | Button |
|---|---|
| `isSelf: true` | No button (it's you) |
| `isFollowing: true` | "Following" (click → unfollow) |
| `isFollowing: false` | "Follow" (click → follow) |
| `isFollowing: null` (visitor) | "Follow" that sends the user to login |

Follow and unfollow use the existing endpoints (login required):
```
POST /api/users/follow/:userId     → 200 "User followed successfully"
POST /api/users/unfollow/:userId   → 200 "User unfollowed successfully"
```
Both return `409` if already in that state (treat it as success: the state is
what you wanted), `404` if the user doesn't exist, and `400` for yourself.

After a click, update the card right away (flip `isFollowing`, and add or
subtract 1 from `followersCount`), then invalidate `["users", "trending"]` and
any following/followers queries. Following someone also sends them a "follow"
notification.

### Other UI ideas
- Tabs: Today / This week / This month / All time.
- The list is only empty if the site has no other verified users at all. Still
  handle `data: []` gracefully.
- A compact sidebar widget (top 5) and a full "Trending writers" page.

---

## 4. Related change: sharing your own post

`POST /api/posts/incrementShare/:postId` no longer counts the **author's own**
share. The author can still share (show the share sheet, copy the link), but
the response is:
```json
{ "success": true, "shares": 1, "counted": false }
```
`shares` is the unchanged total. Treat it like any other share response: update
the counter from `shares`.

---

## 5. Testing the integration

1. Start the backend with `npm run dev`.
2. Use a few accounts in different browsers or private windows. Give one a full
   name and bio (Profile page, or Swagger `PUT /api/users/updateProfile`).
3. Writer A publishes a post; users B and C like it; B shares it.
4. Open Trending writers: A is listed with full name, bio, picture,
   `likes: 2, shares: 1, posts: 1`.
5. As B: A's button says "Following" if B follows A, otherwise "Follow". As A:
   no button on A's own card. Logged out: the button sends you to login.
6. A likes their own post: A's score does **not** change.
7. On a quiet period (e.g. `period=day` with no activity) the list is still
   full: every item has `source: "suggested"`. Logged in, you never see yourself
   or people you already follow among the suggestions.
7. Compare with Swagger: **Users → GET /api/users/trending**.

Writers whose likes all came before the activity log existed only appear under
`period=all` until the backend's one-time backfill
(`npm run backfill:activity -- --apply`) has been run.
