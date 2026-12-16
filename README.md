# Tri & Stop Me

A personal Olympic-distance triathlon training plan app. It builds a plan to race day, asks each week which days you can train, and reads completed sessions from Garmin to adjust the weeks ahead.

It is a single-page web app with no server. The plan is stored only in the browser of the phone it is installed on.

Garmin sessions arrive through an hourly GitHub Actions job (`sync/garmin-sync.mjs`) that uses a Garmin Personal API key and saves the sessions to `data/activities.enc`, encrypted with a passphrase. The key and passphrase are repository secrets (`GARMIN_API_KEY`, `SYNC_PASSPHRASE`) and are never stored in this repository.

Live at https://izzy-byte1.github.io/tri-and-stop-me/
