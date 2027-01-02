//! Working out what each column of someone else's worksheet holds, from its heading.
//! This only makes a first guess. The person sees it and can change every one.

use serde::{Deserialize, Serialize};

/// What a column becomes in Hazwright.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    /// A column of the team's own, with the same heading.
    #[default]
    Keep,
    /// Not imported. The words go in the import report.
    Skip,
    Node,
    NodeIntent,
    Deviation,
    Guideword,
    Parameter,
    Cause,
    Consequence,
    Safeguards,
    Recommendations,
    /// Who carries out the recommendations on this row, by when, and how far they are.
    RecommendationOwner,
    RecommendationDue,
    RecommendationStatus,
    /// Which consequence category the severity on this row is for.
    Category,
    SeverityBefore,
    LikelihoodBefore,
    RiskBefore,
    /// Severity, frequency and risk with the safeguards in place.
    Severity,
    Likelihood,
    Risk,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Base {
    Plain(Role),
    Severity,
    Likelihood,
    Risk,
}

const HEADINGS: &[(Base, &[&str])] = &[
    (Base::Plain(Role::Node), &["node", "node name", "node description", "nodes", "study node", "node / system"]),
    (Base::Plain(Role::NodeIntent), &["design intent", "design intention", "intention", "node intention", "intent"]),
    (Base::Plain(Role::Deviation), &["deviation", "deviations", "what if", "what if question", "what if ...?"]),
    (Base::Plain(Role::Guideword), &["guide word", "guideword", "gw"]),
    (Base::Plain(Role::Parameter), &["parameter", "process parameter"]),
    (
        Base::Plain(Role::Cause),
        &[
            "cause",
            "causes",
            "possible cause",
            "possible causes",
            "initiating event",
            "initiating cause",
            "cause / initiating event",
            "failure mode",
        ],
    ),
    (
        Base::Plain(Role::Consequence),
        &["consequence", "consequences", "possible consequences", "consequence / hazard", "effect", "effects"],
    ),
    (
        Base::Plain(Role::Safeguards),
        &[
            "safeguard",
            "safeguards",
            "existing safeguards",
            "effective safeguards",
            "current safeguards",
            "safeguards / controls",
            "existing controls",
            "current controls",
            "controls",
            "protection",
            "independent protection layers",
            "ipls",
        ],
    ),
    (
        Base::Plain(Role::Recommendations),
        &[
            "recommendation",
            "recommendations",
            "recommended action",
            "recommended actions",
            "actions",
            "action",
            "action items",
            "actions required",
        ],
    ),
    (
        Base::Plain(Role::RecommendationOwner),
        &[
            "owner",
            "recommendation owner",
            "action owner",
            "resp",
            "responsible",
            "responsibility",
            "responsible party",
            "responsible person",
            "person responsible",
            "action by",
            "action party",
            "assigned to",
            "by whom",
        ],
    ),
    (
        Base::Plain(Role::RecommendationDue),
        &[
            "due",
            "due date",
            "date due",
            "due by",
            "target date",
            "action due",
            "action due date",
            "recommendation due",
            "recommendation due date",
        ],
    ),
    (Base::Plain(Role::RecommendationStatus), &["status", "action status", "recommendation status", "rec status"]),
    (Base::Plain(Role::Category), &["cat", "consequence category", "consequencecategory"]),
    (Base::Severity, &["s", "sev", "severity", "consequence severity"]),
    (Base::Likelihood, &["l", "lh", "likelihood", "frequency", "freq", "f"]),
    (
        Base::Risk,
        &["r", "rr", "risk", "risk rank", "riskrank", "risk ranking", "riskranking", "risk rating", "risk level"],
    ),
];

/// Before or after safeguards, when the heading says so.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum When {
    Before,
    After,
}

fn lower(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_space = true;
    for ch in text.chars() {
        let mapped = if matches!(ch, '\n' | '\r' | '-' | '_') || ch.is_whitespace() { ' ' } else { ch };
        if mapped == ' ' {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            for lc in mapped.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

fn when(text: &str) -> Option<When> {
    let text = lower(text);
    let has = |word: &str| text.split(|c: char| !c.is_alphanumeric()).any(|w| w == word);
    // "Unmitigated" is checked first, as it contains "mitigated".
    if ["unmitigated", "inherent", "initial", "raw", "gross"].iter().any(|w| has(w))
        || text.contains("before safeguard")
        || text.contains("without safeguard")
        || has("before")
    {
        Some(When::Before)
    } else if ["mitigated", "residual", "current"].iter().any(|w| has(w))
        || text.contains("with safeguard")
        || text.contains("after safeguard")
        || has("after")
    {
        Some(When::After)
    } else {
        None
    }
}

/// The heading without brackets, numbering marks and "before safeguards".
fn bare(text: &str) -> String {
    let mut text = lower(text);
    while let (Some(open), Some(close)) = (text.find('('), text.find(')')) {
        if close < open {
            break;
        }
        text.replace_range(open..=close, " ");
    }
    for phrase in ["before safeguards", "without safeguards", "with safeguards", "after safeguards"] {
        text = text.replace(phrase, " ");
    }
    hazwright_core::clean(text.trim_matches([':', '.', '*', '#', ' ']))
}

fn base(heading: &str) -> Option<Base> {
    let find = |name: &str| HEADINGS.iter().find(|(_, names)| names.contains(&name)).map(|(base, _)| *base);
    let name = bare(heading);
    if name.is_empty() && when(heading).is_some() {
        return Some(Base::Risk);
    }
    // A rating heading may carry words such as "initial" or "residual".
    find(&name).or_else(|| {
        let mut plain = String::with_capacity(name.len());
        for w in name.split(' ') {
            if !matches!(
                w,
                "unmitigated"
                    | "mitigated"
                    | "inherent"
                    | "initial"
                    | "residual"
                    | "current"
                    | "before"
                    | "after"
                    | "raw"
                    | "gross"
            ) {
                if !plain.is_empty() {
                    plain.push(' ');
                }
                plain.push_str(w);
            }
        }
        find(&plain).filter(|base| !matches!(base, Base::Plain(_)))
    })
}

/// Columns that say something about the recommendations beside them.
pub fn is_tracking(role: Role) -> bool {
    matches!(role, Role::RecommendationOwner | Role::RecommendationDue | Role::RecommendationStatus)
}

/// How many different things a row of headings names, and whether it could be a
/// worksheet at all. The best such row in a table is its heading row.
pub fn score(row: &[String]) -> (usize, bool) {
    let found: Vec<Base> = row.iter().filter_map(|cell| base(cell)).collect();
    let mut different = 0;
    for (i, one) in found.iter().enumerate() {
        if !found[..i].contains(one) {
            different += 1;
        }
    }
    let worksheet = found.iter().any(|b| matches!(b, Base::Plain(Role::Cause | Role::Consequence | Role::Safeguards)));
    (different, worksheet)
}

/// A first guess for every column. `above` holds, for each column, a group heading
/// from the row above, such as "Unmitigated" spread over three rating columns.
pub fn guess(headings: &[String], above: &[String]) -> Vec<Role> {
    let bases: Vec<Option<Base>> = headings.iter().map(|h| base(h)).collect();
    let hints: Vec<Option<When>> =
        headings.iter().enumerate().map(|(i, h)| when(h).or_else(|| above.get(i).and_then(|a| when(a)))).collect();
    let safeguards = bases.iter().position(|b| *b == Some(Base::Plain(Role::Safeguards)));
    let has_recommendations = bases.contains(&Some(Base::Plain(Role::Recommendations)));
    let mut roles = vec![Role::Keep; headings.len()];
    let mut taken = Vec::new();
    for (i, found) in bases.iter().enumerate() {
        let Some(found) = *found else { continue };
        let role = match found {
            // "Status" or "Owner" on a sheet without recommendations is about something else.
            Base::Plain(role) if is_tracking(role) && !has_recommendations => continue,
            Base::Plain(role) => role,
            rating => {
                let same: Vec<usize> =
                    (0..bases.len()).filter(|&j| bases[j] == Some(rating) && hints[j] == hints[i]).collect();
                let before = match hints[i] {
                    Some(when) => when == When::Before,
                    // Two alike: the first is without safeguards. One alone: it is
                    // "before" if it comes before the safeguards on the sheet.
                    None if same.len() > 1 => same[0] == i,
                    None => safeguards.is_some_and(|at| i < at),
                };
                match (rating, before) {
                    (Base::Severity, true) => Role::SeverityBefore,
                    (Base::Severity, false) => Role::Severity,
                    (Base::Likelihood, true) => Role::LikelihoodBefore,
                    (Base::Likelihood, false) => Role::Likelihood,
                    (_, true) => Role::RiskBefore,
                    (_, false) => Role::Risk,
                }
            }
        };
        // A second column of the same thing becomes a column of its own.
        if !taken.contains(&role) {
            taken.push(role);
            roles[i] = role;
        }
    }
    roles
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(text: &[&str]) -> Vec<String> {
        text.iter().map(|t| (*t).to_owned()).collect()
    }

    #[test]
    fn common_headings_are_known() {
        let headings = row(&["Deviation", "Possible Causes", "Consequences:", "Existing Safeguards", "Actions", "By"]);
        use Role::*;
        assert_eq!(guess(&headings, &[]), [Deviation, Cause, Consequence, Safeguards, Recommendations, Keep]);
    }

    #[test]
    fn owner_due_date_and_status_belong_to_the_recommendations() {
        use Role::*;
        for (owner, due, status) in [
            ("Resp.", "Due", "Status"),
            ("Responsible", "Due date", "Action Status"),
            ("Action by", "Target date", "Recommendation status"),
            ("Owner", "Due Date:", "STATUS"),
        ] {
            let headings = row(&["Cause", "Recommendations", owner, due, status]);
            let track = [Cause, Recommendations, RecommendationOwner, RecommendationDue, RecommendationStatus];
            assert_eq!(guess(&headings, &[]), track, "{owner}, {due}, {status}");
        }
        // With no recommendations, they are about something else.
        assert_eq!(guess(&row(&["Cause", "Safeguards", "Status"]), &[]), [Cause, Safeguards, Keep]);
    }

    #[test]
    fn two_sets_of_ratings_are_before_and_after() {
        let headings = row(&["Cause", "S", "L", "RR", "Safeguards", "S", "L", "RR"]);
        use Role::*;
        assert_eq!(
            guess(&headings, &[]),
            [Cause, SeverityBefore, LikelihoodBefore, RiskBefore, Safeguards, Severity, Likelihood, Risk]
        );
    }

    #[test]
    fn one_set_is_placed_by_where_it_stands() {
        use Role::*;
        let after = row(&["Cause", "Safeguards", "S", "L"]);
        assert_eq!(guess(&after, &[]), [Cause, Safeguards, Severity, Likelihood]);
        let before = row(&["Cause", "S", "L", "Safeguards"]);
        assert_eq!(guess(&before, &[]), [Cause, SeverityBefore, LikelihoodBefore, Safeguards]);
    }

    #[test]
    fn a_heading_that_says_so_wins() {
        use Role::*;
        let headings = row(&["Cause", "Safeguards", "Unmitigated Severity", "Residual Severity", "Risk (before)"]);
        assert_eq!(guess(&headings, &[]), [Cause, Safeguards, SeverityBefore, Severity, RiskBefore]);
        let grouped = row(&["Cause", "Safeguards", "S", "S"]);
        let above = row(&["", "", "Before safeguards", "After safeguards"]);
        assert_eq!(guess(&grouped, &above), [Cause, Safeguards, SeverityBefore, Severity]);
    }

    #[test]
    fn a_list_of_actions_is_not_a_worksheet() {
        assert!(!score(&row(&["No.", "Recommendation", "Responsible", "Status"])).1);
        assert!(score(&row(&["Cause", "Consequence"])).1);
    }

    #[test]
    fn phapro_headings_and_repeated_risk_ranking_are_known() {
        use Role::*;
        let headings = row(&[
            "Cause",
            "Consequence",
            "Effective Safeguards",
            "CAT",
            "Severity",
            "Likelihood",
            "RiskRanking",
            "Severity",
            "Likelihood",
            "RiskRanking",
        ]);
        assert_eq!(
            guess(&headings, &[]),
            [
                Cause,
                Consequence,
                Safeguards,
                Category,
                SeverityBefore,
                LikelihoodBefore,
                RiskBefore,
                Severity,
                Likelihood,
                Risk,
            ]
        );
    }
}
