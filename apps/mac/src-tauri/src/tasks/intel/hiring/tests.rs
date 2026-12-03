use std::sync::Arc;

use serde_json::json;

use super::*;
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpError, HttpErrorKind, HttpResponse};

const NOW: f64 = 1_796_000_000_000.0;

/// Answers each URL by the first route it starts with (404 otherwise); a status of 0 is a network failure.
fn fake(routes: &[(&str, u16, &str)]) -> Arc<FakeHttp> {
    let routes: Vec<(String, u16, String)> = routes.iter().map(|(u, s, b)| (u.to_string(), *s, b.to_string())).collect();
    FakeHttp::new(move |req| match routes.iter().find(|(u, _, _)| req.url.starts_with(u.as_str())) {
        Some((_, 0, _)) => Err(HttpError { kind: HttpErrorKind::Failed, message: "connect ECONNREFUSED".into() }),
        Some((_, s, b)) => Ok(HttpResponse { status: *s, headers: vec![], body: b.as_bytes().to_vec() }),
        None => Ok(HttpResponse { status: 404, headers: vec![], body: vec![] }),
    })
}

fn board(provider: &str, token: &str) -> AtsBoard {
    let url = super::super::ats_boards::board_url(provider, token, None, None);
    AtsBoard { provider: provider.into(), token: token.into(), url, region: None, tld: None }
}

fn read(http: &FakeHttp, b: &AtsBoard) -> Result<Option<BoardJobs>, String> {
    let cache = RobotsCache::default();
    let o = HiringOpts { timeout_ms: None, now_ms: Some(NOW), robots: &cache };
    tauri::async_runtime::block_on(fetch_jobs(http, b, &o))
}

fn titles(r: &Option<BoardJobs>) -> Vec<String> {
    r.as_ref().map(|r| r.jobs.iter().map(|j| j.title.clone()).collect()).unwrap_or_default()
}


fn job(title: &str, dept: Option<&str>, loc: Option<&str>) -> Job {
    Job { title: title.into(), department: dept.map(str::to_string), location: loc.map(str::to_string), text: None, url: None }
}

#[test]
fn greenhouse_reads_jobs_and_departments() {
    let b = board("greenhouse", "acme");
    assert_eq!(feed_url(&b).unwrap(), "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true");
    let http = fake(&[
        ("https://boards-api.greenhouse.io/v1/boards/acme/jobs", 200, r#"{"jobs":[{"id":1,"title":" Senior  Engineer ","location":{"name":"London"},"content":"&lt;p&gt;Build &amp;amp; ship&lt;/p&gt;","absolute_url":"https://job-boards.greenhouse.io/acme/jobs/1"},{"id":2,"title":"Office Manager"},{"id":3}]}"#),
        ("https://boards-api.greenhouse.io/v1/boards/acme/departments", 200, r#"{"departments":[{"name":"Engineering","jobs":[{"id":1}]},{"name":"No Department","jobs":[{"id":2}]}]}"#),
    ]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r.jobs[0], Job { title: "Senior Engineer".into(), department: Some("Engineering".into()), location: Some("London".into()), text: Some("Build & ship".into()), url: Some("https://job-boards.greenhouse.io/acme/jobs/1".into()) });
    assert_eq!(r.jobs[1], job("Office Manager", None, None));
    assert_eq!(r.jobs.len(), 2);
    // The first four providers are documented public APIs: no robots.txt read.
    assert!(http.requests().iter().all(|q| !q.url.ends_with("/robots.txt")));
    let q = &http.requests()[0];
    assert!(q.headers.iter().any(|(k, v)| k == "user-agent" && v.starts_with("ClimbosBot/")));
    assert!(q.headers.iter().any(|(k, v)| k == "accept" && v == "application/json"));
    assert_eq!((q.timeout_ms, q.max_bytes), (15_000, 12_000_000));
}

#[test]
fn greenhouse_departments_failing_still_reads_the_jobs() {
    let http = fake(&[("https://boards-api.greenhouse.io/v1/boards/acme/jobs", 200, r#"{"jobs":[{"id":1,"title":"Engineer"}]}"#), ("https://boards-api.greenhouse.io/v1/boards/acme/departments", 200, "not json")]);
    assert_eq!(titles(&read(&http, &board("greenhouse", "acme")).unwrap()), vec!["Engineer"]);
}

#[test]
fn lever_pages_and_regions() {
    let mut b = board("lever", "acme");
    assert_eq!(feed_url(&b).unwrap(), "https://api.lever.co/v0/postings/acme?mode=json&limit=250");
    b.region = Some("eu".into());
    assert_eq!(feed_url(&b).unwrap(), "https://api.eu.lever.co/v0/postings/acme?mode=json&limit=250");
    let http = fake(&[("https://api.eu.lever.co/", 200, r#"[{"text":"Designer","categories":{"team":"Design","location":"Berlin"},"descriptionPlain":"Make it nice","hostedUrl":"https://jobs.lever.co/acme/1"}]"#)]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r.jobs, vec![Job { title: "Designer".into(), department: Some("Design".into()), location: Some("Berlin".into()), text: Some("Make it nice".into()), url: Some("https://jobs.lever.co/acme/1".into()) }]);
    assert!(!r.more);
    // A full page: the count is a floor.
    let page: Vec<_> = (0..LEVER_PAGE).map(|i| json!({ "text": format!("Role {i}") })).collect();
    let body = serde_json::to_string(&page).unwrap();
    let http = fake(&[("https://api.lever.co/", 200, &body)]);
    let r = read(&http, &board("lever", "acme")).unwrap().unwrap();
    assert_eq!((r.jobs.len(), r.more), (LEVER_PAGE, true));
}

#[test]
fn ashby_skips_unlisted_roles() {
    let b = board("ashby", "Acme Inc");
    assert_eq!(feed_url(&b).unwrap(), "https://api.ashbyhq.com/posting-api/job-board/Acme%20Inc");
    let http = fake(&[("https://api.ashbyhq.com/", 200, r#"{"jobs":[{"title":"PM","department":"Product","location":"Remote","jobUrl":"https://jobs.ashbyhq.com/acme/1"},{"title":"Hidden","isListed":false}]}"#)]);
    let r = read(&http, &b).unwrap();
    assert_eq!(titles(&r), vec!["PM"]);
    assert_eq!(r.unwrap().jobs[0].department.as_deref(), Some("Product"));
}

#[test]
fn workable_places_and_links() {
    let b = board("workable", "acme");
    assert_eq!(feed_url(&b).unwrap(), "https://apply.workable.com/api/v1/widget/accounts/acme");
    let http = fake(&[("https://apply.workable.com/", 200, r#"{"jobs":[{"title":"Chef","city":"Leeds","country":"United Kingdom","shortlink":"https://apply.workable.com/j/1"},{"title":"Writer","telecommuting":true,"url":"ftp://x"}]}"#)]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r.jobs[0], Job { title: "Chef".into(), department: None, location: Some("Leeds, United Kingdom".into()), text: None, url: Some("https://apply.workable.com/j/1".into()) });
    assert_eq!(r.jobs[1], job("Writer", None, Some("Remote")));
}

#[test]
fn smartrecruiters_reads_where_robots_allow() {
    let b = board("smartrecruiters", "Acme1");
    assert_eq!(feed_url(&b).unwrap(), "https://api.smartrecruiters.com/v1/companies/Acme1/postings?limit=100");
    let body = r#"{"totalFound":120,"content":[{"name":"Nurse","location":{"city":"Austin","region":"TX","country":"us"},"function":{"label":"Healthcare"}},{"name":"Agent","location":{"remote":true},"department":{"label":"Sales"}}]}"#;
    let http = fake(&[("https://api.smartrecruiters.com/robots.txt", 200, "User-agent: *\nAllow: /"), ("https://api.smartrecruiters.com/v1/", 200, body)]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r.jobs, vec![job("Nurse", Some("Healthcare"), Some("Austin, TX, US")), job("Agent", Some("Sales"), Some("Remote"))]);
    assert!(r.more);
    assert_eq!(http.requests()[0].url, "https://api.smartrecruiters.com/robots.txt");
    // An unknown company answers 200 with nothing: no board.
    let http = fake(&[("https://api.smartrecruiters.com/robots.txt", 404, ""), ("https://api.smartrecruiters.com/v1/", 200, r#"{"totalFound":0,"content":[]}"#)]);
    assert_eq!(read(&http, &b).unwrap(), None);
}

#[test]
fn recruitee_skips_unpublished_offers() {
    let b = board("recruitee", "acme");
    assert_eq!(feed_url(&b).unwrap(), "https://acme.recruitee.com/api/offers/");
    // An empty robots.txt: no rules.
    let http = fake(&[
        ("https://acme.recruitee.com/robots.txt", 200, ""),
        ("https://acme.recruitee.com/api/offers/", 200, r#"{"offers":[{"title":"Barista","status":"published","city":"Utrecht","country":"Netherlands","careers_url":"https://acme.recruitee.com/o/barista"},{"sharing_title":"Host","location":"Amsterdam"},{"title":"Old","status":"closed"},{"title":"Null","status":null}]}"#),
    ]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r.jobs.iter().map(|j| (j.title.as_str(), j.location.as_deref())).collect::<Vec<_>>(), vec![("Barista", Some("Utrecht, Netherlands")), ("Host", Some("Amsterdam"))]);
    assert_eq!(r.jobs[0].url.as_deref(), Some("https://acme.recruitee.com/o/barista"));
}

#[test]
fn personio_reads_the_xml_feed() {
    let mut b = board("personio", "acme");
    assert_eq!(feed_url(&b).unwrap(), "https://acme.jobs.personio.de/xml");
    b.tld = Some("com".into());
    assert_eq!(feed_url(&b).unwrap(), "https://acme.jobs.personio.com/xml");
    let xml = r#"<?xml version="1.0"?><workzag-jobs><position><name>Werkstudent (m/w/d)</name><department>Sales</department><office>München</office><jobDescriptions><jobDescription><value><![CDATA[<p>Du verkaufst &amp; berätst.</p>]]></value></jobDescription><jobDescription><value>Mehr</value></jobDescription></jobDescriptions></position><position><name></name></position></workzag-jobs>"#;
    let http = fake(&[("https://acme.jobs.personio.com/robots.txt", 404, ""), ("https://acme.jobs.personio.com/xml", 200, xml)]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r.jobs, vec![Job { title: "Werkstudent (m/w/d)".into(), department: Some("Sales".into()), location: Some("München".into()), text: Some("Du verkaufst & berätst. Mehr".into()), url: None }]);
    // Not the feed (a login page): no board.
    let http = fake(&[("https://acme.jobs.personio.com/robots.txt", 404, ""), ("https://acme.jobs.personio.com/xml", 200, "<html></html>")]);
    assert_eq!(read(&http, &b).unwrap(), None);
}

#[test]
fn teamtailor_reads_the_rss_feed() {
    let b = board("teamtailor", "acme");
    assert_eq!(feed_url(&b).unwrap(), "https://acme.teamtailor.com/jobs.rss");
    let rss = r#"<rss version="2.0"><channel><item><title>Store Manager</title><link>https://acme.teamtailor.com/jobs/1</link><description>&lt;b&gt;Run&lt;/b&gt; the store</description><tt:department>Retail</tt:department><tt:locations><tt:location><tt:name>Stockholm HQ</tt:name><tt:city>Stockholm</tt:city></tt:location></tt:locations></item><item><title>Support</title><remoteStatus>fully</remoteStatus></item></channel></rss>"#;
    let http = fake(&[("https://acme.teamtailor.com/robots.txt", 200, "User-agent: *\nDisallow: /admin"), ("https://acme.teamtailor.com/jobs.rss", 200, rss)]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r.jobs[0], Job { title: "Store Manager".into(), department: Some("Retail".into()), location: Some("Stockholm".into()), text: Some("Run the store".into()), url: Some("https://acme.teamtailor.com/jobs/1".into()) });
    assert_eq!(r.jobs[1], job("Support", None, Some("Remote")));
}

#[test]
fn workday_posts_the_search() {
    let b = board("workday", "acme/wd5/External");
    assert_eq!(feed_url(&b).unwrap(), "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs");
    assert_eq!(feed_url(&board("workday", "solo")).unwrap(), "https://solo.undefined.myworkdayjobs.com/wday/cxs/solo//jobs");
    let http = fake(&[("https://acme.wd5.myworkdayjobs.com/robots.txt", 404, ""), ("https://acme.wd5.myworkdayjobs.com/wday/", 200, r#"{"total":45,"jobPostings":[{"title":"Analyst","locationsText":"2 Locations"}]}"#)]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r, BoardJobs { jobs: vec![job("Analyst", None, Some("2 Locations"))], more: true, total: Some(45.0) });
    let q = &http.requests()[1];
    assert_eq!(q.method, "POST");
    assert_eq!(String::from_utf8(q.body.clone()).unwrap(), r#"{"appliedFacets":{},"limit":20,"offset":0,"searchText":""}"#);
    assert!(q.headers.iter().any(|(k, v)| k == "content-type" && v == "application/json"));
    // 422 and 400 mean the site doesn't exist.
    let http = fake(&[("https://acme.wd5.myworkdayjobs.com/robots.txt", 404, ""), ("https://acme.wd5.myworkdayjobs.com/wday/", 422, "")]);
    assert_eq!(read(&http, &b).unwrap(), None);
    let http = fake(&[("https://acme.wd5.myworkdayjobs.com/robots.txt", 404, ""), ("https://acme.wd5.myworkdayjobs.com/wday/", 200, "<html>")]);
    assert_eq!(read(&http, &b).unwrap_err(), "The Workday job board couldn't be read (not JSON).");
}

#[test]
fn bamboohr_breezy_and_pinpoint() {
    let b = board("bamboohr", "acme");
    assert_eq!(feed_url(&b).unwrap(), "https://acme.bamboohr.com/careers/list");
    let http = fake(&[("https://acme.bamboohr.com/robots.txt", 404, ""), ("https://acme.bamboohr.com/careers/list", 200, r#"{"result":[{"jobOpeningName":"Welder","departmentLabel":"Shop","location":{"city":"Ogden","state":"Utah"},"atsLocation":{"country":"United States"}},{"title":"Remote CSR","isRemote":true}]}"#)]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r.jobs, vec![job("Welder", Some("Shop"), Some("Ogden, Utah, United States")), job("Remote CSR", None, Some("Remote"))]);

    let b = board("breezy", "acme");
    assert_eq!(feed_url(&b).unwrap(), "https://acme.breezy.hr/json");
    let http = fake(&[("https://acme.breezy.hr/robots.txt", 404, ""), ("https://acme.breezy.hr/json", 200, r#"[{"name":"Painter","department":"Crew","location":{"city":"Austin","country":{"name":"United States"}}},{"name":"Planner","department":{"name":"Office"},"location":{"name":"Dallas, TX"}},{"name":"Remote rep","location":{"is_remote":true}}]"#)]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r.jobs, vec![job("Painter", Some("Crew"), Some("Austin, United States")), job("Planner", Some("Office"), Some("Dallas, TX")), job("Remote rep", None, Some("Remote"))]);

    let b = board("pinpoint", "acme");
    assert_eq!(feed_url(&b).unwrap(), "https://acme.pinpointhq.com/postings.json");
    let http = fake(&[("https://acme.pinpointhq.com/robots.txt", 404, ""), ("https://acme.pinpointhq.com/postings.json", 200, r#"{"data":[{"title":"Solicitor","job":{"department":{"name":"Legal"}},"location":{"name":"Leeds"},"description":"<p>Advise</p>","url":"https://acme.pinpointhq.com/postings/1"}]}"#)]);
    let r = read(&http, &b).unwrap().unwrap();
    assert_eq!(r.jobs, vec![Job { title: "Solicitor".into(), department: Some("Legal".into()), location: Some("Leeds".into()), text: Some("Advise".into()), url: Some("https://acme.pinpointhq.com/postings/1".into()) }]);
}

#[test]
fn json_ld_boards_read_the_page() {
    let page = r#"<script type="application/ld+json">{"@type":"JobPosting","title":"Barista","jobLocation":{"address":{"addressLocality":"Bristol"}}}</script>"#;
    for (provider, token, url) in [("rippling", "acme", "https://ats.rippling.com/acme/jobs"), ("jazzhr", "acme", "https://acme.applytojob.com/apply"), ("homerun", "acme", "https://acme.homerun.co/"), ("website", "https://acme.test/careers", "https://acme.test/careers")] {
        let b = board(provider, token);
        assert_eq!(feed_url(&b).unwrap(), url, "{provider}");
        let origin = Url::parse(url).unwrap().origin().ascii_serialization();
        let robots = format!("{origin}/robots.txt");
        let http = fake(&[(&robots, 404, ""), (url, 200, page)]);
        assert_eq!(read(&http, &b).unwrap().unwrap().jobs, vec![job("Barista", None, Some("Bristol"))], "{provider}");
        // A page without JobPosting data: no board.
        let http = fake(&[(&robots, 404, ""), (url, 200, "<html>no data</html>")]);
        assert_eq!(read(&http, &b).unwrap(), None, "{provider}");
    }
    assert_eq!(feed_url(&board("indeed", "acme")), None);
}

#[test]
fn robots_refusals_and_unreadable_robots() {
    let b = board("breezy", "acme");
    let feed = ("https://acme.breezy.hr/json", 200, r#"[{"name":"Painter"}]"#);
    // Disallowed for climbOS's bot.
    let http = fake(&[("https://acme.breezy.hr/robots.txt", 200, "User-agent: ClimbosBot\nDisallow: /json\n\nUser-agent: *\nAllow: /"), feed]);
    assert_eq!(read(&http, &b).unwrap(), None);
    assert_eq!(http.requests().len(), 1);
    // A 5xx or a network failure: not allowed.
    assert_eq!(read(&fake(&[("https://acme.breezy.hr/robots.txt", 503, ""), feed]), &b).unwrap(), None);
    assert_eq!(read(&fake(&[("https://acme.breezy.hr/robots.txt", 0, ""), feed]), &b).unwrap(), None);
    // An HTML page or a 4xx: no rules.
    assert_eq!(titles(&read(&fake(&[("https://acme.breezy.hr/robots.txt", 200, "  <html>Disallow: /</html>"), feed]), &b).unwrap()), vec!["Painter"]);
    assert_eq!(titles(&read(&fake(&[("https://acme.breezy.hr/robots.txt", 403, ""), feed]), &b).unwrap()), vec!["Painter"]);
}

#[test]
fn robots_are_read_once_a_day_per_host() {
    let http = fake(&[("https://acme.breezy.hr/robots.txt", 200, "User-agent: *\nAllow: /"), ("https://acme.breezy.hr/json", 200, "[]")]);
    let cache = RobotsCache::default();
    let b = board("breezy", "acme");
    let run = |now: f64| {
        let o = HiringOpts { timeout_ms: Some(5_000), now_ms: Some(now), robots: &cache };
        tauri::async_runtime::block_on(fetch_jobs(&*http, &b, &o)).unwrap()
    };
    run(NOW);
    run(NOW + 3_600_000.0);
    let robots = |h: &FakeHttp| h.requests().iter().filter(|q| q.url.ends_with("/robots.txt")).count();
    assert_eq!(robots(&http), 1);
    run(NOW + 86_400_001.0);
    assert_eq!(robots(&http), 2);
    assert_eq!(http.requests()[0].timeout_ms, 5_000);
}

#[test]
fn find_hiring_jobs_takes_the_first_board_that_answers() {
    let cache = RobotsCache::default();
    let o = HiringOpts { timeout_ms: None, now_ms: Some(NOW), robots: &cache };
    let boards = vec![board("greenhouse", "gone"), board("lever", "acme"), board("ashby", "never")];
    let http = fake(&[("https://boards-api.greenhouse.io/v1/boards/gone/", 404, ""), ("https://api.lever.co/", 200, r#"[{"text":"Engineer","categories":{"team":"Engineering","location":"London"}},{"text":"Engineer","categories":{"location":"Paris"}}]"#)]);
    let (summary, jobs) = tauri::async_runtime::block_on(find_hiring_jobs_with(&*http, &boards, &o)).unwrap().unwrap();
    assert_eq!(jobs.len(), 2);
    assert_eq!(summary.provider, "lever");
    assert_eq!(summary.board_url, "https://jobs.lever.co/acme");
    assert_eq!(summary.open_roles, 2.0);
    assert_eq!(summary.checked_at, crate::tasks::js::iso(NOW));
    assert_eq!(summary.titles, vec!["Engineer"]);
    // Only the first two boards are tried.
    let http = fake(&[]);
    assert_eq!(tauri::async_runtime::block_on(find_hiring_jobs_with(&*http, &boards, &o)).unwrap(), None);
    assert!(http.requests().iter().all(|q| !q.url.contains("ashbyhq")));
    // A robots refusal falls through to the next board too.
    let boards = vec![board("breezy", "acme"), board("workable", "acme")];
    let http = fake(&[("https://acme.breezy.hr/robots.txt", 200, "User-agent: *\nDisallow: /"), ("https://apply.workable.com/", 200, r#"{"jobs":[{"title":"Chef"}]}"#)]);
    let (summary, _) = tauri::async_runtime::block_on(find_hiring_jobs_with(&*http, &boards, &o)).unwrap().unwrap();
    assert_eq!(summary.provider, "workable");
}

#[test]
fn a_failing_board_fails_the_read() {
    let cache = RobotsCache::default();
    let o = HiringOpts { timeout_ms: None, now_ms: Some(NOW), robots: &cache };
    let boards = vec![board("greenhouse", "acme"), board("lever", "acme")];
    let http = fake(&[("https://boards-api.greenhouse.io/", 500, ""), ("https://api.lever.co/", 200, r#"[{"text":"Engineer"}]"#)]);
    assert_eq!(tauri::async_runtime::block_on(find_hiring_jobs_with(&*http, &boards, &o)).unwrap_err(), "The Greenhouse job board answered 500.");
    let http = fake(&[("https://boards-api.greenhouse.io/", 200, "<html>")]);
    assert_eq!(tauri::async_runtime::block_on(find_hiring_jobs_with(&*http, &boards, &o)).unwrap_err(), "The boards-api.greenhouse.io job board couldn't be read (too large or not JSON).");
    let http = fake(&[("https://boards-api.greenhouse.io/", 0, "")]);
    assert_eq!(tauri::async_runtime::block_on(find_hiring_jobs_with(&*http, &boards, &o)).unwrap_err(), "connect ECONNREFUSED");
}
