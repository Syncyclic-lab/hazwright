use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Named values a record carries beyond its two text columns, such as a risk rating.
/// Each part of the program starts its names with its own word, as in `risk.before.l`.
pub type Values = BTreeMap<String, String>;

/// What a record is. A study is a tree:
///
/// ```text
/// node > deviation > cause > scenario > link --> safeguard or recommendation
/// ```
///
/// A cause is typed once. Each of its consequences is a scenario under it
/// (one cause and one consequence, which is also what one LOPA sheet covers),
/// so every cause has at least one scenario. Ratings, safeguards and
/// recommendations belong to the scenario.
///
/// A safeguard is stored once. Each scenario that relies on it holds a link,
/// which is why correcting its wording corrects it everywhere.
///
/// A recommendation can also belong to the whole study or to a node, with no link at all.
/// Its value `rec.level` says so. See `Action::AddRecommendation`.
///
/// A setup record is different: it holds the choices a team has made for one
/// part of the program, such as its risk matrix. See `setup.rs`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Node,
    Deviation,
    /// The wording of a cause, stored once, with the columns left of Consequence.
    Cause,
    /// One consequence of a cause, with its ratings and everything right of Cause.
    Scenario,
    Link,
    Safeguard,
    Recommendation,
    Setup,
    /// A LOPA sheet, its protection layers and its conditional modifiers. See `lopa.rs`.
    Lopa,
    Layer,
    Modifier,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Node => "node",
            Kind::Deviation => "deviation",
            Kind::Cause => "cause",
            Kind::Scenario => "scenario",
            Kind::Link => "link",
            Kind::Safeguard => "safeguard",
            Kind::Recommendation => "recommendation",
            Kind::Setup => "setup",
            Kind::Lopa => "lopa",
            Kind::Layer => "layer",
            Kind::Modifier => "modifier",
        }
    }

    pub fn parse(text: &str) -> Option<Kind> {
        Some(match text {
            "node" => Kind::Node,
            "deviation" => Kind::Deviation,
            "cause" => Kind::Cause,
            "scenario" => Kind::Scenario,
            "link" => Kind::Link,
            "safeguard" => Kind::Safeguard,
            "recommendation" => Kind::Recommendation,
            "setup" => Kind::Setup,
            "lopa" => Kind::Lopa,
            "layer" => Kind::Layer,
            "modifier" => Kind::Modifier,
            _ => return None,
        })
    }

    /// Items are the entries that several scenarios can share.
    pub fn is_item(self) -> bool {
        matches!(self, Kind::Safeguard | Kind::Recommendation)
    }
}

/// One row of the study. The two text columns mean different things by kind:
///
/// | kind                      | text           | detail        |
/// |---------------------------|----------------|---------------|
/// | node                      | name           | design intent |
/// | deviation                 | name           | not used      |
/// | cause                     | cause wording  | not used      |
/// | scenario                  | not used, empty | consequence  |
/// | safeguard, recommendation | the wording    | not used      |
/// | link                      | not used       | not used      |
/// | setup                     | section name   | settings, JSON|
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Record {
    /// Permanent and never shown. Two entries may share a name without confusion.
    pub id: String,
    pub kind: Kind,
    /// The record this one sits under. Nodes and items have none.
    pub parent: Option<String>,
    /// For a link: the safeguard or recommendation it points to.
    pub item: Option<String>,
    /// Order among records with the same parent.
    pub position: i64,
    pub text: String,
    pub detail: String,
    /// Anything else known about this entry. Empty values are not stored.
    #[serde(default)]
    pub values: Values,
}

impl Record {
    pub fn new(kind: Kind, parent: Option<&str>, text: &str) -> Record {
        Record {
            id: uuid::Uuid::new_v4().to_string(),
            kind,
            parent: parent.map(str::to_owned),
            item: None,
            position: 0,
            text: text.to_owned(),
            detail: String::new(),
            values: Values::new(),
        }
    }
}

/// True when `text` is pure ASCII and already `clean` (no leading/trailing/repeated spaces or control whitespace).
pub(crate) fn is_clean_ascii(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.first() == Some(&b' ') || bytes.last() == Some(&b' ') {
        return false;
    }
    let mut prev_space = false;
    for &b in bytes {
        if !b.is_ascii() || (b.is_ascii_whitespace() && b != b' ') || (b == b' ' && prev_space) {
            return false;
        }
        prev_space = b == b' ';
    }
    true
}

/// Tidies typed or pasted text: one line, single spaces, no space at the ends.
pub fn clean(text: &str) -> String {
    let trimmed = text.trim();
    if is_clean_ascii(trimmed) {
        return trimmed.to_owned();
    }
    let mut out = String::with_capacity(trimmed.len());
    for word in trimmed.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

/// Two entries with the same key are treated as the same wording.
pub fn match_key(text: &str) -> String {
    let mut out = clean(text);
    if out.is_ascii() {
        out.make_ascii_lowercase();
        out
    } else {
        out.to_lowercase()
    }
}
