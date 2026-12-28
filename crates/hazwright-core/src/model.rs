use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Named values a record carries beyond its two text columns, such as a risk rating.
/// Each part of the program starts its names with its own word, as in `risk.before.l`.
pub type Values = BTreeMap<String, String>;

/// What a record is. A study is a tree:
///
/// ```text
/// node > deviation > scenario > link --> safeguard or recommendation
/// ```
///
/// A safeguard is stored once. Each scenario that relies on it holds a link,
/// which is why correcting its wording corrects it everywhere.
///
/// A setup record is different: it holds the choices a team has made for one
/// part of the program, such as its risk matrix. See `setup.rs`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Node,
    Deviation,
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
        use Kind::*;
        [Node, Deviation, Scenario, Link, Safeguard, Recommendation, Setup, Lopa, Layer, Modifier]
            .into_iter()
            .find(|kind| kind.as_str() == text)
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
/// | scenario                  | cause          | consequence   |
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

/// Tidies typed or pasted text: one line, single spaces, no space at the ends.
pub fn clean(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Two entries with the same key are treated as the same wording.
pub fn match_key(text: &str) -> String {
    clean(text).to_lowercase()
}
