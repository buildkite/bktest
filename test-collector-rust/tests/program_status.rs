use base64::prelude::*;
use std::io::Write;
use std::process::{Command, Stdio};

const STREAM: &str = r#"runner output
{"type":"suite","event":"started","test_count":4}
{"type":"test","event":"started","name":"a::example"}
{"type":"test","event":"failed","name":"a::example","exec_time":0.1,"stdout":"private output"}
{"type":"test","event":"started","name":"b::example"}
{"type":"test","event":"failed","name":"b::example","exec_time":0.2,"message":"private diff"}
{"type":"test","event":"started","name":"pass"}
{"type":"test","event":"ok","name":"pass","exec_time":0.3}
{"type":"test","event":"started","name":"skip"}
{"type":"test","event":"ignored","name":"skip"}
{"type":"suite","event":"failed","passed":1,"failed":2,"ignored":1,"measured":0,"filtered_out":0,"exec_time":0.6}
"#;

fn collect(input: &str, vars: &[(&str, &str)]) -> String {
    let mut child = Command::new(env!("CARGO_BIN_EXE_buildkite-test-collector"))
        .env_clear()
        .envs(vars.iter().copied())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    assert_eq!(output.stdout, input.as_bytes());
    String::from_utf8(output.stderr).unwrap()
}

#[test]
fn marks_only_failed_executions_on_named_stderr_lines() {
    let mut ids = std::collections::HashSet::new();
    for stderr in [
        collect(STREAM, &[("BUILDKITE_PROGRAM_STATUS", "1")]),
        collect(STREAM, &[("CI", "1"), ("BUILDKITE_PROGRAM_STATUS", "true")]),
    ] {
        let mut markers = stderr.lines().filter(|line| line.contains("\x1b]7501;"));
        for name in ["a::example", "b::example"] {
            let (id, rest) = markers
                .next()
                .unwrap()
                .strip_prefix("\x1b]7501;state=error:id=")
                .unwrap()
                .split_once(':')
                .unwrap();
            assert!(id.len() <= 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
            assert!(ids.insert(id.to_owned()));
            let title = BASE64_STANDARD.encode(name);
            let msg = BASE64_STANDARD.encode("Test failed");
            assert_eq!(
                rest,
                format!("app=rust:title={title}:msg={msg}\x1b\\test {name} ... FAILED")
            );
        }
        assert!(markers.next().is_none());
    }
}

#[test]
fn nests_failures_only_under_valid_bktest_invocations() {
    let invocation = "0123456789abcdef0123456789abcdef";
    for (parent, nested) in [
        (format!("bktest/run/{invocation}"), true),
        (format!("bktest/pool/run/{invocation}"), true),
        (format!("bktest/pool/exec/{invocation}"), true),
        (format!("bktest/pool/consume/{invocation}"), true),
        ("bktest/run".to_owned(), false),
        (format!("bktest/plan/{invocation}"), false),
        (format!("bktest/run/extra/{invocation}"), false),
        (format!("bktest/run/{}", &invocation[..31]), false),
        (format!("bktest/run/{invocation}0"), false),
        (format!("bktest/run/{}", invocation.to_uppercase()), false),
        (format!("bktest/run/{}g", &invocation[..31]), false),
    ] {
        let stderr = collect(
            STREAM,
            &[
                ("CI", "1"),
                ("BUILDKITE_PROGRAM_STATUS", "true"),
                ("BKTEST_PROGRAM_STATUS_PARENT_ID", &parent),
            ],
        );
        let ids: Vec<_> = stderr
            .lines()
            .filter_map(|line| line.strip_prefix("\x1b]7501;state=error:id="))
            .map(|line| line.split_once(':').unwrap().0)
            .collect();
        assert_eq!(ids.len(), 2);
        assert_ne!(ids[0], ids[1]);
        for id in ids {
            let (path, leaf) = id.rsplit_once('/').unwrap_or(("", id));
            assert_eq!(path, if nested { &parent } else { "" }, "{parent}");
            assert_eq!(leaf.len(), 32);
            assert!(leaf.bytes().all(|b| b.is_ascii_hexdigit()));
        }
    }
}

#[test]
fn omits_markers_in_ci_unless_enabled() {
    for vars in [
        vec![("CI", "1")],
        vec![("CI", "1"), ("BUILDKITE_PROGRAM_STATUS", "0")],
    ] {
        let stderr = collect(STREAM, &vars);
        assert!(stderr.contains("Missing BUILDKITE_ANALYTICS_TOKEN"));
        assert!(!stderr.contains('\x1b'));
    }
}

#[test]
fn repeated_failures_get_distinct_ids_and_bounded_titles() {
    let prefix = "a".repeat(191);
    let event = format!(
        "{{\"type\":\"test\",\"event\":\"failed\",\"name\":\"{prefix}\\n🦀\",\"exec_time\":0.1}}\n"
    );
    let stderr = collect(&event.repeat(2), &[("BUILDKITE_PROGRAM_STATUS", "1")]);
    let title = BASE64_STANDARD.encode(&prefix);
    let markers: Vec<_> = stderr
        .lines()
        .filter(|line| line.contains(&format!(":title={title}:")))
        .collect();
    assert_eq!(markers.len(), 2);
    assert_ne!(markers[0], markers[1]);
    assert!(markers[0].ends_with(&format!("test {prefix}🦀 ... FAILED")));
}
