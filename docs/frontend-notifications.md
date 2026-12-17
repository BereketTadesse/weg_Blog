# Notifications: frontend integration guide

How the Weg Blog backend's notification system works, and what a frontend must
do to show notifications: a bell with an unread count, a notification list, and
live updates with no page refresh.

Everything here matches the backend as implemented and tested
(`tests/integration/notifications.test.js`). A working minimal client, in plain
JavaScript, is at `src/docs/live.html` (served at `/api/docs/live.html`).

---

## 1. How the system works

```
Someone acts             Backend                                   Recipient's browser
────────────             ───────                                   ───────────────────
follow / like /    →  1. stores a notification in MongoDB
comment / reply       2. if the recipient has the app open:   →   SSE event "notification"
                         pushes it over their open stream          (bell +1, item at top)
                      3. if not: nothing more. They get it   →    on next visit:
                         when they next load the list              GET /api/notifications
```

Two channels, with different jobs:

| Channel | What it is | Job |
|---|---|---|
| **REST** (`/api/notifications…`) | Normal requests | The **source of truth**: load the list, the count, mark as read |
| **SSE stream** (`/api/notifications/stream`) | One long-lived request per tab | A **doorbell**: tells the open app that something changed, as it happens |

The stream never replaces the REST list. If the stream is down, the app still
works; it just isn't live. Design the UI so REST alone is correct, and the
stream only makes it faster.

### When notifications are created

| `type` | Created when | Recipient | Removed when |
|---|---|---|---|
| `follow` | A follows B | B | A unfollows B |
| `like` | A likes B's post | post author | A unlikes, or switches to dislike |
| `comment` | A comments on B's post | post author | the comment is deleted |
| `reply` | A replies to B's comment | author of the replied-to comment (not the post author) | the reply, or its parent comment, is deleted |

Also:
- Your own actions never notify you.
- Likes and follows give at most one notification per person (like, unlike, like gives 1).
  Every comment and reply gives its own notification.
- Deleting a post deletes every notification about it.
- Notifications are deleted automatically after 90 days.

These are all handled by the backend. The frontend never creates or deletes
notifications; it only reads them and marks them as read.

---

## 2. Connection basics: base URL, cookies, CORS

### Authentication is an HttpOnly cookie
`POST /api/users/login` sets a cookie named `token`
(`HttpOnly; Secure; SameSite=None; Path=/`, valid 1 day). JavaScript cannot read
it, and does not need to: the browser attaches it automatically **if you ask it
to** on every request:

```js
fetch(`${API_URL}/api/notifications`, { credentials: "include" });          // fetch
axios.create({ baseURL: API_URL, withCredentials: true });                   // axios
new EventSource(`${API_URL}/api/notifications/stream`, { withCredentials: true }); // SSE
```

If you forget `credentials: "include"` or `withCredentials: true`, every
notification endpoint returns **401**.

### CORS
The backend only accepts browser requests from origins listed in
`src/app.js` (`allowedOrigins`): currently `http://localhost:8080`,
`http://127.0.0.1:8080` and `https://weg-blog-nine.vercel.app`. A frontend
served from any other origin (another port, a preview URL) must be added there
first, or the browser blocks the requests.

### Base URL
Keep the API URL in an environment variable (e.g. `VITE_API_URL`), such as
`http://localhost:5000` in development.

### Errors
Every error has the same shape:
```json
{ "success": false, "message": "Human-readable explanation" }
```
Relevant statuses: `400` invalid input, `401` not logged in or session expired,
`404` not found (also for someone else's notification), `429` too many streams.

---

## 3. The notification object

The list endpoint and the live stream send **exactly the same shape**, so one
rendering function handles both. A real example (a like):

```json
{
  "_id": "6b239599ba063f9869464af9",
  "type": "like",
  "read": false,
  "createdAt": "2026-12-17T07:56:09.562Z",
  "updatedAt": "2026-12-17T07:56:09.562Z",
  "actor": {
    "_id": "6b239599b6fb9ca05f5a1ef7",
    "id": "6b239599b6fb9ca05f5a1ef7",
    "username": "abebe",
    "profileDetail": { "profilePic": "https://…/avatar.png" },
    "followersCount": 0,
    "followingCount": 0
  },
  "post": {
    "_id": "6b239599b6fb9ca05f5a1efa",
    "id": "6b239599b6fb9ca05f5a1efa",
    "title": "ሰላም ዓለም",
    "slug": "ሰላም-ዓለም"
  },
  "comment": null,
  "recipient": "6b239599b6fb9ca05f5a1ef5",
  "__v": 0
}
```

| Field | Meaning | Notes |
|---|---|---|
| `_id` | Notification ID | Use it as the React `key` and for mark-as-read |
| `type` | `"follow"`, `"like"`, `"comment"` or `"reply"` | Decides the text and the link |
| `read` | Seen or not | Style unread items differently |
| `createdAt` | When it happened (ISO 8601, UTC) | Show it as "5 minutes ago" |
| `actor` | Who did it | `username` and `profileDetail.profilePic` for the avatar |
| `post` | The post it's about: `{ _id, slug, title }` | `null` for `follow`. Link to the post with `slug` |
| `comment` | ID of the comment or reply (a string) | `null` for `follow` and `like`. Use it to scroll to the comment |

Ignore `recipient` (always you), `__v` and `updatedAt`. Also ignore
`actor.followersCount` and `actor.followingCount`: they are always `0` here,
because the follower lists are not loaded for notifications.

`actor` could be `null` if that user's account were deleted. There is no
account-deletion endpoint today, but render "Someone" as a fallback.

### TypeScript types
```ts
export type NotificationType = "follow" | "like" | "comment" | "reply";

export interface AppNotification {
  _id: string;
  type: NotificationType;
  read: boolean;
  createdAt: string;
  actor: { _id: string; username: string; profileDetail?: { profilePic?: string } } | null;
  post: { _id: string; slug: string; title: string } | null;
  comment: string | null;
}

export interface NotificationPage {
  success: true;
  notifications: AppNotification[];
  limit: number;
  nextcursor: string | null;
  hasnextpage: boolean;
}
```

### Text and link for each type
```ts
export function describe(n: AppNotification) {
  const who = n.actor?.username ?? "Someone";
  switch (n.type) {
    case "follow":  return { text: `${who} started following you`, href: `/profile/${n.actor?._id}` };
    case "like":    return { text: `${who} liked your post "${n.post?.title}"`, href: `/post/${n.post?.slug}` };
    case "comment": return { text: `${who} commented on "${n.post?.title}"`, href: `/post/${n.post?.slug}#comment-${n.comment}` };
    case "reply":   return { text: `${who} replied to your comment`, href: `/post/${n.post?.slug}#comment-${n.comment}` };
  }
}
```
The `href` values are examples: use the frontend's own routes for the post page
and the profile page. Slugs can contain non-Latin letters (Amharic): when you
build a **backend** URL from a slug, wrap it in `encodeURIComponent(slug)`.
React Router links handle encoding themselves.

Always render text with normal JSX (`{text}`), never `dangerouslySetInnerHTML`:
usernames and titles are user input.

---

## 4. REST endpoints

All of these need the login cookie.

### List: `GET /api/notifications`
Query parameters:
- `limit`: 1–50 (default 10)
- `after`: pass `nextcursor` from the previous page to load more
- `unread=true`: only unread notifications (for a "New" tab)

Returns a `NotificationPage` (see the types above), newest first. To load more
("infinite scroll"), call again with `after=<nextcursor>` while `hasnextpage` is
`true`.

### Unread count: `GET /api/notifications/unread-count`
```json
{ "success": true, "count": 3 }
```
Fast and cheap. If you use the stream you rarely need it, because the stream
sends the count on connect.

### Mark one as read: `PATCH /api/notifications/:notificationId/read`
```json
{ "success": true, "notification": { "...": "updated, read: true" }, "unreadCount": 2 }
```
Safe to repeat. Use `unreadCount` from the response to update the bell
immediately. Returns `404` if the ID isn't yours.

### Mark all as read: `PATCH /api/notifications/read-all`
```json
{ "success": true, "updated": 3, "unreadCount": 0 }
```

PATCH requests have no body; you don't need to send `Content-Type`.

---

## 5. The live stream (SSE)

### Connect
```js
const source = new EventSource(`${API_URL}/api/notifications/stream`, { withCredentials: true });
```
That's the whole connection: one request that stays open. The browser handles
the protocol and reconnects automatically after network problems.

### Events
The backend sends two **named** events. Listen with `addEventListener`
(`source.onmessage` will NOT receive them, because they have names):

| Event | `data` (JSON) | When |
|---|---|---|
| `unread-count` | `{ "count": 3 }` | Right after connecting (and after every reconnect), and whenever the count changes without a new notification: mark-as-read in another tab, an unlike, a deleted comment or post |
| `notification` | `{ "notification": AppNotification, "unreadCount": 4 }` | Each time a **new** notification is created for you |

```js
source.addEventListener("unread-count", (e) => {
  const { count } = JSON.parse(e.data);
  setBell(count);
});
source.addEventListener("notification", (e) => {
  const { notification, unreadCount } = JSON.parse(e.data);
  setBell(unreadCount);
  addToTopOfList(notification); // skip it if its _id is already in the list
  showToast(describe(notification).text);
});
```

### Connection lifecycle (important)

| What happens | What the browser does | What the frontend should do |
|---|---|---|
| Network drops, or the server restarts | Reconnects automatically after ~5 s | Nothing. On reconnect, `unread-count` arrives again. Refetch the list too, because events sent while disconnected were missed |
| **Every hour** the server ends the stream on purpose (to re-check the login) | Reconnects automatically | Nothing, and the user won't notice |
| Login expired, or the password was reset on another device (reconnect gets **401**) | **Stops for good** (`readyState === EventSource.CLOSED`). It does not retry after an HTTP error | Treat it as logged out: check `GET /api/users/me`, and send the user to login if that's 401 too |
| More than 5 streams open for one account (**429**) | Stops for good | Make sure the app opens only one stream per tab (see below) |
| User logs out | n/a | Call `source.close()` yourself |

How to tell the cases apart in `onerror`:
```js
source.onerror = () => {
  if (source.readyState === EventSource.CLOSED) {
    // 401 or 429: the browser has given up. Check the session.
  } else {
    // CONNECTING: the browser is retrying by itself. Optionally show "reconnecting…".
  }
};
source.onopen = () => {
  // Fires on the first connect AND on every reconnect: refetch the list here.
};
```

### Rules for a React app
1. **One stream per tab.** Open it once, high in the tree (a provider or a
   top-level hook in the layout), never inside a component that mounts several
   times. The server allows 5 per account and returns 429 beyond that.
2. **Only when logged in.** Open it after login. Close it on logout and when the
   component unmounts (`return () => source.close()` in `useEffect`).
3. In development, React `StrictMode` mounts effects twice. The cleanup above
   closes the first stream, so this is fine, as long as you have the cleanup.

---

## 6. A recommended React structure

This assumes React with TanStack Query (React Query). The same ideas work with
plain state.

```
NotificationsProvider   (inside the app layout, only when logged in)
 ├─ opens ONE EventSource
 ├─ "unread-count"  → queryClient.setQueryData(["notifications","unread"], count)
 ├─ "notification"  → set the count + prepend to the ["notifications","list"] cache
 └─ onopen          → invalidate ["notifications","list"] (catch up after a reconnect)

<NotificationBell>      reads ["notifications","unread"]
<NotificationList>      useInfiniteQuery(["notifications","list"]), cursor = nextcursor
<NotificationItem>      on click: PATCH …/read, then navigate to describe(n).href
<MarkAllReadButton>     PATCH …/read-all, set the count to 0, mark cached items as read
```

A sketch of the stream hook:
```tsx
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

export function useNotificationStream(enabled: boolean) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled) return;
    const source = new EventSource(`${import.meta.env.VITE_API_URL}/api/notifications/stream`, {
      withCredentials: true,
    });

    source.addEventListener("unread-count", (e) => {
      queryClient.setQueryData(["notifications", "unread"], JSON.parse(e.data).count);
    });

    source.addEventListener("notification", (e) => {
      const { notification, unreadCount } = JSON.parse(e.data);
      queryClient.setQueryData(["notifications", "unread"], unreadCount);
      queryClient.setQueryData(["notifications", "list"], (old: any) => {
        if (!old) return old; // the list hasn't been loaded yet: it will fetch fresh data
        const exists = old.pages.some((p: any) => p.notifications.some((n: any) => n._id === notification._id));
        if (exists) return old;
        const [first, ...rest] = old.pages;
        return { ...old, pages: [{ ...first, notifications: [notification, ...first.notifications] }, ...rest] };
      });
    });

    source.onopen = () => queryClient.invalidateQueries({ queryKey: ["notifications", "list"] });
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) {
        queryClient.invalidateQueries({ queryKey: ["me"] }); // re-check the session; adapt to the app's auth query
      }
    };

    return () => source.close();
  }, [enabled, queryClient]);
}
```

Clicking an item:
```ts
async function openNotification(n: AppNotification) {
  if (!n.read) {
    const res = await api.patch(`/api/notifications/${n._id}/read`);
    queryClient.setQueryData(["notifications", "unread"], res.data.unreadCount);
    // also mark it read in the cached list (or invalidate the list)
  }
  navigate(describe(n).href);
}
```
Update the UI optimistically if you like. Other open tabs are updated by the
stream automatically: the backend pushes `unread-count` to all of the user's
tabs.

---

## 7. Testing the integration

1. In the backend: set `NOTIFY_TRACE=true` in `src/.env` and run `npm run dev`.
   The terminal then logs each step (`[notify] 1/3 event … 2/3 stored … 3/3 deliver: pushed live to 1 open tab(s)`).
2. Log in to the frontend as **user A** in one browser, and as **user B** in a
   **different browser or private window** (cookies are per browser, so one
   window can only be one user).
3. As B: follow A, like A's post, comment on it, reply to A's comment.
4. A's bell should change instantly, and the items should appear without a refresh.
5. As B: unlike the post. A's bell goes down. As A: mark all as read in one tab.
   A second tab of A's updates by itself.
6. In the browser devtools **Network** tab, the `stream` request shows type
   `eventsource`, stays pending, and its **EventStream** sub-tab lists each event.

If the frontend doesn't receive events, compare it with `/api/docs/live.html`,
which is known to work.

---

## 8. Deployment notes

- **The backend host must allow long-lived connections** (e.g. Render, Railway,
  Fly.io, a VPS). Serverless functions (e.g. Vercel's API functions) cut them
  after a few seconds. The frontend itself can stay on Vercel.
- **One backend instance.** Open streams are tracked in one server's memory. If
  the backend is ever scaled to several instances, it needs a shared channel
  (e.g. Redis pub/sub) first.
- **Cross-site cookies.** The frontend (`*.vercel.app`) and the backend are
  different sites, so the login cookie is a third-party cookie. Chrome and
  Firefox send it today (`SameSite=None; Secure`). Safari blocks third-party
  cookies by default, which affects all logged-in requests, not only
  notifications. The long-term fix is serving the API from a subdomain of the
  frontend's own domain (e.g. `api.yourdomain.com` and `yourdomain.com`).
- **Proxies.** If something like nginx sits in front of the backend, it must not
  buffer the stream. The backend already sends `X-Accel-Buffering: no` and a
  heartbeat comment every 25 seconds, which covers the usual setups.
