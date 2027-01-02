//! Everything a study file must do, one module for each part.
//!
//! One program rather than thirteen: linking SQLCipher thirteen times was most of the
//! time the tests took. `promises` and `stress` stay apart, because they are timed and
//! start copies of themselves.
mod actions;
mod baseline;
mod causes;
mod encryption;
mod file;
mod governance;
mod hazop;
mod lopa;
mod matrix;
mod memory;
mod migration_v4;
mod recommendations;
mod report;
mod v2_setup;
mod wave2;
