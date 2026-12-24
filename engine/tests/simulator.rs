//! The day simulator shows exactly what the live engine does at the same moment, and never
//! touches the real lights.

use chrono::TimeZone;
use helioma_engine::app::{self, Options, Shared};
use helioma_engine::model::{Fixture, Node, Patch, Project, Stage};
use helioma_engine::output::OutputFrame;
use helioma_engine::render::{Layer, Scene};
use helioma_engine::schedule::{Mode, SavedScene, Site, Slot, Start};
use helioma_engine::signals::{Follow, Instead, Signal, Signals};
use helioma_engine::sim::{self, SimRequest};
use helioma_engine::state::{brightness_curve, save_json};
use helioma_engine::sun::SunEvent;
use std::collections::BTreeMap;
use std::net::Ipv4Addr;
use std::sync::Arc;

fn project() -> Project {
    let solid = |id: &str, c: [f32; 3]| SavedScene {
        id: id.into(),
        name: id.into(),
        scene: Scene {
            strips: vec![],
            layers: vec![Layer {
                generator: helioma_engine::generators::Generator::Solid { color: c },
                ..Layer::default()
            }],
        },
    };
    // The day scene's colour temperature follows the clock.
    let day = SavedScene {
        id: "day".into(),
        name: "Day".into(),
        scene: Scene {
            strips: vec![],
            layers: vec![Layer {
                follow: vec![Follow {
                    param: "kelvin".into(),
                    signal: "time.hour".into(),
                    points: vec![[6.0, 2200.0], [12.0, 5000.0], [20.0, 2200.0]],
                    ..Follow::default()
                }],
                ..Layer::default()
            }],
        },
    };
    let slot = |start, scene: &str, brightness, instead| Slot {
        start,
        scene: scene.into(),
        brightness: Some(brightness),
        fade: 30.0,
        instead,
        days: vec![],
    };
    Project {
        stage: Stage {
            width: 200.0,
            height: 20.0,
        },
        site: Some(Site {
            latitude: 55.68,
            longitude: 12.57,
        }),
        timezone: Some("Europe/Copenhagen".into()),
        nodes: vec![Node {
            id: "n".into(),
            name: "n".into(),
            ip: Ipv4Addr::LOCALHOST.into(),
            universes_per_output: 2,
            first_universe: 0,
            sync: false,
            port: 9,
            max_amps: None,
            volts: 5.0,
        }],
        fixtures: vec![Fixture {
            id: "s1".into(),
            name: "s1".into(),
            points: vec![[0.0, 10.0], [200.0, 10.0]],
            pixel_count: 60,
            patch: Patch {
                node: "n".into(),
                output: 1,
                start_pixel: 0,
            },
            ..Default::default()
        }],
        scenes: vec![
            day,
            solid("cloudy", [0.2, 0.2, 0.3]),
            solid("night", [0.5, 0.1, 0.0]),
        ],
        modes: vec![Mode {
            id: "home".into(),
            name: "Home".into(),
            slots: vec![
                slot(
                    Start::Sun {
                        event: SunEvent::Sunrise,
                        offset: 0,
                    },
                    "day",
                    0.8,
                    Some(Instead {
                        signal: "weather.cloud_cover".into(),
                        above: true,
                        value: 80.0,
                        scene: "cloudy".into(),
                    }),
                ),
                slot(Start::Clock { minute: 22 * 60 }, "night", 0.1, None),
            ],
        }],
        ..Project::empty()
    }
}

fn load(dir: &std::path::Path) -> Arc<Shared> {
    let path = dir.join("project.json");
    save_json(&path, &project()).unwrap();
    let shared = Shared::load(Options {
        data_dir: dir.to_path_buf(),
        project_path: Some(path),
        artnet_port: 0,
    })
    .unwrap();
    shared.light.send_modify(|l| {
        l.mode = Some("home".into());
        l.on = true;
    });
    shared
}

/// Signals as the live engine has them at `utc`: clock and sun, and a cloud reading.
fn live_signals(project: &Project, utc: chrono::DateTime<chrono::Utc>, clouds: f64) -> Signals {
    let unix = utc.timestamp();
    let mut s: Signals = helioma_engine::weather::clock_signals(project, utc)
        .into_iter()
        .map(|(n, v, src, unit)| {
            (
                n.to_string(),
                Signal {
                    value: v,
                    updated: unix,
                    source: src.into(),
                    unit: Some(unit.into()),
                },
            )
        })
        .collect();
    s.insert(
        "weather.cloud_cover".into(),
        Signal {
            value: clouds,
            updated: unix,
            source: "weather".into(),
            unit: Some("%".into()),
        },
    );
    s
}

fn pixels(project: &Project, scene: &Scene, brightness: f32) -> Vec<u8> {
    let mut f = OutputFrame::new(project);
    f.render(scene, 1.0, brightness_curve(brightness), None);
    f.preview.clone()
}

#[tokio::test]
async fn simulated_moment_matches_live_at_that_moment() {
    let tz: chrono_tz::Tz = "Europe/Copenhagen".parse().unwrap();
    for (h, m, clouds) in [(9, 30, 20.0), (14, 15, 95.0), (23, 5, 50.0)] {
        let dir = tempfile::tempdir().unwrap();
        let shared = load(dir.path());
        let project = shared.project.borrow().clone();
        let local = tz.with_ymd_and_hms(2026, 6, 21, h, m, 0).unwrap();
        let utc = local.with_timezone(&chrono::Utc);
        let signals = live_signals(&project, utc, clouds);
        let before = shared.light.borrow().clone();

        // Simulate first, from the state before the scheduler ran.
        let req = SimRequest {
            at: local.naive_local().format("%Y-%m-%dT%H:%M").to_string(),
            ..Default::default()
        };
        let (view, sim_light) =
            sim::evaluate(&project, &before, &signals, &req, local.naive_local(), &tz);

        // Live: the scheduler at that moment, then the frame loop's scene.
        shared.signals.send_replace(signals.clone());
        let mut applied = app::Applied::default();
        app::schedule_tick(&shared, local, &mut applied);
        let live = shared.light.borrow().clone();
        let st = shared.schedule.lock().unwrap().clone();

        assert_eq!(view.slot, st.slot, "{h}:{m}");
        assert_eq!(view.scene, live.scene_id, "{h}:{m}");
        assert_eq!(view.scene, st.scene, "{h}:{m}");
        assert_eq!(view.instead, st.instead, "{h}:{m}");
        assert_eq!(view.next_at, st.next_at, "{h}:{m}");
        assert_eq!(sim_light.brightness, live.brightness, "{h}:{m}");
        for name in ["time.hour", "sun.elevation", "weather.cloud_cover"] {
            assert_eq!(view.signals[name].value, signals[name].value, "{name}");
        }
        let live_scene = app::shown_scene_at(&live, &project, &signals, utc.timestamp());
        let sim_scene = app::shown_scene_at(&sim_light, &project, &view.signals, view.unix);
        assert_eq!(sim_scene, live_scene, "{h}:{m}");
        assert_eq!(
            pixels(&project, &sim_scene, sim_light.brightness),
            pixels(&project, &live_scene, live.brightness),
            "{h}:{m}"
        );
    }
}

#[tokio::test]
async fn pretended_weather_and_another_time_leave_the_lights_alone() {
    let tz: chrono_tz::Tz = "Europe/Copenhagen".parse().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let shared = load(dir.path());
    let project = shared.project.borrow().clone();
    let light = shared.light.borrow().clone();
    let at = |s: &str| sim::parse_at(s).unwrap();

    // Midday in June, clear: the day scene, warm-to-cool following the clock.
    let req = |clouds: f64| SimRequest {
        at: "2026-06-21T12:00".into(),
        mode: None,
        signals: BTreeMap::from([("weather.cloud_cover".into(), clouds)]),
        draft: None,
    };
    let (v, l) = sim::evaluate(
        &project,
        &light,
        &Signals::new(),
        &req(10.0),
        at("2026-06-21T12:00"),
        &tz,
    );
    assert_eq!(
        (v.slot, v.scene.as_deref(), v.instead),
        (Some(0), Some("day"), false)
    );
    assert_eq!(l.brightness, 0.8);
    assert!(v.signals["sun.elevation"].value > 50.0);
    assert_eq!(v.signals["weather.cloud_cover"].source, "simulated");
    assert_eq!(v.pretended, vec!["weather.cloud_cover".to_string()]);
    // A storm: the slot's other scene.
    let (v, _) = sim::evaluate(
        &project,
        &light,
        &Signals::new(),
        &req(95.0),
        at("2026-06-21T12:00"),
        &tz,
    );
    assert_eq!((v.scene.as_deref(), v.instead), (Some("cloudy"), true));
    // A winter morning before sunrise: still last night's slot.
    let (v, _) = sim::evaluate(
        &project,
        &light,
        &Signals::new(),
        &SimRequest {
            at: String::new(),
            ..Default::default()
        },
        at("2026-12-21T07:30"),
        &tz,
    );
    assert_eq!(v.scene.as_deref(), Some("night"));
    assert!(v.signals["sun.elevation"].value < 0.0);
    assert_eq!(v.signals["weather.is_day"].value, 0.0);
    // No mode: the scene on the lights.
    let (v, _) = sim::evaluate(
        &project,
        &light,
        &Signals::new(),
        &SimRequest {
            at: String::new(),
            mode: Some(None),
            signals: BTreeMap::new(),
            draft: None,
        },
        at("2026-12-21T07:30"),
        &tz,
    );
    assert_eq!((v.mode, v.slot), (None, None));

    // Through the shared state: the real lights don't change.
    let view = sim::set(&shared, req(95.0)).unwrap();
    assert_eq!(view.scene.as_deref(), Some("cloudy"));
    assert!(view.expires_in > 590);
    assert_eq!(*shared.light.borrow(), light);
    assert!(sim::set(
        &shared,
        SimRequest {
            at: "tomorrow".into(),
            ..Default::default()
        }
    )
    .is_err());
    sim::stop(&shared);
    assert!(sim::view_now(&shared).is_none());
}

/// The scene open in Scenes is the one simulated, whatever Live chose, and its links follow the
/// pretended weather.
#[tokio::test(flavor = "multi_thread")]
async fn the_scene_open_in_scenes_is_simulated() {
    let dir = tempfile::tempdir().unwrap();
    let shared = load(dir.path());
    let mut p = (**shared.project.borrow()).clone();
    let mut noise = p.scene("cloudy").unwrap().clone();
    noise.id = "noise".into();
    noise.scene = serde_json::from_value(serde_json::json!({"layers": [{
        "id": "n", "name": "Noise", "enabled": true, "blend": "normal", "opacity": 1.0,
        "generator": {"kind": "kelvin", "kelvin": 2700.0},
        "follow": [{"param": "opacity", "signal": "weather.cloud_cover",
            "in_min": 0.0, "in_max": 100.0, "out_min": 0.0, "out_max": 1.0}]
    }]}))
    .unwrap();
    p.scenes.push(noise);
    p.spaces.push(
        serde_json::from_value(serde_json::json!({"id": "garage", "name": "Garage",
            "color": "#fff", "x": 0.0, "y": 0.0, "w": 10.0, "h": 10.0}))
        .unwrap(),
    );
    shared.project.send_replace(p.into());
    let open = |space: Option<&str>| {
        shared
            .set_editor(Some(helioma_engine::editor::PreviewRequest {
                space: space.map(String::from),
                scene_id: Some("noise".into()),
                ..Default::default()
            }))
            .unwrap();
    };
    let sim_at = |clouds: f64| {
        sim::set(
            &shared,
            SimRequest {
                at: "2026-12-21T16:33".into(),
                mode: Some(None),
                signals: BTreeMap::from([("weather.cloud_cover".into(), clouds)]),
                draft: None,
            },
        )
        .unwrap()
    };
    open(None);
    for clouds in [29.0, 80.0] {
        let view = sim_at(clouds);
        assert_eq!(view.scene.as_deref(), Some("noise"));
        let lights = sim::on_lights(&shared).unwrap();
        assert!((lights.house.layers[0].opacity - clouds as f32 / 100.0).abs() < 1e-4);
    }
    // In a space that runs a mode of its own, the open scene still wins there.
    let mut light = shared.light.borrow().clone();
    let mut garage = light.space("garage");
    garage.mode = Some("home".into());
    light.spaces.insert("garage".into(), garage);
    shared.light.send_replace(light);
    open(Some("garage"));
    let view = sim_at(29.0);
    assert_ne!(view.scene.as_deref(), Some("noise"));
    assert_eq!(view.spaces["garage"].scene.as_deref(), Some("noise"));
    // Page left: Live's choice again.
    shared.set_editor(None).unwrap();
    assert_eq!(sim_at(29.0).spaces["garage"].mode.as_deref(), Some("home"));
}

#[test]
fn timeline_has_sun_times_and_slot_bands() {
    let tz: chrono_tz::Tz = "Europe/Copenhagen".parse().unwrap();
    let date = chrono::NaiveDate::from_ymd_opt(2026, 6, 21).unwrap();
    let t = sim::timeline(&project(), Some("home"), date, &tz);
    let sun = t.sun.unwrap();
    assert!(sun.sunrise.unwrap().starts_with("04:"));
    // Night until sunrise, day until 22:00, night again.
    let slots: Vec<usize> = t.bands.iter().map(|b| b.slot).collect();
    assert_eq!(slots, vec![1, 0, 1]);
    assert_eq!(
        (t.bands[0].from, t.bands[2].from, t.bands[2].to),
        (0, 22 * 60, 1440)
    );
    assert_eq!(t.bands[0].to, t.bands[1].from);
    assert!(sim::timeline(&project(), None, date, &tz).bands.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn simulation_drives_the_lights_and_hands_them_back() {
    let dir = tempfile::tempdir().unwrap();
    let shared = load(dir.path());
    tokio::spawn(app::run_output(shared.clone()));
    tokio::spawn(sim::run_simulation(shared.clone()));
    let wait = || tokio::time::sleep(std::time::Duration::from_millis(1500));
    // What the frame loop sends (the preview is a copy of the sent frame).
    let sent = || shared.preview.lock().unwrap().rgb[..3].to_vec();
    wait().await;
    // Real time: the free warm-white look (some blue in it).
    assert!(sent()[2] > 0, "{:?}", sent());
    let light = shared.light.borrow().clone();

    sim::set(
        &shared,
        SimRequest {
            at: "2026-12-21T23:30".into(),
            ..Default::default()
        },
    )
    .unwrap();
    wait().await;
    let night = project().scene("night").unwrap().scene.clone();
    assert_eq!(*sim::content_scene(&shared), night);
    // The night scene (red-orange, no blue) is on the lights; the real state is untouched.
    let rgb = sent();
    assert!(rgb[0] > 0 && rgb[2] == 0, "{rgb:?}");
    assert_eq!(*shared.light.borrow(), light);

    sim::stop(&shared);
    wait().await;
    assert!(sent()[2] > 0, "{:?}", sent());
}

/// The scene open in Scenes shows on the canvas only: what the strips get does not change, also
/// not while it is simulated.
#[tokio::test(flavor = "multi_thread")]
async fn an_open_scene_is_drawn_for_the_canvas_and_stays_off_the_strips() {
    use helioma_engine::draft::DraftOf;
    let dir = tempfile::tempdir().unwrap();
    let shared = load(dir.path());
    tokio::spawn(app::run_output(shared.clone()));
    tokio::spawn(sim::run_simulation(shared.clone()));
    let wait = || tokio::time::sleep(std::time::Duration::from_millis(1700));
    wait().await;
    // The first pixel's colour, at the end of the encoded preview.
    let first = |all: Vec<u8>, pixels: usize| all[all.len() - pixels * 3..][..3].to_vec();
    let n = shared.preview.lock().unwrap().rgb.len() / 3;
    let strips = || shared.preview.lock().unwrap().rgb[..3].to_vec();
    let of = DraftOf {
        scene_id: "night".into(),
        space: None,
    };
    let canvas = || first(shared.draft.lock().unwrap().pixels(&shared, &of), n);
    let before = strips();
    assert!(before[2] > 0, "{before:?}");
    // The night scene is red-orange: no blue.
    let drawn = canvas();
    assert!(drawn[0] > 0 && drawn[2] == 0, "{drawn:?}");

    // The same scene on the strips looks as the canvas said it would.
    shared
        .set_editor(Some(helioma_engine::editor::PreviewRequest {
            scene_id: Some("night".into()),
            ..Default::default()
        }))
        .unwrap();
    wait().await;
    assert_eq!(strips(), drawn);
    shared.set_editor(None).unwrap();
    wait().await;
    assert_eq!(strips(), before);

    // Simulated for the canvas only: the strips and the picture of them stay as they are.
    sim::set(
        &shared,
        SimRequest {
            at: "2026-12-21T12:00".into(),
            mode: Some(None),
            draft: Some(of.clone()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(sim::on_lights(&shared).is_none());
    assert_eq!(
        sim::view_now(&shared).unwrap().0.scene.as_deref(),
        Some("night")
    );
    wait().await;
    assert_eq!(strips(), before);
    assert_eq!(canvas(), drawn);
}

#[test]
fn day_at_a_glance_has_each_zone_through_the_day() {
    let tz: chrono_tz::Tz = "Europe/Copenhagen".parse().unwrap();
    let mut p = project();
    p.zones = vec![helioma_engine::model::Zone {
        id: "living".into(),
        name: "Living".into(),
        color: "#ffaa00".into(),
        space: None,
    }];
    let mut second = p.fixtures[0].clone();
    second.id = "s2".into();
    second.patch.output = 2;
    p.fixtures[0].zone = Some("living".into());
    p.fixtures.push(second);
    let light = helioma_engine::state::LightState {
        mode: Some("home".into()),
        ..Default::default()
    };
    let req = sim::GlanceRequest {
        date: "2026-06-21".into(),
        ..Default::default()
    };
    let date = chrono::NaiveDate::from_ymd_opt(2026, 6, 21).unwrap();
    let g = sim::glance(&p, &light, &Signals::new(), &req, date, &tz);
    assert_eq!(g.step_minutes, 5);
    let names: Vec<&str> = g.rows.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(names, vec!["Living", "No zone"]);
    let at = |row: &sim::GlanceRow, minute: usize| {
        let i = minute / 5 * 6;
        let hex = &row.colors[i..i + 6];
        [0, 2, 4].map(|k| u8::from_str_radix(&hex[k..k + 2], 16).unwrap())
    };
    for row in &g.rows {
        assert_eq!(row.colors.len(), 288 * 6);
        // 23:30 is the night scene (dim red-orange); 12:00 the day scene (white-ish, brighter).
        let night = at(row, 23 * 60 + 30);
        let noon = at(row, 12 * 60);
        assert!(night[0] > night[2] && night[0] < 60, "{night:?}");
        assert!(noon[2] > 60 && noon[0] > 3 * night[0], "{noon:?}");
    }
    // The same moment through the simulator gives the same scene colour.
    let (view, l) = sim::evaluate(
        &p,
        &light,
        &Signals::new(),
        &SimRequest::default(),
        sim::parse_at("2026-06-21T23:30").unwrap(),
        &tz,
    );
    assert_eq!(view.scene.as_deref(), Some("night"));
    let c = p.scene("night").unwrap().scene.layers[0].generator.clone();
    let helioma_engine::generators::Generator::Solid { color } = c else {
        panic!()
    };
    let expect = helioma_engine::render::to_u8(color[0] * brightness_curve(l.brightness));
    assert_eq!(at(&g.rows[0], 23 * 60 + 30)[0], expect);
}

#[test]
fn sky_layers_follow_the_simulated_sun_and_north() {
    use helioma_engine::generators::{Generator, Sky};
    let tz: chrono_tz::Tz = "Europe/Copenhagen".parse().unwrap();
    let mut p = project();
    p.north = 30.0;
    p.modes[0].slots[0].instead = None;
    p.scenes[0].scene.layers = vec![Layer {
        generator: Generator::Sky(Sky::default()),
        ..Layer::default()
    }];
    let light = helioma_engine::state::LightState {
        mode: Some("home".into()),
        ..Default::default()
    };
    let sky_at = |at: &str, clouds: f64| {
        let req = SimRequest {
            signals: BTreeMap::from([("weather.cloud_cover".into(), clouds)]),
            ..Default::default()
        };
        let (v, l) = sim::evaluate(
            &p,
            &light,
            &Signals::new(),
            &req,
            sim::parse_at(at).unwrap(),
            &tz,
        );
        assert_eq!(v.scene.as_deref(), Some("day"));
        let scene = app::shown_scene_at(&l, &p, &v.signals, v.unix);
        match &scene.layers[0].generator {
            Generator::Sky(s) => s.clone(),
            g => panic!("{g:?}"),
        }
    };
    let morning = sky_at("2026-06-21T07:00", 10.0);
    let evening = sky_at("2026-06-21T20:00", 90.0);
    assert!(
        (60.0..120.0).contains(&morning.azimuth),
        "{}",
        morning.azimuth
    );
    assert!(
        (260.0..320.0).contains(&evening.azimuth),
        "{}",
        evening.azimuth
    );
    assert!(morning.elevation > 10.0 && evening.elevation < morning.elevation + 20.0);
    assert_eq!((morning.clouds, evening.clouds), (10.0, 90.0));
    assert_eq!(morning.north, 30.0);
}

#[test]
fn palette_colours_follow_the_simulated_signals() {
    use helioma_engine::generators::{ColorFollow, ColorPoint, Generator, Noise, Stop};
    let mut p = project();
    let stop = |pos, signal: &str, points: &[(f64, [f32; 3], Option<f64>)]| Stop {
        pos,
        color: [1.0, 0.0, 0.0],
        follow: Some(ColorFollow {
            signal: signal.into(),
            points: points
                .iter()
                .map(|&(at, color, fade)| ColorPoint { at, color, fade })
                .collect(),
        }),
    };
    let palette = vec![
        stop(
            0.0,
            "time.hour",
            &[(20.0, [0.4, 0.6, 1.0], Some(0.5)), (22.0, [0.0; 3], None)],
        ),
        stop(
            1.0,
            "weather.cloud_cover",
            &[(0.0, [0.0; 3], None), (100.0, [1.0; 3], None)],
        ),
    ];
    p.scenes.push(SavedScene {
        id: "clouds".into(),
        name: "Clouds".into(),
        scene: Scene {
            strips: vec![],
            layers: vec![Layer {
                generator: Generator::Noise(Noise {
                    palette,
                    ..Noise::default()
                }),
                // A signal link on the same layer must not lose the colours.
                follow: vec![Follow {
                    param: "scale".into(),
                    signal: "time.hour".into(),
                    points: vec![[0.0, 2.0], [12.0, 4.0]],
                    ..Follow::default()
                }],
                ..Layer::default()
            }],
        },
    });
    let light = helioma_engine::state::LightState {
        scene_id: Some("clouds".into()),
        mode: None,
        ..Default::default()
    };
    let color = |at: &str, clouds: Option<f64>, i: usize| {
        let (_, lights) = sim::sim_lights(
            &p,
            &light,
            &Signals::default(),
            &SimRequest {
                signals: clouds
                    .map(|c| ("weather.cloud_cover".to_string(), c))
                    .into_iter()
                    .collect(),
                ..Default::default()
            },
            sim::parse_at(at).unwrap(),
            &helioma_engine::schedule::site_tz(&p).unwrap(),
        );
        match &lights.house.layers[0].generator {
            Generator::Noise(n) => n.palette[i].color,
            _ => unreachable!(),
        }
    };
    let close = |a: [f32; 3], b: [f32; 3]| a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-3);
    assert!(close(color("2026-06-21T20:00", None, 0), [0.4, 0.6, 1.0]));
    assert!(close(color("2026-06-21T21:00", None, 0), [0.2, 0.3, 0.5]));
    assert!(close(color("2026-06-21T22:00", None, 0), [0.0; 3]));
    assert!(close(color("2026-06-22T03:00", None, 0), [0.0; 3]));
    assert!(close(color("2026-06-21T12:00", Some(50.0), 1), [0.5; 3]));
    // No weather yet: the stop's own colour.
    assert!(close(color("2026-06-21T12:00", None, 1), [1.0, 0.0, 0.0]));
}

#[test]
fn a_space_with_its_own_mode_is_simulated_with_it() {
    use helioma_engine::model::Space;
    use helioma_engine::state::SpaceLight;
    let mut p = project();
    p.spaces = vec![Space {
        id: "garage".into(),
        name: "Garage".into(),
        color: "#fff".into(),
        x: 0.0,
        y: 0.0,
        w: 200.0,
        h: 20.0,
        north: None,
        floorplan: None,
    }];
    // The garage runs a mode that shows "cloudy" all day; the house runs "home".
    p.modes.push(Mode {
        id: "garage".into(),
        name: "Garage".into(),
        slots: vec![Slot {
            start: Start::Clock { minute: 0 },
            scene: "cloudy".into(),
            brightness: Some(0.5),
            fade: 0.0,
            instead: None,
            days: vec![],
        }],
    });
    let mut light = helioma_engine::state::LightState {
        mode: Some("home".into()),
        ..Default::default()
    };
    light.spaces.insert(
        "garage".into(),
        SpaceLight {
            mode: Some("garage".into()),
            ..SpaceLight::default()
        },
    );
    let tz: chrono_tz::Tz = "Europe/Copenhagen".parse().unwrap();
    let at = sim::parse_at("2026-12-21T23:00").unwrap();
    let req = SimRequest {
        at: String::new(),
        mode: None,
        signals: BTreeMap::new(),
        draft: None,
    };
    let (view, lights) = sim::sim_lights(&p, &light, &Signals::default(), &req, at, &tz);
    assert_eq!(view.scene.as_deref(), Some("night"));
    assert_eq!(view.spaces["garage"].scene.as_deref(), Some("cloudy"));
    let (own, gain) = &lights.spaces[0];
    assert_eq!(
        own.as_ref().unwrap().layers,
        p.scene("cloudy").unwrap().scene.layers
    );
    assert!((gain - brightness_curve(0.5)).abs() < 1e-6);
    assert_eq!(lights.boxes.len(), 1);

    // A brightness link multiplies with the brightness settings on their own scale, for the
    // house and for a space with its own look.
    let mut linked = p.clone();
    linked.bindings = serde_json::from_value(serde_json::json!([{
        "id": "b", "signal": "time.hour", "target": {"kind": "brightness"},
        "in_min": 0, "in_max": 24, "out_min": 0.6, "out_max": 0.6,
    }]))
    .unwrap();
    let (v, dimmed) = sim::sim_lights(&linked, &light, &Signals::default(), &req, at, &tz);
    assert!((v.bound_brightness - 0.6).abs() < 1e-6);
    assert!((dimmed.gain - brightness_curve(v.brightness * 0.6)).abs() < 1e-6);
    assert!((dimmed.spaces[0].1 - brightness_curve(0.5 * 0.6)).abs() < 1e-6);

    // Every pixel of the strip is in the garage, so it shows the garage's scene.
    let frame = OutputFrame::new(&p);
    let (si, g, l) = frame.pixel_places().next().unwrap();
    assert_eq!(si, 0);
    let c = lights.sample(si, g, l, 0.0);
    assert!((c[2] - 0.3 * gain).abs() < 1e-4, "{c:?}");
}
