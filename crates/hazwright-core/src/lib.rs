//! The heart of Hazwright: one study, stored in one file.
//!
//! Read the modules in this order:
//! 1. `model`   - what a study is made of
//! 2. `study`   - opening, creating and copying the file
//! 3. `history` - how every change is saved at once and can be undone
//! 4. `actions` - everything a person can do to a study
//! 5. `leftover` - what to do with a side file that a crash left behind

mod actions;
mod error;
mod history;
mod leftover;
#[cfg(feature = "memory")]
mod memory;
mod model;
mod study;

pub use actions::{Action, Field};
pub use error::{Error, Result};
pub use history::{Change, Patch};
pub use model::{Kind, Record};
pub use study::{Opened, Study};
