//! outreach_calendar (every 15 minutes, on the Mac holding the sending lease): "Meeting booked" from the team's
//! calendars (gap G11, owner decision 2026-12-07).
//!
//! Mailboxes connected with read-only calendar access (Google `calendar.readonly`, Microsoft `Calendars.Read`; the
//! `calendar` capability) have their events from a day ago to 60 days ahead read with the mailbox's own sign-in. For
//! each event that isn't cancelled, the other attendees (not this mailbox, not a room, not someone who declined) go to
//! `record_calendar_meeting()`, which marks people in the workspace with those addresses as Meeting booked: their
//! outreach conversation's label (as a rule: a person's own label stays), their deal and a timeline line, once per
//! person and event. Nothing about the event is stored but its start, a hash of its id and the mailbox.
//!
//! A mailbox whose calendar answers "no permission" is skipped (never marked as needing a sign-in: its mail still
//! works); the mailbox page offers "Allow calendar" for mailboxes without the capability.

use serde_json::{json, Value};

use super::mail::{api_with, open_client, Client, MailError, MailboxRef};
use crate::tasks::crypto::sha256_hex;
use crate::tasks::db::text;
use crate::tasks::{TaskCtx, TaskError, TaskFuture};

const DAY_MS: i64 = 86_400_000;
/// Read from this long ago (a meeting booked for later today, or just held) to this far ahead.
const BEHIND_MS: i64 = DAY_MS;
const AHEAD_MS: i64 = 60 * DAY_MS;
const MAX_PAGES: usize = 8;

/// One event as `record_calendar_meeting` takes it.
#[derive(Debug, Clone, PartialEq)]
pub struct Meeting {
    /// sha256 of the event's iCalendar id and start (the same across teammates' calendars), else provider and id.
    pub key: String,
    /// RFC 3339, UTC.
    pub starts_at: String,
    /// Lower-case addresses of the other people on it.
    pub attendees: Vec<String>,
}

fn utc(s: &str) -> Option<String> {
    use chrono::{DateTime, NaiveDate, NaiveDateTime, SecondsFormat, Utc};
    if let Ok(d) = DateTime::parse_from_rfc3339(s) {
        return Some(d.with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Secs, true));
    }
    // Graph with `Prefer: outlook.timezone="UTC"`: "2026-12-10T15:00:00.0000000" (no zone).
    if let Ok(d) = NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f") {
        return Some(d.and_utc().to_rfc3339_opts(SecondsFormat::Secs, true));
    }
    // An all-day event: its date.
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok().and_then(|d| d.and_hms_opt(0, 0, 0)).map(|d| d.and_utc().to_rfc3339_opts(SecondsFormat::Secs, true))
}

fn key_of(provider: &str, id: &str, ical: Option<&str>, starts_at: &str) -> String {
    match ical.filter(|u| !u.is_empty()) {
        Some(u) => sha256_hex(format!("ical:{u}:{starts_at}").as_bytes()),
        None => sha256_hex(format!("{provider}:{id}").as_bytes()),
    }
}

fn address(v: &Value) -> Option<String> {
    let a = v.as_str()?.trim().to_lowercase();
    (a.contains('@') && a.len() <= 320 && !a.contains(char::is_whitespace)).then_some(a)
}

fn push_unique(list: &mut Vec<String>, a: String, me: &str) {
    if a != me && !list.contains(&a) {
        list.push(a);
    }
}

/// Google Calendar's `events.list` page: the meetings in it and the next page's token.
pub fn google_meetings(page: &Value, me: &str) -> (Vec<Meeting>, Option<String>) {
    let me = me.to_lowercase();
    let mut out = Vec::new();
    for e in page["items"].as_array().into_iter().flatten() {
        if e["status"] == json!("cancelled") {
            continue;
        }
        let Some(id) = e["id"].as_str() else { continue };
        let Some(starts_at) = e["start"]["dateTime"].as_str().or_else(|| e["start"]["date"].as_str()).and_then(utc) else { continue };
        let mut attendees = Vec::new();
        for a in e["attendees"].as_array().into_iter().flatten() {
            if a["self"] == json!(true) || a["resource"] == json!(true) || a["responseStatus"] == json!("declined") {
                continue;
            }
            if let Some(addr) = address(&a["email"]) {
                push_unique(&mut attendees, addr, &me);
            }
        }
        if e["organizer"]["self"] != json!(true) {
            if let Some(addr) = address(&e["organizer"]["email"]) {
                push_unique(&mut attendees, addr, &me);
            }
        }
        if attendees.is_empty() {
            continue;
        }
        out.push(Meeting { key: key_of("google", id, e["iCalUID"].as_str(), &starts_at), starts_at, attendees });
    }
    (out, page["nextPageToken"].as_str().filter(|t| !t.is_empty()).map(String::from))
}

/// Microsoft Graph's `calendarView` page (UTC times): the meetings in it and the next page's link.
pub fn graph_meetings(page: &Value, me: &str) -> (Vec<Meeting>, Option<String>) {
    let me = me.to_lowercase();
    let mut out = Vec::new();
    for e in page["value"].as_array().into_iter().flatten() {
        if e["isCancelled"] == json!(true) {
            continue;
        }
        let Some(id) = e["id"].as_str() else { continue };
        let Some(starts_at) = e["start"]["dateTime"].as_str().and_then(utc) else { continue };
        let mut attendees = Vec::new();
        for a in e["attendees"].as_array().into_iter().flatten() {
            if a["type"] == json!("resource") || a["status"]["response"] == json!("declined") {
                continue;
            }
            if let Some(addr) = address(&a["emailAddress"]["address"]) {
                push_unique(&mut attendees, addr, &me);
            }
        }
        if let Some(addr) = address(&e["organizer"]["emailAddress"]["address"]) {
            push_unique(&mut attendees, addr, &me);
        }
        if attendees.is_empty() {
            continue;
        }
        out.push(Meeting { key: key_of("outlook", id, e["iCalUId"].as_str(), &starts_at), starts_at, attendees });
    }
    let next = page["@odata.nextLink"].as_str().filter(|l| l.starts_with("https://graph.microsoft.com/")).map(String::from);
    (out, next)
}

fn iso(ms: i64) -> String {
    crate::db::values::iso_from_unix_ms(ms)
}

/// The meetings in one mailbox's calendar around `now`, read with its access token.
pub async fn read_meetings(ctx: &TaskCtx, provider: &str, token: &str, me: &str, now: i64) -> Result<Vec<Meeting>, MailError> {
    let enc = super::mail::encode_uri_component;
    let (from, to) = (iso(now - BEHIND_MS), iso(now + AHEAD_MS));
    let mut all = Vec::new();
    if provider == "gmail" {
        let mut page_token: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let mut url = format!(
                "https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin={}&timeMax={}&fields={}",
                enc(&from),
                enc(&to),
                enc("items(id,iCalUID,status,start,organizer(email,self),attendees(email,self,resource,responseStatus)),nextPageToken")
            );
            if let Some(t) = &page_token {
                url.push_str(&format!("&pageToken={}", enc(t)));
            }
            let (_, body, _) = api_with(ctx, token, "GET", &url, None, Vec::new(), &[]).await?;
            let (found, next) = google_meetings(&body.unwrap_or(Value::Null), me);
            all.extend(found);
            match next {
                Some(n) => page_token = Some(n),
                None => break,
            }
        }
    } else {
        let mut url = format!(
            "https://graph.microsoft.com/v1.0/me/calendarView?startDateTime={}&endDateTime={}&$top=100&$select={}",
            enc(&from),
            enc(&to),
            enc("id,iCalUId,isCancelled,start,organizer,attendees")
        );
        for _ in 0..MAX_PAGES {
            let (_, body, _) = api_with(ctx, token, "GET", &url, None, Vec::new(), &[("accept", "application/json"), ("prefer", "outlook.timezone=\"UTC\"")]).await?;
            let (found, next) = graph_meetings(&body.unwrap_or(Value::Null), me);
            all.extend(found);
            match next {
                Some(n) => url = n,
                None => break,
            }
        }
    }
    Ok(all)
}

/// Hands each meeting to `record_calendar_meeting()`; returns how many people were newly marked.
pub async fn record_meetings(ctx: &TaskCtx, mailbox_id: &str, meetings: &[Meeting]) -> Result<i64, TaskError> {
    let mut marked = 0;
    for m in meetings {
        let r = ctx
            .db
            .service_row("select public.record_calendar_meeting($1::uuid, $2, $3::timestamptz, $4::text[]) as n", &[json!(mailbox_id), json!(m.key), json!(m.starts_at), json!(m.attendees)])
            .await?;
        marked += r.and_then(|r| r["n"].as_i64()).unwrap_or(0);
    }
    Ok(marked)
}

pub fn outreach_calendar(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let now = super::now_ms();
        let rows = ctx
            .db
            .service_rows(
                "select id::text, workspace_id::text, connection_id::text, source, pool_mailbox_id::text, provider, address from public.outreach_mailboxes
                 where 'calendar' = any (capabilities) and source <> 'managed' and connection_id is not null and status <> 'error'
                 order by calendar_synced_at nulls first limit 50",
                &[],
            )
            .await?;
        let (mut read, mut marked) = (0, 0);
        for r in &rows {
            let t = |k: &str| text(r, k).unwrap_or_default();
            let m = MailboxRef { id: t("id"), workspace_id: t("workspace_id"), connection_id: text(r, "connection_id"), source: t("source"), pool_mailbox_id: text(r, "pool_mailbox_id"), provider: t("provider"), address: t("address") };
            let token = match open_client(&ctx, &m).await {
                Ok(Client::Gmail { token }) | Ok(Client::Graph { token, .. }) => token,
                Ok(_) => continue,
                Err(e) => {
                    ctx.log.info("calendar not read", Some(json!({ "mailbox_id": m.id, "error": e.message() })));
                    continue;
                }
            };
            match read_meetings(&ctx, &m.provider, &token, &m.address, now).await {
                Ok(meetings) => {
                    marked += record_meetings(&ctx, &m.id, &meetings).await?;
                    read += 1;
                    ctx.db.service_rows("update public.outreach_mailboxes set calendar_synced_at = now() where id = $1", &[json!(m.id)]).await?;
                }
                // No calendar permission after all, or the provider is down: mail is unaffected; try again later.
                Err(e) => ctx.log.info("calendar not read", Some(json!({ "mailbox_id": m.id, "error": e.message() }))),
            }
        }
        if marked > 0 {
            ctx.log.info("meetings booked from calendars", Some(json!({ "mailboxes": read, "people": marked })));
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::http::HttpResponse;
    use crate::tasks::testkit::{workspace, Kit};

    #[test]
    fn google_events_give_the_other_attendees() {
        let page = json!({ "items": [
            { "id": "e1", "iCalUID": "u1@google.com", "status": "confirmed", "start": { "dateTime": "2026-12-10T10:00:00+01:00" },
              "organizer": { "email": "me@acme.test", "self": true },
              "attendees": [ { "email": "me@acme.test", "self": true }, { "email": " Ada@Example.com ", "responseStatus": "accepted" },
                             { "email": "room@resource.calendar.google.com", "resource": true }, { "email": "bob@example.com", "responseStatus": "declined" } ] },
            { "id": "e2", "status": "cancelled", "start": { "dateTime": "2026-12-11T10:00:00Z" }, "attendees": [ { "email": "cy@example.com" } ] },
            { "id": "e3", "start": { "date": "2026-12-12" }, "organizer": { "email": "dee@example.com" } },
            { "id": "e4", "start": { "dateTime": "2026-12-13T10:00:00Z" }, "attendees": [ { "email": "me@acme.test", "self": true } ] }
        ], "nextPageToken": "p2" });
        let (m, next) = google_meetings(&page, "ME@acme.test");
        assert_eq!(next.as_deref(), Some("p2"));
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].attendees, vec!["ada@example.com".to_string()]);
        assert_eq!(m[0].starts_at, "2026-12-10T09:00:00Z");
        assert_eq!(m[0].key, sha256_hex(b"ical:u1@google.com:2026-12-10T09:00:00Z"));
        assert_eq!(m[1].attendees, vec!["dee@example.com".to_string()], "someone who invited us counts");
        assert_eq!(m[1].starts_at, "2026-12-12T00:00:00Z");
        assert_eq!(m[1].key, sha256_hex(b"google:e3"));
    }

    #[test]
    fn graph_events_give_the_other_attendees() {
        let page = json!({ "value": [
            { "id": "AAMk1", "iCalUId": "040000008200E0", "isCancelled": false, "start": { "dateTime": "2026-12-10T15:00:00.0000000", "timeZone": "UTC" },
              "organizer": { "emailAddress": { "address": "me@acme.test" } },
              "attendees": [ { "type": "required", "status": { "response": "accepted" }, "emailAddress": { "address": "Ada@Example.com" } },
                             { "type": "resource", "emailAddress": { "address": "room@acme.test" } },
                             { "type": "optional", "status": { "response": "declined" }, "emailAddress": { "address": "bob@example.com" } } ] },
            { "id": "AAMk2", "isCancelled": true, "start": { "dateTime": "2026-12-11T15:00:00.0000000" }, "attendees": [ { "emailAddress": { "address": "cy@example.com" } } ] }
        ], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/calendarView?$skip=100" });
        let (m, next) = graph_meetings(&page, "me@acme.test");
        assert_eq!(next.as_deref(), Some("https://graph.microsoft.com/v1.0/me/calendarView?$skip=100"));
        assert_eq!(m, vec![Meeting { key: sha256_hex(b"ical:040000008200E0:2026-12-10T15:00:00Z"), starts_at: "2026-12-10T15:00:00Z".into(), attendees: vec!["ada@example.com".into()] }]);
        // A next link anywhere else is never followed.
        assert_eq!(graph_meetings(&json!({ "value": [], "@odata.nextLink": "https://evil.test/x" }), "me@acme.test").1, None);
    }

    #[test]
    fn reads_pages_and_marks_meeting_booked_once() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "calendar").await;
            let ada = kit.owner("insert into public.contacts (workspace_id, full_name, email, kind) values ($1::uuid, 'Ada', 'ada@example.com', 'business') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let bea = kit.owner("insert into public.contacts (workspace_id, full_name, email, other_emails, kind) values ($1::uuid, 'Bea', 'bea@work.test', array['bea@home.test'], 'business') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let mb = kit.owner("insert into public.outreach_mailboxes (workspace_id, provider, address, status, capabilities) values ($1::uuid, 'gmail', 'me@acme.test', 'active', array['send','read','calendar']) returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            // Ada has an outreach conversation; Bea only an open deal.
            let thread = kit.owner("insert into public.outreach_threads (workspace_id, mailbox_id, contact_id, subject, counterpart) values ($1::uuid, $2::uuid, $3::uuid, 'Hi', 'ada@example.com') returning id::text", &[json!(ws), json!(mb), json!(ada)]).await[0]["id"].as_str().unwrap().to_string();
            kit.owner("insert into public.deals (workspace_id, title, contact_id, stage, source) values ($1::uuid, 'Bea deal', $2::uuid, 'lead', 'manual')", &[json!(ws), json!(bea)]).await;

            let pages = [
                json!({ "items": [ { "id": "e1", "start": { "dateTime": "2026-12-10T10:00:00Z" }, "attendees": [ { "email": "me@acme.test", "self": true }, { "email": "ada@example.com" } ] } ], "nextPageToken": "p2" }),
                json!({ "items": [ { "id": "e2", "start": { "dateTime": "2026-12-11T10:00:00Z" }, "attendees": [ { "email": "bea@home.test" }, { "email": "stranger@else.test" } ] } ] }),
            ];
            let http = FakeHttp::new(move |r| {
                assert!(r.url.starts_with("https://www.googleapis.com/calendar/v3/calendars/primary/events?"));
                assert!(r.headers.iter().any(|(k, v)| k == "authorization" && v == "Bearer tok"));
                let page = if r.url.contains("pageToken=p2") { &pages[1] } else { &pages[0] };
                Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "application/json".into())], body: page.to_string().into_bytes() })
            });
            let (ctx, _) = kit.ctx("outreach_calendar", http, &[]);
            let meetings = read_meetings(&ctx, "gmail", "tok", "me@acme.test", 1_765_000_000_000).await.unwrap();
            assert_eq!(meetings.len(), 2);
            assert_eq!(record_meetings(&ctx, &mb, &meetings).await.unwrap(), 2);
            // The same events next time: nothing new.
            assert_eq!(record_meetings(&ctx, &mb, &meetings).await.unwrap(), 0);

            let t = kit.owner("select label, label_source from public.outreach_threads where id = $1::uuid", &[json!(thread)]).await;
            assert_eq!(t[0], json!({ "label": "meeting_booked", "label_source": "rule" }));
            let lines = kit.owner("select c.full_name, a.title from public.activities a join public.contacts c on c.id = a.contact_id where a.workspace_id = $1::uuid and a.kind = 'meeting.booked' order by c.full_name", &[json!(ws)]).await;
            assert_eq!(lines, vec![json!({ "full_name": "Ada", "title": "Meeting booked" }), json!({ "full_name": "Bea", "title": "Meeting booked" })]);
            let deal = kit.owner("select stage::text as stage from public.deals where contact_id = $1::uuid", &[json!(bea)]).await;
            assert_eq!(deal[0]["stage"], json!("booked"));
            let kept = kit.owner("select count(*)::int as n, bool_and(event_key ~ '^[a-f0-9]{64}$') as hashed from public.calendar_meetings where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(kept[0], json!({ "n": 2, "hashed": true }));
        });
    }
}
