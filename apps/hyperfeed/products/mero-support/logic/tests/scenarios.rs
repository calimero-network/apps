//! Every `scenarios/*.json` on the real engine, each in the org its `.org.json` names (the same
//! files run as real accounts on `merod local`: `pnpm merod-local e2e mero-support`).

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::run_scenario;

#[test]
fn every_scenario_passes() {
    let files = common::scenarios();
    assert!(!files.is_empty(), "no scenarios");
    for path in files {
        let mut t = common::app(common::org_of(&path));
        if let Err(e) = run_scenario(&mut t, &path) {
            panic!("{}: {e:#}", path.display());
        }
    }
}
