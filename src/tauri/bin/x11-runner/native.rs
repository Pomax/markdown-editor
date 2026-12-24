//! The runner for the app on the desktop the user sits at, run there as a
//! user runs it. On a Wayland desktop nothing outside an app can ask where
//! the app's windows are or what is under a point, and input reaches an app
//! only through the desktop itself. So the keys and the pictures go through
//! the desktop portal session (`portal.rs`), the pointer is moved and
//! clicked by a mouse the kernel makes for the runner (`mouse.rs`), and
//! what the desktop does not tell, the screen and the app do. Where the app is
//! comes from the screen: the app's test build draws its own main window to
//! a picture (`linux_input.rs` in the app), and a picture of the screen has
//! to show the top row of that drawing at exactly one place. Before a
//! button is pressed, the app, which the desktop tells where the pointer is
//! while it is over one of its windows, has to see the pointer at the point
//! the runner put it at. Keys are sent only while the app says it has the
//! keyboard. When the screen and the app do not agree, no input is sent.
//!
//! One runner serves every command of a test run, as the portal session is
//! opened once: `serve native <socket>` listens on a socket until its
//! standard input ends, and a runner started with that socket's path in
//! `REAL_INPUT_RUNNER` hands its command to it and prints its answer.
//!
//! The client area is the part of the main window from the top of the top
//! row to the bottom of the tab bar: a GTK window has its menu bar inside
//! it, above the top row. Points are in physical pixels from the client
//! area's top left corner, as on the other platforms.
//!
//! Commands, each followed by the app's process id:
//! - `window`: the main window's title, whether the app has the keyboard
//!   (`inFront`), whether the main window itself has it (`foreground`),
//!   and the client area on the screen
//! - `focus`: brings the app to the front, with a click where the main
//!   window takes no click, when it does not have the keyboard, and
//!   answers as `window` does
//! - `keys <combination>...` and `type <text>`: as the X11 commands, sent
//!   only while the app has the keyboard
//! - `click <x> <y> [count] [button]`: clicks at a point, only where one of
//!   the app's windows is under it
//! - `drag <x1> <y1> <x2> <y2>`: presses the left button at the first
//!   point, where one of the app's windows has to be, moves to the second
//!   in even steps and releases it
//! - `watch <x1> <y1> <x2> <y2>`: drags so while the screen is recorded,
//!   and counts the black pixels of the client area in ten pictures a
//!   second of the recording, the first from before the drag
//! - `document <label>`: where the webview of the document window with a
//!   label is in the main window and whether it is the document shown, as
//!   the app's `document` answer has it
//! - `at <x> <y>`: puts the pointer at a point and names what of the app is
//!   under it, front first: `MarkdownEditorBar` for the top row and the tab
//!   bar, then the window; nothing when no window of the app is there
//! - `windows` and `dialogs`: the app's windows, and its dialogs on screen,
//!   as the app has them
//! - `state`: what the app says of its main window and of the pointer, as
//!   the app's `state` answer has it. It moves nothing.
//! - `monitor <path>`: writes a picture of the whole screen the desktop
//!   shares to a PNG file, and answers with that screen's place and size
//!   in the desktop's units. It moves nothing.
//! - `picture <path>`: has the app write a picture of its main window as
//!   it draws it, and answers with the rectangle each part has in it, as
//!   the app's `picture` answer has it
//! - `find <screen> <drawn> <x> <y> <width> <height>`: the places a saved
//!   picture of the screen shows a part of a saved picture at, each with
//!   how much of the part is the same there
//! - `shown <screen> <drawn> <x> <y> <width> <height> <at x> <at y>`: how
//!   much of that part the picture of the screen shows at one place
//! - `crop <screen> <path> <x> <y> <width> <height>`: writes that
//!   rectangle of a saved picture to a PNG file
//! - `screenshot <path>`: writes a picture of the main window, as the
//!   screen shows it, to a PNG file
//! - `record <path>` and `stop`: record the whole screen to a video file,
//!   ten pictures to the second, from the one command to the other. They
//!   move nothing.
//! - `launch <video> <drawn> <x> <y> <parts>`: what a recording shows of
//!   the app's window while the app starts, picture by picture: how much of
//!   the top row and of the tab bar of the app's picture each one shows in
//!   their places, with that picture's top left corner at a place on the
//!   screen, which one is the first to show both, and, from that one on,
//!   how much of the title bar, of the menu bar and of the document area is
//!   built of that one and the last one

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::mouse::Mouse;
use super::portal::Portal;
use super::{Rect, button_number, char_keysym, parse_combo, picture, screen, wire};

/// The environment variable that holds the serving runner's socket.
pub const SOCKET_VARIABLE: &str = "REAL_INPUT_RUNNER";

/// How long a runner waits for the serving runner to listen.
const CONNECT: Duration = Duration::from_secs(15);

/// How long the app is given to answer one question.
const ANSWER: Duration = Duration::from_secs(5);

/// How long the mouse takes to travel to a point.
const TRAVEL: Duration = Duration::from_millis(200);

/// How long the mouse is at each place on its way: a mouse says where it
/// is 125 times a second.
const TRAVEL_STEP: Duration = Duration::from_millis(8);

/// How long the app is given to see the pointer where the runner put it.
const SETTLE: Duration = Duration::from_millis(400);

/// How often the app is asked again while it is given time.
const POLL: Duration = Duration::from_millis(15);

/// How long the runner waits before it looks for the app's window on the
/// screen again.
const LOOK_AGAIN: Duration = Duration::from_millis(100);

/// How long the app is given to put its main window on the screen, and to
/// take the keyboard after a click.
const FRONT: Duration = Duration::from_secs(5);

/// How long one key press takes: a typist's 1000 characters a minute.
const KEY_PRESS: Duration = Duration::from_millis(60);

/// How long a person takes to see a window that has just taken the
/// keyboard, when the runner has no place to watch it appear at.
const REACT: Duration = Duration::from_millis(500);

/// How long a person waits for their input to show something on the screen
/// before they take it that nothing comes of it. What an input does takes
/// up to half a second to show on a machine that draws without a graphics
/// card.
const NOTHING_SHOWN: Duration = Duration::from_secs(1);

/// How many pixels of the app's part of the screen may differ between two
/// pictures of it for nothing to have changed there: a caret that blinks.
const BLINK: u64 = 400;

/// How long the app's part of the screen has to have stayed the same for a
/// picture of it to be what a person ends up looking at.
const LOOKED: Duration = Duration::from_secs(1);

/// How many steps a drag moves in, and how long each takes.
const DRAG_STEPS: u32 = 20;
const DRAG_STEP: Duration = Duration::from_millis(20);

/// How many steps a watched drag moves in, and how long each takes, as on
/// the other platforms.
const WATCH_STEPS: u32 = 60;
const WATCH_STEP: Duration = Duration::from_millis(15);

/// How long the recording of a watched drag goes on after the button is
/// let go, for the pictures the window draws as it settles.
const AFTER_DRAG: Duration = Duration::from_millis(200);

/// How wide the bands at the client area's edges are in which black pixels
/// are counted apart, in physical pixels.
const EDGE: u32 = 50;

/// The name `at` gives the top row and the tab bar, as on Windows, where
/// each is a window of that class.
const BAR: &str = "MarkdownEditorBar";

/// What the serving runner's socket path ends in, in place of its own
/// ending, for the two pictures it compares to find the app on the screen:
/// the app's drawing of its main window, and the screen.
const DRAWN: &str = "drawn.png";
const SCREEN: &str = "screen.png";

/// What that path ends in for the recording of a watched drag.
const WATCHED: &str = "watched.mkv";

/// What that path ends in for the raw picture of the screen the runner
/// takes each time it looks whether the screen has stopped changing.
const SHOWING: &str = "showing.raw";

/// The environment variable that names a folder for a picture of the whole
/// screen after each command that sends input.
const LOOK: &str = "REAL_INPUT_LOOK";

/// The environment variable that has the serving runner write each command
/// it ran, with its arguments and how long it took, to standard error.
const TRACE: &str = "REAL_INPUT_TRACE";

/// How long the app is given to draw what an input did before that picture
/// is taken.
const LOOK_AFTER: Duration = Duration::from_millis(300);

/// A connection to the app's own answers.
struct AppLink {
    reader: BufReader<UnixStream>,
    writer: UnixStream,
}

impl AppLink {
    fn open(pid: u32) -> Result<AppLink, String> {
        let path = wire::app_socket_path(pid);
        let failed = |error: std::io::Error| {
            format!(
                "process {pid} does not answer at {}: {error}",
                path.display()
            )
        };
        let writer = UnixStream::connect(&path).map_err(failed)?;
        writer.set_read_timeout(Some(ANSWER)).map_err(failed)?;
        let reader = BufReader::new(writer.try_clone().map_err(failed)?);
        Ok(AppLink { reader, writer })
    }

    fn ask(&mut self, command: &str, arguments: &[String]) -> Result<Value, String> {
        let failed = |error: std::io::Error| format!("asking the app for {command}: {error}");
        let words: Vec<&str> = std::iter::once(command)
            .chain(arguments.iter().map(String::as_str))
            .collect();
        writeln!(self.writer, "{}", json!(words)).map_err(failed)?;
        let mut line = String::new();
        self.reader.read_line(&mut line).map_err(failed)?;
        let answer: Value = serde_json::from_str(&line)
            .map_err(|error| format!("the app's answer to {command} does not read: {error}"))?;
        match answer.get("error").and_then(Value::as_str) {
            Some(message) => Err(message.to_string()),
            None => Ok(answer["ok"].clone()),
        }
    }
}

/// Where the app sees the pointer: over which of its windows, whether that
/// is the main window, over what part of it, and where from the client
/// area's top left corner, in physical pixels.
#[derive(Clone)]
struct Hit {
    main: bool,
    window: String,
    over: String,
    x: f64,
    y: f64,
}

/// What the app says of itself: the main window's title and scale, whether
/// it is on the screen, whether the app has the keyboard and whether the
/// main window has it, which of the app's windows has it and whether that
/// one is a dialog, how many of the app's dialogs are on the screen, the
/// client area in the main window and that window's size, in physical
/// pixels, a point where the main window takes no click, the pointer, and
/// how wide and high the desktop is, in its own units.
struct Seen {
    front: Option<(u64, bool)>,
    dialogs: u64,
    desktop: Option<(f64, f64)>,
    title: String,
    scale: f64,
    mapped: bool,
    active: bool,
    main_active: bool,
    client: [f64; 4],
    surface: [f64; 2],
    quiet: Option<[f64; 2]>,
    pointer: Option<Hit>,
}

impl Seen {
    fn read(state: &Value) -> Seen {
        let number = |value: &Value| value.as_f64().unwrap_or(0.0);
        let text = |value: &Value| value.as_str().unwrap_or("").to_string();
        let flag = |value: &Value| value.as_bool().unwrap_or(false);
        let pointer = &state["pointer"];
        let quiet = &state["quiet"];
        let desktop = &state["desktop"];
        let front = &state["front"];
        Seen {
            front: front.is_object().then(|| {
                (
                    front["window"].as_u64().unwrap_or(0),
                    flag(&front["dialog"]),
                )
            }),
            dialogs: state["dialogs"].as_u64().unwrap_or(0),
            desktop: desktop
                .is_object()
                .then(|| (number(&desktop["width"]), number(&desktop["height"]))),
            title: text(&state["title"]),
            scale: number(&state["scale"]).max(1.0),
            mapped: flag(&state["mapped"]),
            active: flag(&state["active"]),
            main_active: flag(&state["mainActive"]),
            client: ["x", "y", "width", "height"].map(|key| number(&state["client"][key])),
            surface: ["width", "height"].map(|key| number(&state["surface"][key])),
            quiet: quiet
                .is_object()
                .then(|| ["x", "y"].map(|key| number(&quiet[key]))),
            pointer: pointer.is_object().then(|| Hit {
                main: flag(&pointer["main"]),
                window: text(&pointer["window"]),
                over: text(&pointer["over"]),
                x: number(&pointer["x"]),
                y: number(&pointer["y"]),
            }),
        }
    }
}

/// Where the client area's top left corner is on the desktop, in the
/// desktop's units, and how many physical pixels one of those units is.
#[derive(Clone, Copy)]
struct Place {
    origin: (f64, f64),
    scale: f64,
}

impl Place {
    /// The place that has a point of the desktop where the app sees the
    /// pointer.
    fn from(at: (f64, f64), hit: &Hit, scale: f64) -> Place {
        Place {
            origin: (at.0 - hit.x / scale, at.1 - hit.y / scale),
            scale,
        }
    }

    /// A point of the client area as a point of the desktop.
    fn desk(&self, x: f64, y: f64) -> (f64, f64) {
        (
            self.origin.0 + x / self.scale,
            self.origin.1 + y / self.scale,
        )
    }
}

/// Whether two lengths in physical pixels are the same, to the pixel of the
/// desktop's units the app sees the pointer in.
fn near(one: f64, other: f64, scale: f64) -> bool {
    (one - other).abs() <= 1.5 * scale
}

/// The rectangle of a part of the app's picture of its main window, as the
/// app's `picture` answer gives it.
fn part_of(value: &Value) -> Result<picture::Part, String> {
    let number = |key: &str| {
        value[key]
            .as_f64()
            .filter(|number| *number >= 0.0)
            .map(|number| number as u32)
            .ok_or_else(|| format!("the app's picture has no part with a {key}: {value}"))
    };
    Ok(picture::Part {
        x: number("x")?,
        y: number("y")?,
        width: number("width")?,
        height: number("height")?,
    })
}

/// The numbers a command's first arguments give.
fn numbers<const N: usize>(arguments: &[String], needs: &str) -> Result<[f64; N], String> {
    let mut values = [0.0; N];
    for (index, value) in values.iter_mut().enumerate() {
        *value = arguments
            .get(index)
            .and_then(|argument| argument.parse::<f64>().ok())
            .ok_or_else(|| format!("{needs} are needed"))?;
    }
    Ok(values)
}

/// A picture file, opened.
fn open_picture(path: &str) -> Result<image::RgbaImage, String> {
    Ok(image::open(path)
        .map_err(|error| format!("the picture {path} does not open: {error}"))?
        .to_rgba8())
}

/// Runs a command that compares saved pictures: after the paths of two
/// pictures and the rectangle of a part of the second, `find` answers with
/// the places the first shows that part at, `shown`, with a place in the
/// first after them, with how much of the part the first shows there, and
/// `crop`, where the second path is the one to write, writes that
/// rectangle of the first picture, cut to what the picture has of it.
fn compare(command: &str, arguments: &[String]) -> Result<Value, String> {
    let (Some(first), Some(second)) = (arguments.first(), arguments.get(1)) else {
        return Err("the paths of two pictures are needed".to_string());
    };
    let rest = arguments.get(2..).unwrap_or_default();
    let screen = open_picture(first)?;
    if command == "crop" {
        let [x, y, width, height] = numbers(rest, "a rectangle")?;
        let left = x.clamp(0.0, f64::from(screen.width())) as u32;
        let top = y.clamp(0.0, f64::from(screen.height())) as u32;
        let right = (x + width).clamp(0.0, f64::from(screen.width())) as u32;
        let bottom = (y + height).clamp(0.0, f64::from(screen.height())) as u32;
        if right <= left || bottom <= top {
            return Err("nothing of the rectangle is in the picture".to_string());
        }
        image::imageops::crop_imm(&screen, left, top, right - left, bottom - top)
            .to_image()
            .save(second)
            .map_err(|error| format!("writing {second}: {error}"))?;
        return Ok(json!({ "path": second, "width": right - left, "height": bottom - top }));
    }
    let reference = open_picture(second)?;
    let [x, y, width, height] = numbers(rest, "the rectangle of a part")?;
    let part = picture::Part {
        x: x.max(0.0) as u32,
        y: y.max(0.0) as u32,
        width: width.max(0.0) as u32,
        height: height.max(0.0) as u32,
    };
    if command == "shown" {
        let [at_x, at_y] = numbers(rest.get(4..).unwrap_or_default(), "a place")?;
        let same = picture::shown(&screen, &reference, part, (at_x as i64, at_y as i64));
        return Ok(json!({ "same": same }));
    }
    let places: Vec<Value> = picture::find(&screen, &reference, part)?
        .into_iter()
        .take(10)
        .map(|(x, y, same)| json!({ "x": x, "y": y, "same": same }))
        .collect();
    Ok(json!({ "places": places }))
}

/// Hands each picture of a recorded video, cut to a rectangle of the
/// screen, to `each`, with its number from one, in the order ffmpeg reads
/// them from the file. Answers with how many there were.
fn each_picture(
    video: &str,
    cut: picture::Part,
    mut each: impl FnMut(usize, image::RgbaImage),
) -> Result<usize, String> {
    let mut reader = Command::new("ffmpeg")
        .args(["-loglevel", "error", "-i", video])
        .args(["-fps_mode", "passthrough", "-vf"])
        .arg(format!(
            "crop={}:{}:{}:{}",
            cut.width, cut.height, cut.x, cut.y
        ))
        .args(["-f", "rawvideo", "-pix_fmt", "rgba", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|error| format!("running ffmpeg, which reads the recording: {error}"))?;
    let mut pictures = reader
        .stdout
        .take()
        .ok_or_else(|| "ffmpeg gives no pictures".to_string())?;
    let size = cut.width as usize * cut.height as usize * 4;
    let mut count = 0;
    let read = loop {
        let mut bytes = vec![0; size];
        match pictures.read_exact(&mut bytes) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => break Ok(count),
            Err(error) => break Err(format!("reading the recording {video}: {error}")),
        }
        let Some(picture) = image::RgbaImage::from_raw(cut.width, cut.height, bytes) else {
            break Err(format!("a picture of the recording {video} has no pixels"));
        };
        count += 1;
        each(count, picture);
    };
    let _ = reader.kill();
    let _ = reader.wait();
    read
}

/// What a recording of the screen shows of the app's window while the app
/// starts, picture by picture. The arguments are the video file, the app's
/// picture of its main window, where on the screen that picture's top left
/// corner is, and the parts of that picture as the app's `picture` answer
/// has them, as JSON. Each picture of the recording is cut to the window,
/// from the top of its title bar to the bottom of its tab bar. The answer
/// has, for each one, how much of the top row and of the tab bar, the bars
/// the app draws itself, it shows in their places, and `complete`, the
/// number of the first one that shows both. From that one on it also has
/// how much of the title bar, of the menu bar and of the document area is
/// built of that picture and the last one: what is drawn there and then
/// moves is in neither. GTK draws the menu bar's labels lighter until the
/// desktop makes the window the active one, which is after its first
/// picture, so the menu bar changes once without anything in it moving.
fn launch(arguments: &[String]) -> Result<Value, String> {
    let (Some(video), Some(drawn), Some(parts)) =
        (arguments.first(), arguments.get(1), arguments.get(4))
    else {
        return Err(
            "a video, the app's picture, its place on the screen and its parts are needed"
                .to_string(),
        );
    };
    let [x, y] = numbers(&arguments[2..], "the place of the app's picture")?;
    let parts: Value = serde_json::from_str(parts)
        .map_err(|error| format!("the parts of the app's picture do not read: {error}"))?;
    let part = |name: &str| part_of(&parts[name]);
    let (title, menu, top) = (part("title")?, part("menu")?, part("top")?);
    let (document, tabs) = (part("document")?, part("tabs")?);
    let drawn = open_picture(drawn)?;
    let (left, above) = (x + f64::from(title.x), y + f64::from(title.y));
    if left < 0.0 || above < 0.0 || tabs.y + tabs.height <= title.y {
        return Err("the app's window is not wholly on the screen".to_string());
    }
    let cut = picture::Part {
        x: left as u32,
        y: above as u32,
        width: title.width,
        height: tabs.y + tabs.height - title.y,
    };
    let in_cut = |part: picture::Part| picture::Part {
        x: part.x.saturating_sub(title.x),
        y: part.y.saturating_sub(title.y),
        ..part
    };

    let mut last = None;
    each_picture(video, cut, |_, picture| last = Some(picture))?;
    let last = last.ok_or_else(|| format!("the recording {video} has no pictures"))?;

    let marked = [top, tabs].map(|part| (part, picture::marks(&drawn, part)));
    let mut first: Option<image::RgbaImage> = None;
    let mut complete = None;
    let mut pictures = Vec::new();
    each_picture(video, cut, |number, picture| {
        let bars = marked.each_ref().map(|(part, marks)| {
            let at = in_cut(*part);
            let at = (i64::from(at.x), i64::from(at.y));
            picture::told(&picture, &drawn, *part, marks, at)
        });
        if first.is_none() && bars.iter().all(|shown| *shown >= picture::SHOWN) {
            complete = Some(number);
            first = Some(picture.clone());
        }
        let built = |part: picture::Part| {
            first
                .as_ref()
                .map(|first| picture::built(first, &picture, &last, in_cut(part)))
        };
        pictures.push(json!({
            "picture": number,
            "top": bars[0],
            "tabs": bars[1],
            "title": built(title),
            "menu": built(menu),
            "document": built(document),
        }));
    })?;
    Ok(json!({ "complete": complete, "pictures": pictures }))
}

/// The desktop the runner serves: its portal session, its mouse, or why
/// none could be made, how wide and high the desktop is as an app last
/// said, where the runner last put the pointer, in the desktop's units, for
/// each app's process the connection to it and the last place its client
/// area had, and the path the pictures it compares are written next to.
struct Desk {
    portal: &'static Portal,
    mouse: Result<Mouse, String>,
    desktop: Option<(f64, f64)>,
    pointer: Option<(f64, f64)>,
    links: HashMap<u32, AppLink>,
    places: HashMap<u32, Place>,
    scratch: PathBuf,
    recording: Option<(std::process::Child, PathBuf)>,
    looked: u32,
    seen_front: HashMap<u32, u64>,
    pressed: bool,
    input_at: Option<Instant>,
    before: Option<Vec<u8>>,
    screen_size: Option<(u32, u32)>,
}

impl Desk {
    /// With `REAL_INPUT_LOOK` naming a folder, writes a picture of the whole
    /// screen there a moment after a command that sent input, numbered in
    /// the order the commands came, so what each one did can be looked at.
    fn look(&mut self, command: &str, arguments: &[String]) {
        let Some(folder) = std::env::var_os(LOOK) else {
            return;
        };
        sleep(LOOK_AFTER);
        self.looked += 1;
        let what: String = arguments
            .join("_")
            .chars()
            .map(|character| {
                if character.is_ascii_alphanumeric() {
                    character
                } else {
                    '-'
                }
            })
            .take(40)
            .collect();
        let folder = Path::new(&folder);
        let _ = std::fs::create_dir_all(folder);
        let path = folder.join(format!("{:03}-{command}-{what}.png", self.looked));
        if let Err(error) = screen::frame(self.portal, &path) {
            eprintln!("no picture of the screen after {command}: {error}");
        }
    }

    fn ask(&mut self, pid: u32, command: &str, arguments: &[String]) -> Result<Value, String> {
        if !self.links.contains_key(&pid) {
            self.links.insert(pid, AppLink::open(pid)?);
        }
        let answer = self
            .links
            .get_mut(&pid)
            .map(|link| link.ask(command, arguments))
            .unwrap_or_else(|| Err(format!("no connection to process {pid}")));
        if answer.is_err() {
            self.links.remove(&pid);
        }
        answer
    }

    fn see(&mut self, pid: u32) -> Result<Seen, String> {
        let seen = Seen::read(&self.ask(pid, "state", &[])?);
        self.desktop = seen.desktop.or(self.desktop);
        Ok(seen)
    }

    /// The runner's mouse, or why it has none.
    fn mouse(&mut self) -> Result<&mut Mouse, String> {
        self.mouse.as_mut().map_err(|error| error.clone())
    }

    /// Has the mouse put the pointer at a place of the desktop.
    fn pointer_to(&mut self, point: (f64, f64)) -> Result<(), String> {
        let desktop = self
            .desktop
            .ok_or_else(|| "no app has said how large the desktop is".to_string())?;
        self.mouse()?.to(point, desktop)?;
        self.pointer = Some(point);
        Ok(())
    }

    /// Has the mouse press or release a button.
    fn button(&mut self, number: u8, pressed: bool) -> Result<(), String> {
        self.mouse()?.button(number, pressed)
    }

    /// Asks the app until it sees the pointer as wanted, or until the time
    /// it is given is over, and returns what it said last. Each time the
    /// app does not see it so, the mouse says its place again: the desktop
    /// takes up a mouse that was just made a moment later, and what the
    /// mouse said before then is lost.
    fn settle(
        &mut self,
        pid: u32,
        wanted: impl Fn(&Hit) -> bool,
        limit: Duration,
    ) -> Result<Seen, String> {
        let deadline = Instant::now() + limit;
        loop {
            let seen = self.see(pid)?;
            if seen.pointer.as_ref().is_some_and(&wanted) || Instant::now() >= deadline {
                return Ok(seen);
            }
            sleep(POLL);
            if let Some(at) = self.pointer {
                self.pointer_to(at)?;
            }
        }
    }

    /// Where the main window's client area is on the desktop, as the screen
    /// shows it, looked for until the screen shows it or the time a person
    /// would wait for the window is over: a window that has just come up or
    /// has just changed is not on the screen as the app draws it at once.
    fn locate_on_screen(&mut self, pid: u32) -> Result<Place, String> {
        let deadline = Instant::now() + FRONT;
        loop {
            match self.find_on_screen(pid) {
                Ok(place) => return Ok(place),
                Err(error) if Instant::now() >= deadline => return Err(error),
                Err(_) => sleep(LOOK_AGAIN),
            }
        }
    }

    /// Where the main window's client area is on the desktop, as the screen
    /// shows it now. The app draws its main window to a picture, and a
    /// picture of the screen has to show the top row of that drawing at
    /// exactly one place: a window that is covered there, off the screen,
    /// or not drawn as the app draws it has no place, and is an error.
    /// Nothing is moved.
    fn find_on_screen(&mut self, pid: u32) -> Result<Place, String> {
        let drawn_path = self.scratch.with_extension(DRAWN);
        let screen_path = self.scratch.with_extension(SCREEN);
        let drawn = self.ask(pid, "picture", &[drawn_path.display().to_string()])?;
        screen::frame(self.portal, &screen_path)?;
        let reference = open_picture(&drawn_path.display().to_string())?;
        let shown = open_picture(&screen_path.display().to_string())?;
        self.screen_size = Some(shown.dimensions());
        let (left, above, width, _) = self.portal.monitor();
        let per_unit = f64::from(shown.width()) / f64::from(width.max(1));
        let drawn_at = self.see(pid)?.scale;
        if (drawn_at - per_unit).abs() > 0.01 {
            return Err(format!(
                "the screen shows {per_unit} pixels to one of the desktop's units and the app \
                 draws {drawn_at}, so the app's drawing cannot be matched on the screen; no \
                 input was sent"
            ));
        }
        let top = part_of(&drawn["parts"]["top"])?;
        let places = picture::find(&shown, &reference, top)?;
        let (x, y) = match places.as_slice() {
            [(x, y, _)] => (*x, *y),
            [] => {
                return Err(
                    "the screen does not show the app's top row: its window is covered there, \
                     off the screen, or not drawn as the app draws it; no input was sent"
                        .to_string(),
                );
            }
            several => {
                return Err(format!(
                    "the screen shows the app's top row at {} places; no input was sent",
                    several.len()
                ));
            }
        };
        Ok(Place {
            origin: (
                f64::from(left) + f64::from(x) / per_unit,
                f64::from(above) + f64::from(y) / per_unit,
            ),
            scale: per_unit,
        })
    }

    /// Whether the app sees the pointer where a place puts it, when the
    /// runner put the pointer somewhere and the app sees it over the main
    /// window, and nothing otherwise.
    fn agrees(&mut self, pid: u32, place: Place) -> Result<Option<bool>, String> {
        let seen = self.see(pid)?;
        let (Some(at), Some(hit)) = (self.pointer, seen.pointer) else {
            return Ok(None);
        };
        if !hit.main {
            return Ok(None);
        }
        let seen_at = Place::from(at, &hit, place.scale).origin;
        Ok(Some(
            (seen_at.0 - place.origin.0).abs() <= 1.5 && (seen_at.1 - place.origin.1).abs() <= 1.5,
        ))
    }

    /// Where the main window's client area is on the desktop: the place it
    /// last had, while the app sees the pointer where that place puts it,
    /// and otherwise the place the screen shows it at.
    fn locate(&mut self, pid: u32) -> Result<Place, String> {
        if let Some(place) = self.places.get(&pid).copied() {
            if self.agrees(pid, place)? == Some(true) {
                return Ok(place);
            }
        }
        let place = self.locate_on_screen(pid)?;
        self.places.insert(pid, place);
        Ok(place)
    }

    /// Moves the pointer to a place of the desktop as a hand moves a mouse
    /// there: along the way `mouse::way` gives, a step at a time, and never
    /// in one jump. The way starts where the app sees the pointer, when it
    /// is over the main window, else where the runner last put it, and
    /// else, as nothing then says where the pointer is, in the middle of
    /// the client area.
    fn travel(&mut self, pid: u32, place: Place, to: (f64, f64)) -> Result<(), String> {
        let seen = self.see(pid)?;
        let from = match seen.pointer {
            Some(hit) if hit.main => place.desk(hit.x, hit.y),
            _ => self
                .pointer
                .unwrap_or_else(|| place.desk(seen.client[2] / 2.0, seen.client[3] / 2.0)),
        };
        let steps = (TRAVEL.as_millis() / TRAVEL_STEP.as_millis()) as u32;
        for at in super::mouse::way(from, to, steps) {
            self.pointer_to(at)?;
            sleep(TRAVEL_STEP);
        }
        Ok(())
    }

    /// Moves the pointer to a point of the client area and returns where
    /// the app then sees it, or nothing when no window of the app is under
    /// it. The app has to see the pointer at that point of its main window,
    /// or over another window of its own: when it sees it elsewhere in the
    /// main window, the window is looked for on the screen again, and when
    /// it still does, that is an error.
    fn point_at(&mut self, pid: u32, x: f64, y: f64) -> Result<Option<Hit>, String> {
        let mut place = self.locate(pid)?;
        let on_point =
            |hit: &Hit, scale: f64| hit.main && near(hit.x, x, scale) && near(hit.y, y, scale);
        for attempt in 0..2 {
            let target = place.desk(x, y);
            self.travel(pid, place, target)?;
            let scale = place.scale;
            let seen = self.settle(pid, |hit| on_point(hit, scale), SETTLE)?;
            match seen.pointer {
                Some(hit) if !hit.main || on_point(&hit, scale) => return Ok(Some(hit)),
                Some(_) if attempt == 0 => {
                    place = self.locate_on_screen(pid)?;
                    self.places.insert(pid, place);
                }
                Some(hit) => {
                    return Err(format!(
                        "the app sees the pointer at {}, {} of its main window, not at {x}, {y} \
                         where the screen shows that point; no input was sent",
                        hit.x, hit.y
                    ));
                }
                None => return Ok(None),
            }
        }
        Ok(None)
    }

    /// As `point_at`, for input: fails when no window of the app is under
    /// the point.
    fn aim(&mut self, pid: u32, x: f64, y: f64) -> Result<Hit, String> {
        self.see_front(pid)?;
        self.point_at(pid, x, y)?
            .ok_or_else(|| "no window of the app is under the point; no input was sent".to_string())
    }

    fn describe(&mut self, pid: u32) -> Result<Value, String> {
        let place = self.place_behind_dialogs(pid)?;
        let seen = self.see(pid)?;
        Ok(json!({
            "title": seen.title,
            "visible": seen.mapped,
            "inFront": seen.active,
            "foreground": seen.main_active,
            "client": {
                "x": (place.origin.0 * place.scale).round(),
                "y": (place.origin.1 * place.scale).round(),
                "width": seen.client[2],
                "height": seen.client[3],
            },
        }))
    }

    /// Waits until the main window is on the screen, and brings the app to
    /// the front when it does not have the keyboard: with a click where the
    /// main window takes no click, as a person brings a window to the
    /// front.
    fn focus(&mut self, pid: u32) -> Result<(), String> {
        let deadline = Instant::now() + FRONT;
        let seen = loop {
            let seen = self.see(pid)?;
            if seen.mapped {
                break seen;
            }
            if Instant::now() >= deadline {
                return Err("the app's main window is not on the screen".to_string());
            }
            sleep(POLL);
        };
        if seen.active {
            return Ok(());
        }
        let [x, y] = seen.quiet.ok_or_else(|| {
            "the app's main window has no place where a click only brings it to the front"
                .to_string()
        })?;
        if !self.aim(pid, x, y)?.main {
            return Err("another window of the app covers the main window".to_string());
        }
        self.button(1, true)?;
        self.button(1, false)?;
        let deadline = Instant::now() + FRONT;
        while !self.see(pid)?.active {
            if Instant::now() >= deadline {
                return Err("the app did not come to the front".to_string());
            }
            sleep(POLL);
        }
        Ok(())
    }

    /// Keeps what the app's part of the screen shows now, before an input
    /// is sent, unless the runner still has that from before an earlier
    /// input whose effect it has not looked at: what that part shows after
    /// the input is compared with it.
    fn remember_screen(&mut self, pid: u32) {
        if self.before.is_some() || self.screen_size.is_none() {
            return;
        }
        let Some(place) = self.places.get(&pid).copied() else {
            return;
        };
        let Ok(seen) = self.see(pid) else {
            return;
        };
        self.before = self.part_now(place, &seen).ok();
    }

    /// After input was sent, waits until what it did is on the screen, as a
    /// person looks at what their click or their keys did before they point
    /// at something: a dialog that opens, a list that drops down, a page
    /// that scrolls. The app's part of the screen has to show something
    /// else than it did before the input, or the time a person takes to see
    /// that nothing came of it has to be over, and then it has to have
    /// stopped changing.
    fn see_what_the_input_did(&mut self, pid: u32) -> Result<(), String> {
        let Some(sent) = self.input_at.take() else {
            return Ok(());
        };
        self.pressed = false;
        let before = self.before.take();
        let (Some(place), Some(_)) = (self.places.get(&pid).copied(), self.screen_size) else {
            sleep(REACT);
            return Ok(());
        };
        if let Some(before) = before {
            let changed = loop {
                let seen = self.see(pid)?;
                let now = self.part_now(place, &seen)?;
                if now.len() != before.len() || picture::changed(&before, &now) > BLINK {
                    break true;
                }
                if sent.elapsed() >= NOTHING_SHOWN {
                    break false;
                }
            };
            if std::env::var_os(TRACE).is_some() {
                eprintln!(
                    "[runner] the screen {} {} ms after the input",
                    if changed {
                        "showed a change"
                    } else {
                        "had not changed"
                    },
                    sent.elapsed().as_millis()
                );
            }
        }
        self.wait_until_still(pid, place, Duration::ZERO)?;
        Ok(())
    }

    /// Before the pointer goes to the app, has the person at the screen see
    /// what the last input did, and the window of the app that has the
    /// keyboard: when it is not the one the last input went to, the runner
    /// waits until what the screen shows there has stopped changing.
    fn see_front(&mut self, pid: u32) -> Result<(), String> {
        self.see_what_the_input_did(pid)?;
        if let Some((window, _)) = self.see(pid)?.front {
            if self.seen_front.insert(pid, window) != Some(window) {
                self.wait_until_shown(pid)?;
            }
        }
        Ok(())
    }

    /// Where the main window's client area is on the desktop, for a command
    /// that sends no input: where the window last was while one of the
    /// app's dialogs is on the screen, as that dialog may cover the top row
    /// the window is found by, and otherwise as `locate` has it.
    fn place_behind_dialogs(&mut self, pid: u32) -> Result<Place, String> {
        if let Some(place) = self.places.get(&pid).copied() {
            if self.see(pid)?.dialogs > 0 {
                return Ok(place);
            }
        }
        self.locate(pid)
    }

    /// Waits, as a person at the keyboard does, until the window they would
    /// type in has the keyboard: a dialog of the app while one is on the
    /// screen, which takes the keyboard a moment after it comes up, and
    /// otherwise any window of the app. When that window is not the one the
    /// last input went to, the person first has to see it, and the time
    /// that takes passes before a key is pressed.
    fn require_keyboard(&mut self, pid: u32) -> Result<(), String> {
        if self.pressed {
            self.see_what_the_input_did(pid)?;
        }
        let deadline = Instant::now() + FRONT;
        let front = loop {
            let seen = self.see(pid)?;
            match seen.front {
                Some((window, dialog)) if dialog || seen.dialogs == 0 => break window,
                Some(_) if Instant::now() >= deadline => {
                    return Err(
                        "a dialog of the app is on the screen and does not have the input focus"
                            .to_string(),
                    );
                }
                None if Instant::now() >= deadline => {
                    return Err("the app's window does not have the input focus".to_string());
                }
                _ => sleep(POLL),
            }
        };
        if self.seen_front.insert(pid, front) != Some(front) {
            self.wait_until_shown(pid)?;
        }
        Ok(())
    }

    /// The part of the screen a place puts the main window's surface on, in
    /// the desktop's units.
    fn surface_at(place: Place, seen: &Seen) -> Rect {
        Rect {
            x: (place.origin.0 - seen.client[0] / place.scale).floor() as i32,
            y: (place.origin.1 - seen.client[1] / place.scale).floor() as i32,
            width: (seen.surface[0] / place.scale).ceil() as i32,
            height: (seen.surface[1] / place.scale).ceil() as i32,
        }
    }

    /// Waits until what has just come up on the app's part of the screen is
    /// shown there, as a person waits before typing into it: pictures of
    /// the part of the screen the main window was last on are taken until
    /// two in a row are the same but for a blinking caret. Nothing is sent.
    fn wait_until_shown(&mut self, pid: u32) -> Result<(), String> {
        let Some(place) = self.places.get(&pid).copied() else {
            sleep(REACT);
            return Ok(());
        };
        if self.screen_size.is_none() {
            sleep(REACT);
            return Ok(());
        }
        self.wait_until_still(pid, place, Duration::ZERO)?;
        Ok(())
    }

    /// The part of the screen a place puts the main window's surface on, as
    /// the screen shows it now: its RGBA bytes, row after row, cut out of
    /// one picture of the whole screen.
    fn part_now(&mut self, place: Place, seen: &Seen) -> Result<Vec<u8>, String> {
        let (width, height) = self
            .screen_size
            .ok_or_else(|| "the size of the screen's pictures is not known".to_string())?;
        let path = self.scratch.with_extension(SHOWING);
        screen::raw_frame(self.portal, &path)?;
        let bytes = std::fs::read(&path).map_err(|error| format!("reading the screen: {error}"));
        let _ = std::fs::remove_file(&path);
        let bytes = bytes?;
        let row = width as usize * 4;
        if bytes.len() < row * height as usize {
            return Err("the picture of the screen is cut short".to_string());
        }
        let (left, top, wide, high) = screen::cut(
            Self::surface_at(place, seen),
            self.portal.monitor(),
            (width, height),
        );
        let mut part = Vec::with_capacity(wide as usize * high as usize * 4);
        for line in top..top + high {
            let start = line as usize * row + left as usize * 4;
            part.extend_from_slice(&bytes[start..start + wide as usize * 4]);
        }
        Ok(part)
    }

    /// Looks at the part of the screen a place puts the main window's
    /// surface on until it has stayed the same, but for a blinking caret,
    /// from one look to the next and for at least the time given, or until
    /// the time a person would wait is over. Answers with what the app said
    /// of itself last.
    fn wait_until_still(
        &mut self,
        pid: u32,
        place: Place,
        still: Duration,
    ) -> Result<Seen, String> {
        let deadline = Instant::now() + FRONT;
        let mut before: Option<(Vec<u8>, Instant)> = None;
        loop {
            let seen = self.see(pid)?;
            let taken = Instant::now();
            let now = self.part_now(place, &seen)?;
            let since = match &before {
                Some((part, since)) if picture::changed(part, &now) <= BLINK => *since,
                _ => taken,
            };
            let shown = before.is_some() && since != taken && taken - since >= still;
            if shown || Instant::now() >= deadline {
                return Ok(seen);
            }
            before = Some((now, since));
        }
    }

    /// Presses a key with the modifiers held, takes a key press's time, and
    /// returns how many keys it released.
    fn press(&self, modifiers: &[u32], key: u32) -> Result<u32, String> {
        for modifier in modifiers {
            self.portal.key(*modifier, true)?;
        }
        self.portal.key(key, true)?;
        self.portal.key(key, false)?;
        for modifier in modifiers.iter().rev() {
            self.portal.key(*modifier, false)?;
        }
        sleep(KEY_PRESS);
        Ok(modifiers.len() as u32 + 1)
    }

    /// Travels to a point of the client area, presses the left button
    /// there, moves to another point in a number of even steps that take a
    /// time each, and lets the button go there.
    fn drag(
        &mut self,
        pid: u32,
        from: (f64, f64),
        to: (f64, f64),
        steps: u32,
        each: Duration,
    ) -> Result<(), String> {
        self.aim(pid, from.0, from.1)?;
        self.remember_screen(pid);
        let place = self
            .places
            .get(&pid)
            .copied()
            .ok_or_else(|| "the app's main window has no place".to_string())?;
        self.button(1, true)?;
        for step in 1..=steps {
            let part = f64::from(step) / f64::from(steps);
            let point = place.desk(
                from.0 + (to.0 - from.0) * part,
                from.1 + (to.1 - from.1) * part,
            );
            self.pointer_to(point)?;
            sleep(each);
        }
        self.button(1, false)
    }

    /// Drags from one point of the client area to another while the screen
    /// is recorded, and counts the black pixels of the client area, where
    /// it was when the drag started, in each picture of the recording, ten
    /// to the second: how many there are, and how many of them lie in the
    /// bands at its right, bottom and top. The first picture is from before
    /// the drag, the others from during it and just after it. The pictures
    /// have no pointer in them, which is black and no black field.
    fn watch(&mut self, pid: u32, from: (f64, f64), to: (f64, f64)) -> Result<Value, String> {
        let place = self.locate(pid)?;
        let seen = self.see(pid)?;
        let (left, above, _, _) = self.portal.monitor();
        let on_screen = |at: f64, start: i32| ((at - f64::from(start)) * place.scale).round();
        let area = picture::Part {
            x: on_screen(place.origin.0, left).max(0.0) as u32,
            y: on_screen(place.origin.1, above).max(0.0) as u32,
            width: seen.client[2] as u32,
            height: seen.client[3] as u32,
        };
        let video = self.scratch.with_extension(WATCHED);
        self.record(&video)?;
        let dragged = self.drag(pid, from, to, WATCH_STEPS, WATCH_STEP);
        sleep(AFTER_DRAG);
        self.stop_recording()?;
        dragged?;
        let mut counted = Vec::new();
        let read = each_picture(&video.display().to_string(), area, |_, picture| {
            let [count, right, bottom, top] = picture::black(&picture, EDGE);
            counted.push(json!({
                "count": count,
                "right": right,
                "bottom": bottom,
                "top": top,
                "width": area.width,
                "height": area.height,
            }));
        });
        let _ = std::fs::remove_file(&video);
        read?;
        let mut counted = counted.into_iter();
        let before = counted
            .next()
            .ok_or_else(|| "the recording of the drag has no pictures".to_string())?;
        let during: Vec<Value> = counted.collect();
        if during.is_empty() {
            return Err(
                "the recording of the drag has only the picture from before it".to_string(),
            );
        }
        Ok(json!({ "before": before, "during": during }))
    }

    /// Starts recording the screen to a video file, and answers once the
    /// recording has its first picture.
    fn record(&mut self, to: &Path) -> Result<Value, String> {
        if self.recording.is_some() {
            return Err("the screen is being recorded already".to_string());
        }
        let _ = std::fs::remove_file(to);
        let reader = screen::record(self.portal, to)?;
        self.recording = Some((reader, to.to_path_buf()));
        let deadline = Instant::now() + FRONT;
        while std::fs::metadata(to).map_or(0, |file| file.len()) == 0 {
            if Instant::now() >= deadline {
                let _ = self.stop_recording();
                return Err("the screen gave no picture to record".to_string());
            }
            sleep(POLL);
        }
        Ok(json!({ "path": to.display().to_string(), "eachSecond": screen::RECORDED_EACH_SECOND }))
    }

    /// Stops recording the screen, waits until the video file is finished,
    /// and answers with its path.
    fn stop_recording(&mut self) -> Result<Value, String> {
        let (mut reader, to) = self
            .recording
            .take()
            .ok_or_else(|| "the screen is not being recorded".to_string())?;
        // Safe: sends an interrupt to the reader this runner started, which
        // has it finish the file.
        unsafe {
            libc::kill(reader.id() as libc::pid_t, libc::SIGINT);
        }
        let deadline = Instant::now() + FRONT;
        while matches!(reader.try_wait(), Ok(None)) {
            if Instant::now() >= deadline {
                let _ = reader.kill();
                break;
            }
            sleep(POLL);
        }
        let _ = reader.wait();
        Ok(json!({ "path": to.display().to_string(), "eachSecond": screen::RECORDED_EACH_SECOND }))
    }

    /// Writes a picture of the part of the screen the main window is on,
    /// taken once that part has stopped changing, so it shows what a person
    /// sees there and not a screen that is still being drawn. When the
    /// screen does not show the window's top row, as with one of the app's
    /// dialogs over it, the part is where the window last was, so the
    /// picture shows what covers it. No input is sent either way.
    fn screenshot(&mut self, pid: u32, path: &str) -> Result<Value, String> {
        let place = match self.place_behind_dialogs(pid) {
            Ok(place) => place,
            Err(error) => self.places.get(&pid).copied().ok_or(error)?,
        };
        let seen = if self.screen_size.is_some() {
            self.wait_until_still(pid, place, LOOKED)?
        } else {
            self.see(pid)?
        };
        screen::shot(self.portal, Self::surface_at(place, &seen), Path::new(path))?;
        Ok(json!({ "path": path, "width": seen.surface[0], "height": seen.surface[1] }))
    }

    fn run(&mut self, args: &[String]) -> Result<Value, String> {
        let (command, rest) = args
            .split_first()
            .ok_or_else(|| "a command is needed".to_string())?;
        let pid = rest
            .first()
            .and_then(|pid| pid.parse::<u32>().ok())
            .ok_or_else(|| "a process id is needed".to_string())?;
        let arguments = &rest[1..];
        let started = Instant::now();
        let answer = self.act(command, pid, arguments);
        if std::env::var_os(TRACE).is_some() {
            eprintln!(
                "[runner] {command} {}: {} ms{}",
                arguments.join(" "),
                started.elapsed().as_millis(),
                if answer.is_err() { ", failed" } else { "" }
            );
        }
        if matches!(
            command.as_str(),
            "keys" | "type" | "click" | "drag" | "watch"
        ) {
            self.input_at = Some(Instant::now());
        }
        if matches!(command.as_str(), "click" | "drag" | "watch") {
            self.pressed = true;
        }
        if matches!(
            command.as_str(),
            "focus" | "keys" | "type" | "click" | "drag"
        ) {
            self.look(command, arguments);
        }
        answer
    }

    /// Runs one command for an app's process.
    fn act(&mut self, command: &str, pid: u32, arguments: &[String]) -> Result<Value, String> {
        match command {
            "window" => self.describe(pid),
            "focus" => {
                self.focus(pid)?;
                self.see_front(pid)?;
                self.describe(pid)
            }
            "keys" => {
                self.require_keyboard(pid)?;
                self.remember_screen(pid);
                let mut released = 0;
                for combo in arguments {
                    let (modifiers, key) = parse_combo(combo)?;
                    released += self.press(&modifiers, key)?;
                }
                Ok(json!(released))
            }
            "type" => {
                self.require_keyboard(pid)?;
                self.remember_screen(pid);
                let mut released = 0;
                for character in arguments.join(" ").chars() {
                    released += self.press(&[], char_keysym(character))?;
                }
                Ok(json!(released))
            }
            "click" => {
                let [x, y] = numbers(arguments, "x and y")?;
                let count = match arguments.get(2) {
                    Some(count) => count
                        .parse::<u32>()
                        .map_err(|_| format!("bad click count {count:?}"))?,
                    None => 1,
                };
                let number = button_number(arguments.get(3).map_or("left", String::as_str))?;
                self.aim(pid, x, y)?;
                self.remember_screen(pid);
                for _ in 0..count {
                    self.button(number, true)?;
                    self.button(number, false)?;
                }
                Ok(json!(true))
            }
            "drag" => {
                let [x1, y1, x2, y2] = numbers(arguments, "two points")?;
                self.drag(pid, (x1, y1), (x2, y2), DRAG_STEPS, DRAG_STEP)?;
                Ok(json!(true))
            }
            "watch" => {
                let [x1, y1, x2, y2] = numbers(arguments, "two points")?;
                self.watch(pid, (x1, y1), (x2, y2))
            }
            "at" => {
                let [x, y] = numbers(arguments, "x and y")?;
                Ok(match self.point_at(pid, x, y)? {
                    Some(hit) if hit.main && (hit.over == "top" || hit.over == "tabs") => {
                        json!([BAR, hit.window])
                    }
                    Some(hit) => json!([hit.window]),
                    None => json!([]),
                })
            }
            "windows" | "dialogs" | "state" => self.ask(pid, command, &[]),
            "picture" | "document" => self.ask(pid, command, arguments),
            "find" | "shown" | "crop" => compare(command, arguments),
            "launch" => launch(arguments),
            "record" => {
                let to = arguments
                    .first()
                    .ok_or_else(|| "a file to record the screen to is needed".to_string())?;
                self.record(Path::new(to))
            }
            "stop" => self.stop_recording(),
            "monitor" => {
                let path = arguments
                    .first()
                    .ok_or_else(|| "a path to write the picture to is needed".to_string())?;
                screen::frame(self.portal, Path::new(path))?;
                let (x, y, width, height) = self.portal.monitor();
                Ok(json!({ "path": path, "x": x, "y": y, "width": width, "height": height }))
            }
            "screenshot" => {
                let path = arguments
                    .first()
                    .ok_or_else(|| "a path to write the picture to is needed".to_string())?;
                self.screenshot(pid, path)
            }
            other => Err(format!("unknown command {other}")),
        }
    }
}

/// Serves the commands of the runners that connect to a socket, one after
/// the other, until standard input ends, which is when the process that
/// started this one is gone.
pub fn serve(socket: &Path, portal: &'static Portal) -> Result<(), String> {
    let _ = std::fs::remove_file(socket);
    let listener = UnixListener::bind(socket)
        .map_err(|error| format!("cannot listen at {}: {error}", socket.display()))?;
    let path = socket.to_path_buf();
    std::thread::spawn(move || {
        let _ = std::io::stdin().lock().read_to_end(&mut Vec::new());
        for ending in [DRAWN, SCREEN, WATCHED, SHOWING] {
            let _ = std::fs::remove_file(path.with_extension(ending));
        }
        let _ = std::fs::remove_file(&path);
        std::process::exit(0);
    });
    let mut desk = Desk {
        portal,
        mouse: Mouse::new(),
        desktop: None,
        pointer: None,
        links: HashMap::new(),
        places: HashMap::new(),
        scratch: socket.to_path_buf(),
        recording: None,
        looked: 0,
        seen_front: HashMap::new(),
        pressed: false,
        input_at: None,
        before: None,
        screen_size: None,
    };
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let Ok(answers) = stream.try_clone() else {
            continue;
        };
        let _ = wire::serve(BufReader::new(stream), answers, |args| desk.run(args));
    }
    Ok(())
}

/// Hands one command to the serving runner at a socket, waiting until it
/// listens, and returns its answer.
pub fn forward(socket: &Path, args: &[String]) -> Result<Value, String> {
    let deadline = Instant::now() + CONNECT;
    let stream = loop {
        match UnixStream::connect(socket) {
            Ok(stream) => break stream,
            Err(error) if Instant::now() >= deadline => {
                return Err(format!("no runner serves at {}: {error}", socket.display()));
            }
            Err(_) => sleep(Duration::from_millis(50)),
        }
    };
    let failed = |error: std::io::Error| format!("the serving runner did not answer: {error}");
    let mut writer = stream.try_clone().map_err(failed)?;
    writeln!(writer, "{}", json!(args)).map_err(failed)?;
    let mut line = String::new();
    BufReader::new(stream)
        .read_line(&mut line)
        .map_err(failed)?;
    let answer: Value = serde_json::from_str(&line)
        .map_err(|error| format!("the serving runner's answer does not read: {error}"))?;
    match answer.get("error").and_then(Value::as_str) {
        Some(message) => Err(message.to_string()),
        None => Ok(answer["ok"].clone()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_client_area_is_where_the_pointer_is_less_where_the_app_sees_it() {
        let hit = Hit {
            main: true,
            window: "main".to_string(),
            over: "page".to_string(),
            x: 200.0,
            y: 100.0,
        };
        let place = Place::from((500.0, 400.0), &hit, 2.0);
        assert_eq!(place.origin, (400.0, 350.0));
        assert_eq!(place.desk(200.0, 100.0), (500.0, 400.0));
        assert_eq!(place.desk(0.0, -40.0), (400.0, 330.0));
    }

    #[test]
    fn a_part_of_the_apps_picture_reads_as_a_rectangle_or_not_at_all() {
        let part = part_of(&json!({ "x": 26, "y": 86, "width": 1216, "height": 49 }));
        assert_eq!(
            part,
            Ok(picture::Part {
                x: 26,
                y: 86,
                width: 1216,
                height: 49
            })
        );
        assert!(part_of(&json!({ "x": 26, "y": 86, "width": 1216 })).is_err());
        assert!(part_of(&json!(null)).is_err());
    }

    #[test]
    fn the_app_state_reads_with_and_without_a_pointer() {
        let seen = Seen::read(&json!({
            "title": "Untitled",
            "scale": 2,
            "mapped": true,
            "active": true,
            "mainActive": false,
            "client": { "x": 52, "y": 180, "width": 2000, "height": 1200 },
            "surface": { "width": 2104, "height": 1500 },
            "quiet": { "x": 1984, "y": -20 },
            "pointer": { "main": true, "window": "main", "over": "tabs", "x": 5, "y": 1190 },
        }));
        assert_eq!(seen.scale, 2.0);
        assert!(seen.active && !seen.main_active && seen.mapped);
        assert_eq!(seen.client, [52.0, 180.0, 2000.0, 1200.0]);
        assert_eq!(seen.quiet, Some([1984.0, -20.0]));
        assert_eq!(seen.pointer.map(|hit| hit.over), Some("tabs".to_string()));
        assert!(Seen::read(&json!({ "pointer": null })).pointer.is_none());
    }
}
