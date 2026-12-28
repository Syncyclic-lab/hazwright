//! The browser's version of `src-tauri/src/main.rs`: the same commands, the same
//! JSON in and out, but the study is held in memory instead of in a file.

use std::cell::RefCell;

use hazwright_core::{Action, Study};
use wasm_bindgen::prelude::*;

thread_local! {
    /// The study that is open now, if any. A browser page runs on one thread.
    static CURRENT: RefCell<Option<Study>> = const { RefCell::new(None) };
}

/// The screen receives errors as plain sentences, as it does from the Windows program.
type Answer = Result<String, String>;

fn with(work: impl FnOnce(&mut Study) -> hazwright_core::Result<String>) -> Answer {
    CURRENT.with_borrow_mut(|current| {
        let study = current.as_mut().ok_or("Open a study first.")?;
        work(study).map_err(|error| error.to_string())
    })
}

/// Switches to another study and returns everything the screen needs to show it.
fn switch(study: hazwright_core::Result<Study>) -> Answer {
    let study = study.map_err(|error| error.to_string())?;
    let opened = study.load().map_err(|error| error.to_string())?;
    CURRENT.set(Some(study));
    Ok(serde_json::to_string(&opened).expect("a study can always be written as JSON"))
}

fn patch(result: hazwright_core::Result<hazwright_core::Patch>) -> hazwright_core::Result<String> {
    Ok(serde_json::to_string(&result?)?)
}

#[wasm_bindgen]
pub fn create_study(title: &str) -> Result<String, String> {
    switch(Study::in_memory(title))
}

#[wasm_bindgen]
pub fn restore_study(bytes: &[u8]) -> Result<String, String> {
    switch(Study::from_bytes(bytes))
}

/// The open study again, for when the screen has already been shown once.
#[wasm_bindgen]
pub fn load() -> Result<String, String> {
    with(|study| Ok(serde_json::to_string(&study.load()?)?))
}

#[wasm_bindgen]
pub fn apply(action: &str) -> Result<String, String> {
    let action: Action = serde_json::from_str(action).map_err(|error| error.to_string())?;
    with(|study| patch(study.apply(action)))
}

#[wasm_bindgen]
pub fn undo() -> Result<String, String> {
    with(|study| patch(study.undo()))
}

#[wasm_bindgen]
pub fn redo() -> Result<String, String> {
    with(|study| patch(study.redo()))
}

#[wasm_bindgen]
pub fn save_draft(draft: Option<String>) -> Result<(), String> {
    with(|study| study.save_draft(draft.as_deref()).map(|()| String::new())).map(|_| ())
}

/// The whole study as bytes, so the page can keep it in the browser's storage.
#[wasm_bindgen]
pub fn export_bytes() -> Result<Vec<u8>, String> {
    CURRENT.with_borrow_mut(|current| {
        let study = current.as_mut().ok_or("Open a study first.")?;
        study.to_bytes().map_err(|error| error.to_string())
    })
}
