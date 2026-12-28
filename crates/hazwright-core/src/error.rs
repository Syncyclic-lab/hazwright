/// Every message here is shown to the person using the program,
/// so it says what happened and what to do next.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("A file with that name already exists. Choose another name.")]
    AlreadyExists,
    #[error("That file could not be found. It may have been moved or renamed.")]
    NotFound,
    #[error("That file is not a Hazwright study.")]
    NotAStudy,
    #[error("This study was made with a newer version of Hazwright. Update the program to open it.")]
    TooNew,
    #[error("This study is open in another window or on another computer. Close it there first.")]
    InUse,
    #[error("That entry no longer exists.")]
    MissingRecord,
    #[error("That change does not fit this kind of entry.")]
    WrongKind,
    #[error("The risk matrix is locked. Unlock it first to change it.")]
    MatrixLocked,
    /// A rule of a setting was broken. The sentence says which.
    #[error("{0}")]
    Rule(&'static str),
    /// A change to Study setup that would not work. The message says which.
    #[error("{0}")]
    Setup(&'static str),
    #[error("The study file could not be saved or read: {0}")]
    Database(rusqlite::Error),
    #[error("The file could not be written: {0}")]
    File(#[from] std::io::Error),
    #[error("The study's change history could not be read: {0}")]
    History(#[from] serde_json::Error),
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode::{DatabaseBusy, DatabaseLocked, NotADatabase};
        match error.sqlite_error_code() {
            Some(DatabaseBusy | DatabaseLocked) => Error::InUse,
            Some(NotADatabase) => Error::NotAStudy,
            _ => Error::Database(error),
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;
