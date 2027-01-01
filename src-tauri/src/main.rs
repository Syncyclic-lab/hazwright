// Without this line, Windows would open a black console window beside the program.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Everything is in lib.rs. Cargo can compile that beside the other crates, and only this
// file has to wait for them all.
fn main() {
    hazwright_app::run();
}
