use crate::input::{Event, TestEvent};
use base64::prelude::*;
use std::env;
use std::io::{stderr, IsTerminal, Write};
use uuid::Uuid;

pub fn enabled() -> bool {
    // Match bktest's strconv.ParseBool overrides, including the agent's "true".
    match env::var("BUILDKITE_PROGRAM_STATUS").as_deref() {
        Ok("1" | "t" | "T" | "true" | "True" | "TRUE") => return true,
        Ok("0" | "f" | "F" | "false" | "False" | "FALSE") => return false,
        _ => {}
    }
    stderr().is_terminal()
        && env::var_os("CI").unwrap_or_default().is_empty()
        && env::var_os("BUILDKITE").unwrap_or_default().is_empty()
        && env::var("TERM").as_deref() != Ok("dumb")
}

fn valid_parent(parent: &str) -> bool {
    let Some((command, invocation)) = parent.rsplit_once('/') else {
        return false;
    };
    matches!(
        command,
        "bktest/run" | "bktest/pool/run" | "bktest/pool/exec" | "bktest/pool/consume"
    ) && invocation.len() == 32
        && invocation
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn report_failure(event: &Event) {
    let Event::Test {
        event: TestEvent::Failed { name, .. },
    } = event
    else {
        return;
    };

    let name: String = name.chars().filter(|c| !c.is_control()).collect();
    // OSC 7501 allows 256 Base64 bytes for the title.
    let title = BASE64_STANDARD.encode(&name[..name.floor_char_boundary(192)]);
    let msg = BASE64_STANDARD.encode("Test failed");
    let id = Uuid::new_v4().simple();
    let id = match env::var("BKTEST_PROGRAM_STATUS_PARENT_ID") {
        Ok(parent) if valid_parent(&parent) => format!("{parent}/{id}"),
        _ => id.to_string(),
    };
    // Keep the marker on a visible line even when stdout goes to another tool.
    let line = format!("\x1b]7501;state=error:id={id}:app=rust:title={title}:msg={msg}\x1b\\test {name} ... FAILED\n");
    let _ = stderr().write_all(line.as_bytes());
}
