//! titles.ts: abbreviations written out, casing, and the seniority and department a title means.

use super::js::{lower, slice16, squish, trim, upper};
use super::tables::{static_re, tables, Rule};
use super::text::{is_single_case, repair_text};
use super::Fixes;

/// caseTitleWord(): title case, or capitals for acronyms.
fn case_title_word(w: &str, i: usize) -> String {
    let t = tables();
    let low = lower(w);
    if t.title_acronyms.contains(&low) {
        return match low.as_str() {
            "devops" => "DevOps".into(),
            "ecommerce" => "eCommerce".into(),
            "e-commerce" => "E-commerce".into(),
            _ => upper(&low),
        };
    }
    if i > 0 && t.title_small_words.contains(&low) {
        return low;
    }
    static_re!(r"(^|[-/])(\p{Ll})").replace_all(&low, |c: &regex::Captures| format!("{}{}", &c[1], upper(&c[2]))).into_owned()
}

pub struct CleanTitle {
    pub title: Option<String>,
    pub seniority: Option<&'static str>,
    pub department: Option<&'static str>,
    pub fixes: Fixes,
}

/// cleanTitle(): "SR. MKTG MGR" -> Senior Marketing Manager, manager, marketing.
pub fn clean_title(raw: &str) -> CleanTitle {
    let t = tables();
    let mut fixes = Fixes::default();
    let (text, changed) = repair_text(raw);
    if changed {
        fixes.add("text");
    }
    // "V.P." and "S.V.P." as one word.
    let s = static_re!(r"\b([A-Za-z])\.([A-Za-z])\.(?:([A-Za-z])\.)?")
        .replace_all(&text, |c: &regex::Captures| format!("{}{}{}", &c[1], &c[2], c.get(3).map_or("", |m| m.as_str())));
    let single = is_single_case(&s);
    // The words and what's between them (s.split(TOKEN) with its capture group).
    let mut parts: Vec<String> = Vec::new();
    let mut last = 0;
    for m in static_re!(r"([\p{L}\p{N}&']+\.?)").find_iter(&s) {
        parts.push(s[last..m.start()].to_string());
        parts.push(m.as_str().to_string());
        last = m.end();
    }
    parts.push(s[last..].to_string());
    let low_words: Vec<String> = (1..parts.len()).step_by(2).map(|i| {
        let l = lower(&parts[i]);
        l.strip_suffix('.').map(str::to_string).unwrap_or(l)
    }).collect();
    let n_words = low_words.len();
    for (n, key) in low_words.iter().enumerate() {
        let i = 2 * n + 1;
        let w = &parts[i];
        let person_word = n + 1 == n_words && t.at_end.contains_key(key) && !low_words[..n].iter().any(|x| t.area_words.contains(x));
        let mut out = if person_word { t.at_end.get(key) } else { t.title_abbreviations.get(key) };
        // Two-letter abbreviations only when written in capitals ("AE", "BD"), not as words.
        if (key == "ae" || key == "bd") && !static_re!(r"^[A-Z]{2}\.?$").is_match(w) {
            out = None;
        }
        if let Some(o) = out {
            parts[i] = o.clone();
            fixes.add("abbr");
        } else if single {
            let c = case_title_word(w, n);
            if &c != w {
                fixes.add("case");
            }
            parts[i] = c;
        }
    }
    let joined = squish(&parts.concat());
    let title = slice16(&joined, 200).into_owned();
    let title = (!title.is_empty()).then_some(title);
    CleanTitle {
        seniority: title.as_deref().and_then(seniority_of_title),
        department: title.as_deref().and_then(department_of_title),
        title,
        fixes,
    }
}

fn first_rule(rules: &'static [Rule], title: &str) -> Option<&'static str> {
    let t = lower(title);
    rules.iter().find(|r| r.any.is_match(&t) && !r.none.as_ref().is_some_and(|n| n.is_match(&t))).map(|r| r.value.as_str())
}

/// seniorityOfTitle(): "staff" (an individual contributor) when the title names a job without rank.
pub fn seniority_of_title(title: &str) -> Option<&'static str> {
    if trim(title).is_empty() {
        return None;
    }
    Some(first_rule(&tables().seniority_rules, title).unwrap_or("staff"))
}

/// departmentOfTitle(): "other" for a title with no area.
pub fn department_of_title(title: &str) -> Option<&'static str> {
    if trim(title).is_empty() {
        return None;
    }
    Some(first_rule(&tables().department_rules, title).unwrap_or("other"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_titles() {
        let c = clean_title("SR. MKTG MGR");
        assert_eq!(c.title.as_deref(), Some("Senior Marketing Manager"));
        assert_eq!((c.seniority, c.department), (Some("manager"), Some("marketing")));
        assert_eq!(c.fixes.0, vec!["abbr"]);
        assert_eq!(clean_title("VP Eng").title.as_deref(), Some("Vice President Engineering"));
        assert_eq!(clean_title("Software Eng").title.as_deref(), Some("Software Engineer"));
        assert_eq!(clean_title("S.V.P. of sales").title.as_deref(), Some("Senior Vice President of sales"));
        assert_eq!(clean_title("HEAD OF IT").title.as_deref(), Some("Head of IT"));
        assert_eq!(seniority_of_title("Dentist"), Some("staff"));
        assert_eq!(department_of_title("Dentist"), Some("medical"));
    }
}
