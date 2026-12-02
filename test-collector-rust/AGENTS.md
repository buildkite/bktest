# test-collector-rust

A stdin filter, not an in-process test hook: users pipe libtest's JSON event stream into it, and it echoes that stream to stdout.

## Build and test

Run these from this directory with stable Rust. The collector's own tests need neither a Test Engine token nor nightly Rust; nightly only produces libtest's JSON stream from other suites.

- Set up with `rustup component add clippy && cargo fetch --locked`.
- Run `cargo build --all-targets`, `cargo test`, and `cargo clippy`, as CI does.

## Rules

- Tests in `src/run_env.rs` change process environment variables, so they're marked serial. Mark new tests that change the environment serial too.
