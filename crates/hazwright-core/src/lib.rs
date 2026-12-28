//! The heart of Hazwright: one study, stored in one file.

mod error;
mod history;
mod model;
mod study;

pub use error::{Error, Result};
pub use model::{Kind, Record};
pub use history::{Change, Patch};
pub use study::{Opened, Study};
