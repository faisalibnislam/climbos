//! Job changes (docs/gaps-2026-12.md G8) on a scratch Directory: a lead the Directory now shows at a new company with
//! a new title gets one job_change signal, its old work email is marked unverified (and stays so), the editors get one
//! notification, the same change seen again adds nothing, and a title the workspace set itself is left alone.

use serde_json::{json, Value};

use super::propagate;
use crate::directory::rpc_testkit::{env, person};

#[test]
fn a_lead_at_a_new_company_gets_a_signal_and_its_old_email_is_checked_again() {
    let Some((e, _g)) = env("job-changes") else { return };
    e.import(
        "First",
        &[person(
            "ann@acme.com",
            json!({ "full_name": "Ann Acme", "title": "VP Marketing", "company_name": "Acme", "company_domain": "acme.com", "country": "US", "email_status": "valid" }),
        )],
    );
    let id = e.id_of("ann@acme.com");
    e.ok("directory_add_to_leads", json!({ "ws": e.ws, "people": [id] }));
    let contact = e.pg_one("select id::text as id, role, email_status, company_id::text as co from public.contacts where email = 'ann@acme.com'", &[]);
    let cid = contact["id"].as_str().unwrap().to_string();
    assert_eq!(contact["role"], json!("VP Marketing"));
    let co = contact["co"].as_str().map(str::to_string);
    if co.is_none() {
        // The lead needs a company to compare with.
        let made = e.pg_one("insert into public.companies (workspace_id, name, domain) values ($1::uuid, 'Acme', 'acme.com') returning id::text as id", &[json!(e.ws)]);
        e.pg("update public.contacts set company_id = $2::uuid where id = $1::uuid", &[json!(cid), made["id"].clone()]);
    }
    e.pg("update public.contacts set email_status = 'valid' where id = $1::uuid", &[json!(cid)]);

    // Nothing changed: no signal.
    let same = json!({ "id": id, "email": "ann@acme.com", "full_name": "Ann Acme", "title": "VP Marketing", "company_name": "Acme", "company_domain": "www.acme.com", "email_status": "valid" });
    propagate(&e.db.pg, &[row(&same)], None).unwrap();
    assert!(e.pg("select 1 from public.company_signals where kind = 'job_change'", &[]).is_empty());

    // The Directory now shows her as CMO at Globex.
    let moved = json!({ "id": id, "email": "ann@acme.com", "full_name": "Ann Acme", "title": "CMO", "company_name": "Globex", "company_domain": "globex.com", "email_status": "valid" });
    propagate(&e.db.pg, &[row(&moved)], None).unwrap();
    let s = e.pg("select contact_id::text as c, title, detail, category from public.company_signals where kind = 'job_change'", &[]);
    assert_eq!(s.len(), 1, "{s:?}");
    assert_eq!(s[0]["c"], json!(cid));
    assert_eq!(s[0]["title"], json!("Now CMO at Globex (was VP Marketing at Acme)"));
    assert_eq!(s[0]["detail"]["to_domain"], json!("globex.com"));
    assert_eq!(s[0]["detail"]["email_marked_unverified"], json!(true));
    let c = e.pg_one("select role, email_status, enrichment -> 'email_status' ->> 'source' as src from public.contacts where id = $1::uuid", &[json!(cid)]);
    assert_eq!((c["role"].clone(), c["email_status"].clone(), c["src"].clone()), (json!("CMO"), json!("unverified"), json!("job_change")));
    let n = e.pg("select title, body, link from public.notifications where kind = 'job_change'", &[]);
    assert!(!n.is_empty());
    assert_eq!(n[0]["title"], json!("A lead changed jobs"));
    assert!(n[0]["link"].as_str().unwrap().ends_with(&format!("/leads/contacts/{cid}")), "{n:?}");

    // Seen again (the next rebuild): no second signal, no second notification, the email stays unverified.
    let notes = n.len();
    propagate(&e.db.pg, &[row(&moved)], None).unwrap();
    assert_eq!(e.pg("select 1 from public.company_signals where kind = 'job_change'", &[]).len(), 1);
    assert_eq!(e.pg("select 1 from public.notifications where kind = 'job_change'", &[]).len(), notes);
    assert_eq!(e.pg_one("select email_status from public.contacts where id = $1::uuid", &[json!(cid)])["email_status"], json!("unverified"));

    // A title the workspace set itself isn't the Directory's: a different Directory title isn't a job change.
    e.pg(
        "update public.contacts set role = 'Chief Marketing Officer', enrichment = enrichment || '{\"role\": {\"source\": \"workspace\"}}' where id = $1::uuid",
        &[json!(cid)],
    );
    let retitled = json!({ "id": id, "email": "ann@acme.com", "full_name": "Ann Acme", "title": "Marketing Lead", "company_name": "Globex", "company_domain": "globex.com", "email_status": "valid" });
    propagate(&e.db.pg, &[row(&retitled)], None).unwrap();
    assert_eq!(e.pg("select 1 from public.company_signals where kind = 'job_change'", &[]).len(), 1);
}

fn row(v: &Value) -> super::Row {
    v.as_object().unwrap().clone().into_iter().collect()
}
