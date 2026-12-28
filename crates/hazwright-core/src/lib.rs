//! The heart of Hazwright: one study, stored in one file.
//!
//! Read the modules in this order:
//! 1. `model`   - what a study is made of
//! 2. `study`   - opening, creating and copying the file
//! 3. `history` - how every change is saved at once and can be undone
//! 4. `actions` - everything a person can do to a study

mod actions;
mod columns;
mod error;
mod hazop;
mod history;
#[cfg(feature = "memory")]
mod memory;
mod model;
mod study;

pub use actions::{Action, Field};
pub use columns::{Choice, Column, ColumnType, Width, check_columns, keeps_value};
pub use error::{Error, Result};
pub use hazop::{BUILTIN_COLUMNS, HazopSetup, NodeType, check_setup};
pub use history::{Change, Patch};
pub use model::{Kind, Record};
pub use study::{Opened, Study};
