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
    #[error("This study is password protected. Enter its password to open it.")]
    PassphraseRequired,
    #[error("That password did not unlock this study.")]
    WrongPassphrase,
    #[error("This study file is damaged. Open a backup or a saved copy instead.")]
    Damaged,
    #[error("This study is read-only. Turn off its read-only setting, or open a copy you can change.")]
    ReadOnly,
    #[error("The disk may be full or disconnected. Free some space or reconnect it, then try again.")]
    Disk,
    #[error("That item no longer exists. It may have been deleted.")]
    MissingRecord,
    #[error("That change does not fit this kind of item.")]
    WrongKind,
    #[error("The risk matrix is locked. Unlock it first to change it.")]
    MatrixLocked,
    #[error("That file is not a Hazwright risk matrix.")]
    NotAMatrix,
    /// A rule of a setting was broken. The sentence says which.
    #[error("{0}")]
    Rule(&'static str),
    #[error("The study file could not be saved or read: {0}")]
    Database(rusqlite::Error),
    #[error("The file could not be written: {0}")]
    File(#[from] std::io::Error),
    #[error("The study's change history could not be read: {0}")]
    History(#[from] serde_json::Error),
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        use rusqlite::Error::{FromSqlConversionFailure, InvalidColumnType, Utf8Error};
        use rusqlite::ErrorCode::*;
        // Text or numbers that cannot be read back were not written by this program.
        if matches!(error, FromSqlConversionFailure(..) | InvalidColumnType(..) | Utf8Error(..)) {
            return Error::Damaged;
        }
        match error.sqlite_error_code() {
            Some(DatabaseBusy | DatabaseLocked) => Error::InUse,
            Some(NotADatabase) => Error::NotAStudy,
            Some(DatabaseCorrupt) => Error::Damaged,
            Some(ReadOnly | PermissionDenied) => Error::ReadOnly,
            Some(DiskFull | SystemIoFailure) => Error::Disk,
            _ => Error::Database(error),
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[cfg(test)]
mod tests {
    use super::Error;
    use rusqlite::ffi;

    #[test]
    fn disk_trouble_is_said_in_plain_words() {
        for code in [ffi::SQLITE_FULL, ffi::SQLITE_IOERR] {
            let error = Error::from(rusqlite::Error::SqliteFailure(ffi::Error::new(code), None));
            assert!(matches!(error, Error::Disk), "{error}");
        }
    }
}
