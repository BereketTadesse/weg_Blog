# Share previews, sitemap, RSS and /@username: frontend integration guide

This covers "3. Being found by readers outside the site". The backend part is
done and tested (`tests/integration/seo.test.js`). The frontend needs **one
`vercel.json` change, a few files in `public/`, and the `/@username` route**.

---

## 0. Check these addresses first

The backend builds links to these frontend routes (in `src/config/site.js` on
the backend):

| Page | Address the backend links to |
|---|---|
| post | `https://weg-blog-nine.vercel.app/post/:slug` |
| profile | `https://weg-blog-nine.vercel.app/@username` |
| topic | `https://weg-blog-nine.vercel.app/tag/:tag` |

**If any of these differ from your routes, tell the backend.** It's a
one-line change there. Otherwise previews and the sitemap will link to pages
that don't exist.

---

## 1. Why every shared link looks the same today

When someone pastes a link into Telegram, WhatsApp or X, a **robot** downloads
the page to build the preview. Robots don't run JavaScript, so they only see
the empty `index.html` with its default title and logo.

The backend now serves small **ready-made pages for robots**. Each has the
right `og:title`, `og:description`, `og:image`, `og:url` and `twitter:*` tags.
`vercel.json` sends robots there. **People are not affected**: they still get
the React app, and the link people share stays your normal link.

| Backend page (on the backend's domain) | For |
|---|---|
| `GET /share/post/:slug` | a post: title, summary, cover picture resized to 1200x630, author, tags |
| `GET /share/profile/:username` | a profile: full name, bio, photo |

- Unknown or draft posts get a **404** page with the default "Weg Blog" preview.
  Nothing private leaks.
- Opening a share page does **not** count a view.
- If a person opens a share page directly, it forwards them to the real page.

---

## 2. `vercel.json`

Replace `https://YOUR-BACKEND-HOST` with the backend's real address (the same
one the app calls for `/api`). **Order matters**: these rules must come
**before** your existing "everything goes to `/index.html`" rule.

```json
{
  "rewrites": [
    { "source": "/sitemap.xml", "destination": "https://YOUR-BACKEND-HOST/sitemap.xml" },
    { "source": "/rss.xml", "destination": "https://YOUR-BACKEND-HOST/rss.xml" },
    { "source": "/rss/:path*", "destination": "https://YOUR-BACKEND-HOST/rss/:path*" },
    {
      "source": "/post/:slug",
      "has": [{ "type": "header", "key": "user-agent",
        "value": "(?i).*(telegrambot|whatsapp|twitterbot|facebookexternalhit|facebot|linkedinbot|slackbot|discordbot|pinterest|redditbot|skypeuripreview|vkshare|embedly|viber|snapchat).*" }],
      "destination": "https://YOUR-BACKEND-HOST/share/post/:slug"
    },
    {
      "source": "/@:username",
      "has": [{ "type": "header", "key": "user-agent",
        "value": "(?i).*(telegrambot|whatsapp|twitterbot|facebookexternalhit|facebot|linkedinbot|slackbot|discordbot|pinterest|redditbot|skypeuripreview|vkshare|embedly|viber|snapchat).*" }],
      "destination": "https://YOUR-BACKEND-HOST/share/profile/:username"
    },
    { "source": "/(.*)", "destination": "/index.html" }
  ]
}
```

- Only **link-preview robots** are in the list. Google and Bing are left out on
  purpose: they run JavaScript, and the sitemap below tells them about every page.
- If you already have a `vercel.json`, merge these rules in, keeping your existing ones.

---

## 3. Files in `public/`

**`public/og-image.png`** (1200x630): the logo on a plain background. Robots
show it when a post has no cover picture, or for unknown pages. The backend
links to `https://weg-blog-nine.vercel.app/og-image.png`.

**`public/robots.txt`**:

```
User-agent: *
Allow: /
Sitemap: https://weg-blog-nine.vercel.app/sitemap.xml
```

**In `index.html` `<head>`**, so browsers and feed readers find the feed:

```html
<link rel="alternate" type="application/rss+xml" title="Weg Blog" href="/rss.xml">
```

---

## 4. Sitemap and RSS

Both come from the backend through the `vercel.json` rules above, so they live
on your domain.

| Address | Contains |
|---|---|
| `/sitemap.xml` | the home page, every published post, the profile of every writer with a published post, every topic page, each with its last-change date |
| `/rss.xml` | the 20 newest posts on the site |
| `/rss/tag/:tag` | the 20 newest posts with a tag, e.g. `/rss/tag/react` |
| `/rss/user/:username` | the 20 newest posts by one writer |

Each RSS item has the title, link, date, author, tags and the summary.

**Suggestion:** add an RSS icon on topic pages (`/rss/tag/<tag>`) and profiles
(`/rss/user/<username>`), so people can subscribe to just that.

After deploying, add the sitemap in **Google Search Console** (Sitemaps →
`https://weg-blog-nine.vercel.app/sitemap.xml`).

---

## 5. Post summaries

Posts accept an optional **`summary`** (at most 200 characters) on
`createBlog` / `updateBlog`. It is what previews and RSS show. Without one (or
with `""`), the backend uses the first ~160 characters of the content, with
Markdown symbols removed.

- **Suggestion:** an optional "Summary (shown when shared)" field in the editor,
  with a 200-character counter. Over 200 returns 400.
- Post responses include `summary` (`""` when not set; older posts may not have the field).

---

## 6. `/@username` profile links

```
GET /api/users/by-username/:username        (login optional)
```

The response is the **same as `GET /api/users/profile/:id`**, with the same
pagination of followers and following. Differences:

- **No login needed**, so shared profile links work for everyone.
  `isFollowing` is `false` for visitors who aren't logged in.
- **Upper/lower case doesn't matter**: `/@Abebe` finds `abebe`. Use
  `user.username` from the response for display and for the canonical URL.
- Unknown user, or a name that breaks the rule below: **404**.

To show a writer's posts, take `user._id` from the response and call
`GET /api/posts/user/:authorId` as today.

**Router note:** React Router can't match `/@:username` as part of a segment.
Use a route like `/:handle`, check `handle.startsWith("@")`, then call the
endpoint with `handle.slice(1)` (and show your 404 page otherwise). Then make
every profile link in the app (`/profile/<id>`) use `/@<username>` instead. You
can keep the old `/profile/:id` route working too.

### New username rules (registration)

- **3-30 characters: letters, numbers and `_` only.** Otherwise 400:
  `"Username must be 3-30 characters: letters, numbers and _ only"`. Show this
  rule under the field and check it in the form as well:
  `/^[A-Za-z0-9_]{3,30}$/`.
- **Unique ignoring case**: if `abebe` exists, `Abebe` gives **409**
  `"This username is already taken"`.

Some older accounts may have names that break the rule (for example with
spaces). The backend owner will rename them with a script (`abebe kebede`
becomes `abebe_kebede`). Until then, their `/@` link returns 404.

---

## Checklist for the frontend

- [ ] confirm the routes in section 0 (`/post/:slug`, `/@username`, `/tag/:tag`)
- [ ] `vercel.json` rewrites (section 2) with the real backend address
- [ ] `public/og-image.png` (1200x630) and `public/robots.txt`
- [ ] RSS `<link rel="alternate">` in `index.html`
- [ ] `/@username` route using `GET /api/users/by-username/:username`; profile links switched to `/@username`
- [ ] username rule shown and checked on the register form
- [ ] optional `summary` field in the editor
- [ ] after deploy: test a link with Telegram (send it to yourself) and with
      https://www.opengraph.xyz, then submit the sitemap in Google Search Console
