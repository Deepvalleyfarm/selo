# SMSala: second SMS gateway and promotional SMS

Beem stays the default. A Super Admin chooses the production gateway in back office → System → **Payment, SMS & email
providers** → **Production SMS gateway**. One main gateway serves every network, and Airtel, MTN or Zamtel can each be given a different one. The choice reaches every server within 30 seconds. No deployment or app version is needed.

## Set up
1. **+ SMSala**: paste the API token. The sender ID is always **Selo** and can't be changed. The SMSala account is shared, so "Mabala" and "ENVOYS" are never used here. Never enter the SMSala login or password. The
   token is encrypted, never shown again, and only its last 4 characters are displayed.
2. **Check approved senders**: checks that SMSala lists "Selo" as approved for Zambia for OTP, transactional and promotional SMS. A failed check never counts as approved.
3. **Test** → **Send test SMS** to your own phone. **Ready for production?** lists anything still missing.
4. Record what SMSala support has confirmed, for each network and each message type (**Confirm** in the grid). Their list shows approval for the country only. Everything starts as not confirmed.
5. In **Production SMS gateway**, choose the gateways, give a reason and save. While Airtel is pending: main gateway Beem, MTN → SMSala, Zamtel → SMSala, and Beem as backup if you want one.

**Anything not confirmed stays on Beem**, even where SMSala is chosen. With OTP and promotional confirmed on MTN and Zamtel, but not transactional:

| Message | Airtel | MTN | Zamtel |
|---|---|---|---|
| Sign-up codes (OTP) | Beem | SMSala | SMSala |
| Delivery, collection and release codes, order updates (transactional) | Beem | Beem | Beem |
| Promotional SMS | Beem | SMSala | SMSala |

The page shows this table as it is now. Confirming a type where SMSala is already chosen starts sending it there, so "Selo" must be on SMSala's approved list for that type first.
Removing a confirmation moves that type back to Beem.

Choosing SMSala is refused until the token is saved, "Selo" is approved for the types confirmed on the networks that move, and a test was accepted in the last
24 hours. Saving the SMSala settings clears the last test.

## Switch back to Beem
Same card: **Move everything back to Beem**, give a reason. This is never blocked, even if SMSala is down. It takes up to 30 seconds. Running promotional campaigns
stay on the gateways they started with: pause or cancel them on the Promotional SMS page.

## How sending works
| Result | Meaning | What happens next |
|---|---|---|
| Accepted | SMSala took it (not yet delivered) | Wait for the delivery report |
| Refused | SMSala definitely didn't take it | Backup gateway, if set and automatic failover is on |
| Unconfirmed | Timeout, dropped connection or unreadable answer: it may have gone | Not sent again. Only a sign-up code may repeat, with the same code |

These rules now apply to every gateway, including per-country SMS setups. Before, any network error was retried or moved to the backup, which could send twice.

- **Message type:** OTP (3) for sign-up type codes and guardian contact codes. Transactional (2) for every other code and all order updates. Promotional (1) for campaigns.
  This is decided in one place, `functions/src/smsala/text.ts`. If SMSala says delivery codes may go as OTP, those events are added to the `OTP` set there and nothing else changes.
- **Friend invitations:** always through Beem, as before. Follow-up work: send them from the inviter's own phone, which probably needs an app update.
- **Network:** guessed from the start of the number. Numbers can be moved between networks, so a guess can be wrong. Nobody is refused because of it, and the
  results table per network and gateway shows problems.
- **Not confirmed:** SMSala is never used for that message type on that network, not even as a backup, for a resend, or through a country setup.
- **Sender name:** customers see "Selo" from SMSala and "Mabala" from Beem. Every code and promotional message therefore names SeloNaChipa in its text.
- **Numbers:** Airtel 097/077, MTN 096/076, Zamtel 095/075, written as `09…`, `9…`, `260…` or `+260…`. 055/056/057 are refused until ZICTA confirms them.
- **Text:** plain SMS characters only. Curly quotes, long dashes and "…" are converted. Names lose emoji. Anything else is refused, and nothing is cut.
- **Resend code:** follows the number's gateway. On SMSala it repeats the same code while it is valid, and Beem's own code service is used only if Beem is the allowed
  backup. Numbers on Beem work as before.
- **Beem's sender:** only "Mabala". The extra sender "INFO" is removed (`BEEM_ALT_SENDER_IDS` is empty in the deployment settings, which means none) and goes out with this release.
  A sign-up code Beem couldn't deliver now goes to Beem's own code service at the first check, instead of first being sent again as "INFO" and waited for, up to about 90 seconds longer.
  Any other SMS provider that is switched on in the back office is still tried before that, as today.
- **Delivery reports:** SMSala calls `/api/sms/smsala/dlr/{secret}` on the existing `api` function. The call isn't signed, so we check the secret, our
  reference and the number, then ask SMSala (`Dlr/GetDetails`) and save only that answer. Missed reports are looked up by `scheduled_sms` and dropped after 24 hours.
- **Zambia country setup:** an enabled Zambia SMS setup under Countries & tax goes before this switch. The page shows a red warning if there is one.
  The simplest fix is to turn that setup off.

## Codes
| Code | Digits | Resend while valid |
|---|---|---|
| Sign-up, phone change, PIN reset, web checkout | 6 | Same code on SMSala. With Beem active, Resend still alternates with Beem's code service, which makes its own code |
| Guardian contact | 6 | Same code |
| Delivery code, town-to-town collection | 5 | Same code |
| Restaurant pickup | 4 | Fixed for the order |
| Car handover, property release | 6 | Same code |
| Ride boarding PIN (sent by SMS when someone books for another person) | 4 | Fixed for the trip |

Two more codes exist but don't go by SMS: the carpool PIN (4, in the app) and the partner temporary PIN (5, by email).
To repeat a code it must be readable by the server, so these codes are now also stored encrypted, in records no app can read. Before, some were stored only as a hash.
The encrypted copy is deleted when the code is used or locked, and by `scheduled_sms` within about a minute of its expiry. A town-to-town collection code has no expiry, so its copy goes when the parcel is collected or the code is locked. Codes are never logged.

## Promotional SMS
Back office → Content → **Promotional SMS** (Super Admin only). Write → check recipients, parts and cost → test to yourself → type `SEND <count>`.

- **Consent:** only numbers with a recorded consent (date, source, where the proof is). No existing customer has one. "Deals and promotions"
  notifications, "Let sellers contact me" and accepting the terms are **not** SMS marketing consent and are never used.
- **Who gets it:** everyone with a valid recorded consent, with or without an account. Each number gets a campaign once, however many accounts it has. The check page shows how many have an account and how
  many don't. Choosing a province or role leaves out people without an account, because those details aren't known for them.
- **Accounts that stay out:** if any account on the number is suspended, or promotions are turned off in the app, the number gets nothing. This is checked again just before each send. An account waiting for
  approval isn't blocked. A number that is still registered but whose account is gone counts as closed, not as "no account".
- **Deleting an account:** nothing in this repository deletes accounts. Whoever deletes one must also press **Remove consent** for the number, because if the number's registration is deleted too, nothing
  shows that there ever was an account. The person can agree again later.
- **Signing up later:** consent belongs to the number, so it carries over by itself. It isn't treated as agreeing to anything else.
- **Names:** messages aren't personalised, so everyone gets the same text. A placeholder such as `{name}` is refused.
- **Opt-out:** every message ends with `Stop: selonachipa.com/o/…`. The page has one button and works at once. It is checked again just before each
  send. Codes and order updates are unaffected.
- **Limits (adjustable):** 08:00–20:00 Zambian time, 1,000 a day, 2 per customer per week. Cost per part is blank until you enter it.
- **Sending:** `scheduled_sms` runs every minute with one instance, separate from codes. Batches of 50 numbers, 2 requests a second (set on the SMSala provider; Beem sends one at a time).
  Pause and cancel stop after the batch in progress. If the gateway refuses or doesn't confirm a whole batch, the campaign pauses itself.
- A campaign keeps the gateway for each network it started with. It never changes gateway, never fails over and never texts a number twice. Numbers left in doubt end as "unconfirmed".

## Release
1. Functions: **all** of them ([exact list](SMSALA_DEPLOY_LIST.md)), because each one carries its own copy of the SMS code. New: `admin_sms_api`, `scheduled_sms` (europe-west1).
   Don't switch to SMSala until every function is deployed: an old copy doesn't know SMSala and its messages would fail.
2. Firestore rules and indexes (server-only collections; `smsMessages` removes itself after 90 days).
3. Back office hosting (the pages, the `/o/**` address used by the opt-out link, and the `/sms` page). Deploy it after the functions.
4. Open `selonachipa.com/legal/privacy.html` and check that section 15 shows the paragraph starting "If you agree to get offers and news by SMS".
   Only then may a Super Admin open the `/sms` page.

No new secret and no new app version.

### What else goes live with it
Deploying every function also releases server changes already on `main` that were only partly deployed. From the GitHub deploy runs up to 31 December 2026, by function file:

| Change on main | Already deployed | Goes live with this release |
|---|---|---|
| Selo AI writes only what details and photos support; cleaner studio photos and ad images (30 Dec) | 15 AI and studio functions | The same code in `listing_publish`, `listing_update`, `re_listingSave`, `re_assistant`, `auto_vehicleSave`, `studio_start`, `studio_apply` and others that share those files |
| Free property listing and renewing, optional boosting, property photo addresses (28 Dec) | 38 property and 16 vehicle functions | Other `re_*` and `admin_re_*` functions (offers, payments, release codes, config, `scheduled_realestate`), other `auto_*` functions, `market_event`, `market_profile` |
| Fashion drafts, time limits on AI calls, video jobs (28 Dec) | 13 functions | Other `motion_*` and `fashion_*` functions and every other function that calls the AI |
| Parcel tracking, trip and receipt links, new logo in emails and documents (29 Dec) | `trip_view`, `parcel_track`, `receipt_view`, `site_api` | The same shared files in other parcel, trip, receipt and email functions |

**Checked against live Firebase on 31 December 2026** (workflow mode `check`, read-only):
- 886 functions are live. 811 were last updated on 28 December between 07:00 and 08:00 UTC, by a deployment GitHub has no record of. So for most functions only changes after that time are new, including the partner
  share of car hire income (28 December), which is not in the table above.
- `admin_sms_api` and `scheduled_sms` are the only new functions. `hire_cancel` (us-central1) is a failed leftover from 25 December: the app cancels car hire through `auto_api`, and this release doesn't touch it.
- The live rules are the 25 December version, which is what `main` has. The release adds 9 lines and removes none.
- All live indexes and field settings are in the file. The release adds 3 indexes and 3 automatic deletion settings and removes none.

## Real phone test (one Airtel, one MTN, one Zamtel)
Do these after the release, first with **Test**, then with MTN and Zamtel routed to SMSala and Airtel on Beem. Note the time each SMS arrives and the sender name:
"Selo" on MTN and Zamtel, "Mabala" on Airtel. A **Test** through SMSala to Airtel is expected to fail until SMSala confirms Airtel. Delivery codes come from "Mabala" on every network until transactional SMS is confirmed. Repeat the Airtel steps after that.
1. **Sign-up code:** start sign-up with a number that has no account. The SMS has 6 digits, arrives once, and the app fills it in or accepts it.
2. **Resend:** start again, don't enter the code, wait 60 seconds and tap Resend. On MTN and Zamtel the second SMS has the same code, comes from "Selo", and works. Wait 2 more minutes: no extra SMS from Beem. On Airtel, Resend may bring a different code through Beem, as it does today.
3. **Delivery code:** make a small parcel delivery to that number and ask for the code at the door. It has all 5 digits and is accepted. Tap resend once: same code.
4. **Promotional:** record consent for the three numbers (you agreed today, in person), send a campaign to one number at a time, open the Stop link, press the button, then check a second campaign skips that number.
5. In the back office, check the results table shows each network, and that messages move from accepted to delivered.
6. Switch back to Beem and repeat step 1 on one phone.

## Release plan
Not run yet. It needs the owner's approval. Every function contains the SMS code, so all 887 are deployed. us-central1 is at its Cloud Run limit, so they go in small groups, and nothing new is added there.
Nothing about sending changes during the release: until a gateway is chosen, new and old copies both send through Beem.

0. **Check Firebase:** run the "Deploy to Firebase" workflow with mode `check`. It changes nothing and lists the live functions with their dates, and how the live rules and indexes differ from the branch.
   The same workflow in `deploy` mode now deploys Firestore without `--force`, so it never deletes an index.
1. **Before:** note the commit now in production, check that no network is on SMSala, and pick a quiet hour. Don't change SMS settings until step 6.
2. **Database first:** `firebase deploy --only firestore --project mabala-f2d65`. Don't use `--force`: it deletes indexes that aren't in the file. Wait until the indexes are ready.
3. **The two new functions** (`admin_sms_api`, `scheduled_sms`, both in europe-west1), then **three to try** (`admin_railsOverview`, `admin_railsTest`, `api`).
   Open the providers page and check that its counts and Beem's health still look right.
4. **The rest in groups of 40:** `node scripts/deploy-batches.mjs` prints the commands (25 in all) and runs nothing. After each group, check that no function failed and look for errors in the logs.
   If a group stops on a quota error, wait and run the same group again, with a smaller size if needed. Don't delete functions or raise limits to make room.
5. **Check that every function was updated** before going on: an old copy doesn't know SMSala. Then deploy the back office (`--only hosting:backoffice`).
6. **After:** sign up once on Beem and send one delivery code. Only then add the token and follow "Set up".

**Do not use the `deploy.yml` workflow for this release:** it deploys everything at once, with `--force`.

**To undo:** first choose **Move everything back to Beem** (30 seconds, no deployment). If the code itself is the problem, check out the noted commit and deploy the affected groups again. Do this only
after every network is back on Beem, because the old code can't use SMSala. The old code can still check codes sent by the new code. The two new functions can stay. Leave the new indexes and rules in place.

The time per group and the exact quota left are not known until the first groups run.

## How customers agree to promotional SMS
Nobody has agreed yet, so the list starts empty.

| Way | What the customer sees | Status |
|---|---|---|
| Paper or in-person form, recorded in the back office | A form with an unticked box | Works after the release |
| Web page `selonachipa.com/sms` | Enter the number, tick the box, enter the code from the SMS | Built; **closed until a Super Admin opens it** |
| Sign-up box, app switch | An unticked box or a switch, off at first | Not built; needs an app version |

Don't ask for consent by SMS, and don't count people who switched on "Deals and promotions" as agreed.

**The web page** (`backoffice/public/sms.html`, `functions/src/smsPromo/consentPage.ts`, through the existing `api` function)
- Consent is saved only after the right code: number, date, the exact words and their version, and "web page". The words are in `WORDINGS`; a change needs a new version there and on the page.
- The code goes out as OTP through the normal routing, with its own text, sessions (`otpConsentSessions`) and limits. It can't replace or use up a sign-up code, and creates no account. If a code
  doesn't arrive, the person asks again after 60 seconds and gets the same code. There is no automatic second route and it never uses Beem's own code service, because that writes its own text.
- Agreeing again after opting out works. The Stop link always wins if it comes later. Turning promotions off in the app also still wins.
- Limits (Promotional SMS → Web page): 3 codes per number a day and 6 in 30 days, 30 per internet address a day (and 10 in 10 minutes), 500 a day in total. Many phones can share one mobile
  network address, so raise the address limit (up to 50) if people are refused. That limit is only a first barrier, because an address can be faked. The number and daily limits can't be avoided this way.
- Campaigns reach everyone who agreed, with or without an account (see Promotional SMS).
- Back office: people who agreed by source and date, find a number, remove its consent. Super Admin only and audited.

**Privacy policy wording (approved 31 December 2026)**, in section 15, Marketing, of `backoffice/public/legal/privacy.html`. It is published with the release. The app's own shorter policy has no such section and is unchanged:
> If you agree to get offers and news by SMS, we keep your mobile number, the date, the wording you agreed to and where you agreed, so that we can send the messages and prove your choice. You can stop at any time with the link in every offer SMS, and this doesn't affect codes or updates about your orders.

## Questions for SMSala support
Their documentation doesn't answer these, and nothing here assumes an answer.
1. Is there a balance endpoint? (No balance is shown.)
2. Which `messageEncoding` value sends Unicode?
3. What do the error codes in `OperationCode` mean?
4. What is the rate limit, and the most recipients in one request?
5. Are callbacks signed or sent from fixed addresses? Are failed callbacks retried, and for how long?
6. Can customers reply STOP, and would we receive it?
7. Does `/Dlr/GetDetails` accept `messageId` as text? (We send it as text.)
8. When will "Selo" be ready on Airtel? Is it "Selo" that is ready for OTP and promotional SMS on MTN and Zamtel, and is it ready there for transactional SMS?
9. May delivery and collection codes be sent as OTP?
10. Is a repeated `userReferenceId` refused, or sent again?

Code: `functions/src/smsala/`, `functions/src/smsPromo/`, `functions/src/rails/`. Tests: `functions/test/smsala.test.ts`, `functions/rules-test/smsala.integration.test.ts`.
