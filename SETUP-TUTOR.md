# Learn button + tutor dashboard (about 5 minutes)

Do these in order.

## 1. Database (first!)
Supabase > SQL Editor > New query > paste all of `sql/tutor.sql` > Run.
You should see: `tutor logging ready | 0 tutor events so far`.
(`sql/dashboard.sql` must already have been run. It has been.)

## 2. Tutor Worker
Cloudflare > Workers & Pages > `gcturesource-learn` > Edit code > paste `learn-worker.js` > Deploy.

## 3. Website files
Upload these changed files to the site (GitHub), same folders as before:
`index.html`, `404.html`, `pages/about.html`, `pages/past-questions.html`, `pages/dashboard.html`, `sql/tutor.sql`.
The menu now has a **Learn** link to https://learn.gcturesource.com.

## 4. Check
Ask the tutor 2 questions, then open `/pages/dashboard.html` and scroll to **AI tutor**.

## What is recorded
Per question: a random code for the student (not their name, email or IP address), the question text
(cut to 100 characters, and left out if it contains a number of 6+ digits), how many library files were suggested, and the time.
Tutor errors (including "daily AI budget used up") are counted too. The tutor page says questions are logged without names.
Consider one line on the About page: "Questions asked to the AI tutor are logged without names to improve the library."
`select public.purge_old_events(400);` also clears old tutor rows.
