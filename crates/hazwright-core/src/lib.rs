//! The heart of Hazwright: one study, stored in one file.
//!
//! Read the modules in this order:
//! 1. `model`   - what a study is made of
//! 2. `study`   - opening, creating and copying the file
//! 3. `history` - how every change is saved at once and can be undone
//! 4. `actions` - everything a person can do to a study
//! 5. `leftover` - what to do with a side file that a crash left behind
//! 6. `setup`    - choices a team makes for one study, stored in the file
//! 7. `matrix`   - the team's own risk matrix
//! 8. `lopa`     - LOPA sheets, and how the team does LOPA
//! 9. `report`   - how the team lays out its PDF report
//! 10. `governance` - parking lot, team, sessions, drawings, and compliance checklists
//! 11. `import`  - starting a study from another program's work

mod actions;
mod columns;
mod error;
mod governance;
mod hazop;
mod history;
mod import;
mod leftover;
mod lopa;
mod matrix;
#[cfg(feature = "memory")]
mod memory;
mod model;
mod report;
mod setup;
mod standard;
mod study;
mod template;

pub use actions::{Action, ConsequenceSpec, Field, ScenarioItem};
pub use columns::{Choice, Column, ColumnType, Width, check_columns, keeps_value, value_key};
pub use error::{Error, Result};
pub use governance::{
    Checklist, ChecklistQuestion, ChecklistQuestionPatch, ChecklistStatus, Drawing, DrawingPatch, GovernanceData,
    GovernanceEdit, ParkingCategory, ParkingItem, ParkingItemPatch, ParkingStatus, Session, SessionPatch, TeamMember,
    TeamMemberPatch,
};
pub use hazop::{BUILTIN_COLUMNS, HazopEdit, HazopSetup, NodeType, ProgressBy, ProgressRule, check_setup};
pub use history::{Change, Patch};
pub use import::{Imported, LastAnswer, OldChecklist, OldQuestion};
pub use lopa::{Library, LibraryRow, Looks, LopaEdit, LopaNames, LopaSetup, Numbers, Part, RowField};
pub use matrix::{Axis, Level, LevelField, List, Matrix, MatrixEdit, Named, RiskField, RiskLevel, Template};
pub use model::{Kind, Record, Values, clean, match_key};
pub use report::{
    Margins, Paper, Picture, ReportEdit, ReportOption, ReportSetup, Section, SectionField, SectionKind, Slot,
};
pub use standard::standard_setup;
pub use study::{Opened, Study, is_encrypted};
