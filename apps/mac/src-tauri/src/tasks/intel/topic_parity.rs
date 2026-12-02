//! Parity with the TypeScript (fixtures/topics.json, written by apps/mac/src/engine/rust-task-parity.test.ts): every
//! function here gives the TypeScript's recorded answer for the same input.

use std::collections::HashSet;

use serde_json::{json, Value};

use super::topic_groups::*;
use super::topics::Topic;
use super::{jn, strings};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/topics.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

fn rows(v: &Value) -> Vec<i8> {
    v.as_array().unwrap().iter().flat_map(|r| r.as_array().unwrap().iter().map(|x| x.as_i64().unwrap() as i8)).collect()
}

fn i8s(v: &Value) -> Vec<i8> {
    v.as_array().unwrap().iter().map(|x| x.as_i64().unwrap() as i8).collect()
}

fn f32s(v: &[f32]) -> Value {
    Value::Array(v.iter().map(|x| jn(*x as f64)).collect())
}

/// Equal, with numbers within a rounding error (serde_json reads some long decimals one unit off).
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (x.as_f64().unwrap(), y.as_f64().unwrap());
            (x - y).abs() <= 1e-12 * x.abs().max(1.0)
        }
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same(a, b)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

fn opt(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string)
}

/// The centred rows, their kNN graph and the labels the TypeScript test builds.
fn grouped(i: &Value) -> (Vec<i8>, usize, Vec<i32>, usize) {
    let dims = i["dims"].as_u64().unwrap() as usize;
    let data = rows(&i["rows"]);
    let groups = strings(&i["groups"]);
    let c = centre_by(&data, dims, &groups, &centre_means(&data, dims, &groups));
    let knn = knn_exact(&c, dims, i["k"].as_u64().unwrap() as usize);
    let (labels, clusters) = cluster_vectors(&c, dims, &knn, i["minClusterSize"].as_u64().unwrap() as usize);
    (c, dims, labels, clusters)
}

#[test]
fn topics_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "companyTopicText") {
        let i = &c["in"];
        let got = company_topic_text(&TopicSource { category: opt(&i["category"]), industry: opt(&i["industry"]), summary: opt(&i["summary"]), site_text: opt(&i["siteText"]) });
        assert!(same(&json!(got), &c["out"]), "companyTopicText {i}");
    }
    for c in cases(&f, "topicTextHash") {
        assert!(same(&json!(topic_text_hash(c["in"].as_str().unwrap())), &c["out"]), "topicTextHash {}", c["in"]);
    }
    for c in cases(&f, "topicTokens") {
        assert!(same(&json!(topic_tokens(c["in"].as_str().unwrap())), &c["out"]), "topicTokens {}", c["in"]);
    }
    for c in cases(&f, "textLanguage") {
        assert!(same(&json!(text_language(c["in"].as_str().unwrap())), &c["out"]), "textLanguage {}", c["in"]);
    }
    for c in cases(&f, "centreMeans") {
        let i = &c["in"];
        let m = centre_means(&rows(&i["rows"]), i["dims"].as_u64().unwrap() as usize, &strings(&i["groups"]));
        assert!(same(&means_to_json(&m), &c["out"]), "centreMeans {}", means_to_json(&m));
        // Back from storage, the same means.
        let back = means_from_json(&json!({ "all": vec![0.5; TOPIC_DIMS], "by": { "en": [0.25] } })).unwrap();
        assert_eq!((back.all.len(), back.by["en"].clone()), (TOPIC_DIMS, vec![0.25f32]));
        assert!(means_from_json(&json!({ "all": [1, 2] })).is_none());
    }
    for c in cases(&f, "knnExact") {
        let i = &c["in"];
        let r = knn_exact(&rows(&i["rows"]), i["dims"].as_u64().unwrap() as usize, i["k"].as_u64().unwrap() as usize);
        let got = json!({ "idx": r.idx, "score": f32s(&r.score) });
        assert!(same(&got, &c["out"]), "knnExact {got}");
    }
    for c in cases(&f, "clusterVectors") {
        let (_, _, labels, clusters) = grouped(&c["in"]);
        assert!(same(&json!({ "labels": labels, "clusters": clusters }), &c["out"]), "clusterVectors");
    }
    for c in cases(&f, "describeGroups") {
        let (data, dims, labels, clusters) = grouped(&c["in"]);
        let (groups, fit) = describe_groups(&data, dims, &labels, clusters);
        let groups: Vec<Value> = groups.iter().map(|g| json!({ "members": g.members, "centroid": g.centroid, "radius": jn(g.radius), "typical": g.typical })).collect();
        let got = json!({ "groups": groups, "fit": f32s(&fit) });
        assert!(same(&got, &c["out"]), "describeGroups {got}");
    }
    for c in cases(&f, "termCounter") {
        let i = &c["in"];
        let mut t = TermCounter::new(i["groups"].as_u64().unwrap() as usize);
        for co in i["companies"].as_array().unwrap() {
            t.add(co[0].as_i64().unwrap() as i32, &strings(&co[1]));
        }
        assert!(same(&json!(t.terms(8)), &c["out"]), "termCounter");
    }
    for c in cases(&f, "labelFromTerms") {
        assert!(same(&json!(label_from_terms(&strings(&c["in"]))), &c["out"]), "labelFromTerms {}", c["in"]);
    }
    for c in cases(&f, "checkGroupLabel") {
        let i = &c["in"];
        assert!(same(&json!(check_group_label(&i["label"], &strings(&i["terms"]))), &c["out"]), "checkGroupLabel {i}");
    }
    for c in cases(&f, "keepGroupIds") {
        let i = &c["in"];
        let old: Vec<(String, HashSet<String>)> = i["old"].as_array().unwrap().iter().map(|o| (o["id"].as_str().unwrap().to_string(), strings(&o["members"]).into_iter().collect())).collect();
        let fresh: Vec<Vec<String>> = i["fresh"].as_array().unwrap().iter().map(strings).collect();
        assert!(same(&json!(keep_group_ids(&old, &fresh)), &c["out"]), "keepGroupIds");
    }
    for c in cases(&f, "nearestGroup") {
        let i = &c["in"];
        let groups: Vec<(Vec<i8>, f64)> = i["groups"].as_array().unwrap().iter().map(|g| (i8s(&g["centroid"]), g["radius"].as_f64().unwrap())).collect();
        let got = nearest_group(&i8s(&i["v"]), &groups).map(|(g, s)| json!({ "group": g, "score": jn(s) }));
        assert!(same(&json!(got), &c["out"]), "nearestGroup");
    }
    for c in cases(&f, "linkGroupToTopic") {
        let i = &c["in"];
        let topics: Vec<Topic> = i["topics"].as_array().unwrap().iter().map(Topic::from_json).collect();
        let vectors: Vec<(String, Vec<f64>)> = i["topicVectors"].as_array().unwrap().iter().map(|t| (t["id"].as_str().unwrap().to_string(), t["vector"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect())).collect();
        let centroid: Option<Vec<f64>> = i["centroid"].as_array().map(|a| a.iter().map(|x| x.as_f64().unwrap()).collect());
        let got = link_group_to_topic(&strings(&i["terms"]), centroid.as_deref(), &topics, &vectors).map(|(id, by, s)| json!({ "topicId": id, "by": by, "score": jn(s) }));
        assert!(same(&json!(got), &c["out"]), "linkGroupToTopic {i}");
    }
    for c in cases(&f, "lookalikes") {
        let i = &c["in"];
        let got: Vec<Value> = lookalikes(&strings(&i["ids"]), &rows(&i["rows"]), i["dims"].as_u64().unwrap() as usize, &strings(&i["seeds"]))
            .into_iter()
            .map(|(id, score, nearest)| json!({ "id": id, "score": jn(score), "nearest": nearest, "seeds": 2 }))
            .collect();
        assert!(same(&json!(got), &c["out"]), "lookalikes");
    }
    for c in cases(&f, "groupLabelPrompt") {
        let i = &c["in"];
        assert!(same(&json!(group_label_prompt(&strings(&i["terms"]), &strings(&i["examples"]))), &c["out"]), "groupLabelPrompt");
    }
    for c in cases(&f, "minClusterSizeFor") {
        let got: Vec<usize> = c["in"].as_array().unwrap().iter().map(|x| min_cluster_size_for(x.as_u64().unwrap() as usize)).collect();
        assert!(same(&json!(got), &c["out"]), "minClusterSizeFor");
    }
}
