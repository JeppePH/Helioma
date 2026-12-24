//! Project files saved by released versions open in this engine with the same house.
//! Fixtures: `project-0.2.0.json` is the soak test's project as engine 0.2.0 wrote it;
//! `project-0.4.4.json` is a house with every kind of strip, zones, scenes, modes and links,
//! written by engine 0.4.4 (project version 1, wind in km/h).

use helioma_engine::app::parse_project;
use helioma_engine::model::{Project, Shape, PROJECT_VERSION};

fn load(name: &str) -> Project {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap();
    let p = parse_project(&text).unwrap_or_else(|e| panic!("{name}: {e}"));
    if let Err(e) = p.validate() {
        panic!("{name} does not validate: {e:?}");
    }
    p
}

/// Saving and opening again changes nothing.
fn round_trips(p: &Project) {
    let again = parse_project(&serde_json::to_string(p).unwrap()).unwrap();
    assert_eq!(
        serde_json::to_value(&again).unwrap(),
        serde_json::to_value(p).unwrap()
    );
}

#[test]
fn opens_a_0_2_project() {
    let p = load("project-0.2.0.json");
    assert_eq!(p.version, PROJECT_VERSION);
    assert_eq!(p.nodes.len(), 5);
    assert_eq!(p.fixtures.len(), 40);
    assert_eq!(p.fixtures.iter().map(|f| f.pixel_count).sum::<u32>(), 7000);
    assert_eq!(p.scenes.len(), 2);
    let frame = helioma_engine::output::OutputFrame::new(&p);
    assert_eq!(frame.pixel_count(), 7000);
    assert!(frame.warnings.is_empty(), "{:?}", frame.warnings);
    round_trips(&p);
}

#[test]
fn opens_a_0_4_project_with_the_same_house() {
    let p = load("project-0.4.4.json");
    assert_eq!(p.version, PROJECT_VERSION);
    assert_eq!(p.zones.len(), 2);
    assert_eq!(p.fixtures.len(), 4);
    assert!(matches!(
        p.fixtures[1].shape,
        Shape::Matrix {
            cols: 8,
            rows: 8,
            ..
        }
    ));
    assert!(matches!(p.fixtures[2].shape, Shape::Ring { .. }));
    assert_eq!(p.fixtures[0].zone.as_deref(), Some("z-living"));
    assert_eq!(p.fixtures[0].led_type.as_deref(), Some("WS2812B 120/m"));
    assert_eq!(p.nodes[0].max_amps, Some(20.0));
    assert!(p.nodes[1].sync);
    assert_eq!(p.north, 30.0);
    assert_eq!(p.place.as_deref(), Some("Aarhus, Denmark"));
    assert_eq!(p.scenes.len(), 3);
    assert_eq!(p.modes[0].slots.len(), 2);
    assert_eq!(p.modes[0].slots[1].days, vec![1, 2, 3, 4, 5]);

    // Wind was in km/h before version 2: every wind value is now m/s.
    let drift = &p.scenes[0].scene.layers[1].follow[0];
    assert_eq!(drift.signal, "weather.wind_speed");
    assert_eq!(drift.in_max, 15.0);
    assert_eq!(drift.out_max, 0.8);
    let sun = &p.scenes[0].scene.layers[1].follow[1];
    assert_eq!(sun.in_max, 30.0, "other links stay as they were");
    let gusts = p.modes[0].slots[0].instead.as_ref().unwrap();
    assert_eq!(gusts.value, 20.0);
    assert_eq!(p.bindings[0].in_max, 25.0);

    // Brightness links gave a share of the light before version 3: 70% of it is seen as 85%.
    assert_eq!(p.bindings[0].out_min, 1.0);
    assert_eq!(p.bindings[0].out_max, 0.85);

    // Every pixel finds its node and universe.
    let frame = helioma_engine::output::OutputFrame::new(&p);
    assert_eq!(frame.pixel_count(), 240 + 64 + 60 + 120);
    assert!(frame.warnings.is_empty(), "{:?}", frame.warnings);
    round_trips(&p);
}

#[test]
fn refuses_a_project_from_a_newer_engine() {
    let text = format!(
        r#"{{"version": {}, "name": "x", "stage": {{"width": 1, "height": 1}}}}"#,
        PROJECT_VERSION + 1
    );
    assert!(parse_project(&text).unwrap_err().contains("newer"));
}
