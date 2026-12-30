//! The engine against fake LightNodes on loopback: output, per-node ArtSync, discovery, health,
//! and state restored from disk.

use helioma_engine::app::{self, Options, Shared};
use helioma_engine::model::{Fixture, Node, Patch, Project, Stage};
use helioma_engine::state::{save_json, LightState};
use helioma_fake_node::{Config, FakeNode};
use std::net::Ipv4Addr;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

fn node(id: &str, ip: Ipv4Addr, port: u16, sync: bool) -> Node {
    Node {
        id: id.into(),
        name: id.into(),
        ip: ip.into(),
        universes_per_output: 2,
        first_universe: 0,
        sync,
        port,
        max_amps: None,
        volts: 5.0,
    }
}

fn strip(id: &str, node: &str, output: u16, pixels: u32) -> Fixture {
    Fixture {
        id: id.into(),
        name: id.into(),
        points: vec![[0.0, 10.0], [200.0, 10.0]],
        pixel_count: pixels,
        patch: Patch {
            node: node.into(),
            output,
            start_pixel: 0,
        },
        ..Default::default()
    }
}

fn fake(ip: Ipv4Addr) -> FakeNode {
    FakeNode::start(Config {
        ip,
        port: 0,
        universes_per_output: 2,
        ..Config::default()
    })
    .unwrap()
}

async fn start(dir: &Path, project: &Project) -> Arc<Shared> {
    let path = dir.join("project.json");
    save_json(&path, project).unwrap();
    let shared = Shared::load(Options {
        data_dir: dir.to_path_buf(),
        project_path: Some(path),
        artnet_port: 0,
    })
    .unwrap();
    tokio::spawn(app::run_output(shared.clone()));
    tokio::spawn(app::run_discovery(shared.clone()));
    shared
}

#[tokio::test(flavor = "multi_thread")]
async fn sends_to_fake_nodes_with_sync_only_where_enabled() {
    let a = fake(Ipv4Addr::LOCALHOST);
    let b = fake(Ipv4Addr::new(127, 0, 0, 2));
    let project = Project {
        stage: Stage {
            width: 200.0,
            height: 20.0,
        },
        nodes: vec![
            node("a", Ipv4Addr::LOCALHOST, a.local.port(), false),
            node("b", Ipv4Addr::new(127, 0, 0, 2), b.local.port(), true),
        ],
        // 240 px spans two universes on output 1; output 2 starts at universe 2 (UPO 2).
        fixtures: vec![strip("s1", "a", 1, 240), strip("s2", "b", 2, 100)],
        ..Project::empty()
    };
    let dir = tempfile::tempdir().unwrap();
    let shared = start(dir.path(), &project).await;
    tokio::time::sleep(Duration::from_millis(2200)).await;

    let sa = a.stats();
    let sb = b.stats();
    assert_eq!(
        sa.per_universe.keys().copied().collect::<Vec<_>>(),
        vec![0, 1]
    );
    assert_eq!(sb.per_universe.keys().copied().collect::<Vec<_>>(), vec![2]);
    assert!(sa.dmx > 40, "node a got {} ArtDmx in 2 s", sa.dmx);
    assert_eq!(sa.syncs, 0, "ArtSync is off by default");
    assert!(sb.syncs > 20, "node b has sync on, got {}", sb.syncs);
    assert_eq!(sa.unknown_universe + sb.unknown_universe, 0);
    // The default scene is visible after the fade-in, and the preview shows the same pixels.
    assert!(sa.last_data[&0].iter().any(|&v| v > 0));
    {
        let pv = shared.preview.lock().unwrap();
        assert_eq!(pv.ids, vec!["s1", "s2"]);
        assert_eq!(pv.counts, vec![240, 100]);
        assert_eq!(pv.rgb.len(), 340 * 3);
        assert!(pv.rgb.iter().any(|&v| v > 0));
        assert_eq!(pv.encode().len(), 4 + (1 + 2 + 4) * 2 + 340 * 3);
    }

    // Discovery found both nodes through unicast ArtPoll.
    let health = shared
        .health
        .lock()
        .unwrap()
        .clone()
        .expect("health published");
    assert_eq!(health.nodes.len(), 2);
    assert!(
        health.nodes.iter().all(|n| n.online == Some(true)),
        "{:?}",
        health.nodes
    );
    assert_eq!(health.universes, 3);
    assert_eq!(health.pixels, 340);
    assert!(health.window.fps > 30.0, "fps {}", health.window.fps);
    let found = shared
        .discovery
        .lock()
        .unwrap()
        .list(&project, std::time::Instant::now());
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].universes.len(), 16);
    assert_eq!(found[0].project_node.as_deref(), Some("a"));
}

#[tokio::test(flavor = "multi_thread")]
async fn locate_reaches_the_node_and_discovery_says_so() {
    use tower::ServiceExt;
    let a = fake(Ipv4Addr::LOCALHOST);
    let project = Project {
        nodes: vec![node("a", Ipv4Addr::LOCALHOST, a.local.port(), false)],
        ..Project::empty()
    };
    let dir = tempfile::tempdir().unwrap();
    let shared = start(dir.path(), &project).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    for on in [true, false] {
        let req = axum::http::Request::post("/api/node-tools/127.0.0.1/locate")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(format!("{{\"on\":{on}}}")))
            .unwrap();
        let res = helioma_engine::api::router(shared.clone())
            .oneshot(req)
            .await
            .unwrap();
        assert_eq!(res.status(), 204);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(a.stats().locating, on);
        let found = shared
            .discovery
            .lock()
            .unwrap()
            .list(&project, std::time::Instant::now());
        assert_eq!(found[0].locating, on);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn restores_saved_state_on_start() {
    let a = fake(Ipv4Addr::LOCALHOST);
    let project = Project {
        nodes: vec![node("a", Ipv4Addr::LOCALHOST, a.local.port(), false)],
        fixtures: vec![strip("s1", "a", 1, 10)],
        ..Project::empty()
    };
    let dir = tempfile::tempdir().unwrap();
    save_json(
        &dir.path().join("state.json"),
        &LightState {
            on: false,
            ..LightState::default()
        },
    )
    .unwrap();
    let shared = start(dir.path(), &project).await;
    assert!(!shared.light.borrow().on);
    tokio::time::sleep(Duration::from_millis(600)).await;
    let s = a.stats();
    assert!(s.dmx > 0);
    assert!(
        s.last_data[&0].iter().all(|&v| v == 0),
        "lights stay off after restart"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn live_edit_reaches_lights_and_save_or_revert_decides_disk() {
    let a = fake(Ipv4Addr::LOCALHOST);
    let project = Project {
        nodes: vec![node("a", Ipv4Addr::LOCALHOST, a.local.port(), false)],
        fixtures: vec![strip("s1", "a", 1, 10)],
        ..Project::empty()
    };
    let dir = tempfile::tempdir().unwrap();
    let shared = start(dir.path(), &project).await;
    let on_disk = || -> Project {
        serde_json::from_str(&std::fs::read_to_string(dir.path().join("project.json")).unwrap())
            .unwrap()
    };

    // Live edit: a strip on output 2 reaches the node, the file is unchanged.
    let mut draft = project.clone();
    draft.fixtures.push(strip("s2", "a", 2, 10));
    shared.apply_project(draft.clone(), false).unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(
        a.stats().per_universe.contains_key(&2),
        "output 2 = universe 2 with UPO 2"
    );
    assert_eq!(on_disk().fixtures.len(), 1);

    // Revert: back to the saved project.
    shared.revert_project();
    assert_eq!(shared.project.borrow().fixtures.len(), 1);

    // Save: written to disk.
    shared.apply_project(draft, true).unwrap();
    assert_eq!(on_disk().fixtures.len(), 2);

    // Invalid drafts are refused and change nothing.
    let mut bad = project.clone();
    bad.fixtures.push(strip("s3", "ghost", 1, 10));
    assert!(shared.apply_project(bad, true).is_err());
    assert_eq!(shared.project.borrow().fixtures.len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn broken_project_file_does_not_stop_the_engine() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("project.json");
    std::fs::write(&path, "{ \"name\": \"x\", \"nodes\": [ }").unwrap();
    let shared = Shared::load(Options {
        data_dir: dir.path().to_path_buf(),
        project_path: Some(path.clone()),
        artnet_port: 0,
    })
    .unwrap();
    assert!(shared.project_error.lock().unwrap().is_some());
    assert!(shared.project.borrow().nodes.is_empty());

    // Saving keeps the broken file as project.json.bad and clears the error.
    shared.apply_project(Project::empty(), true).unwrap();
    assert!(dir.path().join("project.json.bad").exists());
    assert!(shared.project_error.lock().unwrap().is_none());
}

#[tokio::test]
async fn mode_picks_scenes_and_a_manual_change_holds_it() {
    use chrono::{FixedOffset, TimeZone};
    use helioma_engine::render::Scene;
    use helioma_engine::schedule::{Mode, SavedScene, Slot, Start};
    use helioma_engine::state::LightStatePatch;

    let dir = tempfile::tempdir().unwrap();
    let saved = |id: &str| SavedScene {
        id: id.into(),
        name: id.into(),
        scene: Scene::warm_white(),
    };
    let slot = |minute, scene: &str, brightness| Slot {
        start: Start::Clock { minute },
        scene: scene.into(),
        brightness,
        fade: 10.0,
        instead: None,
        days: vec![],
    };
    let mut project = Project::empty();
    project.scenes = vec![saved("day"), saved("night"), saved("party")];
    project.modes = vec![Mode {
        id: "home".into(),
        name: "Home".into(),
        slots: vec![
            slot(8 * 60, "day", Some(0.8)),
            slot(22 * 60, "night", Some(0.1)),
        ],
    }];
    let shared = start(dir.path(), &project).await;
    shared.light.send_modify(|l| l.mode = Some("home".into()));

    let tz = FixedOffset::east_opt(3600).unwrap();
    let mut applied = app::Applied::default();
    let noon = tz.with_ymd_and_hms(2026, 12, 8, 12, 0, 0).unwrap();
    app::schedule_tick(&shared, noon, &mut applied);
    {
        let l = shared.light.borrow();
        assert_eq!(l.scene_id.as_deref(), Some("day"));
        assert_eq!((l.brightness, l.fade), (0.8, 10.0));
    }
    let st = shared.schedule.lock().unwrap().clone();
    assert_eq!(st.slot, Some(0));
    assert_eq!(st.next_at.as_deref(), Some("2026-12-08 22:00"));

    // Dimming by hand sticks within the slot.
    shared.light.send_modify(|l| l.brightness = 0.3);
    app::schedule_tick(&shared, noon + chrono::Duration::minutes(5), &mut applied);
    assert_eq!(shared.light.borrow().brightness, 0.3);

    // A scene picked by hand stays on, past the next slot too, until a mode is picked again.
    shared.light.send_modify(|l| {
        LightStatePatch {
            scene_id: Some("party".into()),
            ..Default::default()
        }
        .apply(l)
    });
    app::schedule_tick(&shared, noon + chrono::Duration::minutes(60), &mut applied);
    assert_eq!(shared.light.borrow().scene_id.as_deref(), Some("party"));
    app::schedule_tick(&shared, noon + chrono::Duration::hours(11), &mut applied);
    assert_eq!(shared.light.borrow().scene_id.as_deref(), Some("party"));
    shared.light.send_modify(|l| {
        LightStatePatch {
            mode: Some(Some("home".into())),
            ..Default::default()
        }
        .apply(l)
    });
    app::schedule_tick(&shared, noon + chrono::Duration::minutes(121), &mut applied);
    assert_eq!(shared.light.borrow().scene_id.as_deref(), Some("day"));

    // A cloudy day shows the slot's other scene, and goes back when the clouds clear.
    shared.light.send_modify(|l| l.mode = Some("home".into()));
    let mut p2 = (**shared.project.borrow()).clone();
    p2.modes[0].slots[0].instead = Some(helioma_engine::signals::Instead {
        signal: "weather.cloud_cover".into(),
        above: true,
        value: 80.0,
        scene: "party".into(),
    });
    shared.apply_project(p2, false).unwrap();
    let t = noon + chrono::Duration::minutes(130);
    let set_clouds = |v: f64| {
        shared.signals.send_modify(|s| {
            s.insert(
                "weather.cloud_cover".into(),
                helioma_engine::signals::Signal {
                    value: v,
                    updated: t.timestamp(),
                    source: "weather".into(),
                    unit: None,
                },
            );
        })
    };
    set_clouds(95.0);
    app::schedule_tick(&shared, t, &mut applied);
    assert_eq!(shared.light.borrow().scene_id.as_deref(), Some("party"));
    assert!(shared.schedule.lock().unwrap().instead);
    set_clouds(20.0);
    app::schedule_tick(&shared, t, &mut applied);
    assert_eq!(shared.light.borrow().scene_id.as_deref(), Some("day"));

    // At 22:00 the night slot takes over with its brightness.
    let late = tz.with_ymd_and_hms(2026, 12, 8, 22, 0, 30).unwrap();
    app::schedule_tick(&shared, late, &mut applied);
    let l = shared.light.borrow().clone();
    assert_eq!((l.scene_id.as_deref(), l.brightness), (Some("night"), 0.1));
}

#[tokio::test(flavor = "multi_thread")]
async fn session_saves_and_opens_the_whole_setup_without_secrets() {
    let plan = helioma_engine::model::Floorplan {
        x: 0.0,
        y: 0.0,
        w: 100.0,
        h: 100.0,
        opacity: 0.5,
        line_color: None,
        line_threshold: 0.5,
    };
    let project = Project {
        name: "Living room".into(),
        fixtures: vec![strip("s1", "a", 1, 10)],
        nodes: vec![node("a", Ipv4Addr::LOCALHOST, 6455, false)],
        spaces: vec![helioma_engine::model::Space {
            id: "first".into(),
            name: "1st floor".into(),
            color: "#fff".into(),
            x: 0.0,
            y: 0.0,
            w: 100.0,
            h: 100.0,
            north: None,
            floorplan: Some(plan),
        }],
        ..Project::empty()
    };
    let dir = tempfile::tempdir().unwrap();
    let shared = start(dir.path(), &project).await;
    shared.settings.lock().unwrap().mqtt = Some(helioma_engine::state::MqttSettings {
        host: "broker".into(),
        port: 1883,
        username: Some("jay".into()),
        password: Some("hunter2".into()),
        home_assistant: true,
    });
    shared
        .set_floorplan(None, Some(("image/png", &[9, 8, 7])))
        .unwrap();
    shared
        .set_floorplan(Some("first"), Some(("image/webp", &[5, 5])))
        .unwrap();
    shared
        .change_light(helioma_engine::state::LightStatePatch {
            brightness: Some(0.3),
            ..Default::default()
        })
        .unwrap();

    // Fresh install: untitled, and Save needs a file first.
    let info = shared.session_info();
    assert_eq!((info.name.as_str(), info.changed), ("Untitled", true));
    assert!(shared.save_session(None).is_err());

    let file = dir.path().join("sessions").join("living");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let info = shared.save_session(Some(file.clone())).unwrap();
    let file = file.with_extension("helioma");
    assert_eq!(info.path.as_deref(), Some(file.as_path()));
    assert_eq!((info.name.as_str(), info.changed), ("living", false));
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.contains("helioma-session") && text.contains("Living room"));
    assert!(
        !text.contains("hunter2") && !text.contains("broker"),
        "no settings in a session"
    );

    // Change everything, then open the file again.
    let mut other = project.clone();
    other.name = "Something else".into();
    other.fixtures.clear();
    shared.apply_project(other, true).unwrap();
    shared.set_floorplan(None, None).unwrap();
    shared.set_floorplan(Some("first"), None).unwrap();
    shared
        .change_light(helioma_engine::state::LightStatePatch {
            brightness: Some(0.9),
            ..Default::default()
        })
        .unwrap();
    assert!(shared.session_info().changed);

    let info = shared.open_session(file.clone()).unwrap();
    assert!(!info.changed);
    assert_eq!(shared.project.borrow().name, "Living room");
    assert_eq!(shared.saved.lock().unwrap().fixtures.len(), 1);
    assert_eq!(
        shared.floorplan(None),
        Some(("image/png".into(), vec![9, 8, 7]))
    );
    assert_eq!(
        shared.floorplan(Some("first")),
        Some(("image/webp".into(), vec![5, 5]))
    );
    assert!((shared.light.borrow().brightness - 0.3).abs() < 1e-6);
    // The project that was replaced is in the backups.
    assert!(
        std::fs::read_dir(dir.path().join("backups"))
            .unwrap()
            .count()
            > 0
    );
    assert_eq!(info.recent.len(), 1);
    assert!(info.recent[0].exists);

    // A restart picks up where it left off, with the same session file.
    drop(shared);
    let again = Shared::load(Options {
        data_dir: dir.path().to_path_buf(),
        project_path: None,
        artnet_port: 0,
    })
    .unwrap();
    let info = again.session_info();
    assert_eq!((info.name.as_str(), info.changed), ("living", false));
    assert_eq!(again.project.borrow().name, "Living room");

    // A plain project file opens too; an invalid one leaves everything as it was.
    let plain = dir.path().join("plain.json");
    save_json(
        &plain,
        &Project {
            name: "Plain".into(),
            ..Project::empty()
        },
    )
    .unwrap();
    again.open_session(plain).unwrap();
    assert_eq!(again.project.borrow().name, "Plain");
    assert_eq!(
        again.floorplan(None),
        Some(("image/png".into(), vec![9, 8, 7]))
    );
    let bad = dir.path().join("bad.helioma");
    std::fs::write(&bad, "{\"format\":\"helioma-session\"}").unwrap();
    assert!(again.open_session(bad).is_err());
    assert_eq!(again.project.borrow().name, "Plain");
}

#[tokio::test(flavor = "multi_thread")]
async fn new_session_starts_empty_or_keeps_the_map() {
    let project = Project {
        name: "Living room".into(),
        fixtures: vec![strip("s1", "a", 1, 10)],
        nodes: vec![node("a", Ipv4Addr::LOCALHOST, 6455, false)],
        ..Project::empty()
    };
    let dir = tempfile::tempdir().unwrap();
    let shared = start(dir.path(), &project).await;
    shared
        .set_floorplan(None, Some(("image/png", &[1])))
        .unwrap();
    let file = dir.path().join("living.helioma");
    shared.save_session(Some(file.clone())).unwrap();

    // Keep the map: same strips and picture, no file, nothing changed yet.
    let info = shared.new_session(true).unwrap();
    assert_eq!(
        (info.path.as_ref(), info.name.as_str(), info.changed),
        (None, "Untitled", false)
    );
    assert_eq!(shared.saved.lock().unwrap().fixtures.len(), 1);
    assert!(shared.floorplan(None).is_some());
    assert_eq!(info.recent[0].path, file, "the old session stays in Recent");

    // Empty: nothing left, and Save needs Save as.
    let info = shared.new_session(false).unwrap();
    assert!(!info.changed);
    assert!(shared.saved.lock().unwrap().fixtures.is_empty());
    assert!(shared.floorplan(None).is_none());
    let light = shared.light.borrow().clone();
    assert!(light.scene.layers.is_empty(), "no free look left over");
    assert_eq!((light.scene_id, light.mode), (None, None));
    assert!(shared.save_session(None).is_err());
    // The old session is still on disk and opens again.
    shared.open_session(file).unwrap();
    assert_eq!(shared.project.borrow().name, "Living room");
}

#[tokio::test(flavor = "multi_thread")]
async fn spaces_show_their_own_scenes_and_modes() {
    use chrono::{FixedOffset, TimeZone};
    use helioma_engine::generators::Generator;
    use helioma_engine::model::Space;
    use helioma_engine::render::{Layer, Scene};
    use helioma_engine::schedule::{Mode, SavedScene, Slot, Start};
    use helioma_engine::state::{LightStatePatch, SpacePatch};

    let a = fake(Ipv4Addr::LOCALHOST);
    let solid = |id: &str, color: [f32; 3]| SavedScene {
        id: id.into(),
        name: id.into(),
        scene: Scene {
            strips: vec![],
            layers: vec![Layer {
                generator: Generator::Solid { color },
                ..Layer::default()
            }],
        },
    };
    let space = |id: &str, y: f32| Space {
        id: id.into(),
        name: id.into(),
        color: "#fff".into(),
        x: 0.0,
        y,
        w: 200.0,
        h: 20.0,
        north: None,
        floorplan: None,
    };
    let mut garage_strip = strip("s2", "a", 2, 50);
    garage_strip.points = vec![[0.0, 40.0], [200.0, 40.0]];
    let mut project = Project {
        stage: Stage {
            width: 200.0,
            height: 60.0,
        },
        nodes: vec![node("a", Ipv4Addr::LOCALHOST, a.local.port(), false)],
        fixtures: vec![strip("s1", "a", 1, 50), garage_strip],
        ..Project::empty()
    };
    project.spaces = vec![space("house", 0.0), space("garage", 30.0)];
    project.power.dither = false;
    project.scenes = vec![
        solid("red", [1.0, 0.0, 0.0]),
        solid("blue", [0.0, 0.0, 1.0]),
    ];
    project.modes = vec![Mode {
        id: "garage".into(),
        name: "Garage".into(),
        slots: vec![Slot {
            start: Start::Clock { minute: 0 },
            scene: "blue".into(),
            brightness: Some(1.0),
            fade: 0.0,
            instead: None,
            days: vec![],
        }],
    }];
    let dir = tempfile::tempdir().unwrap();
    let shared = start(dir.path(), &project).await;
    // [red, blue] of each strip's first pixel in the preview.
    let shown = || {
        let pv = shared.preview.lock().unwrap();
        let px = |i: usize| (pv.rgb[i * 3], pv.rgb[i * 3 + 2]);
        (px(0), px(50))
    };
    let change = |patch: LightStatePatch| shared.change_light(patch).unwrap();
    change(LightStatePatch {
        scene_id: Some("red".into()),
        brightness: Some(1.0),
        fade: Some(0.0),
        ..Default::default()
    });
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let ((r1, _), (r2, _)) = shown();
    assert!(
        r1 > 200 && r2 > 200,
        "both spaces follow the house: {:?}",
        shown()
    );

    // The garage gets a scene of its own; the house keeps red.
    let garage = |p: SpacePatch| LightStatePatch {
        spaces: [("garage".to_string(), p)].into(),
        fade: Some(0.0),
        ..Default::default()
    };
    change(garage(SpacePatch {
        scene_id: Some(Some("blue".into())),
        ..Default::default()
    }));
    tokio::time::sleep(Duration::from_millis(300)).await;
    let ((r1, b1), (r2, b2)) = shown();
    assert!(r1 > 200 && b1 == 0, "house stays red: {:?}", shown());
    assert!(b2 > 200 && r2 == 0, "garage shows blue: {:?}", shown());
    assert_eq!(shared.shown_spaces.lock().unwrap().len(), 1);

    // Turning the garage off leaves the house lit.
    change(garage(SpacePatch {
        on: Some(false),
        ..Default::default()
    }));
    tokio::time::sleep(Duration::from_millis(300)).await;
    let ((r1, _), (r2, b2)) = shown();
    assert!(r1 > 200 && r2 == 0 && b2 == 0, "{:?}", shown());

    // Back to the house's scene: the garage is red again.
    change(garage(SpacePatch {
        on: Some(true),
        scene_id: Some(None),
        ..Default::default()
    }));
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, (r2, b2)) = shown();
    assert!(r2 > 200 && b2 == 0, "{:?}", shown());
    assert!(
        shared.light.borrow().spaces.is_empty(),
        "nothing left to store"
    );

    // The garage's own mode picks its scene; the house has no mode and keeps red.
    change(garage(SpacePatch {
        mode: Some(Some("garage".into())),
        ..Default::default()
    }));
    let tz = FixedOffset::east_opt(3600).unwrap();
    let mut applied = app::Applied::default();
    app::schedule_tick(
        &shared,
        tz.with_ymd_and_hms(2026, 12, 8, 12, 0, 0).unwrap(),
        &mut applied,
    );
    {
        let l = shared.light.borrow();
        assert_eq!(l.scene_id.as_deref(), Some("red"));
        assert_eq!(l.space("garage").scene_id.as_deref(), Some("blue"));
    }
    let st = shared.schedule.lock().unwrap().clone();
    assert_eq!(st.mode, None);
    assert_eq!(st.spaces["garage"].scene.as_deref(), Some("blue"));
    tokio::time::sleep(Duration::from_millis(300)).await;
    let ((r1, _), (_, b2)) = shown();
    assert!(r1 > 200 && b2 > 200, "{:?}", shown());
}

#[tokio::test]
async fn editors_borrow_the_lights_and_live_decides_what_plays() {
    use chrono::{FixedOffset, TimeZone};
    use helioma_engine::editor::PreviewRequest;
    use helioma_engine::render::Scene;
    use helioma_engine::schedule::{Mode, SavedScene, Slot, Start};
    use helioma_engine::state::{LightStatePatch, SetBy};

    let dir = tempfile::tempdir().unwrap();
    let saved = |id: &str| SavedScene {
        id: id.into(),
        name: id.into(),
        scene: Scene::warm_white(),
    };
    let slot = |minute, scene: &str| Slot {
        start: Start::Clock { minute },
        scene: scene.into(),
        brightness: None,
        fade: 10.0,
        instead: None,
        days: vec![],
    };
    let mut project = Project::empty();
    project.scenes = vec![saved("day"), saved("night"), saved("draft")];
    project.modes = vec![Mode {
        id: "home".into(),
        name: "Home".into(),
        slots: vec![slot(8 * 60, "day"), slot(22 * 60, "night")],
    }];
    let shared = start(dir.path(), &project).await;
    shared.light.send_modify(|l| l.mode = Some("home".into()));
    let tz = FixedOffset::east_opt(3600).unwrap();
    let mut applied = app::Applied::default();
    let noon = tz.with_ymd_and_hms(2026, 12, 8, 12, 0, 0).unwrap();
    app::schedule_tick(&shared, noon, &mut applied);

    // Opening a scene in Scenes plays it, but Live's choice (the mode) is untouched.
    shared
        .set_editor(Some(PreviewRequest {
            scene_id: Some("draft".into()),
            ..Default::default()
        }))
        .unwrap();
    app::schedule_tick(&shared, noon, &mut applied);
    {
        let l = shared.light.borrow();
        assert_eq!(l.scene_id.as_deref(), Some("day"));
        assert_eq!(l.mode.as_deref(), Some("home"));
    }
    let st = shared.schedule.lock().unwrap().clone();
    assert_eq!(st.editor.unwrap().scene_id.as_deref(), Some("draft"));
    let on_disk: helioma_engine::state::LightState =
        helioma_engine::state::load_or_default(&dir.path().join("state.json"));
    assert_ne!(on_disk.scene_id.as_deref(), Some("draft"));

    // Leaving Scenes gives the lights back.
    shared.set_editor(None).unwrap();
    assert!(shared.editor.borrow().is_none());

    // A mode previewed in Modes plays its slot for now.
    let p = shared
        .set_editor(Some(PreviewRequest {
            mode: Some("home".into()),
            ..Default::default()
        }))
        .unwrap()
        .unwrap();
    assert!(p.scene_id.is_some());
    app::schedule_tick(&shared, noon + chrono::Duration::hours(11), &mut applied);
    assert_eq!(
        shared.editor.borrow().as_ref().unwrap().scene_id.as_deref(),
        Some("night")
    );

    // Home Assistant picking a scene always wins over a preview, and says who picked it.
    shared
        .change_light(LightStatePatch {
            scene_id: Some("day".into()),
            by: SetBy::HomeAssistant,
            ..Default::default()
        })
        .unwrap();
    assert!(shared.editor.borrow().is_none());
    assert_eq!(shared.light.borrow().by, SetBy::HomeAssistant);
    // The page's renewals don't take the lights back; only a new pick or an edit does.
    let renewed = shared
        .set_editor(Some(PreviewRequest {
            mode: Some("home".into()),
            renew: true,
            ..Default::default()
        }))
        .unwrap();
    assert!(renewed.is_none());
    assert!(shared.editor.borrow().is_none());

    // A preview the UI stops renewing ends by itself.
    shared
        .set_editor(Some(PreviewRequest {
            scene_id: Some("draft".into()),
            ..Default::default()
        }))
        .unwrap();
    shared.editor.send_modify(|e| {
        e.as_mut().unwrap().until = std::time::Instant::now();
    });
    app::schedule_tick(&shared, noon, &mut applied);
    assert!(shared.editor.borrow().is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn node_update_speed_is_read_and_set_on_the_node() {
    use axum::body::{to_bytes, Body};
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;

    let start_fake = |last: u8, safe_mode: bool| {
        FakeNode::start(Config {
            ip: Ipv4Addr::new(127, 0, 0, last),
            port: 0,
            sync_mode: true,
            safe_mode,
            ..Config::default()
        })
        .unwrap()
    };
    let a = start_fake(1, false);
    let safe = start_fake(2, true);
    let gone_port = start_fake(3, false).local.port(); // stopped again at once
    let project = Project {
        nodes: vec![
            node("a", Ipv4Addr::new(127, 0, 0, 1), a.local.port(), true),
            node("safe", Ipv4Addr::new(127, 0, 0, 2), safe.local.port(), true),
            node("gone", Ipv4Addr::new(127, 0, 0, 3), gone_port, true),
        ],
        ..Project::empty()
    };
    let dir = tempfile::tempdir().unwrap();
    let shared = start(dir.path(), &project).await;
    let call = |ip: &'static str, hz: Option<u32>| {
        let app = helioma_engine::api::router(shared.clone());
        async move {
            let req = Request::builder().uri(format!("/api/node-tools/{ip}/speed"));
            let req = match hz {
                None => req.body(Body::empty()),
                Some(hz) => req
                    .method("PUT")
                    .header("content-type", "application/json")
                    .body(Body::from(format!("{{\"hz\":{hz}}}"))),
            };
            let r = app.oneshot(req.unwrap()).await.unwrap();
            let status = r.status();
            let body = to_bytes(r.into_body(), 10_000).await.unwrap();
            let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
            (status, v)
        }
    };

    // Reading changes nothing.
    let (code, v) = call("127.0.0.1", None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(
        v,
        serde_json::json!({ "hz": 60, "max_hz": 95, "sync_mode": true })
    );
    assert_eq!(a.stats().config_saves, 0);

    let (code, v) = call("127.0.0.1", Some(30)).await;
    assert_eq!((code, &v["hz"]), (StatusCode::OK, &serde_json::json!(30)));
    assert_eq!((a.stats().update_speed, a.stats().config_saves), (30, 1));

    // Out of range never reaches the node.
    assert_eq!(
        call("127.0.0.1", Some(251)).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(a.stats().config_saves, 1);

    // In Safe mode a save would replace the node's stored settings with defaults.
    let (code, v) = call("127.0.0.2", Some(30)).await;
    assert_eq!(code, StatusCode::BAD_GATEWAY);
    assert!(v["error"].as_str().unwrap().contains("Safe mode"), "{v}");
    assert_eq!(safe.stats().config_saves, 0);

    let (code, v) = call("127.0.0.3", None).await;
    assert_eq!(code, StatusCode::BAD_GATEWAY);
    assert!(
        v["error"].as_str().unwrap().contains("does not answer"),
        "{v}"
    );
    // Not in the project.
    assert_eq!(call("127.0.0.9", None).await.0, StatusCode::NOT_FOUND);
}
