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

## Event colors

Send the optional `color` field as an opaque CSS color. UTHCalendar's existing names (`royalblue`, `crimson`, and `darkorange`) work directly. Hex values and numeric `rgb()` or `hsl()` values also work. Invalid, translucent, and context-dependent colors use the provider's default.

- Google maps CSS colors to its event palette. The previous `colorId:<id>` format remains accepted for Google.
- CalDAV sends the closest CSS3 name. Apple Calendar may display the destination calendar color.
- Outlook maps colors to preset categories. Reconnect existing Outlook accounts to grant `MailboxSettings.ReadWrite` for category creation. If mailbox permissions are unavailable, the event is delivered with its existing or default color.
