# Even Hub store listing (TapBack 0.3.0)

Developer: samizdatproject · Support: samizdatproject@proton.me · Privacy: https://tapback.cls9.com/privacy ·
Source: https://github.com/samizdatproject/tapback

## Name
TapBack

## Short description
Telegram triage on your glasses: only the chats you pick, answered in two taps.

## Description
TapBack is an unofficial Telegram client for Even G2 that uses the Telegram API.

Pick the few Telegram chats that matter on your phone. New messages from them show on your glasses as one card at a
time. Tap once for reply suggestions ("On my way", "Works for me"), tap again to send, with a 2-second undo.

- Only the chats you picked reach the glasses. Optional: let VIPs and @mentions break through.
- "Later" keeps a chat unread in Telegram, so it still looks unread on your phone.
- Voice notes, photos and files show as short labels such as [voice 0:14] or [photo] plus the caption.
- Translate a card with Telegram's own translation.
- A 30-second digest of the top posts in the channels you follow.
- Quiet hours turn the glasses into counts only.

No AI reads your messages: reply suggestions come from fixed published rules, and message text is never stored.
You sign in to Telegram on the phone screen; your session is kept encrypted on the TapBack server at
tapback.cls9.com. Log out & delete my data removes everything. Not affiliated with Telegram or Even Realities.

## Release notes (en)
0.3.0: Telegram on your glasses: see only the chats you pick and reply in two taps. Sign in to Telegram on the phone screen.

0.3.1 (after the 0.3.0 rejection; see plugin/store/REVIEW-CHECKLIST-0.3.1.md):
Long messages and emoji no longer overflow a card and block swiping. A server that can't be reached now says so
on the glasses. Sign-in survives switching to Telegram to read the code. The unused microphone code is removed
from this build, so it needs no microphone permission, and the store screenshots now have a transparent background.

## Permissions
- network: reaches only tapback.cls9.com (HTTPS and secure WebSocket) for your picked chats' unread messages,
  cards, the replies you send and Telegram's translation.

## Backend domain (documented for review)
tapback.cls9.com, run by samizdatproject (the developer of this app). Home page and privacy policy are served there.

## Screenshots
Upload plugin/store/screens/ (576x288 RGBA, transparent background, as the simulator's screenshot button exports):
inbox, card, quick replies, undo, sent, digest, breakthrough, later, media labels, translate. Even Hub rejected 0.3.0
for black-background screenshots. These are the docs/screens/ captures with black turned transparent (alpha = green
level, which is exact for these pure-green images); 7-digest.png was recaptured from the 0.3.1 hosted build.
The dictation screenshot (6-dictation.png) is not used: the store build has no dictation.
Optional animated preview: plugin/store/tapback-demo-store.gif (576x288, transparent, 10 scenes, 21 s), if the listing accepts GIFs.

## Notes for the reviewer
Sign in with any Telegram account on the phone screen (phone number, then the code Telegram sends, then the
two-step password if set). Then tick a few chats and press Save; new messages from them appear on the glasses.
