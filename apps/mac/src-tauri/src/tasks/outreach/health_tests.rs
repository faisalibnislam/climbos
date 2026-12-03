//! outreach_health on a temporary native cluster: a mailbox paused for bounces, an A/B winner locked in, a pool
//! mailbox moved up a warm-up stage.

use serde_json::json;

use super::health::{pick_winners, run_managed_health, run_outreach_health, spike_pause_reason};
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::testkit::{workspace, Kit};

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[test]
fn health_pauses_a_bouncing_mailbox_picks_a_winner_and_moves_the_pool_on() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, uid) = workspace(&kit, "health").await;
        let (mb, quiet, batch, pool, pool_mb) = (id(), id(), id(), id(), id());
        let steps = json!([{ "subject": "Hi", "body": "Hello", "variants": [{ "subject": "Hey", "body": "Hello there" }, { "subject": "Yo", "body": "Hi there" }] }]).to_string();
        kit.owner_script(&format!(
            "set session_replication_role = replica;
             insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{uid}', 'owner') on conflict do nothing;
             insert into public.outreach_mailboxes (id, workspace_id, provider, address, status, capabilities) values
               ('{mb}', '{ws}', 'gmail', 'ada@acme.test', 'active', array['send','read']),
               ('{quiet}', '{ws}', 'gmail', 'bea@acme.test', 'active', array['send','read']);
             insert into public.outreach_batches (id, workspace_id, name, engine, status, steps, settings) values ('{batch}', '{ws}', 'Campaign', 'v2', 'sending', '{steps}'::jsonb, '{{}}'::jsonb);
             -- 60 emails in the last week, 5 hard bounces: 8%, so the mailbox is paused.
             insert into public.outreach_messages (workspace_id, mailbox_id, direction, kind, status, sent_at)
               select '{ws}', '{mb}', 'out', 'campaign', 'sent', now() - interval '1 day' from generate_series(1, 60);
             insert into public.outreach_messages (workspace_id, mailbox_id, direction, kind, status, received_at, bounce)
               select '{ws}', '{mb}', 'in', 'bounce', 'received', now() - interval '1 day', '{{\"hard\": true}}'::jsonb from generate_series(1, 5);
             -- Three versions of step 0, 1000 emails each, from 10 days ago: 50, 80 and 95 replies.
             insert into public.outreach_threads (id, workspace_id, mailbox_id, batch_id, subject)
               select ('00000000-0000-4000-8000-' || lpad(v.n::text || lpad(g::text, 6, '0'), 12, '0'))::uuid, '{ws}', '{quiet}', '{batch}', 'Hi'
               from (values (1), (2), (3)) as v(n), generate_series(1, 1000) g;
             insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, direction, kind, status, step, variant, sent_at, created_at)
               select '{ws}', '{quiet}', ('00000000-0000-4000-8000-' || lpad(v.n::text || lpad(g::text, 6, '0'), 12, '0'))::uuid, '{batch}', 'out', 'campaign', 'sent', 0,
                 (array['A','B','C'])[v.n], now() - interval '10 days', now() - interval '10 days'
               from (values (1), (2), (3)) as v(n), generate_series(1, 1000) g;
             insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, direction, kind, status, received_at, created_at)
               select '{ws}', '{quiet}', ('00000000-0000-4000-8000-' || lpad(v.n::text || lpad(g::text, 6, '0'), 12, '0'))::uuid, '{batch}', 'in', 'reply', 'received', now() - interval '9 days', now() - interval '20 days'
               from (values (1, 50), (2, 80), (3, 95)) as v(n, k), generate_series(1, 1000) g where g <= v.k;
             -- A pool mailbox at stage 2 for 8 days with 40 clean sends this week: it moves to stage 3.
             insert into public.outreach_pool_mailboxes (id, provider, address, status, warmup_stage, stage_changed_at, daily_cap) values ('{pool}', 'gmail', 'pool@pool.test', 'active', 2, now() - interval '8 days', 40);
             insert into public.outreach_mailboxes (id, workspace_id, source, pool_mailbox_id, provider, address, status, capabilities) values ('{pool_mb}', '{ws}', 'managed', '{pool}', 'gmail', 'pool@pool.test', 'active', array['send']);
             insert into public.outreach_messages (workspace_id, mailbox_id, direction, kind, status, sent_at)
               select '{ws}', '{pool_mb}', 'out', 'campaign', 'sent', now() - interval '1 day' from generate_series(1, 40);
             reset session_replication_role;"
        ))
        .await;
        let (ctx, _) = kit.ctx("outreach_health", FakeHttp::status(500), &[]);
        let now = super::now_ms();
        let (checked, paused, winners) = run_outreach_health(&ctx, now).await.unwrap();
        assert_eq!((checked, paused, winners), (3, 1, 1));
        let m = kit.owner("select status, auto_paused, status_reason, health->>'band' as band, (health->>'bounces_7d')::int as bounces, health_score from public.outreach_mailboxes where id = $1", &[json!(mb)]).await;
        assert_eq!((m[0]["status"].clone(), m[0]["auto_paused"].clone(), m[0]["bounces"].clone()), (json!("paused"), json!(true), json!(5)));
        assert_eq!(m[0]["status_reason"], "5 of the last 60 emails bounced (8%). Paused to protect your mailbox: check the list, then resume.");
        assert_eq!(m[0]["band"], "watch");
        // The owners are told through public.notify (team members; the kit has none, so nothing is stored).
        let quiet_row = kit.owner("select status, health->>'band' as band from public.outreach_mailboxes where id = $1", &[json!(quiet)]).await;
        assert_eq!((quiet_row[0]["status"].clone(), quiet_row[0]["band"].clone()), (json!("active"), json!("healthy")));
        let state = kit.owner("select variant_state->'0'->>'winner' as winner from public.outreach_batches where id = $1", &[json!(batch)]).await;
        assert_eq!(state[0]["winner"], "C");
        // Decided once.
        assert_eq!(pick_winners(&ctx, now).await.unwrap(), 0);

        let (checked, advanced, paused, links) = run_managed_health(&ctx, now, None).await.unwrap();
        assert_eq!((checked, advanced, paused, links), (1, 1, 0, false));
        let p = kit.owner("select warmup_stage from public.outreach_pool_mailboxes where id = $1", &[json!(pool)]).await;
        assert_eq!(p[0]["warmup_stage"], 3);
        let svc = kit.owner("select health->>'links_ready' as links, (health->>'pool_in_use')::int as in_use from public.outreach_managed_service", &[]).await;
        if let Some(s) = svc.first() {
            assert_eq!((s["links"].clone(), s["in_use"].clone()), (json!("false"), json!(1)));
        }
    });
}

#[test]
fn a_bounce_spike_today_pauses_a_mailbox_the_weekly_rule_would_miss() {
    // The rule alone: enough sends, enough bounces, a real share.
    assert_eq!(spike_pause_reason(9.0, 5.0), None);
    assert_eq!(spike_pause_reason(40.0, 2.0), None);
    assert_eq!(spike_pause_reason(40.0, 3.0), None);
    assert!(spike_pause_reason(12.0, 4.0).unwrap().starts_with("4 of the 12 emails sent in the last day bounced (33%). Paused to protect your mailbox. To fix it:"));

    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, uid) = workspace(&kit, "spike").await;
        let (mb, old) = (id(), id());
        kit.owner_script(&format!(
            "set session_replication_role = replica;
             insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{uid}', 'owner') on conflict do nothing;
             insert into public.outreach_mailboxes (id, workspace_id, provider, address, status, capabilities) values
               ('{mb}', '{ws}', 'gmail', 'new@acme.test', 'active', array['send','read']),
               ('{old}', '{ws}', 'gmail', 'old@acme.test', 'active', array['send','read']);
             -- A new mailbox: 12 emails today (under the weekly rule's 50), 4 hard bounces.
             insert into public.outreach_messages (workspace_id, mailbox_id, direction, kind, status, sent_at)
               select '{ws}', '{mb}', 'out', 'campaign', 'sent', now() - interval '3 hours' from generate_series(1, 12);
             insert into public.outreach_messages (workspace_id, mailbox_id, direction, kind, status, received_at, bounce)
               select '{ws}', '{mb}', 'in', 'bounce', 'received', now() - interval '1 hour', '{{\"hard\": true}}'::jsonb from generate_series(1, 4);
             -- The same bounces, but three days ago: not a spike today.
             insert into public.outreach_messages (workspace_id, mailbox_id, direction, kind, status, sent_at)
               select '{ws}', '{old}', 'out', 'campaign', 'sent', now() - interval '3 days' from generate_series(1, 12);
             insert into public.outreach_messages (workspace_id, mailbox_id, direction, kind, status, received_at, bounce)
               select '{ws}', '{old}', 'in', 'bounce', 'received', now() - interval '3 days', '{{\"hard\": true}}'::jsonb from generate_series(1, 4);
             reset session_replication_role;"
        ))
        .await;
        let (ctx, _) = kit.ctx("outreach_health", FakeHttp::status(500), &[]);
        let (_, paused, _) = run_outreach_health(&ctx, super::now_ms()).await.unwrap();
        assert_eq!(paused, 1);
        let m = kit.owner("select status, auto_paused, status_reason from public.outreach_mailboxes where id = $1", &[json!(mb)]).await;
        assert_eq!((m[0]["status"].clone(), m[0]["auto_paused"].clone()), (json!("paused"), json!(true)));
        assert!(m[0]["status_reason"].as_str().unwrap().starts_with("4 of the 12 emails sent in the last day bounced (33%)."));
        let o = kit.owner("select status from public.outreach_mailboxes where id = $1", &[json!(old)]).await;
        assert_eq!(o[0]["status"], "active");
    });
}
