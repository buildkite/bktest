# test-collector-rust

A stdin filter, not an in-process test hook: users pipe libtest's JSON event stream into it, and it echoes that stream to stdout.

## Setup, test and lint

Run from this directory with stable Rust. The collector's own tests need neither a Test Engine token nor nightly; nightly is only for producing libtest's JSON stream from another suite.

- **Setup**: `rustup component add clippy`, then `cargo fetch --locked`.
- **Test and lint**: `cargo build --all-targets`, `cargo test` and `cargo clippy`, as CI runs them.
- Tests in `src/run_env.rs` change process environment variables and are marked serial; mark new environment-changing tests serial too.
