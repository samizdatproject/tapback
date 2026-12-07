# TapBack 0.3.1: backup in case Even Hub rejects 0.3.0

Branch `hardening-0.3.1`, made from `main` at `ad4662d` (the code that was packed as 0.3.0). It is local only:
not pushed, no PR, not merged. Nothing was deployed and nothing was uploaded to Even Hub.

**0.3.1 changes the plugin only.** It works against tapback.cls9.com as it runs today: no new endpoints and no
new message types. Shipping it does not need a server deploy.

Sources checked: the Even Hub docs (Ship: App Submission & QA, Packaging; Build: Display, Networking,
Background & Lifecycle, Page Lifecycle, Design Guidelines), the vendored SDK 0.0.16 README and types, the
plugin and backend code, `store-listing.md`, `plugin/store/` and `site/`. No other branch has unmerged work.
Later, breakthrough, media labels and translation are all in `main` and in 0.3.0.

## 1. Likeliest reasons a reviewer on a real phone and real glasses would reject 0.3.0

Ranked by likelihood times impact. "Fixed" means fixed in 0.3.1 code; it has still never been run on a real device.
Evidence labels: **[sim]** reproduced in the simulator, **[code]** traced in the code or docs, **[hyp]** a plausible
hypothesis not reproduced.

| # | Risk | Why it is likely | 0.3.1 |
|---|---|---|---|
| 1 | **The reviewer can't or won't sign in.** [code] | They must give their own phone number, the Telegram code and their 2FA password to a third-party server. There is no demo account, and many reviewers will refuse. Sign-in is also limited to 5 starts an hour per IP and 50 a day in total, so a reviewer who retries a few times from an office network gets "Too many sign-in attempts from your network". The server also caps accounts at 50 ("TapBack is full"). | **Not fixable in code.** See "Reviewer notes" in section 4. |
| 2 | **Locked phone, app in the background.** [code; late host arrival is hyp] Review rule: the app must render in reasonable time with the phone locked, survive 5 minutes locked, and have no endless spinner. | 0.3.0 checked for the Even host once, right away, and gave up after 3 s. On a slow start it fell back to "phone screen only" for the whole session, so the glasses stayed blank. A socket that died while the phone was locked was only noticed on foreground, visibility or online events, which a locked phone may never send. Before the first inbox, the body said "Connecting…" forever. | **Fixed:** the host is polled and the glasses attach late. A hung connect is replaced after 20 s, and a socket with no first inbox after 45 s. An unanswered open, send or translate replaces the socket at once. Before the first inbox, an offline server says "Can't reach the TapBack server. Retrying…"; checked in the simulator, including recovery when the server comes back. The real lock test is device-only. |
| 3 | **Long messages and emoji overflow a card.** [sim] | Confirmed in the simulator: a line of 52 "x" wrapped on the glasses because the width model counted it as 52 units. The card body overflowed and got a scrollbar, so swipes scrolled the text instead of going to the next chat. Emoji are dropped by the font but were counted as 2.3 units each. | **Fixed:** abdghnpquvxy now count 1.1 units, and Cyrillic capitals and ж ш щ ю м ы ф count more (all measured; 43 "ж" and 36 "Ж" had also overflowed). Emoji, ZWJ, bidi marks, variation selectors and control characters are removed before layout. Re-checked in the simulator: a long message with a URL and emoji now fits 7 lines, and swiping works. |
| 4 | **First-run sign-in flow on a phone.** [code; the reload is hyp] | To read the code the reviewer switches to Telegram, and the phone may reload TapBack's WebView, which loses the sign-in step. A second "Send code" uses another start and another Telegram code. The first `/chats` after sign-in starts the account cold (connect plus two dialog fetches, and a flood wait can sleep up to 15 s), so the 8 s timeout gave "Couldn't load chats" right after sign-in. Save could also time out after the server had already saved. | **Fixed:** the step and login id (never the phone number, code or password) are kept for 280 s, under the server's 300 s. Calls that wait on Telegram get 30 s, and GET and PUT retry once if the server was unreachable. |
| 5 | **Exit and lingering WebView.** [code] Review rule: on the root page, a double-tap must show the system exit dialog; confirming must close the phone-side WebView; Conversate must then launch without restarting the glasses. | The code calls `shutDownPageContainer(1)` on the Intro and Inbox root pages, which is correct. Whether the WebView closes after confirming, and whether other apps launch afterwards, is host behaviour that was never tested. | **Device check only.** Not changed: guessing at the post-exit lifecycle could cause the lingering-app failure itself. |
| 6 | **Privacy policy link.** [hyp] | It was `<a target="_blank">`. In the Even app WebView it may do nothing, or load the policy in place of TapBack's own page. That leaves the plugin dead, with no back button. | **Fixed:** the privacy policy, terms of use and contact address are shown as selectable text. |
| 7 | **Hebrew and Arabic-script text (Persian, Arabic).** [sim] | In the simulator Hebrew (ש) and Arabic-script (س) letters render blank, so a Persian chat title showed as an empty row with only "… · 1". Cyrillic (Ж, ж, ш), CJK (漢) and accented Latin (é, ø, ü) do render. The docs say characters outside the firmware font are silently dropped and give no glyph list. RTL text would be drawn left to right and unshaped anyway. | **Partly fixed:** bidi control and zero-width characters are removed, and the Persian half-space (U+200C) is kept. Whether the real firmware draws Hebrew or Arabic is **device-only**. If it doesn't, a placeholder such as "[Persian text]" is a possible 0.3.2. |
| 8 | **Glasses disconnect or reconnect, and WebView reload.** [hyp: the simulator README says create succeeds only once per session] | The host allows one startup page per glasses session. After a WebView reload, `createStartUpPageContainer` fails, and 0.3.0 then did nothing, so the glasses stayed frozen on the old page. | **Fixed:** a failed create falls back to `rebuildPageContainer`. If that fails too, the next page tries a create again. Device check. |
| 9 | **Network errors and timeouts against tapback.cls9.com.** [code] | Hotel and airport Wi-Fi return an HTML captive portal, which showed a raw JSON parse error. Timeouts and "can't reach" showed the same message. A stalled response body had no timeout. | **Fixed:** each case gets its own plain message, and the timeout covers the body. |
| 10 | **Screenshots must match what the app shows on the device.** [code] | The store screenshots are simulator captures in `docs/screens/`, and some predate 0.3.0. For example, `1-inbox.png` has channels but no "Digest" row in view, and `5-sent.png` says "next: Crypto News", which is a channel. `6-dictation.png` must not be used (the hosted build has no dictation). | All 10 were checked against 0.3.1. Only **`7-digest.png`** changes: its three post lines end in "…" at full width, and with the new width model they are cut a few characters earlier. Recapture it, and any others the reviewer flags, from the 0.3.1 hosted build in the simulator. |
| 11 | Empty inbox | "No chats picked yet" also showed when every picked chat was muted or snoozed. | **Fixed:** the text now says "No chats to show. Pick chats on your phone screen. Muted and snoozed chats come back when their time is up." |
| 12 | Manifest fields | Checked against the rubric: name "TapBack" (7 characters, no "Even"); `package_id` lowercase reverse-domain with no hyphens; edition `202601`; semver; entrypoint `index.html` present; one permission (`network`), used, with a 227-character description; whitelist has https and wss origins only; `min_app_version` 2.2.10 matches SDK 0.0.16. | OK. Bumped to 0.3.1. |
| 13 | Icon | 24×24, two colours only (#F4F4F4 on transparent; there is also an on-black copy): a speech bubble with a tick, not Telegram's paper plane. The portal requires both the foreground and background assets. | OK. |
| 14 | Privacy policy and backend domain | `/privacy` covers the single network permission and names tapback.cls9.com and samizdatproject. `/terms` exists. The store listing documents the backend domain. | OK. |
| 15 | Brand and keyword rules | "Telegram" appears only as "unofficial Telegram client", which Telegram's API terms require. | Low risk. |
| 16 | Permissions and CORS | No permission prompts: no microphone in the hosted build. The backend sends `Access-Control-Allow-Origin: *` and allows Authorization and Content-Type, which covers the WebView's origin, whatever it is. | OK. |

## 2. What 0.3.1 fixes (commits on `hardening-0.3.1`)

- **`c6b524e` Glasses: clean Telegram text, calibrate widths, explain offline**
  - `glassesText()` drops emoji (U+2600 and up, ★ kept), ZWJ, bidi marks, variation selectors, skin tones, flag letters, tags and control characters. It is applied to every glasses-bound text field when a server message is parsed. An emoji-only message shows `[emoji]`.
  - The width model was measured in the simulator, and list rows and reply labels are now cut by width as well as by characters and bytes. One pass keeps every row within 63 bytes, so the unread count stays on the row.
  - Offline text before the first inbox; clearer empty Inbox.
  - Status lines are fitted to one header line. "Not kept for later: …" replaces a message that wrapped.
  - Create falls back to rebuild after a failed create, and text limits are cut without splitting a surrogate pair.
  - Open timeout 8 s → 15 s, send timeout 8 s → 20 s (the server sleeps through flood waits of up to 15 s). A retry still reuses the same message id, and the server deduplicates for 10 minutes.
  - Unanswered requests also ask the link to check itself (replaced by an immediate reconnect in `0474260`).
  - When a row's chats change but its text stays the same, the tap mapping is refreshed (titles that differ only by emoji).
- **`52b416c` Network and lifecycle: timeouts, retry, watchdog, late host, kept sign-in**
  - HTTP timeouts and a single safe retry (never sign-in or logout, never after a timeout), with distinct messages.
  - WebSocket connect and first-reply watchdogs.
  - The Even host is polled for, and the glasses can attach late. The link starts before the first glasses page.
  - The sign-in step is kept across a WebView reload.
  - Privacy, terms and contact are shown as text.
- **`0474260` Reconnect at once when a request goes unanswered; wider Cyrillic.** A timed-out open, send or translate replaces the socket right away. Cyrillic capitals and wide letters count more in the width model.
- **`9775827` Version 0.3.1 (hosted build) and its release notes:** `app.hosted.json` and `package.json` are 0.3.1, and `store-listing.md` has the 0.3.1 release notes. The self-host `app.json` stays at 0.2.0.

Tests: plugin vitest 191 passed (was 169), backend pytest 119 passed (unchanged), and `tsc --noEmit` is clean. An
independent code review found no critical or high issues; its medium findings are fixed in these commits.

Built, not committed (`*.ehpk` is git-ignored):

- `plugin/tapback-hosted-0.3.1.ehpk` (58078 bytes, sha256 `cb9a37d8…82bde`) is the new build, packed from `0474260`.
- `plugin/tapback-hosted.ehpk` is untouched; it is still the submitted 0.3.0 (sha256 `d4400729…76df1`).
- `plugin/tapback-hosted-0.3.0.ehpk` is a backup copy of the 0.3.0 build.

Simulator smoke tests, run at the final code against a fake local backend on port 8788 (never the live server):

- **Self-host build:** inbox, card, swipe to the next chat and quick replies all render with emoji, RTL and very long text, and the card no longer overflows. The width calibration runs are listed in row 3.
- **Hosted build** (pointed at the fake server): with no token, the Intro shows the sign-in hint. With a token, the inbox loads. With the server down, the Inbox says "Can't reach the TapBack server. Retrying…", and it recovers by itself when the server comes back.
- **Not checked:** the phone screen (sign-in form, kept sign-in step, privacy text). The simulator's automation can only capture the glasses.

Considered but not done (they would need a server deploy or are not low-risk): a demo mode without Telegram,
server-side text cleaning, and longer server-side flood handling.

## 3. Checks only a real phone and real glasses can do

Use the **Beta Testing** channel, not a QR sideload: sideloads die when the WebView goes to the background, so
they can't show lifecycle behaviour.

**Getting a build onto your phone without disturbing the review.** The docs say a build's tag stops being
clickable once it is In Review, so 0.3.0 itself can't be promoted to Beta while it is in review.

- **Private:** upload a build (it starts as Private), then on the phone go to Even Hub tab → Me → Apps → Private builds → Install. Private builds launch only from the phone, and the docs say they don't pass the 5-minute lock test. Good enough for steps A, B, D, F and G, but not C.
- **Beta:** add your own email to the Testing group (status must be Active), promote an uploaded build to Beta, then on the phone go to Me → Beta tester → Install. Only Beta is meaningful for step C. The docs don't say whether promoting another build to Beta affects a build that is In Review. To be safe, wait for the 0.3.0 verdict before promoting anything, or accept that risk knowingly.
- Uploading is your call: nothing was uploaded for you.

If 0.3.0 is approved, run these on the store version anyway. If it is rejected, run them on 0.3.1 (Beta) before
submitting it. Note what you see at each step.

**A. First run and sign-in**
1. Uninstall TapBack, install the beta, and open it from the glasses menu. The glasses show the Intro with "Open TapBack on your phone and sign in to Telegram". It must not be black or blank.
2. On the phone screen, type your number and tap "Send code".
3. Switch to the Telegram app, read the code, and switch back. *0.3.1:* the form is still on the code step. If the page reloaded, it says "Finish signing in where you left off."
4. Type the code, and the 2FA password if you have one. The chat list loads; with a large account this can take up to about 30 s. It must not say "Couldn't load chats".
5. Pick 3 chats, including one group and one channel, then tap Save. Within a few seconds the glasses Inbox lists them.
6. Tap "Privacy policy". *0.3.0:* note whether the link does nothing, opens a browser, or replaces TapBack's page (if it replaces it, that alone is a rejection reason). *0.3.1:* the addresses are plain text.

**B. Daily use on the glasses (ring or temple only)**
1. From another account, send a short message to a picked chat. The Inbox header updates and the row shows `· 1`.
2. Tap the row: the card opens. Tap: quick replies. Tap a reply: you get 2 s of undo, then "Sent ●", then the next chat. Check that it arrived in Telegram.
3. Double-tap on a card returns to the Inbox. Swipe down on a card moves to the next unread chat.
4. Send a 1000-character message that includes a URL and emoji. Open it: the card text must not scroll, and swiping down must still go to the next chat.
5. Send messages in Persian, Arabic and Hebrew (blank in the simulator), and Chinese, Russian and German ä ö ü ß (they render in the simulator). Also check a chat titled in Persian. Note which scripts render on the real glasses and which come out blank. This decides whether a placeholder is needed.
6. Use the menu on a card to try "Later: keep unread" and "Translate".
7. Unpick everything and Save. The Inbox explains that there are no chats.

**C. Phone locked, app in the background (the reviewer's main test)**
1. With TapBack open on the glasses, lock the phone. Wait 5 minutes.
2. With the phone still locked, have someone send a message, then tap through on the glasses: open, reply, send. It must work. At worst it shows "Couldn't open…" or "No answer… tap retry" once; 0.3.1 then reconnects right away, so the next try works within a few seconds.
3. Unlock the phone, use another app for 1 minute, and lock it again. The glasses session is unaffected.
4. Close TapBack. With the phone locked, open TapBack from the glasses menu. Within a few seconds it shows the Inbox, or "Connecting…" turning into the Inbox. Never a black screen, and never "Connecting…" forever.
5. Leave it idle for 2 minutes, then use it. It still responds.

**D. Network**
1. Turn on airplane mode with TapBack open. The footer says "Offline · retrying…". Turn airplane mode off: within about 30 s the footer goes back to normal, and new messages arrive.
2. Open TapBack while in airplane mode. *0.3.1:* the Inbox body says "Can't reach the TapBack server. Retrying…".

**E. Glasses connection**
1. With TapBack open, take the glasses out of range (or turn Bluetooth off for 30 s), then reconnect. Note whether TapBack comes back by itself, needs reopening, or freezes.
2. Put the glasses in the case and take them out again, then repeat step 1.

**F. Exit (review rule)**
1. On the Inbox, double-tap. The system exit dialog appears.
2. Confirm. TapBack's phone page must close too: check the Even app, where no TapBack page should be left open.
3. Open Conversate on the glasses. It must start without restarting the glasses.
4. Open TapBack again. It shows the Inbox, already signed in.

**G. Log out**
1. On the phone screen, tap "Log out & delete my data" twice. The glasses go back to the Intro, and the phone shows the sign-in form.

## 4. How to ship 0.3.1 if 0.3.0 is rejected

1. Read the reviewer's note in the dev portal first. If it names something 0.3.1 doesn't fix, fix that on this branch (rebuild, then `npm test` and `npx tsc --noEmit`). The version must be higher than 0.3.0 in any case.
2. Merge the branch the usual way, with a branch and a PR into `main`.
3. Build from a clean checkout of the merged commit, in `plugin/`:
   ```bash
   npm ci
   npm test && npx tsc --noEmit
   npm run pack:hosted    # writes tapback-hosted.ehpk, version 0.3.1 from app.hosted.json
   ```
   Or upload the already-built `plugin/tapback-hosted-0.3.1.ehpk`, if the branch didn't change after it was built.
4. In the dev portal, upload the new build (or use `evenhub upload tapback-hosted.ehpk -m "<changelog>"`). Submit **that** build, the `Private` one, not the old `In Review` one.
5. Changelog and release notes must not be empty. Use the 0.3.1 text from `store-listing.md`: "Long messages and emoji no longer overflow a card and block swiping. A server that can't be reached now says so on the glasses. Sign-in survives switching to Telegram to read the code." Add the symptom the reviewer named.
6. Leave the screenshots alone unless the reviewer flagged them. If they did, recapture them in the simulator from the hosted build.
7. **Reviewer notes** (risk #1). Consider adding:
   - a contact address for live help with the sign-in;
   - optionally, a dedicated Telegram test account whose code you relay at an agreed time;
   - a short line explaining that the session is encrypted on tapback.cls9.com and deleted by "Log out & delete my data".

   Before submitting, check on the server that the account count is well under 50 and that sign-in isn't rate-limited.
8. No server change is needed for 0.3.1.
