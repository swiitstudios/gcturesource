# Dashboard setup (about 5 minutes)

The dashboard lives at **https://gcturesource.com/pages/dashboard.html**. Only the super admin can open it. The "Activity" tab in the admin page is unchanged.

## 1. Run the database file (first!)

Supabase dashboard > **SQL Editor** > New query > paste everything from `sql/dashboard.sql` > **Run**.

At the bottom you should see: `site_events ready | 0 events so far`.
It is safe to run twice. Do this **before** step 2.

## 2. Upload the website files

Replace your site files with the ones in this folder, the same way as before. What changed:

| File | What changed |
|---|---|
| `pages/dashboard.html` | **New.** The dashboard. |
| `js/track.js` | **New.** Counts visits anonymously. |
| `js/app.js` | Small additions that report searches, views and downloads. |
| `index.html`, `pages/past-questions.html`, `pages/about.html` | One extra line each to load `track.js`. |
| `sql/dashboard.sql` | The database file from step 1. |

## 3. Open it

Go to `/pages/dashboard.html` and sign in with your super admin Google account. Anyone else sees "Not allowed", and the database itself refuses to hand them the numbers.

## What to expect

- **Works immediately:** library size, uploads, approvals, review queue, admin activity, contributors, departments, "never downloaded", all-time top downloads, advertising links.
- **Fills up from now on:** visitors, page views, devices, where visitors come from, searches (including searches that found nothing), views and downloads over time. Before step 2 nothing was recording a history, so these start at zero. The dashboard says so on screen.

## Privacy

The site records that a page was opened, what was searched and which file was viewed or downloaded. It does **not** store names, emails, index numbers or IP addresses. A visitor is a random code kept in their own browser. Searches that contain a long number (like an index number) are never recorded. You may want a one-line note on the About page, for example: "We count visits and searches anonymously to improve the site."

## Keeping it small (optional)

The activity log grows as people use the site. To delete anything older than 400 days, run this in the SQL Editor whenever you like:

```sql
select public.purge_old_events(400);
```

## If something looks wrong

- **"The dashboard database part is not installed yet"**: step 1 was skipped. Run `sql/dashboard.sql`.
- **"Not allowed" for you**: you are signed in with an account that is not the super admin.
- **Numbers stay at zero for traffic**: the new website files (step 2) are not live yet, or your browser is showing an old copy. Refresh once.
