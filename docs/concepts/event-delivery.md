# Delivering source events to connected calendars

Caldera accepts source event changes once and delivers them to the enabled calendar on each connected account. All requests use the application's API key and the user's `X-End-User-Id` header.

## Select a destination

Use `GET /v1/calendars?account_id=<account_id>` to get calendar IDs for a connected account. Each account can have one enabled destination.

For iCloud, the calendar list includes `writeAccess` from CalDAV privileges. Choose a calendar marked `granted`. A calendar marked `denied` or `unknown` cannot be enabled until iCloud confirms write access.

```http
PUT /v1/sync/destinations/<account_id>
Content-Type: application/json

{"calendar_id":"<provider_calendar_id>"}
```

Caldera schedules the user's current source events when a destination is enabled. `GET /v1/sync/destinations` returns destinations and delivery counts. `DELETE /v1/sync/destinations/<account_id>` pauses delivery for the account. Changing or pausing a destination leaves previously created provider events in that calendar. An operation already in flight can finish.

## Send a batch

```http
PUT /v1/sync/sources/uth/batches/schedule-42
Content-Type: application/json

{
  "changes": [
    {
      "operation": "upsert",
      "uid": "portal:class-125",
      "version": 7,
      "event": {
        "title": "Lịch học",
        "color": "royalblue",
        "start": {"dateTime":"2026-12-21T07:00:00+07:00","timeZone":"Asia/Ho_Chi_Minh"},
        "end": {"dateTime":"2026-12-21T08:00:00+07:00","timeZone":"Asia/Ho_Chi_Minh"},
        "sourceUrl": "https://school.example.edu/course/125"
      }
    },
    {"operation":"delete","uid":"portal:class-126","version":4}
  ]
}
```

Send at most 100 changes with distinct UIDs per batch. Each UID has its own increasing positive version. An upsert carries the complete event. `start` is required. Omit `end` for a deadline with only a start time. Caldera stores the event as supplied. iCloud/CalDAV writes `DTSTART` without `DTEND`. Google and Outlook send an end five minutes after a timed start.

Use `{"date":"YYYY-MM-DD"}` for all-day events. An explicit end date is exclusive. With no end, CalDAV uses the standard one-day duration, and Google and Outlook receive the following date as the exclusive end. A delete explicitly removes a source event from the enabled destinations. Events absent from the batch retain their current state.

Caldera returns `202` after SQLite commits. It keeps the current source events even if the user has yet to enable a destination. Replay the same batch ID and content if a response is lost. Reusing a batch ID or event version with different content returns `409`. Older event versions are ignored.

Delivery retries are tracked separately per calendar. Fix the account permissions and select the same calendar again to restart deliveries blocked by a permanent provider error.

## Delete all synced events and disconnect

Send `DELETE /v1/sync/calendars` with the same API key and `X-End-User-Id` used for batches. Caldera stores the cleanup request and returns `202` with a `Location` header. Poll `GET /v1/sync/calendars/cleanup` until `status` is `completed`. A repeated delete after completion returns `200` if there is no new data to remove.

Caldera deletes tracked events from all of the user's destinations, including paused and previously selected calendars. Personal events and the destination calendars themselves are preserved. It stops tracked provider watches, handles credentials, and then purges the user's local calendar data and connections. Batch receipts are retained so replaying an accepted batch does not recreate events. New batches and destination changes return `409` while cleanup is in progress. `DELETE /v1/accounts/<account_id>` returns `409` for an account with tracked deliveries so Caldera can keep the information needed to find those events.

The status response counts pending and failed event copies across destinations. `blocked_accounts` identifies provider connections that require attention. `last_error` reports watch or credential cleanup failures, and `credentials` gives the outcome for each account. Transient provider failures are retried. If a provider has removed access, restore permissions or reconnect that same account during `deleting`. Call `DELETE /v1/sync/calendars` again to retry blocked deletions. Caldera keeps the affected event mappings until the provider confirms deletion.

- Google revokes the OAuth grant when the account is no longer connected to another Caldera user. `shared_grant_retained` means another connection still uses the grant. [Google OAuth revocation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke)
- iCloud and other CalDAV providers return `manual_required` after Caldera removes the stored credential. Revoke the app-specific password from the provider account if the grant should also be removed there. [Apple app-specific passwords](https://support.apple.com/en-us/102654)
- Microsoft returns `manual_required` after Caldera removes its local OAuth credentials. Remove the app's consent in Microsoft if the grant should also be removed there. [Microsoft Entra app permissions](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/manage-application-permissions)

## Event colors

Send the optional `color` field as an opaque CSS color. UTHCalendar's existing names (`royalblue`, `crimson`, and `darkorange`) work directly. Hex values and numeric `rgb()` or `hsl()` values also work. Invalid, translucent, and context-dependent colors use the provider's default.

- Google maps CSS colors to its event palette. The previous `colorId:<id>` format remains accepted for Google.
- CalDAV sends the closest CSS3 name. Apple Calendar may display the destination calendar color.
- Outlook maps colors to preset categories. Reconnect existing Outlook accounts to grant `MailboxSettings.ReadWrite` for category creation. If mailbox permissions are unavailable, the event is delivered with its existing or default color.
