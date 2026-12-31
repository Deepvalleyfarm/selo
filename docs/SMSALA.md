# SMSala: second SMS gateway and promotional SMS

Beem stays the default. A Super Admin chooses the production gateway in back office → System → **Payment, SMS & email
providers** → **Production SMS gateway**. The choice reaches every server within 30 seconds. No deployment or app version is needed.

## Set up
1. **+ SMSala**: paste the API token and enter the OTP, transactional and promotional sender IDs. Never enter the SMSala login or password. The
   token is encrypted, never shown again, and only its last 4 characters are displayed.
2. **Check approved senders**: compares them with SMSala's own list for Zambia, per message type.
3. **Test** → **Send test SMS** to your own phone. **Ready for production?** lists anything still missing.
4. In **Production SMS gateway**, choose SMSala. Choose Beem as backup if you want one, give a reason and save.

The switch is refused until the token is saved, all three senders are approved for Zambia for their type, and a test was accepted in the last
24 hours. Saving the SMSala settings clears the last test.

## Switch back to Beem
Same card: choose Beem, give a reason, save. This is never blocked, even if SMSala is down. It takes up to 30 seconds. Running promotional campaigns
stay on the gateway they started with: pause or cancel them on the Promotional SMS page.

## How sending works
| Result | Meaning | What happens next |
|---|---|---|
| Accepted | SMSala took it (not yet delivered) | Wait for the delivery report |
| Refused | SMSala definitely didn't take it | Backup gateway, if set and automatic failover is on |
| Unconfirmed | Timeout, dropped connection or unreadable answer: it may have gone | Not sent again. Only a sign-up code may repeat, with the same code |

These rules now apply to every gateway, including per-country SMS setups. Before, any network error was retried or moved to the backup, which could send twice.

- **Message type:** OTP (3) for sign-up type codes and guardian contact codes. Transactional (2) for every other code and all order updates.
  Promotional (1) for campaigns and friend invitations.
- **Numbers:** Airtel 097/077, MTN 096/076, Zamtel 095/075, written as `09…`, `9…`, `260…` or `+260…`. 055/056/057 are refused until ZICTA confirms them.
- **Text:** plain SMS characters only. Curly quotes, long dashes and "…" are converted. Names lose emoji. Anything else is refused, and nothing is cut.
- **Resend code:** stays on SMSala and repeats the same code while it is valid. Beem's own code service is used only if Beem is the gateway or the allowed backup.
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

## Promotional SMS
Back office → Content → **Promotional SMS** (Super Admin only). Write → check recipients, parts and cost → test to yourself → type `SEND <count>`.

- **Consent:** only numbers with a recorded consent (date, source, where the proof is). No existing customer has one. "Deals and promotions"
  notifications, "Let sellers contact me" and accepting the terms are **not** SMS marketing consent and are never used.
- **Opt-out:** every message ends with `Stop: selonachipa.com/o/…`. The page has one button and works at once. It is checked again just before each
  send. Codes and order updates are unaffected.
- **Limits (adjustable):** 08:00–20:00 Zambian time, 1,000 a day, 2 per customer per week. Cost per part is blank until you enter it.
- **Sending:** `scheduled_sms` runs every minute with one instance, separate from codes. Batches of 50 numbers, 2 requests a second (set on the SMSala provider).
  Pause and cancel stop after the batch in progress. If the gateway refuses or doesn't confirm a whole batch, the campaign pauses itself.
- A campaign never changes gateway, never fails over and never texts a number twice. Numbers left in doubt end as "unconfirmed".

## Release
1. Functions: **all** of them ([exact list](SMSALA_DEPLOY_LIST.md)), because each one carries its own copy of the SMS code. New: `admin_sms_api`, `scheduled_sms` (europe-west1).
   Don't switch to SMSala until every function is deployed: an old copy doesn't know SMSala and its messages would fail.
2. Firestore rules and indexes (server-only collections; `smsMessages` removes itself after 90 days).
3. Back office hosting (the pages, and the `/o/**` address used by the opt-out link).

No new secret and no new app version.

## Real phone test (one Airtel, one MTN, one Zamtel)
Do these after the release, first with **Test**, then with SMSala as the gateway. Note the time each SMS arrives and the sender name shown.
1. **Sign-up code:** start sign-up with a number that has no account. The SMS has 6 digits, arrives once, and the app fills it in or accepts it.
2. **Resend:** start again, don't enter the code, wait 60 seconds and tap Resend. The second SMS has the same code, comes from SMSala, and works. Wait 2 more minutes: no extra SMS from Beem.
3. **Delivery code:** make a small parcel delivery to that number and ask for the code at the door. It has all 5 digits and is accepted. Tap resend once: same code.
4. **Promotional:** record consent for the three numbers (you agreed today, in person), send a campaign to one number at a time, open the Stop link, press the button, then check a second campaign skips that number.
5. In the back office, check the results table shows each network, and that messages move from accepted to delivered.
6. Switch back to Beem and repeat step 1 on one phone.

## Questions for SMSala support
Their documentation doesn't answer these, and nothing here assumes an answer.
1. Is there a balance endpoint? (No balance is shown.)
2. Which `messageEncoding` value sends Unicode?
3. What do the error codes in `OperationCode` mean?
4. What is the rate limit, and the most recipients in one request?
5. Are callbacks signed or sent from fixed addresses? Are failed callbacks retried, and for how long?
6. Can customers reply STOP, and would we receive it?
7. Does `/Dlr/GetDetails` accept `messageId` as text? (We send it as text.)
8. Is a repeated `userReferenceId` refused, or sent again?

Code: `functions/src/smsala/`, `functions/src/smsPromo/`, `functions/src/rails/`. Tests: `functions/test/smsala.test.ts`, `functions/rules-test/smsala.integration.test.ts`.
