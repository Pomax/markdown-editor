//! The app's own bars, drawn by the app itself above and below the page's
//! webview: the top row, with the New, Open and Save buttons at its left
//! and the Allow Scripts button, the Edit Style button and the view switch
//! at its right, and the tab bar, with a tab for each open document.
//!
//! The bars are laid out and painted here in CSS pixels, through the
//! `Canvas` a platform gives them, and what the pointer does on them is
//! turned into operations on the open documents (`documents.rs`) or into
//! what the active document's page is asked to do. The tabs are those of
//! the open documents, which `documents.rs` hands the tab bar. Each
//! platform's `host` puts them in the main window with the toolkit that
//! window is made with: Win32 and GDI on Windows, GTK on Linux and AppKit on
//! macOS.
//!
//! A document window is attached to the main window through `attach`, and
//! the host keeps the visible one over the area between the top row and the
//! tab bar, each platform in its own way. On Windows it is made a child
//! window of the main window, and every move or resize of the document
//! window is held to that area, laid out again whenever the main window's
//! size or position changes. On macOS it is made a child window of the main
//! window, which AppKit moves with it, and its frame is set to that area
//! whenever the main window's content is resized. On Linux the document
//! window's webview is positioned inside the main window: it goes in the
//! page area between the bars, where GTK gives it that area's place and
//! size, and the visible document's webview is the one on top there.

#[cfg(feature = "test-hooks")]
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Manager};

/// The height of the top row, its bottom border included, in CSS pixels.
pub const TOP_ROW_HEIGHT: f64 = 49.0;

/// The height of the tab bar, its top border included, in CSS pixels.
const TAB_BAR_HEIGHT: f64 = 32.0;

/// The height of both bars together, in CSS pixels.
pub const HEIGHT: f64 = TOP_ROW_HEIGHT + TAB_BAR_HEIGHT;

/// An opaque sRGB color, each channel from 0 to 1.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Color {
    r: f64,
    g: f64,
    b: f64,
}

impl Color {
    /// The color with a `0xRRGGBB` value.
    const fn hex(value: u32) -> Self {
        Color {
            r: ((value >> 16) & 0xff) as f64 / 255.0,
            g: ((value >> 8) & 0xff) as f64 / 255.0,
            b: (value & 0xff) as f64 / 255.0,
        }
    }

    /// The color `amount` of the way from this one to `other`.
    fn toward(self, other: Color, amount: f64) -> Self {
        let mix = |from: f64, to: f64| from + (to - from) * amount;
        Color {
            r: mix(self.r, other.r),
            g: mix(self.g, other.g),
            b: mix(self.b, other.b),
        }
    }
}

const BACKGROUND: Color = Color::hex(0xffffff);
const BACKGROUND_SECONDARY: Color = Color::hex(0xf8f9fa);
const TEXT: Color = Color::hex(0x212529);
const TEXT_SECONDARY: Color = Color::hex(0x6c757d);
const BORDER: Color = Color::hex(0xdee2e6);
const ICON: Color = Color::hex(0x475569);

/// A rectangle in CSS pixels.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Rect {
    const fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }

    fn moved(self, dx: f64) -> Self {
        Rect {
            x: self.x + dx,
            ..self
        }
    }

    #[cfg(feature = "test-hooks")]
    fn describe(&self) -> Value {
        json!({ "x": self.x, "y": self.y, "width": self.width, "height": self.height })
    }
}

/// The app's UI font at a size in CSS pixels, in its regular or its medium
/// weight.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Font {
    size: f64,
    medium: bool,
}

/// The font families the bars ask for, in order, as the page's stylesheet
/// names them for Windows and Linux.
#[cfg(not(target_os = "macos"))]
const FONT_FAMILIES: [&str; 5] = [
    "Segoe UI",
    "Roboto",
    "Helvetica Neue",
    "Arial",
    "sans-serif",
];

const BUTTON_FONT: Font = Font {
    size: 13.0,
    medium: false,
};
const TAB_FONT: Font = Font {
    size: 12.0,
    medium: false,
};
const ACTIVE_TAB_FONT: Font = Font {
    size: 12.0,
    medium: true,
};
const CLOSE_FONT: Font = Font {
    size: 14.0,
    medium: false,
};

/// One step of an outline.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Segment {
    MoveTo(f64, f64),
    LineTo(f64, f64),
    CubicTo(f64, f64, f64, f64, f64, f64),
    Close,
}

/// Where text sits across the box it is drawn in.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Align {
    Start,
    Center,
}

/// Measures text in the app's UI font, in CSS pixels.
trait Measure {
    /// The width of a line of text.
    fn text_width(&self, text: &str, font: Font) -> f64;

    /// The height of a line of text.
    #[cfg(feature = "test-hooks")]
    fn text_height(&self, font: Font) -> f64;
}

/// What a platform paints the bars with, in CSS pixels.
trait Canvas: Measure {
    /// Fills a rectangle.
    fn rect(&mut self, rect: Rect, color: Color);

    /// Fills an outline.
    fn fill(&mut self, path: &[Segment], color: Color);

    /// Strokes an outline with round caps and joins.
    fn stroke(&mut self, path: &[Segment], width: f64, color: Color);

    /// Draws a line of text centered from top to bottom in a box, cut off
    /// with an ellipsis where it is wider than the box.
    fn text(&mut self, text: &str, font: Font, rect: Rect, align: Align, color: Color);
}

/// How far the control points of a cubic curve that draws a quarter circle
/// are from its ends, as a part of the radius.
const KAPPA: f64 = 0.552_284_749_830_793_4;

/// The outline of a rectangle with rounded corners: its top left, top
/// right, bottom right and bottom left radii.
fn rounded_rect(rect: Rect, radii: [f64; 4]) -> Vec<Segment> {
    let [tl, tr, br, bl] = radii;
    let (left, top) = (rect.x, rect.y);
    let (right, bottom) = (rect.x + rect.width, rect.y + rect.height);
    let k = 1.0 - KAPPA;
    vec![
        Segment::MoveTo(left + tl, top),
        Segment::LineTo(right - tr, top),
        Segment::CubicTo(right - tr * k, top, right, top + tr * k, right, top + tr),
        Segment::LineTo(right, bottom - br),
        Segment::CubicTo(
            right,
            bottom - br * k,
            right - br * k,
            bottom,
            right - br,
            bottom,
        ),
        Segment::LineTo(left + bl, bottom),
        Segment::CubicTo(
            left + bl * k,
            bottom,
            left,
            bottom - bl * k,
            left,
            bottom - bl,
        ),
        Segment::LineTo(left, top + tl),
        Segment::CubicTo(left, top + tl * k, left + tl * k, top, left + tl, top),
        Segment::Close,
    ]
}

/// The outlines of the Lucide icons the file buttons show, as SVG path
/// data in a 24 by 24 box, stroked 2 wide: New, Open and Save. Open's
/// outline is 2 lower in the box than Lucide's and Save's is 1 lower, so
/// that all three end at 22 and their bottom edges are drawn alike.
const ICONS: [&[&str]; 3] = [
    &[
        "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",
        "M14 2v4a2 2 0 0 0 2 2h4",
        "M9 15h6",
        "M12 18v-6",
    ],
    &[
        "m6 16 1.5-2.9A2 2 0 0 1 9.24 12H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2",
    ],
    &[
        "M15.2 4a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V20a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
        "M17 22v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7",
        "M7 4v4a1 1 0 0 0 1 1h7",
    ],
];

/// The icons' outlines, each as the outlines of its strokes.
static ICON_OUTLINES: LazyLock<Vec<Vec<Vec<Segment>>>> = LazyLock::new(|| {
    ICONS
        .iter()
        .map(|strokes| strokes.iter().map(|data| parse_path(data)).collect())
        .collect()
});

/// The commands and numbers of SVG path data, in order.
enum PathToken {
    Command(char),
    Number(f64),
}

/// Splits SVG path data into its commands and numbers. A number ends where
/// a second decimal point or a minus sign starts the next one.
fn path_tokens(data: &str) -> Vec<PathToken> {
    let bytes = data.as_bytes();
    let mut tokens = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        let byte = bytes[index];
        if byte.is_ascii_alphabetic() {
            tokens.push(PathToken::Command(byte as char));
            index += 1;
        } else if byte == b'-' || byte == b'.' || byte.is_ascii_digit() {
            let start = index;
            let mut seen_dot = byte == b'.';
            index += 1;
            while index < bytes.len()
                && (bytes[index].is_ascii_digit() || (bytes[index] == b'.' && !seen_dot))
            {
                seen_dot |= bytes[index] == b'.';
                index += 1;
            }
            tokens.push(PathToken::Number(
                data[start..index].parse().unwrap_or_default(),
            ));
        } else {
            index += 1;
        }
    }
    tokens
}

/// The outline SVG path data draws, for its `M`, `L`, `H`, `V`, `A` and
/// `Z` commands, in either case.
fn parse_path(data: &str) -> Vec<Segment> {
    let mut segments = Vec::new();
    let (mut x, mut y) = (0.0, 0.0);
    let mut start = (0.0, 0.0);
    let mut command = ' ';
    let mut numbers: Vec<f64> = Vec::new();
    for token in path_tokens(data) {
        let number = match token {
            PathToken::Command(letter) => {
                command = letter;
                numbers.clear();
                if letter.eq_ignore_ascii_case(&'z') {
                    segments.push(Segment::Close);
                    (x, y) = start;
                }
                continue;
            }
            PathToken::Number(number) => number,
        };
        numbers.push(number);
        let relative = command.is_ascii_lowercase();
        let (from_x, from_y) = if relative { (x, y) } else { (0.0, 0.0) };
        match (command.to_ascii_uppercase(), numbers.len()) {
            ('M', 2) => {
                x = from_x + numbers[0];
                y = from_y + numbers[1];
                start = (x, y);
                segments.push(Segment::MoveTo(x, y));
                command = if relative { 'l' } else { 'L' };
            }
            ('L', 2) => {
                x = from_x + numbers[0];
                y = from_y + numbers[1];
                segments.push(Segment::LineTo(x, y));
            }
            ('H', 1) => {
                x = from_x + numbers[0];
                segments.push(Segment::LineTo(x, y));
            }
            ('V', 1) => {
                y = from_y + numbers[0];
                segments.push(Segment::LineTo(x, y));
            }
            ('A', 7) => {
                let (to_x, to_y) = (from_x + numbers[5], from_y + numbers[6]);
                segments.extend(arc_segments(
                    (x, y),
                    (numbers[0], numbers[1]),
                    numbers[2],
                    numbers[3] != 0.0,
                    numbers[4] != 0.0,
                    (to_x, to_y),
                ));
                x = to_x;
                y = to_y;
            }
            _ => continue,
        }
        numbers.clear();
    }
    segments
}

/// The arc SVG's `A` command draws from one point to another, with its
/// radii, rotation in degrees and two flags, as cubic curves of at most a
/// quarter turn each.
fn arc_segments(
    from: (f64, f64),
    radii: (f64, f64),
    rotation: f64,
    large: bool,
    sweep: bool,
    to: (f64, f64),
) -> Vec<Segment> {
    let (x0, y0) = from;
    let (x, y) = to;
    let (mut rx, mut ry) = (radii.0.abs(), radii.1.abs());
    if rx == 0.0 || ry == 0.0 || from == to {
        return vec![Segment::LineTo(x, y)];
    }
    let (sin, cos) = rotation.to_radians().sin_cos();
    let dx = (x0 - x) / 2.0;
    let dy = (y0 - y) / 2.0;
    let x1 = cos * dx + sin * dy;
    let y1 = -sin * dx + cos * dy;
    let stretch = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
    if stretch > 1.0 {
        rx *= stretch.sqrt();
        ry *= stretch.sqrt();
    }
    let numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
    let denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1;
    let mut root = (numerator / denominator).max(0.0).sqrt();
    if large == sweep {
        root = -root;
    }
    let cx1 = root * rx * y1 / ry;
    let cy1 = -root * ry * x1 / rx;
    let cx = cos * cx1 - sin * cy1 + (x0 + x) / 2.0;
    let cy = sin * cx1 + cos * cy1 + (y0 + y) / 2.0;
    let angle = |ux: f64, uy: f64, vx: f64, vy: f64| (ux * vy - uy * vx).atan2(ux * vx + uy * vy);
    let (ux, uy) = ((x1 - cx1) / rx, (y1 - cy1) / ry);
    let first = angle(1.0, 0.0, ux, uy);
    let mut turn = angle(ux, uy, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
    if !sweep && turn > 0.0 {
        turn -= std::f64::consts::TAU;
    } else if sweep && turn < 0.0 {
        turn += std::f64::consts::TAU;
    }
    let pieces = (turn.abs() / std::f64::consts::FRAC_PI_2).ceil().max(1.0) as usize;
    let step = turn / pieces as f64;
    let handle = 4.0 / 3.0 * (step / 4.0).tan();
    let point = |theta: f64| {
        let (s, c) = theta.sin_cos();
        (
            cx + cos * rx * c - sin * ry * s,
            cy + sin * rx * c + cos * ry * s,
        )
    };
    let tangent = |theta: f64| {
        let (s, c) = theta.sin_cos();
        (-cos * rx * s - sin * ry * c, -sin * rx * s + cos * ry * c)
    };
    (0..pieces)
        .map(|piece| {
            let start = first + step * piece as f64;
            let end = start + step;
            let (px, py) = point(start);
            let (qx, qy) = point(end);
            let (tx0, ty0) = tangent(start);
            let (tx1, ty1) = tangent(end);
            Segment::CubicTo(
                px + handle * tx0,
                py + handle * ty0,
                qx - handle * tx1,
                qy - handle * ty1,
                qx,
                qy,
            )
        })
        .collect()
}

/// An outline scaled by `scale` and then moved by `(x, y)`.
fn placed(path: &[Segment], x: f64, y: f64, scale: f64) -> Vec<Segment> {
    path.iter()
        .map(|segment| match *segment {
            Segment::MoveTo(px, py) => Segment::MoveTo(x + px * scale, y + py * scale),
            Segment::LineTo(px, py) => Segment::LineTo(x + px * scale, y + py * scale),
            Segment::CubicTo(x1, y1, x2, y2, x3, y3) => Segment::CubicTo(
                x + x1 * scale,
                y + y1 * scale,
                x + x2 * scale,
                y + y2 * scale,
                x + x3 * scale,
                y + y3 * scale,
            ),
            Segment::Close => Segment::Close,
        })
        .collect()
}

/// The progress CSS's `ease` timing function gives at a part of its
/// duration: `cubic-bezier(0.25, 0.1, 0.25, 1)`.
fn ease(part: f64) -> f64 {
    if part <= 0.0 {
        return 0.0;
    }
    if part >= 1.0 {
        return 1.0;
    }
    let bezier = |s: f64, a: f64, b: f64| {
        3.0 * (1.0 - s) * (1.0 - s) * s * a + 3.0 * (1.0 - s) * s * s * b + s * s * s
    };
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..40 {
        let middle = (low + high) / 2.0;
        if bezier(middle, 0.25, 0.25) < part {
            low = middle;
        } else {
            high = middle;
        }
    }
    bezier((low + high) / 2.0, 0.1, 1.0)
}

/// The length, in seconds, of the fast transitions: the tabs' colors and
/// their close buttons.
const FAST: f64 = 0.1;

/// The length, in seconds, of the other transitions: the file buttons'
/// colors, their tooltips and the tabs sliding while one is dragged.
const NORMAL: f64 = 0.15;

/// A number that moves to a new value over time, as a CSS transition with
/// the `ease` timing function moves a property.
#[derive(Clone, Copy, Debug)]
struct Transition {
    from: f64,
    to: f64,
    start: f64,
    duration: f64,
}

impl Transition {
    const fn at(value: f64) -> Self {
        Transition {
            from: value,
            to: value,
            start: 0.0,
            duration: 0.0,
        }
    }

    fn value(&self, now: f64) -> f64 {
        if self.duration <= 0.0 {
            return self.to;
        }
        self.from + (self.to - self.from) * ease((now - self.start) / self.duration)
    }

    /// Starts moving to `to` from where the value is now.
    fn go(&mut self, to: f64, now: f64, duration: f64) {
        if self.to == to {
            return;
        }
        self.from = self.value(now);
        self.to = to;
        self.start = now;
        self.duration = duration;
    }

    /// Puts the value at `to` at once.
    fn jump(&mut self, to: f64) {
        *self = Transition::at(to);
    }

    fn running(&self, now: f64) -> bool {
        self.duration > 0.0 && now < self.start + self.duration
    }
}

/// The seconds since the bars' clock started, which every time the bars
/// are given is counted in.
fn now() -> f64 {
    static START: LazyLock<std::time::Instant> = LazyLock::new(std::time::Instant::now);
    START.elapsed().as_secs_f64()
}

/// The pointer shape over a point of a bar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Cursor {
    Default,
    Pointer,
    NotAllowed,
}

/// What the page shows its document in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ViewMode {
    Writing,
    Source,
}

impl ViewMode {
    /// The mode the view switch switches to.
    fn next(self) -> Self {
        match self {
            ViewMode::Writing => ViewMode::Source,
            ViewMode::Source => ViewMode::Writing,
        }
    }

    /// The view switch's text in a mode: the name of the mode it switches
    /// to.
    fn switch_text(self) -> &'static str {
        match self.next() {
            ViewMode::Writing => "Writing View",
            ViewMode::Source => "Source View",
        }
    }
}

/// Something a click on a bar asks for.
#[derive(Clone, Debug, PartialEq)]
enum Action {
    NewFile,
    OpenFile,
    SaveFile,
    ToggleStyleEditor,
    ShowScripts,
    ToggleView,
    SelectTab(String),
    CloseTab(String),
    MoveTab(String, usize),
    /// Shows the context menu of a tab with a file path, or none, at a
    /// point of the tab bar.
    TabMenu(Option<String>, f64, f64),
}

/// What the pointer did on a bar, at a point of the bar in CSS pixels: it
/// moved, its left button was pressed or released, a context menu was
/// asked for, it left the bar, it was taken away from the bar mid-press, or
/// it scrolled the bar sideways by some CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Pointer {
    Move(f64, f64),
    Down(f64, f64),
    Up(f64, f64),
    Menu(f64, f64),
    Leave,
    #[cfg_attr(
        all(target_os = "macos", not(feature = "test-hooks")),
        allow(dead_code)
    )]
    Cancel,
    Scroll(f64),
}

/// A tooltip to show: its text, where it goes in the coordinates of the bar
/// it belongs to, how opaque it is, and whether it is a file button's,
/// drawn dark, or a tab's, drawn as the system draws a tooltip.
#[cfg(windows)]
#[derive(Clone, Debug, PartialEq)]
struct Tooltip {
    text: String,
    rect: Rect,
    opacity: f64,
    dark: bool,
}

#[cfg(windows)]
const TOOLTIP_FONT: Font = Font {
    size: 12.0,
    medium: false,
};

/// The size a tooltip for some text has.
#[cfg(windows)]
fn tooltip_size(measure: &dyn Measure, text: &str) -> (f64, f64) {
    ((measure.text_width(text, TOOLTIP_FONT) + 16.0).ceil(), 27.0)
}

/// Paints a tooltip into a box its own size.
#[cfg(windows)]
fn paint_tooltip(canvas: &mut dyn Canvas, tooltip: &Tooltip) {
    let rect = Rect::new(0.0, 0.0, tooltip.rect.width, tooltip.rect.height);
    if tooltip.dark {
        canvas.rect(rect, TEXT);
        canvas.text(&tooltip.text, TOOLTIP_FONT, rect, Align::Center, BACKGROUND);
    } else {
        canvas.rect(rect, Color::hex(0x767676));
        canvas.rect(
            Rect::new(1.0, 1.0, rect.width - 2.0, rect.height - 2.0),
            BACKGROUND,
        );
        canvas.text(&tooltip.text, TOOLTIP_FONT, rect, Align::Center, TEXT);
    }
}

/// The buttons of the top row, from left to right.
const TOP_BUTTONS: usize = 6;

/// How many of the top row's buttons, counted from the left, are the file
/// buttons: New, Open and Save.
const FILE_BUTTONS: usize = 3;

/// Where the Allow Scripts button, the Edit Style button and the view
/// switch are among the buttons.
const ALLOW_SCRIPTS: usize = 3;
const EDIT_STYLE: usize = 4;
const VIEW_SWITCH: usize = 5;

/// The labels of the file buttons, which their tooltips show.
const FILE_LABELS: [&str; FILE_BUTTONS] = ["New File", "Open File", "Save File"];

/// The names the test hooks give the buttons.
#[cfg(feature = "test-hooks")]
const TOP_BUTTON_NAMES: [&str; TOP_BUTTONS] = [
    "file-new",
    "file-open",
    "file-save",
    "allow-scripts",
    "edit-style",
    "view-switch",
];

/// The top row. The Allow Scripts button is in it while the app's settings
/// allow scripts.
struct TopRow {
    view_mode: ViewMode,
    scripts_allowed: bool,
    width: f64,
    minimum: f64,
    rects: [Rect; TOP_BUTTONS],
    hovered: Option<usize>,
    pressed: Option<usize>,
    hover: [Transition; FILE_BUTTONS],
    press: [Transition; FILE_BUTTONS],
    tip: [Transition; FILE_BUTTONS],
}

impl TopRow {
    fn new() -> Self {
        TopRow {
            view_mode: ViewMode::Writing,
            scripts_allowed: false,
            width: 0.0,
            minimum: 0.0,
            rects: [Rect::default(); TOP_BUTTONS],
            hovered: None,
            pressed: None,
            hover: [Transition::at(0.0); FILE_BUTTONS],
            press: [Transition::at(0.0); FILE_BUTTONS],
            tip: [Transition::at(0.0); FILE_BUTTONS],
        }
    }

    /// Whether a button is in the row: the Allow Scripts button only while
    /// the app's settings allow scripts.
    fn shown(&self, button: usize) -> bool {
        button != ALLOW_SCRIPTS || self.scripts_allowed
    }

    /// Whether a button can be clicked: the Edit Style button only in
    /// writing view.
    fn enabled(&self, button: usize) -> bool {
        button != EDIT_STYLE || self.view_mode == ViewMode::Writing
    }

    /// The text of the Allow Scripts button, the Edit Style button or the
    /// view switch.
    fn text(&self, button: usize) -> &'static str {
        match button {
            ALLOW_SCRIPTS => "Allow Scripts",
            EDIT_STYLE => "Edit Style",
            _ => self.view_mode.switch_text(),
        }
    }

    /// Lays the row out at a width: the file buttons from the left, and the
    /// Allow Scripts button, when it is in the row, the Edit Style button
    /// and the view switch at the right. The narrowest the row can be is
    /// with every button in it and the view switch at its wider text.
    fn layout(&mut self, width: f64, measure: &dyn Measure) {
        let button_width = |text: &str| measure.text_width(text, BUTTON_FONT) + 18.0;
        let switch = button_width(self.text(VIEW_SWITCH));
        let style = button_width(self.text(EDIT_STYLE));
        let scripts = if self.shown(ALLOW_SCRIPTS) {
            button_width(self.text(ALLOW_SCRIPTS)) + 4.0
        } else {
            0.0
        };
        let switch_x = width - 16.0 - switch;
        let style_x = switch_x - 4.0 - style;
        self.width = width;
        self.rects = [
            Rect::new(16.0, 8.0, 36.0, 32.0),
            Rect::new(56.0, 8.0, 36.0, 32.0),
            Rect::new(96.0, 8.0, 36.0, 32.0),
            if scripts > 0.0 {
                Rect::new(style_x - scripts, 8.0, scripts - 4.0, 32.0)
            } else {
                Rect::default()
            },
            Rect::new(style_x, 8.0, style, 32.0),
            Rect::new(switch_x, 8.0, switch, 32.0),
        ];
        let widest_switch = button_width("Writing View").max(button_width("Source View"));
        self.minimum = (16.0 + 116.0 + scripts + style + 4.0 + widest_switch + 16.0).ceil();
    }

    fn button_at(&self, x: f64, y: f64) -> Option<usize> {
        self.rects.iter().position(|rect| rect.contains(x, y))
    }

    fn set_hovered(&mut self, hovered: Option<usize>, now: f64) {
        self.hovered = hovered;
        for button in 0..FILE_BUTTONS {
            let on = if hovered == Some(button) { 1.0 } else { 0.0 };
            self.hover[button].go(on, now, NORMAL);
            self.tip[button].go(on, now, NORMAL);
        }
    }

    fn release(&mut self, now: f64) -> Option<usize> {
        let pressed = self.pressed.take()?;
        if pressed < FILE_BUTTONS {
            self.press[pressed].go(0.0, now, NORMAL);
        }
        Some(pressed)
    }

    /// Takes what the pointer did on the row. A press and a release on the
    /// same button click it.
    fn pointer(&mut self, event: Pointer, now: f64) -> Vec<Action> {
        match event {
            Pointer::Move(x, y) => self.set_hovered(self.button_at(x, y), now),
            Pointer::Down(x, y) => {
                let button = self.button_at(x, y);
                self.set_hovered(button, now);
                self.pressed = button.filter(|button| self.enabled(*button));
                if let Some(pressed) = self.pressed.filter(|pressed| *pressed < FILE_BUTTONS) {
                    self.press[pressed].go(1.0, now, NORMAL);
                }
            }
            Pointer::Up(x, y) => {
                let pressed = self.release(now);
                if pressed.is_some() && pressed == self.button_at(x, y) {
                    return pressed
                        .map(|button| self.click(button))
                        .into_iter()
                        .collect();
                }
            }
            Pointer::Leave => self.set_hovered(None, now),
            Pointer::Cancel => {
                self.release(now);
            }
            Pointer::Menu(..) | Pointer::Scroll(_) => {}
        }
        Vec::new()
    }

    /// What clicking a button asks for.
    fn click(&self, button: usize) -> Action {
        match button {
            0 => Action::NewFile,
            1 => Action::OpenFile,
            2 => Action::SaveFile,
            ALLOW_SCRIPTS => Action::ShowScripts,
            EDIT_STYLE => Action::ToggleStyleEditor,
            _ => Action::ToggleView,
        }
    }

    /// The pointer shape over a point of the row.
    fn cursor(&self, x: f64, y: f64) -> Cursor {
        match self.button_at(x, y) {
            Some(button) if !self.enabled(button) => Cursor::NotAllowed,
            Some(_) => Cursor::Pointer,
            None => Cursor::Default,
        }
    }

    /// Whether anything in the row is still changing.
    fn animating(&self, now: f64) -> bool {
        self.hover
            .iter()
            .chain(&self.press)
            .chain(&self.tip)
            .any(|transition| transition.running(now))
    }

    /// The tooltip of the file button the pointer is on, or of the one
    /// whose tooltip is still fading out, below the button.
    #[cfg(windows)]
    fn tooltip(&self, measure: &dyn Measure, now: f64) -> Option<Tooltip> {
        (0..FILE_BUTTONS).find_map(|button| {
            let opacity = self.tip[button].value(now);
            if opacity <= 0.0 {
                return None;
            }
            let rect = self.rects[button];
            let (width, height) = tooltip_size(measure, FILE_LABELS[button]);
            Some(Tooltip {
                text: FILE_LABELS[button].to_string(),
                rect: Rect::new(
                    rect.x + rect.width / 2.0 - width / 2.0,
                    rect.y + rect.height + 4.0,
                    width,
                    height,
                ),
                opacity,
                dark: true,
            })
        })
    }

    /// The text of the tooltip for a point of the row, where the system
    /// shows the tooltips.
    #[cfg(not(windows))]
    fn tooltip_text(&self, x: f64, y: f64) -> Option<String> {
        self.button_at(x, y)
            .filter(|button| *button < FILE_BUTTONS)
            .map(|button| FILE_LABELS[button].to_string())
    }

    /// Paints the row.
    fn paint(&self, canvas: &mut dyn Canvas, now: f64) {
        canvas.rect(
            Rect::new(0.0, 0.0, self.width, TOP_ROW_HEIGHT - 1.0),
            BACKGROUND,
        );
        canvas.rect(
            Rect::new(0.0, TOP_ROW_HEIGHT - 1.0, self.width, 1.0),
            BORDER,
        );
        for button in 0..FILE_BUTTONS {
            self.paint_file_button(canvas, button, now);
        }
        for button in [ALLOW_SCRIPTS, EDIT_STYLE, VIEW_SWITCH] {
            if self.shown(button) {
                self.paint_text_button(canvas, button);
            }
        }
    }

    fn paint_file_button(&self, canvas: &mut dyn Canvas, button: usize, now: f64) {
        let rect = self.rects[button];
        let hover = self.hover[button].value(now);
        let press = self.press[button].value(now);
        if hover > 0.0 || press > 0.0 {
            let fill = BACKGROUND
                .toward(BACKGROUND_SECONDARY, hover)
                .toward(BORDER, press);
            paint_bordered(canvas, rect, BACKGROUND.toward(BORDER, hover), fill);
        }
        let scale = 18.0 / 24.0;
        let left = rect.x + (rect.width - 18.0) / 2.0;
        let top = rect.y + (rect.height - 18.0) / 2.0;
        for outline in &ICON_OUTLINES[button] {
            canvas.stroke(&placed(outline, left, top, scale), 2.0 * scale, ICON);
        }
    }

    fn paint_text_button(&self, canvas: &mut dyn Canvas, button: usize) {
        let enabled = self.enabled(button);
        let shown = |color: Color| {
            if enabled {
                color
            } else {
                BACKGROUND.toward(color, 0.5)
            }
        };
        let fill = if enabled && self.hovered == Some(button) {
            BACKGROUND_SECONDARY
        } else {
            BACKGROUND
        };
        let rect = self.rects[button];
        paint_bordered(canvas, rect, shown(BORDER), fill);
        canvas.text(
            self.text(button),
            BUTTON_FONT,
            rect,
            Align::Center,
            shown(TEXT),
        );
    }

    /// What the row shows, for the test hooks.
    #[cfg(feature = "test-hooks")]
    fn describe(&self) -> Value {
        let buttons: Vec<Value> = (0..TOP_BUTTONS)
            .filter(|button| self.shown(*button))
            .map(|button| {
                let file = button < FILE_BUTTONS;
                json!({
                    "id": TOP_BUTTON_NAMES[button],
                    "label": file.then(|| FILE_LABELS[button]),
                    "icon": file.then(|| ICON_OUTLINES[button].len()),
                    "text": (!file).then(|| self.text(button)),
                    "enabled": self.enabled(button),
                    "rect": self.rects[button].describe(),
                })
            })
            .collect();
        json!({ "width": self.width, "height": TOP_ROW_HEIGHT, "buttons": buttons })
    }
}

/// Paints a box with corners rounded by 4 pixels, a 1 pixel border and a
/// fill.
fn paint_bordered(canvas: &mut dyn Canvas, rect: Rect, border: Color, fill: Color) {
    canvas.fill(&rounded_rect(rect, [4.0; 4]), border);
    let inner = Rect::new(
        rect.x + 1.0,
        rect.y + 1.0,
        rect.width - 2.0,
        rect.height - 2.0,
    );
    canvas.fill(&rounded_rect(inner, [3.0; 4]), fill);
}

/// A tab for an open document.
#[derive(Clone, Debug, PartialEq)]
pub struct Tab {
    id: String,
    label: String,
    file_path: Option<String>,
    modified: bool,
    active: bool,
}

impl Tab {
    /// A tab for a document: its tab id, its label, its file, whether it has
    /// unsaved changes, and whether it is the active tab.
    pub fn new(
        id: String,
        label: String,
        file_path: Option<String>,
        modified: bool,
        active: bool,
    ) -> Self {
        Tab {
            id,
            label,
            file_path,
            modified,
            active,
        }
    }

    /// What the tab's tooltip shows: its file's full path.
    fn title(&self) -> &str {
        self.file_path.as_deref().unwrap_or("Untitled")
    }
}

/// How far, in CSS pixels, a pressed tab is moved sideways before it is
/// dragged instead of clicked.
const DRAG_DISTANCE: f64 = 4.0;

/// The widest a tab may be.
const TAB_MAX_WIDTH: f64 = 200.0;

/// Where a tab's box is from top to bottom in the tab bar.
const TAB_TOP: f64 = 2.5;
const TAB_HEIGHT: f64 = 28.0;

/// How long, in seconds, the pointer rests on a tab before the tab's
/// tooltip shows.
#[cfg(windows)]
const TITLE_DELAY: f64 = 0.6;

/// A tab being pressed and dragged: the tab, where the press was, whether
/// it has moved far enough to be a drag, its slot and the slot it would be
/// put in, how far it has moved, the slots' left edges and widths as they
/// were when the drag started, and once released, when it started gliding
/// into its slot.
#[derive(Clone, Debug)]
struct Drag {
    tab_id: String,
    start_x: f64,
    moved: bool,
    from: usize,
    target: usize,
    dx: Transition,
    slots: Vec<(f64, f64)>,
    settling: Option<f64>,
}

/// Where a tab is laid out, with its label and its close button.
#[derive(Clone, Copy, Debug, Default)]
struct TabBox {
    rect: Rect,
    label: Rect,
    close: Rect,
}

/// How a tab is drawn as the pointer comes and goes: how far the tab is
/// lit, how far its close button shows and is lit, and how far a drag has
/// slid the tab aside.
#[derive(Clone, Copy, Debug)]
struct TabLook {
    hover: Transition,
    close: Transition,
    close_hover: Transition,
    shift: Transition,
}

/// The tab bar.
struct TabStrip {
    tabs: Vec<Tab>,
    width: f64,
    scroll: f64,
    boxes: Vec<TabBox>,
    looks: HashMap<String, TabLook>,
    hovered: Option<String>,
    on_close: bool,
    #[cfg_attr(not(windows), allow(dead_code))]
    rested_since: f64,
    #[cfg_attr(not(windows), allow(dead_code))]
    pointer: (f64, f64),
    pressed_close: Option<String>,
    drag: Option<Drag>,
}

impl TabStrip {
    fn new() -> Self {
        TabStrip {
            tabs: Vec::new(),
            width: 0.0,
            scroll: 0.0,
            boxes: Vec::new(),
            looks: HashMap::new(),
            hovered: None,
            on_close: false,
            rested_since: f64::INFINITY,
            pointer: (0.0, 0.0),
            pressed_close: None,
            drag: None,
        }
    }

    /// Takes the documents' tabs, in order, and drops a drag whose
    /// tabs have changed.
    fn set_tabs(&mut self, tabs: Vec<Tab>, now: f64) {
        self.tabs = tabs;
        let kept = self.drag.as_ref().is_none_or(|drag| {
            !drag.moved
                || (self.tabs.len() == drag.slots.len()
                    && self.tabs.get(drag.from).map(|tab| &tab.id) == Some(&drag.tab_id))
        });
        if !kept {
            self.drag = None;
            self.stop_sliding();
        }
        self.looks
            .retain(|id, _| self.tabs.iter().any(|tab| &tab.id == id));
        if !self
            .tabs
            .iter()
            .any(|tab| Some(&tab.id) == self.hovered.as_ref())
        {
            self.hovered = None;
        }
        self.light(now);
    }

    /// Lights the tab the pointer is on and shows the close button of that
    /// tab and of the active tab.
    fn light(&mut self, now: f64) {
        for tab in &self.tabs {
            let hovered = self.hovered.as_ref() == Some(&tab.id);
            let shows_close = if hovered || tab.active { 1.0 } else { 0.0 };
            let look = self.looks.entry(tab.id.clone()).or_insert(TabLook {
                hover: Transition::at(0.0),
                close: Transition::at(shows_close),
                close_hover: Transition::at(0.0),
                shift: Transition::at(0.0),
            });
            look.hover.go(if hovered { 1.0 } else { 0.0 }, now, FAST);
            look.close.go(shows_close, now, FAST);
            look.close_hover
                .go(if hovered && self.on_close { 1.0 } else { 0.0 }, now, FAST);
        }
    }

    fn stop_sliding(&mut self) {
        for look in self.looks.values_mut() {
            look.shift.jump(0.0);
        }
    }

    /// Lays the tabs out from the left, each as wide as its label needs
    /// and no wider than `TAB_MAX_WIDTH`.
    fn layout(&mut self, width: f64, measure: &dyn Measure) {
        self.width = width;
        self.boxes.clear();
        let mut x = 4.0;
        for tab in &self.tabs {
            let font = if tab.active {
                ACTIVE_TAB_FONT
            } else {
                TAB_FONT
            };
            let dot = if tab.modified { 10.0 } else { 0.0 };
            let beside_label = 2.0 + 16.0 + dot + 4.0 + 16.0;
            let natural = (beside_label + measure.text_width(&tab.label, font)).ceil();
            let tab_width = natural.min(TAB_MAX_WIDTH);
            let label_x = x + 9.0 + dot;
            let label_width = tab_width - beside_label;
            self.boxes.push(TabBox {
                rect: Rect::new(x, TAB_TOP, tab_width, TAB_HEIGHT),
                label: Rect::new(label_x, TAB_TOP + 1.0, label_width, TAB_HEIGHT - 2.0),
                close: Rect::new(label_x + label_width + 4.0, TAB_TOP + 6.0, 16.0, 16.0),
            });
            x += tab_width;
        }
        self.scroll = self.scroll.clamp(0.0, (x + 4.0 - width).max(0.0));
    }

    fn dragging(&self) -> bool {
        self.drag.as_ref().is_some_and(|drag| drag.moved)
    }

    /// Where a tab is drawn now: where it is laid out, scrolled, and moved
    /// by a drag.
    fn drawn_box(&self, index: usize, now: f64) -> Option<TabBox> {
        let laid_out = self.boxes.get(index)?;
        let tab = self.tabs.get(index)?;
        let dragged = self
            .drag
            .as_ref()
            .filter(|drag| drag.moved && drag.from == index);
        let moved = match dragged {
            Some(drag) => drag.dx.value(now),
            None => self
                .looks
                .get(&tab.id)
                .map_or(0.0, |look| look.shift.value(now)),
        };
        let offset = moved - self.scroll;
        Some(TabBox {
            rect: laid_out.rect.moved(offset),
            label: laid_out.label.moved(offset),
            close: laid_out.close.moved(offset),
        })
    }

    /// The order the tabs are painted in: the dragged tab last, above the
    /// others.
    fn paint_order(&self) -> Vec<usize> {
        let dragged = self
            .drag
            .as_ref()
            .filter(|drag| drag.moved)
            .map(|drag| drag.from);
        let mut order: Vec<usize> = (0..self.tabs.len())
            .filter(|index| Some(*index) != dragged)
            .collect();
        order.extend(dragged);
        order
    }

    /// The tab at a point of the bar, and whether the point is on its
    /// close button.
    fn tab_at(&self, x: f64, y: f64, now: f64) -> Option<(usize, bool)> {
        self.paint_order().into_iter().rev().find_map(|index| {
            let drawn = self.drawn_box(index, now)?;
            drawn
                .rect
                .contains(x, y)
                .then(|| (index, drawn.close.contains(x, y)))
        })
    }

    fn set_hovered(&mut self, hit: Option<(usize, bool)>, now: f64) {
        let id = hit.and_then(|(index, _)| self.tabs.get(index).map(|tab| tab.id.clone()));
        if id != self.hovered {
            self.rested_since = if id.is_some() { now } else { f64::INFINITY };
        }
        self.hovered = id;
        self.on_close = hit.is_some_and(|(_, on_close)| on_close);
        self.light(now);
    }

    /// Takes what the pointer did on the bar.
    ///
    /// A press on a tab, outside its close button, selects the tab and is
    /// remembered as the tab a drag would move, after first putting a tab
    /// that is still gliding into place where it was released. A pressed
    /// tab is dragged once it has moved sideways by `DRAG_DISTANCE`, and
    /// then moves with the pointer, kept within the tabs. A release ends
    /// the press, wherever it is: a press and a release on the same close
    /// button close its tab, and a dragged tab glides into the slot it is
    /// put in.
    fn pointer(&mut self, event: Pointer, now: f64) -> Vec<Action> {
        match event {
            Pointer::Move(x, y) => {
                self.pointer = (x, y);
                if !self.dragging() {
                    let hit = self.tab_at(x, y, now);
                    self.set_hovered(hit, now);
                }
                self.drag_to(x, now);
                Vec::new()
            }
            Pointer::Down(x, y) => {
                let mut actions = self.finish_drag();
                let hit = self.tab_at(x, y, now);
                self.set_hovered(hit, now);
                self.rested_since = f64::INFINITY;
                self.pressed_close = None;
                self.drag = None;
                let Some((index, on_close)) = hit else {
                    return actions;
                };
                let id = self.tabs[index].id.clone();
                if on_close {
                    self.pressed_close = Some(id);
                    return actions;
                }
                self.drag = Some(Drag {
                    tab_id: id.clone(),
                    start_x: x,
                    moved: false,
                    from: index,
                    target: index,
                    dx: Transition::at(0.0),
                    slots: Vec::new(),
                    settling: None,
                });
                if !self.tabs[index].active {
                    actions.push(Action::SelectTab(id));
                }
                actions
            }
            Pointer::Up(x, y) => {
                let mut actions = Vec::new();
                if let Some(pressed) = self.pressed_close.take() {
                    let on_it = self.tab_at(x, y, now).is_some_and(|(index, on_close)| {
                        on_close && self.tabs[index].id == pressed
                    });
                    if on_it {
                        actions.push(Action::CloseTab(pressed));
                    }
                }
                self.release_drag(now);
                actions
            }
            Pointer::Menu(x, y) => {
                let mut actions = self.finish_drag();
                self.drag = None;
                self.rested_since = f64::INFINITY;
                if let Some((index, _)) = self.tab_at(x, y, now) {
                    actions.push(Action::TabMenu(self.tabs[index].file_path.clone(), x, y));
                }
                actions
            }
            Pointer::Leave => {
                if !self.dragging() {
                    self.set_hovered(None, now);
                }
                Vec::new()
            }
            Pointer::Cancel => {
                self.pressed_close = None;
                if self
                    .drag
                    .as_ref()
                    .is_some_and(|drag| drag.settling.is_none())
                {
                    self.drag = None;
                    self.stop_sliding();
                }
                Vec::new()
            }
            Pointer::Scroll(dx) => {
                let end = self
                    .boxes
                    .last()
                    .map_or(0.0, |last| last.rect.x + last.rect.width + 4.0);
                self.scroll = (self.scroll + dx).clamp(0.0, (end - self.width).max(0.0));
                Vec::new()
            }
        }
    }

    /// Moves a pressed tab with the pointer, and works out the slot it
    /// would be put in: the slot of the tab its middle is over.
    fn drag_to(&mut self, x: f64, now: f64) {
        let Some(mut drag) = self.drag.take() else {
            return;
        };
        if drag.settling.is_some() || (!drag.moved && (x - drag.start_x).abs() < DRAG_DISTANCE) {
            self.drag = Some(drag);
            return;
        }
        if !drag.moved {
            let Some(from) = self.tabs.iter().position(|tab| tab.id == drag.tab_id) else {
                return;
            };
            drag.from = from;
            drag.slots = self
                .boxes
                .iter()
                .map(|laid_out| (laid_out.rect.x, laid_out.rect.width))
                .collect();
            drag.moved = true;
        }
        let slots = &drag.slots;
        let (first, last, own) = (slots[0], slots[slots.len() - 1], slots[drag.from]);
        let dx = (x - drag.start_x)
            .max(first.0 - own.0)
            .min(last.0 + last.1 - (own.0 + own.1));
        let middle = own.0 + own.1 / 2.0 + dx;
        let mut target = drag.from;
        while target + 1 < slots.len() && middle > slots[target + 1].0 {
            target += 1;
        }
        while target > 0 && middle < slots[target - 1].0 + slots[target - 1].1 {
            target -= 1;
        }
        drag.dx.jump(dx);
        drag.target = target;
        self.drag = Some(drag);
        self.slide(now);
    }

    /// Slides every tab between the dragged tab's own slot and the slot it
    /// would be put in over by the dragged tab's width, to make room.
    fn slide(&mut self, now: f64) {
        let Some(drag) = self.drag.as_ref().filter(|drag| drag.moved) else {
            return;
        };
        let (from, target) = (drag.from, drag.target);
        let width = drag.slots[from].1;
        for (index, tab) in self.tabs.iter().enumerate() {
            let shift = if index > from && index <= target {
                -width
            } else if index < from && index >= target {
                width
            } else {
                0.0
            };
            if let Some(look) = self.looks.get_mut(&tab.id) {
                look.shift.go(shift, now, NORMAL);
            }
        }
    }

    /// Ends a press on a tab: one that became a drag has the tab glide into
    /// the slot it is put in, where `tick` puts it once it has.
    fn release_drag(&mut self, now: f64) {
        let Some(mut drag) = self.drag.take() else {
            return;
        };
        if drag.settling.is_some() {
            self.drag = Some(drag);
            return;
        }
        if !drag.moved {
            return;
        }
        let (from, target) = (drag.from, drag.target);
        let slots = &drag.slots;
        let to = if target > from {
            slots[target].0 + slots[target].1 - (slots[from].0 + slots[from].1)
        } else {
            slots[target].0 - slots[from].0
        };
        drag.dx.go(to, now, NORMAL);
        drag.settling = Some(now);
        self.drag = Some(drag);
    }

    /// Puts a tab that was released after a drag in the slot it glided to.
    fn finish_drag(&mut self) -> Vec<Action> {
        if self
            .drag
            .as_ref()
            .is_none_or(|drag| drag.settling.is_none())
        {
            return Vec::new();
        }
        let Some(drag) = self.drag.take() else {
            return Vec::new();
        };
        self.stop_sliding();
        if drag.target == drag.from {
            return Vec::new();
        }
        let tab = self.tabs.remove(drag.from);
        let id = tab.id.clone();
        self.tabs.insert(drag.target, tab);
        vec![Action::MoveTab(id, drag.target)]
    }

    /// Moves time on to `now`: a released tab that has glided into its slot
    /// is put in it.
    fn tick(&mut self, now: f64) -> Vec<Action> {
        let glided = self
            .drag
            .as_ref()
            .and_then(|drag| drag.settling)
            .is_some_and(|start| now >= start + NORMAL);
        if glided {
            self.finish_drag()
        } else {
            Vec::new()
        }
    }

    /// Whether anything in the bar is still changing, or a tooltip is
    /// waiting to show.
    fn animating(&self, now: f64) -> bool {
        #[cfg(windows)]
        let waiting = self.rested_since.is_finite() && now < self.rested_since + TITLE_DELAY;
        #[cfg(not(windows))]
        let waiting = false;
        waiting
            || self
                .drag
                .as_ref()
                .is_some_and(|drag| drag.settling.is_some())
            || self.looks.values().any(|look| {
                [look.hover, look.close, look.close_hover, look.shift]
                    .iter()
                    .any(|transition| transition.running(now))
            })
    }

    /// The pointer shape over a point of the bar.
    fn cursor(&self, x: f64, y: f64, now: f64) -> Cursor {
        if self.tab_at(x, y, now).is_some() {
            Cursor::Pointer
        } else {
            Cursor::Default
        }
    }

    /// The tooltip of the tab the pointer has rested on for `TITLE_DELAY`,
    /// below the pointer.
    #[cfg(windows)]
    fn tooltip(&self, measure: &dyn Measure, now: f64) -> Option<Tooltip> {
        if now < self.rested_since + TITLE_DELAY || self.drag.is_some() {
            return None;
        }
        let id = self.hovered.as_ref()?;
        let tab = self.tabs.iter().find(|tab| &tab.id == id)?;
        let (width, height) = tooltip_size(measure, tab.title());
        Some(Tooltip {
            text: tab.title().to_string(),
            rect: Rect::new(self.pointer.0, self.pointer.1 + 20.0, width, height),
            opacity: 1.0,
            dark: false,
        })
    }

    /// The text of the tooltip for a point of the bar, where the system
    /// shows the tooltips.
    #[cfg(not(windows))]
    fn tooltip_text(&self, x: f64, y: f64, now: f64) -> Option<String> {
        let (index, _) = self.tab_at(x, y, now)?;
        Some(self.tabs[index].title().to_string())
    }

    /// Paints the bar.
    fn paint(&self, canvas: &mut dyn Canvas, now: f64) {
        canvas.rect(Rect::new(0.0, 0.0, self.width, 1.0), BORDER);
        canvas.rect(
            Rect::new(0.0, 1.0, self.width, TAB_BAR_HEIGHT - 1.0),
            BACKGROUND_SECONDARY,
        );
        for index in self.paint_order() {
            if let Some(drawn) = self.drawn_box(index, now) {
                self.paint_tab(canvas, &self.tabs[index], drawn, now);
            }
        }
    }

    fn paint_tab(&self, canvas: &mut dyn Canvas, tab: &Tab, drawn: TabBox, now: f64) {
        let Some(look) = self.looks.get(&tab.id) else {
            return;
        };
        let hover = look.hover.value(now);
        let rect = drawn.rect;
        let (fill, text_color) = if tab.active {
            (BACKGROUND, TEXT)
        } else {
            (
                BACKGROUND_SECONDARY.toward(BACKGROUND, hover),
                TEXT_SECONDARY.toward(TEXT, hover),
            )
        };
        if tab.active {
            canvas.fill(&rounded_rect(rect, [4.0, 4.0, 0.0, 0.0]), BORDER);
            let inner = Rect::new(
                rect.x + 1.0,
                rect.y + 1.0,
                rect.width - 2.0,
                rect.height - 1.0,
            );
            canvas.fill(&rounded_rect(inner, [3.0, 3.0, 0.0, 0.0]), fill);
        } else if hover > 0.0 {
            canvas.fill(&rounded_rect(rect, [4.0, 4.0, 0.0, 0.0]), fill);
        }
        if tab.modified {
            let dot = Rect::new(rect.x + 9.0, rect.y + rect.height / 2.0 - 3.0, 6.0, 6.0);
            canvas.fill(&rounded_rect(dot, [3.0; 4]), TEXT_SECONDARY);
        }
        let font = if tab.active {
            ACTIVE_TAB_FONT
        } else {
            TAB_FONT
        };
        canvas.text(&tab.label, font, drawn.label, Align::Start, text_color);
        let shown = look.close.value(now);
        if shown > 0.0 {
            let lit = look.close_hover.value(now);
            if lit > 0.0 {
                canvas.fill(
                    &rounded_rect(drawn.close, [3.0; 4]),
                    fill.toward(fill.toward(BORDER, lit), shown),
                );
            }
            canvas.text(
                "\u{00d7}",
                CLOSE_FONT,
                drawn.close,
                Align::Center,
                fill.toward(TEXT_SECONDARY.toward(TEXT, lit), shown),
            );
        }
    }

    /// What the bar shows, for the test hooks: each tab as it is drawn
    /// now, with the height of its label's text.
    #[cfg(feature = "test-hooks")]
    fn describe(&self, text_height: f64, now: f64) -> Value {
        let tabs: Vec<Value> = self
            .tabs
            .iter()
            .enumerate()
            .map(|(index, tab)| {
                let drawn = self.drawn_box(index, now).unwrap_or_default();
                json!({
                    "id": tab.id,
                    "label": tab.label,
                    "title": tab.title(),
                    "active": tab.active,
                    "modified": tab.modified,
                    "rect": drawn.rect.describe(),
                    "labelRect": drawn.label.describe(),
                    "closeRect": drawn.close.describe(),
                    "textHeight": text_height,
                })
            })
            .collect();
        json!({ "width": self.width, "height": TAB_BAR_HEIGHT, "tabs": tabs })
    }
}

/// Both bars.
struct Bars {
    top: TopRow,
    tabs: TabStrip,
}

impl Bars {
    /// Lays both bars out at the window's width.
    fn layout(&mut self, width: f64, measure: &dyn Measure) {
        self.top.layout(width, measure);
        self.tabs.layout(width, measure);
    }
}

/// The bars, shared by the page's commands, the platform's host and the
/// test hooks.
static BARS: LazyLock<Mutex<Bars>> = LazyLock::new(|| {
    Mutex::new(Bars {
        top: TopRow::new(),
        tabs: TabStrip::new(),
    })
});

/// Runs `f` with the bars.
fn with<R>(f: impl FnOnce(&mut Bars) -> R) -> R {
    let mut bars = BARS.lock().expect("bars lock");
    f(&mut bars)
}

/// The narrowest the window's content may be for the top row's buttons to
/// fit, in CSS pixels.
pub fn top_row_minimum() -> f64 {
    with(|bars| bars.top.minimum)
}

/// One of the bars.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Which {
    Top,
    Tabs,
}

/// How far below the top of the top row the tab bar is, in CSS pixels, as
/// the host last laid the window out.
static TAB_BAR_TOP: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Records where the host put the tab bar.
fn set_tab_bar_top(top: f64) {
    TAB_BAR_TOP.store(top.to_bits(), std::sync::atomic::Ordering::SeqCst);
}

/// Where the host put the tab bar.
pub fn tab_bar_top() -> f64 {
    f64::from_bits(TAB_BAR_TOP.load(std::sync::atomic::Ordering::SeqCst))
}

/// How far down the main window's content view its title bar reaches, in
/// CSS pixels, as the host last laid the window out: on macOS the content
/// view reaches under the title bar, and on the other platforms the title
/// bar is not part of the client area.
static TITLE_BAR_INSET: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Records how far down the main window's content view its title bar
/// reaches.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn set_title_bar_inset(inset: f64) {
    TITLE_BAR_INSET.store(inset.to_bits(), std::sync::atomic::Ordering::SeqCst);
}

/// How far down the main window's content view its title bar reaches.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn title_bar_inset() -> f64 {
    f64::from_bits(TITLE_BAR_INSET.load(std::sync::atomic::Ordering::SeqCst))
}

/// How far below the top of the window's content area, the part of the
/// window its title bar does not cover, the top of the top row is, in CSS
/// pixels, as the host last laid the window out: below zero, the title bar
/// covers that much of the top row. Only the AppKit host measures it; the
/// other hosts put the top row in the client area, which the title bar is
/// not part of.
static TOP_ROW_OFFSET: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Records how far below the top of the window's content area the host put
/// the top row.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn set_top_row_offset(offset: f64) {
    TOP_ROW_OFFSET.store(offset.to_bits(), std::sync::atomic::Ordering::SeqCst);
}

/// How far below the top of the window's content area the host put the top
/// row.
#[cfg(feature = "test-hooks")]
fn top_row_offset() -> f64 {
    f64::from_bits(TOP_ROW_OFFSET.load(std::sync::atomic::Ordering::SeqCst))
}

/// Does what clicks on the bars asked for: New, Open and the tabs' clicks,
/// close buttons and drags are operations on the documents, the Edit Style
/// button opens or closes the Edit Style window, Save and the view switch
/// are sent to the active document's page as menu actions, and a tab's
/// context menu is shown.
fn run(app: &AppHandle, actions: Vec<Action>) {
    if actions.is_empty() {
        return;
    }
    let Some(window) = crate::active_document_window(app) else {
        return;
    };
    let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
    let send = |action: &str| {
        crate::ipc_handler::emit_menu_action(&window, web_contents.inner(), action, Vec::new());
    };
    for action in actions {
        match action {
            Action::NewFile => crate::documents::run(app, crate::documents::Operation::New),
            Action::OpenFile => {
                let app = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    crate::menu_builder::handle_load(&app);
                });
            }
            Action::SaveFile => send("file:save"),
            Action::ToggleStyleEditor => crate::style_editor::toggle(app),
            Action::ShowScripts => send("scripts:show"),
            Action::ToggleView => send("view:toggle"),
            Action::SelectTab(id) => {
                crate::documents::run(app, crate::documents::Operation::Switch(id))
            }
            Action::CloseTab(id) => {
                crate::documents::run(app, crate::documents::Operation::Close(Some(id)))
            }
            Action::MoveTab(id, index) => {
                crate::documents::run(app, crate::documents::Operation::Move(id, index))
            }
            Action::TabMenu(path, x, y) => {
                crate::menu_builder::show_tab_context_menu(&window, x, y, path.as_deref())
            }
        }
    }
}

/// Hands a bar what the pointer did on it, does what that asks for, and
/// has the bars painted again. Runs on the main thread.
pub fn pointer(app: &AppHandle, which: Which, event: Pointer) {
    let now = now();
    let actions = with(|bars| match which {
        Which::Top => bars.top.pointer(event, now),
        Which::Tabs => bars.tabs.pointer(event, now),
    });
    run(app, actions);
    host::redraw();
}

/// Moves the bars' time on to now, does what that asks for, and returns
/// whether the bars are still changing. Runs on the main thread.
fn tick(app: &AppHandle) -> bool {
    let now = now();
    let actions = with(|bars| bars.tabs.tick(now));
    run(app, actions);
    with(|bars| bars.top.animating(now) || bars.tabs.animating(now))
}

/// Has the tab bar draw the documents' tabs, in order.
pub fn set_tabs(app: &AppHandle, tabs: Vec<Tab>) {
    with(|bars| bars.tabs.set_tabs(tabs, now()));
    let _ = app.run_on_main_thread(host::redraw);
}

/// Has the top row's view switch and Edit Style button follow the view the
/// active document is in.
pub fn set_view_mode(app: &AppHandle, mode: Option<&str>) {
    let mode = if mode == Some("source") {
        ViewMode::Source
    } else {
        ViewMode::Writing
    };
    with(|bars| bars.top.view_mode = mode);
    let _ = app.run_on_main_thread(host::redraw);
}

/// Has the top row hold the Allow Scripts button while the app's settings
/// allow scripts.
pub fn set_scripts(app: &AppHandle, allowed: bool) {
    with(|bars| bars.top.scripts_allowed = allowed);
    let _ = app.run_on_main_thread(host::redraw);
}

/// Puts the bars in the main window, above and below its webview.
pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    host::install(window)
}

/// Tells the host about a document window, which it keeps over the area
/// between the top row and the tab bar while it is visible. Call it on the
/// main thread.
#[cfg_attr(not(feature = "test-hooks"), allow(dead_code))]
pub fn attach(window: &tauri::WebviewWindow) {
    host::attach(window);
}

/// Gives a document window the keyboard focus. Call it on the main thread.
pub fn focus_document(window: &tauri::WebviewWindow) {
    host::focus_document(window);
}

/// Closes the DevTools window docked below the documents on Windows, and
/// returns whether there was one. Call it on the main thread.
#[cfg(windows)]
pub fn close_devtools() -> bool {
    host::close_devtools()
}

/// Shows a document on Linux, where its webview is positioned inside the
/// main window's page area: puts it on top there. Call it on the main
/// thread.
#[cfg(target_os = "linux")]
pub fn show_document(window: &tauri::WebviewWindow) {
    host::show_document(window);
}

/// The size of the page of the visible document, in physical pixels, as the
/// host last laid the window out, on Windows, where the host keeps it. Call
/// it on the main thread.
pub fn page_size() -> Option<(u32, u32)> {
    #[cfg(windows)]
    return host::page_size();
    #[cfg(not(windows))]
    None
}

/// How many times the main window's bars, webview and document windows
/// have been laid out.
static LAYOUTS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// How many times the main window's bars, webview and document windows
/// have been laid out since the app started.
#[cfg_attr(not(feature = "test-hooks"), allow(dead_code))]
pub fn layout_count() -> usize {
    LAYOUTS.load(std::sync::atomic::Ordering::SeqCst)
}

/// Counts a layout of the main window's bars, webview and document windows.
fn count_layout() {
    LAYOUTS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
}

/// What both bars show now, how far below the top of the top row the tab
/// bar is, and how far below the top of the window's content area the top
/// row is, for the test hooks.
#[cfg(feature = "test-hooks")]
pub fn describe() -> Value {
    let now = now();
    let text_height = host::text_height(TAB_FONT);
    with(|bars| {
        json!({
            "top": bars.top.describe(),
            "tabBar": bars.tabs.describe(text_height, now),
            "tabBarTop": tab_bar_top(),
            "topRowOffset": top_row_offset(),
        })
    })
}

/// The drawing areas of the top row and the tab bar in the GTK window, for
/// the input runner's questions about where they are. Call it on the main
/// thread.
#[cfg(all(feature = "test-hooks", target_os = "linux"))]
pub fn bar_areas() -> Option<(gtk::DrawingArea, gtk::DrawingArea)> {
    host::areas()
}

/// The webview of a document window in the GTK main window's page area, and
/// whether it is the document shown there, for the input runner's questions
/// about where a document is. Call it on the main thread.
#[cfg(all(feature = "test-hooks", target_os = "linux"))]
pub fn document_place(window: &tauri::WebviewWindow) -> Option<(gtk::Widget, bool)> {
    host::document_place(window)
}

/// The bars in a Win32 window: each bar is a child window of the main
/// window, painted with GDI, the top row above the webview and the tab bar
/// below it. The main window's procedure is wrapped so that, once the
/// webview has been fitted to the resized window, it is moved between the
/// bars. A tooltip is a popup window of its own, so that it shows over the
/// page.
#[cfg(windows)]
mod host {
    use super::{
        Align, BACKGROUND, Canvas, Color, Cursor, FONT_FAMILIES, Font, Measure, Pointer, Rect,
        Segment, TAB_BAR_HEIGHT, TOP_ROW_HEIGHT, Tooltip, Which,
    };
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicIsize, Ordering};
    use tauri::{AppHandle, Manager};
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
    use windows::Win32::Foundation::{
        COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM,
    };
    use windows::Win32::Graphics::Gdi::{
        BS_SOLID, BeginPaint, BeginPath, BitBlt, CLEARTYPE_QUALITY, COLORONCOLOR, ClientToScreen,
        CloseFigure, CreateCompatibleBitmap, CreateCompatibleDC, CreateFontIndirectW,
        CreateRoundRectRgn, CreateSolidBrush, DT_CENTER, DT_END_ELLIPSIS, DT_LEFT, DT_NOCLIP,
        DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER, DeleteDC, DeleteObject, DrawTextW, EndPaint,
        EndPath, ExtCreatePen, FillPath, FillRect, GetDC, GetTextExtentPoint32W, HALFTONE, HDC,
        HFONT, HGDIOBJ, InvalidateRect, LOGBRUSH, LOGFONTW, LineTo, MoveToEx, PAINTSTRUCT,
        PEN_STYLE, PS_ENDCAP_ROUND, PS_GEOMETRIC, PS_JOIN_ROUND, PS_SOLID, PolyBezierTo, ReleaseDC,
        SRCCOPY, ScreenToClient, SelectObject, SetBkMode, SetBrushOrgEx, SetStretchBltMode,
        SetTextColor, SetWindowRgn, StretchBlt, StrokePath, TRANSPARENT,
    };
    use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook};
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, ReleaseCapture, SetCapture, SetFocus, TME_LEAVE, TRACKMOUSEEVENT,
        TrackMouseEvent, VK_SHIFT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, CreateWindowExW, DefWindowProcW, GWL_STYLE, GWLP_HINSTANCE, GWLP_WNDPROC,
        GetClassNameW, GetClientRect, GetCursorPos, GetWindowLongPtrW, GetWindowTextW, HTCLIENT,
        HWND_TOP, IDC_ARROW, IDC_HAND, IDC_NO, IsWindow, IsWindowVisible, KillTimer, LWA_ALPHA,
        LoadCursorW, PostMessageW, RegisterClassW, SIZE_MINIMIZED, SIZE_RESTORED, SW_HIDE,
        SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SetCursor,
        SetLayeredWindowAttributes, SetParent, SetTimer, SetWindowLongPtrW, SetWindowPos,
        ShowWindow, WINDOW_EX_STYLE, WINDOWPOS, WM_CAPTURECHANGED, WM_CLOSE, WM_ERASEBKGND,
        WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_NCDESTROY,
        WM_PAINT, WM_RBUTTONUP, WM_SETCURSOR, WM_SIZE, WM_TIMER, WM_WINDOWPOSCHANGED,
        WM_WINDOWPOSCHANGING, WNDCLASSW, WNDPROC, WS_CAPTION, WS_CHILD, WS_CLIPSIBLINGS,
        WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_MAXIMIZEBOX,
        WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME, WS_VISIBLE,
    };
    use windows::core::{PCWSTR, w};

    /// The class the bars' windows are made from.
    const BAR_CLASS: PCWSTR = w!("MarkdownEditorBar");

    /// The class the tooltip's window is made from.
    const TIP_CLASS: PCWSTR = w!("MarkdownEditorBarTip");

    /// The message a window gets when the pointer it tracks leaves it.
    const WM_MOUSELEAVE: u32 = 0x02A3;

    /// The id of the timer that moves the bars' transitions on.
    const TIMER_ID: usize = 1;

    /// The event of a window that is destroyed.
    const EVENT_OBJECT_DESTROY: u32 = 0x8001;

    /// The event of a window that is shown.
    const EVENT_OBJECT_SHOW: u32 = 0x8002;

    /// The event of a window whose title changes.
    const EVENT_OBJECT_NAMECHANGE: u32 = 0x800C;

    /// The flag of an event hook whose procedure runs in this program, on
    /// the thread that set the hook.
    const WINEVENT_OUTOFCONTEXT: u32 = 0;

    /// The message the main window gets for an event of one of the
    /// browser's windows: the event, and the window.
    const BROWSER_WINDOW_EVENT: u32 = 0xBD00;

    /// The class of the windows the browser shows as windows of their own.
    const BROWSER_WINDOW_CLASS: &str = "Chrome_WidgetWin_1";

    /// What the title of a DevTools window starts with once the browser is
    /// done setting the window up.
    const DEVTOOLS_TITLE: &str = "DevTools - ";

    /// How many times finer than the window's pixels an outline is drawn,
    /// before it is averaged down to them, which smooths its edges.
    const FINE: i32 = 4;

    /// The windows that make up the bars, the webview they sit beside, the
    /// document windows kept between them, the window the pointer is
    /// tracked in, the tooltip that shows, and the fonts made so far, by
    /// height in pixels and weight.
    struct Host {
        app: AppHandle,
        main: HWND,
        top: HWND,
        tabs: HWND,
        tip: HWND,
        controller: Option<ICoreWebView2Controller>,
        documents: Vec<isize>,
        tracked: Option<isize>,
        shown_tip: Option<Tooltip>,
        fonts: HashMap<(i32, bool), isize>,
    }

    thread_local! {
        static HOST: RefCell<Option<Host>> = const { RefCell::new(None) };
        /// The area between the top row and the tab bar, in the main
        /// window's client pixels, as the last layout gave it.
        static DOCUMENT_AREA: Cell<Option<(i32, i32, i32, i32)>> = const { Cell::new(None) };
        /// The main window's client size the last layout was made for.
        static LAID_OUT_SIZE: Cell<Option<(i32, i32)>> = const { Cell::new(None) };
        /// Each attached document window's own procedure, by handle.
        static DOCUMENT_PROCEDURES: RefCell<HashMap<isize, isize>> =
            RefCell::new(HashMap::new());
        /// The DevTools window docked below the documents.
        static DEVTOOLS: Cell<Option<isize>> = const { Cell::new(None) };
    }

    /// The main window's own procedure, which `main_procedure` wraps.
    static MAIN_PROCEDURE: AtomicIsize = AtomicIsize::new(0);

    /// The main window, for the browser's window events.
    static MAIN_WINDOW: AtomicIsize = AtomicIsize::new(0);

    /// The main window, the top row, the tab bar and the tooltip.
    fn handles() -> Option<(HWND, HWND, HWND, HWND)> {
        HOST.with(|host| {
            host.borrow()
                .as_ref()
                .map(|host| (host.main, host.top, host.tabs, host.tip))
        })
    }

    /// A window's scale: its device pixels per CSS pixel.
    fn scale(hwnd: HWND) -> f64 {
        // Safe: reads a property of a window handle; a stale one gives 0.
        let dpi = unsafe { GetDpiForWindow(hwnd) };
        if dpi == 0 { 1.0 } else { f64::from(dpi) / 96.0 }
    }

    fn color_ref(color: Color) -> COLORREF {
        let byte = |channel: f64| (channel.clamp(0.0, 1.0) * 255.0).round() as u32;
        COLORREF(byte(color.r) | (byte(color.g) << 8) | (byte(color.b) << 16))
    }

    /// The UI font at a height in device pixels, made the first time it is
    /// asked for.
    fn font_handle(height: i32, medium: bool) -> HFONT {
        let made = HOST.with(|host| {
            host.borrow()
                .as_ref()
                .and_then(|host| host.fonts.get(&(height, medium)).copied())
        });
        if let Some(font) = made {
            return HFONT(font as *mut std::ffi::c_void);
        }
        let mut face = [0u16; 32];
        for (slot, unit) in face.iter_mut().zip(FONT_FAMILIES[0].encode_utf16()) {
            *slot = unit;
        }
        let description = LOGFONTW {
            lfHeight: -height,
            lfWeight: if medium { 500 } else { 400 },
            lfQuality: CLEARTYPE_QUALITY,
            lfFaceName: face,
            ..Default::default()
        };
        // Safe: the description outlives the call.
        let font = unsafe { CreateFontIndirectW(&description) };
        HOST.with(|host| {
            if let Some(host) = host.borrow_mut().as_mut() {
                host.fonts.insert((height, medium), font.0 as isize);
            }
        });
        font
    }

    /// A device context to measure and draw text in, at a scale.
    struct Gdi {
        dc: HDC,
        scale: f64,
    }

    impl Gdi {
        /// The size in device pixels of a line of text in a font.
        fn extent(&self, text: &str, font: Font) -> SIZE {
            let wide: Vec<u16> = text.encode_utf16().collect();
            let mut size = SIZE::default();
            let handle = font_handle((font.size * self.scale).round() as i32, font.medium);
            // Safe: the font is selected only for the call that measures
            // with it, and the out-pointer points at a local.
            unsafe {
                let before = SelectObject(self.dc, HGDIOBJ(handle.0));
                let _ = GetTextExtentPoint32W(self.dc, &wide, &mut size);
                SelectObject(self.dc, before);
            }
            size
        }
    }

    impl Measure for Gdi {
        fn text_width(&self, text: &str, font: Font) -> f64 {
            f64::from(self.extent(text, font).cx) / self.scale
        }

        #[cfg(feature = "test-hooks")]
        fn text_height(&self, font: Font) -> f64 {
            f64::from(self.extent("Ag", font).cy) / self.scale
        }
    }

    /// Runs `f` with a measure of text for the bars.
    fn with_measure<R>(f: impl FnOnce(&Gdi) -> R) -> Option<R> {
        let (main, top, ..) = handles()?;
        // Safe: gets and releases the device context of a window of this
        // thread.
        unsafe {
            let dc = GetDC(Some(top));
            let result = f(&Gdi {
                dc,
                scale: scale(main),
            });
            ReleaseDC(Some(top), dc);
            Some(result)
        }
    }

    /// The height of a line of text in a font, in CSS pixels.
    #[cfg(feature = "test-hooks")]
    pub fn text_height(font: Font) -> f64 {
        with_measure(|gdi| gdi.text_height(font)).unwrap_or_default()
    }

    /// Paints into a window's back buffer, which is `width` by `height`
    /// device pixels.
    struct Painter {
        gdi: Gdi,
        width: i32,
        height: i32,
    }

    impl Painter {
        fn pixels(&self, css: f64) -> i32 {
            (css * self.gdi.scale).round() as i32
        }

        /// Fills or strokes an outline with smooth edges: the part of the
        /// back buffer it covers is copied `FINE` times larger, the outline
        /// is drawn on that copy, and the copy is averaged back down.
        fn smooth(&self, path: &[Segment], color: Color, stroke: Option<f64>) {
            let mut points = Vec::new();
            for segment in path {
                match *segment {
                    Segment::MoveTo(x, y) | Segment::LineTo(x, y) => points.push((x, y)),
                    Segment::CubicTo(x1, y1, x2, y2, x3, y3) => {
                        points.extend([(x1, y1), (x2, y2), (x3, y3)])
                    }
                    Segment::Close => {}
                }
            }
            if points.is_empty() {
                return;
            }
            let scale = self.gdi.scale;
            let reach = stroke.unwrap_or(0.0) / 2.0;
            let least = |pick: fn(&(f64, f64)) -> f64| {
                points.iter().map(pick).fold(f64::INFINITY, f64::min)
            };
            let most = |pick: fn(&(f64, f64)) -> f64| {
                points.iter().map(pick).fold(f64::NEG_INFINITY, f64::max)
            };
            let left = ((((least(|p| p.0) - reach) * scale).floor() as i32) - 1).max(0);
            let top = ((((least(|p| p.1) - reach) * scale).floor() as i32) - 1).max(0);
            let right = ((((most(|p| p.0) + reach) * scale).ceil() as i32) + 1).min(self.width);
            let bottom = ((((most(|p| p.1) + reach) * scale).ceil() as i32) + 1).min(self.height);
            let (width, height) = (right - left, bottom - top);
            if width <= 0 || height <= 0 {
                return;
            }
            let fine_scale = scale * f64::from(FINE);
            let at = |x: f64, y: f64| POINT {
                x: (x * fine_scale).round() as i32 - left * FINE,
                y: (y * fine_scale).round() as i32 - top * FINE,
            };
            let back = self.gdi.dc;
            // Safe: every object made here is selected out and deleted
            // before the block ends, and the points outlive their calls.
            unsafe {
                let fine = CreateCompatibleDC(Some(back));
                let bitmap = CreateCompatibleBitmap(back, width * FINE, height * FINE);
                let bitmap_before = SelectObject(fine, HGDIOBJ(bitmap.0));
                SetStretchBltMode(fine, COLORONCOLOR);
                let _ = StretchBlt(
                    fine,
                    0,
                    0,
                    width * FINE,
                    height * FINE,
                    Some(back),
                    left,
                    top,
                    width,
                    height,
                    SRCCOPY,
                );
                let _ = BeginPath(fine);
                for segment in path {
                    match *segment {
                        Segment::MoveTo(x, y) => {
                            let point = at(x, y);
                            let _ = MoveToEx(fine, point.x, point.y, None);
                        }
                        Segment::LineTo(x, y) => {
                            let point = at(x, y);
                            let _ = LineTo(fine, point.x, point.y);
                        }
                        Segment::CubicTo(x1, y1, x2, y2, x3, y3) => {
                            let _ = PolyBezierTo(fine, &[at(x1, y1), at(x2, y2), at(x3, y3)]);
                        }
                        Segment::Close => {
                            let _ = CloseFigure(fine);
                        }
                    }
                }
                let _ = EndPath(fine);
                match stroke {
                    Some(stroke_width) => {
                        let brush = LOGBRUSH {
                            lbStyle: BS_SOLID,
                            lbColor: color_ref(color),
                            lbHatch: 0,
                        };
                        let pen = ExtCreatePen(
                            PEN_STYLE(
                                PS_GEOMETRIC.0 | PS_SOLID.0 | PS_ENDCAP_ROUND.0 | PS_JOIN_ROUND.0,
                            ),
                            ((stroke_width * fine_scale).round() as u32).max(1),
                            &brush,
                            None,
                        );
                        let before = SelectObject(fine, HGDIOBJ(pen.0));
                        let _ = StrokePath(fine);
                        SelectObject(fine, before);
                        let _ = DeleteObject(HGDIOBJ(pen.0));
                    }
                    None => {
                        let brush = CreateSolidBrush(color_ref(color));
                        let before = SelectObject(fine, HGDIOBJ(brush.0));
                        let _ = FillPath(fine);
                        SelectObject(fine, before);
                        let _ = DeleteObject(HGDIOBJ(brush.0));
                    }
                }
                SetStretchBltMode(back, HALFTONE);
                let _ = SetBrushOrgEx(back, 0, 0, None);
                let _ = StretchBlt(
                    back,
                    left,
                    top,
                    width,
                    height,
                    Some(fine),
                    0,
                    0,
                    width * FINE,
                    height * FINE,
                    SRCCOPY,
                );
                SelectObject(fine, bitmap_before);
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                let _ = DeleteDC(fine);
            }
        }
    }

    impl Measure for Painter {
        fn text_width(&self, text: &str, font: Font) -> f64 {
            self.gdi.text_width(text, font)
        }

        #[cfg(feature = "test-hooks")]
        fn text_height(&self, font: Font) -> f64 {
            self.gdi.text_height(font)
        }
    }

    impl Canvas for Painter {
        fn rect(&mut self, rect: Rect, color: Color) {
            let area = RECT {
                left: self.pixels(rect.x),
                top: self.pixels(rect.y),
                right: self.pixels(rect.x + rect.width),
                bottom: self.pixels(rect.y + rect.height),
            };
            // Safe: the brush is deleted once the rectangle is filled.
            unsafe {
                let brush = CreateSolidBrush(color_ref(color));
                FillRect(self.gdi.dc, &area, brush);
                let _ = DeleteObject(HGDIOBJ(brush.0));
            }
        }

        fn fill(&mut self, path: &[Segment], color: Color) {
            self.smooth(path, color, None);
        }

        fn stroke(&mut self, path: &[Segment], width: f64, color: Color) {
            self.smooth(path, color, Some(width));
        }

        fn text(&mut self, text: &str, font: Font, rect: Rect, align: Align, color: Color) {
            if rect.width <= 0.0 {
                return;
            }
            let mut wide: Vec<u16> = text.encode_utf16().collect();
            let mut area = RECT {
                left: self.pixels(rect.x),
                top: self.pixels(rect.y),
                right: self.pixels(rect.x + rect.width),
                bottom: self.pixels(rect.y + rect.height),
            };
            let across = match align {
                Align::Start => DT_LEFT,
                Align::Center => DT_CENTER,
            };
            let handle = font_handle((font.size * self.gdi.scale).round() as i32, font.medium);
            let dc = self.gdi.dc;
            // Safe: the font is selected only for the call that draws with
            // it, and the text and the area outlive that call.
            unsafe {
                let before = SelectObject(dc, HGDIOBJ(handle.0));
                SetBkMode(dc, TRANSPARENT);
                SetTextColor(dc, color_ref(color));
                DrawTextW(
                    dc,
                    &mut wide,
                    &mut area,
                    across | DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX | DT_NOCLIP | DT_END_ELLIPSIS,
                );
                SelectObject(dc, before);
            }
        }
    }

    /// Paints a window through a back buffer, with `draw`, which paints in
    /// CSS pixels.
    fn paint_window(hwnd: HWND, draw: impl FnOnce(&mut Painter)) {
        let mut paint = PAINTSTRUCT::default();
        let mut client = RECT::default();
        // Safe: paints a window of this thread between BeginPaint and
        // EndPaint, and deletes the back buffer once it is copied.
        unsafe {
            let window_dc = BeginPaint(hwnd, &mut paint);
            let _ = GetClientRect(hwnd, &mut client);
            let (width, height) = (client.right, client.bottom);
            if width > 0 && height > 0 {
                let back = CreateCompatibleDC(Some(window_dc));
                let bitmap = CreateCompatibleBitmap(window_dc, width, height);
                let before = SelectObject(back, HGDIOBJ(bitmap.0));
                let mut painter = Painter {
                    gdi: Gdi {
                        dc: back,
                        scale: scale(hwnd),
                    },
                    width,
                    height,
                };
                painter.rect(
                    Rect::new(0.0, 0.0, f64::from(width), f64::from(height)),
                    BACKGROUND,
                );
                draw(&mut painter);
                let _ = BitBlt(window_dc, 0, 0, width, height, Some(back), 0, 0, SRCCOPY);
                SelectObject(back, before);
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                let _ = DeleteDC(back);
            }
            let _ = EndPaint(hwnd, &paint);
        }
    }

    /// A Windows error as one of Tauri's.
    fn failed(error: windows::core::Error) -> tauri::Error {
        std::io::Error::other(error).into()
    }

    /// Makes the bars' windows, as children of the main window, and moves
    /// the webview between them, now and whenever the window is resized.
    pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
        let main = window.hwnd()?;
        // Safe: registers window classes whose procedures live as long as
        // the program, makes windows owned by the main window on the
        // thread that owns it, and wraps the main window's procedure in
        // one that calls it.
        unsafe {
            let instance =
                HINSTANCE(GetWindowLongPtrW(main, GWLP_HINSTANCE) as *mut std::ffi::c_void);
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(bar_procedure),
                hInstance: instance,
                lpszClassName: BAR_CLASS,
                ..Default::default()
            });
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(tip_procedure),
                hInstance: instance,
                lpszClassName: TIP_CLASS,
                ..Default::default()
            });
            let bar = || {
                CreateWindowExW(
                    WINDOW_EX_STYLE::default(),
                    BAR_CLASS,
                    PCWSTR::null(),
                    WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                    0,
                    0,
                    0,
                    0,
                    Some(main),
                    None,
                    Some(instance),
                    None,
                )
                .map_err(failed)
            };
            let top = bar()?;
            let tabs = bar()?;
            let tip = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED | WS_EX_TRANSPARENT,
                TIP_CLASS,
                PCWSTR::null(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                Some(main),
                None,
                Some(instance),
                None,
            )
            .map_err(failed)?;
            HOST.with(|host| {
                *host.borrow_mut() = Some(Host {
                    app: window.app_handle().clone(),
                    main,
                    top,
                    tabs,
                    tip,
                    controller: None,
                    documents: Vec::new(),
                    tracked: None,
                    shown_tip: None,
                    fonts: HashMap::new(),
                });
            });
            let wrapper: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT =
                main_procedure;
            let wrapped = SetWindowLongPtrW(main, GWLP_WNDPROC, wrapper as usize as isize);
            MAIN_PROCEDURE.store(wrapped, Ordering::SeqCst);
            MAIN_WINDOW.store(main.0 as isize, Ordering::SeqCst);
        }
        window.with_webview(|webview| {
            let controller = webview.controller();
            watch_browser_windows(&controller);
            HOST.with(|host| {
                if let Some(host) = host.borrow_mut().as_mut() {
                    host.controller = Some(controller);
                }
            });
            layout();
        })?;
        layout();
        Ok(())
    }

    /// Gives a document window, a child window of the main window, the
    /// keyboard focus within the app, as a child window is not brought to
    /// the front on its own.
    pub fn focus_document(window: &tauri::WebviewWindow) {
        if let Ok(hwnd) = window.hwnd() {
            // Safe: gives the focus to a window of this thread.
            unsafe {
                let _ = SetFocus(Some(hwnd));
            }
        }
    }

    /// Has the main window told when the browser that shows the pages
    /// shows or destroys a window, or changes a window's title.
    fn watch_browser_windows(controller: &ICoreWebView2Controller) {
        let mut browser = 0u32;
        // Safe: reads the process id of the browser of a live webview, and
        // hooks its window events with a procedure that lives as long as
        // the program, on the thread that runs the message loop.
        unsafe {
            let Ok(webview) = controller.CoreWebView2() else {
                return;
            };
            if webview.BrowserProcessId(&mut browser).is_err() {
                return;
            }
            for (first, last) in [
                (EVENT_OBJECT_DESTROY, EVENT_OBJECT_SHOW),
                (EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_NAMECHANGE),
            ] {
                SetWinEventHook(
                    first,
                    last,
                    None,
                    Some(browser_window_changed),
                    browser,
                    0,
                    WINEVENT_OUTOFCONTEXT,
                );
            }
        }
    }

    /// Passes an event of one of the browser's windows on to the main
    /// window.
    unsafe extern "system" fn browser_window_changed(
        _hook: HWINEVENTHOOK,
        event: u32,
        window: HWND,
        object: i32,
        child: i32,
        _thread: u32,
        _time: u32,
    ) {
        if object != 0 || child != 0 {
            return;
        }
        let main = HWND(MAIN_WINDOW.load(Ordering::SeqCst) as *mut _);
        // Safe: posts a message to a window of this program.
        unsafe {
            let _ = PostMessageW(
                Some(main),
                BROWSER_WINDOW_EVENT,
                WPARAM(event as usize),
                LPARAM(window.0 as isize),
            );
        }
    }

    /// Whether a window is a DevTools window that the browser shows as a
    /// window of its own.
    fn is_loose_devtools(window: HWND) -> bool {
        let mut class = [0u16; 64];
        let mut title = [0u16; 16];
        // Safe: reads the style, class and title of a window; the buffers
        // outlive the calls.
        let (style, class_length, title_length) = unsafe {
            (
                GetWindowLongPtrW(window, GWL_STYLE) as u32,
                GetClassNameW(window, &mut class).max(0) as usize,
                GetWindowTextW(window, &mut title).max(0) as usize,
            )
        };
        style & WS_CHILD.0 == 0
            && style & WS_VISIBLE.0 != 0
            && String::from_utf16_lossy(&class[..class_length]) == BROWSER_WINDOW_CLASS
            && String::from_utf16_lossy(&title[..title_length]).starts_with(DEVTOOLS_TITLE)
    }

    /// The DevTools window docked below the documents, if it is still
    /// there.
    fn docked_devtools() -> Option<HWND> {
        let window = HWND(DEVTOOLS.with(Cell::get)? as *mut _);
        // Safe: asks whether a handle is still a window.
        if unsafe { IsWindow(Some(window)) }.as_bool() {
            Some(window)
        } else {
            DEVTOOLS.with(|devtools| devtools.set(None));
            None
        }
    }

    /// An event of one of the browser's windows: a DevTools window shown
    /// as a window of its own becomes a child window of the main window,
    /// below the documents, which get the area back when it is destroyed.
    fn browser_window_event(event: u32, window: HWND) {
        let docked = DEVTOOLS.with(Cell::get);
        if event == EVENT_OBJECT_DESTROY {
            if docked == Some(window.0 as isize) {
                DEVTOOLS.with(|devtools| devtools.set(None));
                layout();
            }
            return;
        }
        if docked_devtools().is_some() || !is_loose_devtools(window) {
            return;
        }
        let Some((main, ..)) = handles() else {
            return;
        };
        make_child(window, main);
        DEVTOOLS.with(|devtools| devtools.set(Some(window.0 as isize)));
        layout();
    }

    /// Closes the DevTools window docked below the documents, and returns
    /// whether there was one.
    pub fn close_devtools() -> bool {
        let Some(devtools) = docked_devtools() else {
            return false;
        };
        // Safe: asks a window that is still there to close.
        unsafe {
            let _ = PostMessageW(Some(devtools), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
        true
    }

    /// Makes a window a child window of another, with no frame.
    fn make_child(hwnd: HWND, parent: HWND) {
        // Safe: changes the style and the parent of a window that is
        // there, which the other window then holds as one of its children.
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
            if style & WS_CHILD.0 == 0 {
                let framed = WS_POPUP.0
                    | WS_CAPTION.0
                    | WS_THICKFRAME.0
                    | WS_SYSMENU.0
                    | WS_MINIMIZEBOX.0
                    | WS_MAXIMIZEBOX.0;
                let child = (style & !framed) | WS_CHILD.0 | WS_CLIPSIBLINGS.0;
                SetWindowLongPtrW(hwnd, GWL_STYLE, child as isize);
                let _ = SetParent(hwnd, Some(parent));
            }
        }
    }

    /// Makes a document window a child window of the main window, with no
    /// frame, puts it over the area between the top row and the tab bar that
    /// the last layout gave, and keeps it there while it is visible. Nothing
    /// else is laid out, unless no layout has been made yet.
    pub fn attach(window: &tauri::WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let Some((main, ..)) = handles() else {
            return;
        };
        make_child(hwnd, main);
        // Safe: wraps the procedure of a window of this thread in one that
        // calls it.
        unsafe {
            let key = hwnd.0 as isize;
            if !DOCUMENT_PROCEDURES.with(|procedures| procedures.borrow().contains_key(&key)) {
                let wrapper: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT =
                    document_procedure;
                let own = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, wrapper as usize as isize);
                DOCUMENT_PROCEDURES.with(|procedures| procedures.borrow_mut().insert(key, own));
            }
        }
        HOST.with(|host| {
            if let Some(host) = host.borrow_mut().as_mut() {
                if !host.documents.contains(&(hwnd.0 as isize)) {
                    host.documents.push(hwnd.0 as isize);
                }
            }
        });
        match DOCUMENT_AREA.with(|area| area.get()) {
            // Safe: moves a window of this thread.
            Some((x, y, width, height)) => unsafe {
                let _ = SetWindowPos(hwnd, Some(HWND_TOP), x, y, width, height, SWP_NOACTIVATE);
            },
            None => layout(),
        }
    }

    /// A document window's procedure: whatever moves or sizes the window,
    /// it gets the area between the top row and the tab bar that the last
    /// layout gave, and then its own procedure runs.
    unsafe extern "system" fn document_procedure(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let key = hwnd.0 as isize;
        let own = DOCUMENT_PROCEDURES.with(|procedures| procedures.borrow().get(&key).copied());
        let Some(own) = own else {
            // Safe: the default handling of a message of this window.
            return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) };
        };
        if message == WM_WINDOWPOSCHANGING {
            if let Some((x, y, width, height)) = DOCUMENT_AREA.with(Cell::get) {
                // Safe: for this message the system passes a pointer to
                // the window's new position, which may be changed here.
                let pos = unsafe { &mut *(lparam.0 as *mut WINDOWPOS) };
                pos.x = x;
                pos.y = y;
                pos.cx = width;
                pos.cy = height;
                pos.flags &= !(SWP_NOMOVE | SWP_NOSIZE);
            }
        }
        if message == WM_NCDESTROY {
            DOCUMENT_PROCEDURES.with(|procedures| procedures.borrow_mut().remove(&key));
        }
        // Safe: the stored value is the procedure the window had, which
        // Windows gave as a pointer-sized integer.
        unsafe {
            let wrapped: WNDPROC = std::mem::transmute(own);
            CallWindowProcW(wrapped, hwnd, message, wparam, lparam)
        }
    }

    /// Puts the document windows over the area between the top row and the
    /// tab bar, given in the main window's client pixels, above the main
    /// webview, the hidden ones too, so that a window has its size before it
    /// is shown, and forgets the document windows that are gone.
    fn place_documents(top: i32, width: i32, height: i32) {
        DOCUMENT_AREA.with(|area| area.set(Some((0, top, width, height))));
        HOST.with(|host| {
            let mut host = host.borrow_mut();
            let Some(host) = host.as_mut() else {
                return;
            };
            // Safe: asks whether a handle is still a window.
            host.documents
                .retain(|&hwnd| unsafe { IsWindow(Some(HWND(hwnd as *mut _))) }.as_bool());
            for &hwnd in &host.documents {
                let hwnd = HWND(hwnd as *mut _);
                // Safe: moves a window of this thread that is still there.
                unsafe {
                    let _ =
                        SetWindowPos(hwnd, Some(HWND_TOP), 0, top, width, height, SWP_NOACTIVATE);
                }
            }
        });
    }

    /// The size of the area the document windows have, in the main window's
    /// client pixels, as the last layout gave it.
    pub fn page_size() -> Option<(u32, u32)> {
        DOCUMENT_AREA
            .with(Cell::get)
            .map(|(_, _, width, height)| (width.max(0) as u32, height.max(0) as u32))
    }

    /// Puts the top row at the top of the main window, the tab bar at its
    /// bottom and the webview and the visible document window between them,
    /// and lays the bars out.
    fn layout() {
        let Some((main, top, tabs, _)) = handles() else {
            return;
        };
        super::count_layout();
        let controller = HOST.with(|host| {
            host.borrow()
                .as_ref()
                .and_then(|host| host.controller.clone())
        });
        let scale = scale(main);
        let mut client = RECT::default();
        // Safe: moves windows of this thread, and the webview's
        // controller, which belongs to it too.
        unsafe {
            if GetClientRect(main, &mut client).is_err() {
                return;
            }
            let (width, height) = (client.right, client.bottom);
            LAID_OUT_SIZE.with(|size| size.set(Some((width, height))));
            let top_height = (TOP_ROW_HEIGHT * scale).round() as i32;
            let tab_height = (TAB_BAR_HEIGHT * scale).round() as i32;
            let page_height = (height - top_height - tab_height).max(0);
            let flags = SWP_NOZORDER | SWP_NOACTIVATE;
            let _ = SetWindowPos(top, None, 0, 0, width, top_height, flags);
            let _ = SetWindowPos(
                tabs,
                None,
                0,
                top_height + page_height,
                width,
                tab_height,
                flags,
            );
            if let Some(controller) = controller {
                let mut parent = HWND::default();
                let _ = controller.ParentWindow(&mut parent);
                if parent == main || parent.is_invalid() {
                    let _ = controller.SetBounds(RECT {
                        left: 0,
                        top: top_height,
                        right: width,
                        bottom: top_height + page_height,
                    });
                } else {
                    let _ = SetWindowPos(parent, None, 0, top_height, width, page_height, flags);
                    let _ = controller.SetBounds(RECT {
                        left: 0,
                        top: 0,
                        right: width,
                        bottom: page_height,
                    });
                }
            }
            super::set_tab_bar_top(f64::from(top_height + page_height) / scale);
            let devtools = docked_devtools();
            let devtools_height = devtools.map_or(0, |_| page_height * 2 / 5);
            let document_height = page_height - devtools_height;
            place_documents(top_height, width, document_height);
            if let Some(devtools) = devtools {
                let _ = SetWindowPos(
                    devtools,
                    Some(HWND_TOP),
                    0,
                    top_height + document_height,
                    width,
                    devtools_height,
                    SWP_NOACTIVATE,
                );
            }
        }
        layout_bars();
    }

    /// Lays the bars out at the main window's width.
    fn layout_bars() {
        let Some((main, ..)) = handles() else {
            return;
        };
        let mut client = RECT::default();
        // Safe: reads the size of a window of this thread.
        if unsafe { GetClientRect(main, &mut client) }.is_err() {
            return;
        }
        let width = f64::from(client.right) / scale(main);
        with_measure(|gdi| super::with(|bars| bars.layout(width, gdi)));
    }

    /// Lays the bars out and paints them again, keeps their transitions
    /// moving, and shows or hides the tooltip.
    pub fn redraw() {
        let Some((_, top, tabs, _)) = handles() else {
            return;
        };
        layout_bars();
        // Safe: invalidates and times windows of this thread.
        unsafe {
            let _ = InvalidateRect(Some(top), None, false);
            let _ = InvalidateRect(Some(tabs), None, false);
            SetTimer(Some(top), TIMER_ID, 16, None);
        }
        update_tooltip();
    }

    /// Whether the main window's client size differs from the one the last
    /// layout was made for.
    fn size_changed(main: HWND) -> bool {
        let mut client = RECT::default();
        // Safe: reads the size of a window of this thread.
        if unsafe { GetClientRect(main, &mut client) }.is_err() {
            return false;
        }
        LAID_OUT_SIZE.with(|size| size.get()) != Some((client.right, client.bottom))
    }

    /// The main window's procedure: its own, and then the webview and the
    /// visible document window are put between the bars. Its own fits the
    /// webview to the whole window on a size message, but not on one for a
    /// minimized window, so the size of a restored window is passed on as
    /// that of a minimized one, and the webview gets one size for each
    /// resize. A change of the window's client size lays everything out once.
    /// A move, or a change of the window's place in front of or behind other
    /// windows, lays nothing out.
    unsafe extern "system" fn main_procedure(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if message == BROWSER_WINDOW_EVENT {
            browser_window_event(wparam.0 as u32, HWND(lparam.0 as *mut _));
            return LRESULT(0);
        }
        // Safe: the stored value is the procedure the window had, which
        // Windows gave as a pointer-sized integer.
        let passed = if message == WM_SIZE && wparam.0 == SIZE_RESTORED as usize {
            WPARAM(SIZE_MINIMIZED as usize)
        } else {
            wparam
        };
        let result = unsafe {
            let wrapped: WNDPROC = std::mem::transmute(MAIN_PROCEDURE.load(Ordering::SeqCst));
            CallWindowProcW(wrapped, hwnd, message, passed, lparam)
        };
        if ((message == WM_SIZE && wparam.0 != SIZE_MINIMIZED as usize)
            || message == WM_WINDOWPOSCHANGED)
            && size_changed(hwnd)
        {
            layout();
        }
        result
    }

    /// The point a mouse message gives, in CSS pixels of its window.
    fn point(hwnd: HWND, lparam: LPARAM) -> (f64, f64) {
        let scale = scale(hwnd);
        let x = f64::from((lparam.0 & 0xffff) as u16 as i16);
        let y = f64::from(((lparam.0 >> 16) & 0xffff) as u16 as i16);
        (x / scale, y / scale)
    }

    /// The bars' windows' procedure: paints a bar and hands it the pointer.
    unsafe extern "system" fn bar_procedure(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let known = HOST.with(|host| {
            let host = host.borrow();
            let host = host.as_ref()?;
            let bar = if hwnd == host.top {
                Which::Top
            } else if hwnd == host.tabs {
                Which::Tabs
            } else {
                return None;
            };
            Some((bar, host.app.clone()))
        });
        let Some((bar, app)) = known else {
            // Safe: the default procedure for a window of this thread.
            return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) };
        };
        let send = |event| super::pointer(&app, bar, event);
        match message {
            WM_PAINT => {
                let now = super::now();
                paint_window(hwnd, |painter| {
                    super::with(|bars| match bar {
                        Which::Top => bars.top.paint(painter, now),
                        Which::Tabs => bars.tabs.paint(painter, now),
                    })
                });
            }
            WM_ERASEBKGND => return LRESULT(1),
            WM_MOUSEMOVE => {
                track_leave(hwnd);
                let (x, y) = point(hwnd, lparam);
                send(Pointer::Move(x, y));
            }
            WM_MOUSELEAVE => {
                HOST.with(|host| {
                    if let Some(host) = host.borrow_mut().as_mut() {
                        host.tracked = None;
                    }
                });
                send(Pointer::Leave);
            }
            WM_LBUTTONDOWN => {
                // Safe: captures the pointer for a window of this thread.
                unsafe { SetCapture(hwnd) };
                let (x, y) = point(hwnd, lparam);
                send(Pointer::Down(x, y));
            }
            WM_LBUTTONUP => {
                let (x, y) = point(hwnd, lparam);
                send(Pointer::Up(x, y));
                // Safe: lets the pointer go.
                let _ = unsafe { ReleaseCapture() };
            }
            WM_RBUTTONUP => {
                let (x, y) = point(hwnd, lparam);
                send(Pointer::Menu(x, y));
            }
            WM_CAPTURECHANGED => send(Pointer::Cancel),
            WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
                let notches = f64::from(((wparam.0 >> 16) & 0xffff) as u16 as i16) / 120.0;
                // Safe: reads the thread's key state.
                let shift = unsafe { GetKeyState(i32::from(VK_SHIFT.0)) } < 0;
                if message == WM_MOUSEHWHEEL {
                    send(Pointer::Scroll(notches * 100.0));
                } else if shift {
                    send(Pointer::Scroll(-notches * 100.0));
                }
            }
            WM_SETCURSOR if (lparam.0 & 0xffff) as u32 == HTCLIENT => {
                set_cursor(hwnd, bar);
                return LRESULT(1);
            }
            WM_TIMER if wparam.0 == TIMER_ID => {
                let changing = super::tick(&app);
                if let Some((_, top, tabs, _)) = handles() {
                    // Safe: invalidates and times windows of this thread.
                    unsafe {
                        let _ = InvalidateRect(Some(top), None, false);
                        let _ = InvalidateRect(Some(tabs), None, false);
                        if !changing {
                            let _ = KillTimer(Some(top), TIMER_ID);
                        }
                    }
                }
                update_tooltip();
            }
            // Safe: the default procedure for a window of this thread.
            _ => return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) },
        }
        LRESULT(0)
    }

    /// Asks for a message when the pointer leaves a bar, once per visit.
    fn track_leave(hwnd: HWND) {
        let key = hwnd.0 as isize;
        let tracked = HOST.with(|host| {
            let mut host = host.borrow_mut();
            let Some(host) = host.as_mut() else {
                return true;
            };
            host.tracked.replace(key) == Some(key)
        });
        if tracked {
            return;
        }
        let mut request = TRACKMOUSEEVENT {
            cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
            dwFlags: TME_LEAVE,
            hwndTrack: hwnd,
            dwHoverTime: 0,
        };
        // Safe: the request outlives the call.
        let _ = unsafe { TrackMouseEvent(&mut request) };
    }

    /// Sets the pointer shape for where the pointer is over a bar.
    fn set_cursor(hwnd: HWND, bar: Which) {
        let mut at = POINT::default();
        // Safe: reads the pointer's position into a local.
        unsafe {
            let _ = GetCursorPos(&mut at);
            let _ = ScreenToClient(hwnd, &mut at);
        }
        let scale = scale(hwnd);
        let (x, y) = (f64::from(at.x) / scale, f64::from(at.y) / scale);
        let now = super::now();
        let cursor = super::with(|bars| match bar {
            Which::Top => bars.top.cursor(x, y),
            Which::Tabs => bars.tabs.cursor(x, y, now),
        });
        let shape = match cursor {
            Cursor::Default => IDC_ARROW,
            Cursor::Pointer => IDC_HAND,
            Cursor::NotAllowed => IDC_NO,
        };
        // Safe: loads one of the system's cursors and shows it.
        unsafe {
            if let Ok(cursor) = LoadCursorW(None, shape) {
                SetCursor(Some(cursor));
            }
        }
    }

    /// The tooltip's window's procedure: paints the tooltip that shows.
    unsafe extern "system" fn tip_procedure(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match message {
            WM_PAINT => {
                let shown = HOST.with(|host| {
                    host.borrow()
                        .as_ref()
                        .and_then(|host| host.shown_tip.clone())
                });
                paint_window(hwnd, |painter| {
                    if let Some(tooltip) = shown {
                        super::paint_tooltip(painter, &tooltip);
                    }
                });
                LRESULT(0)
            }
            WM_ERASEBKGND => LRESULT(1),
            // Safe: the default procedure for a window of this thread.
            _ => unsafe { DefWindowProcW(hwnd, message, wparam, lparam) },
        }
    }

    /// Shows the tooltip a bar has now, over the page, or hides the
    /// tooltip when neither bar has one. No tooltip shows while the main
    /// window is hidden.
    fn update_tooltip() {
        let Some((main, top, tabs, tip)) = handles() else {
            return;
        };
        let now = super::now();
        // Safe: reads whether a window of this thread is visible.
        let visible = unsafe { IsWindowVisible(main) }.as_bool();
        let wanted = with_measure(|gdi| {
            super::with(|bars| {
                bars.top
                    .tooltip(gdi, now)
                    .map(|tooltip| (top, tooltip))
                    .or_else(|| bars.tabs.tooltip(gdi, now).map(|tooltip| (tabs, tooltip)))
            })
        })
        .flatten()
        .filter(|_| visible);
        let previous = HOST.with(|host| {
            let mut host = host.borrow_mut();
            let host = host.as_mut()?;
            std::mem::replace(
                &mut host.shown_tip,
                wanted.as_ref().map(|(_, tooltip)| tooltip.clone()),
            )
        });
        let Some((bar, shown)) = wanted else {
            if previous.is_some() {
                // Safe: hides a window of this thread.
                let _ = unsafe { ShowWindow(tip, SW_HIDE) };
            }
            return;
        };
        let scale = scale(main);
        let mut origin = POINT {
            x: (shown.rect.x * scale).round() as i32,
            y: (shown.rect.y * scale).round() as i32,
        };
        let width = (shown.rect.width * scale).round() as i32;
        let height = (shown.rect.height * scale).round() as i32;
        let placed = previous.as_ref().is_some_and(|before| {
            before.rect == shown.rect && before.text == shown.text && before.dark == shown.dark
        });
        // Safe: places, shapes, fades and shows a window of this thread.
        // The window owns the region it is given.
        unsafe {
            if !placed {
                let _ = ClientToScreen(bar, &mut origin);
                let _ = SetWindowPos(
                    tip,
                    None,
                    origin.x,
                    origin.y,
                    width,
                    height,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
                let corner = if shown.dark {
                    (8.0 * scale).round() as i32
                } else {
                    0
                };
                let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, corner, corner);
                SetWindowRgn(tip, Some(region), true);
                let _ = InvalidateRect(Some(tip), None, false);
            }
            let alpha = (shown.opacity.clamp(0.0, 1.0) * 255.0).round() as u8;
            let _ = SetLayeredWindowAttributes(tip, COLORREF(0), alpha, LWA_ALPHA);
            if previous.is_none() {
                let _ = ShowWindow(tip, SW_SHOWNOACTIVATE);
            }
        }
    }
}

/// The bars in a GTK window: each bar is a drawing area in the main
/// window's box, the top row above the webview and the tab bar below it,
/// painted with cairo and Pango, with GTK's own tooltips.
#[cfg(target_os = "linux")]
mod host {
    use super::{
        Align, Canvas, Color, Cursor, FONT_FAMILIES, Font, Measure, Pointer, Rect, Segment,
        TAB_BAR_HEIGHT, TOP_ROW_HEIGHT, Which,
    };
    use gtk::prelude::*;
    use std::cell::{Cell, RefCell};
    use tauri::{AppHandle, Manager};

    thread_local! {
        static AREAS: RefCell<Option<(gtk::DrawingArea, gtk::DrawingArea)>> =
            const { RefCell::new(None) };
        static APP: RefCell<Option<AppHandle>> = const { RefCell::new(None) };
        static TICKING: Cell<bool> = const { Cell::new(false) };
        /// What the page area between the bars holds: the main window's own
        /// webview, and over it the webview of every attached document
        /// window that has been placed there, each as large as that area.
        static PAGES: RefCell<Option<gtk::Overlay>> = const { RefCell::new(None) };
        /// The attached document windows, each with its webview.
        static DOCUMENTS: RefCell<Vec<(gtk::ApplicationWindow, gtk::Widget)>> =
            const { RefCell::new(Vec::new()) };
        /// The webview of the document that is shown, which is on top of
        /// the others in the page area.
        static SHOWN: RefCell<Option<gtk::Widget>> = const { RefCell::new(None) };
    }

    /// A Pango layout of text in a font, for a drawing area.
    fn text_layout(area: &gtk::DrawingArea, text: &str, font: Font) -> gtk::pango::Layout {
        let layout = area.create_pango_layout(Some(text));
        let mut description = gtk::pango::FontDescription::new();
        description.set_family(&FONT_FAMILIES.join(","));
        description.set_absolute_size(font.size * f64::from(gtk::pango::SCALE));
        description.set_weight(if font.medium {
            gtk::pango::Weight::Medium
        } else {
            gtk::pango::Weight::Normal
        });
        layout.set_font_description(Some(&description));
        layout
    }

    /// Measures text with a drawing area's Pango context.
    struct PangoMeasure<'a> {
        area: &'a gtk::DrawingArea,
    }

    impl Measure for PangoMeasure<'_> {
        fn text_width(&self, text: &str, font: Font) -> f64 {
            f64::from(text_layout(self.area, text, font).pixel_size().0)
        }

        #[cfg(feature = "test-hooks")]
        fn text_height(&self, font: Font) -> f64 {
            f64::from(text_layout(self.area, "Ag", font).pixel_size().1)
        }
    }

    /// The height of a line of text in a font, in CSS pixels.
    #[cfg(feature = "test-hooks")]
    pub fn text_height(font: Font) -> f64 {
        AREAS.with(|areas| {
            areas
                .borrow()
                .as_ref()
                .map_or(0.0, |(top, _)| PangoMeasure { area: top }.text_height(font))
        })
    }

    /// Paints into a drawing area with cairo.
    struct Painter<'a> {
        area: &'a gtk::DrawingArea,
        context: &'a gtk::cairo::Context,
    }

    impl Painter<'_> {
        fn trace(&self, path: &[Segment], color: Color) {
            self.context.new_path();
            for segment in path {
                match *segment {
                    Segment::MoveTo(x, y) => self.context.move_to(x, y),
                    Segment::LineTo(x, y) => self.context.line_to(x, y),
                    Segment::CubicTo(x1, y1, x2, y2, x3, y3) => {
                        self.context.curve_to(x1, y1, x2, y2, x3, y3)
                    }
                    Segment::Close => self.context.close_path(),
                }
            }
            self.context.set_source_rgb(color.r, color.g, color.b);
        }
    }

    impl Measure for Painter<'_> {
        fn text_width(&self, text: &str, font: Font) -> f64 {
            PangoMeasure { area: self.area }.text_width(text, font)
        }

        #[cfg(feature = "test-hooks")]
        fn text_height(&self, font: Font) -> f64 {
            PangoMeasure { area: self.area }.text_height(font)
        }
    }

    impl Canvas for Painter<'_> {
        fn rect(&mut self, rect: Rect, color: Color) {
            self.context.set_source_rgb(color.r, color.g, color.b);
            self.context
                .rectangle(rect.x, rect.y, rect.width, rect.height);
            let _ = self.context.fill();
        }

        fn fill(&mut self, path: &[Segment], color: Color) {
            self.trace(path, color);
            let _ = self.context.fill();
        }

        fn stroke(&mut self, path: &[Segment], width: f64, color: Color) {
            self.trace(path, color);
            self.context.set_line_width(width);
            self.context.set_line_cap(gtk::cairo::LineCap::Round);
            self.context.set_line_join(gtk::cairo::LineJoin::Round);
            let _ = self.context.stroke();
        }

        fn text(&mut self, text: &str, font: Font, rect: Rect, align: Align, color: Color) {
            if rect.width <= 0.0 {
                return;
            }
            let layout = text_layout(self.area, text, font);
            layout.set_width((rect.width * f64::from(gtk::pango::SCALE)) as i32);
            layout.set_ellipsize(gtk::pango::EllipsizeMode::End);
            layout.set_alignment(match align {
                Align::Start => gtk::pango::Alignment::Left,
                Align::Center => gtk::pango::Alignment::Center,
            });
            let channel = |value: f64| (value.clamp(0.0, 1.0) * 65535.0).round() as u16;
            let attributes = gtk::pango::AttrList::new();
            attributes.insert(gtk::pango::AttrColor::new_foreground(
                channel(color.r),
                channel(color.g),
                channel(color.b),
            ));
            layout.set_attributes(Some(&attributes));
            let height = f64::from(layout.pixel_size().1);
            let y = rect.y + (rect.height - height) / 2.0;
            gtk::render_layout(&self.area.style_context(), self.context, rect.x, y, &layout);
        }
    }

    /// Makes a drawing area for a bar, as tall as the bar, that paints it
    /// and hands it the pointer.
    fn bar(app: &AppHandle, which: Which, height: f64) -> gtk::DrawingArea {
        let area = gtk::DrawingArea::new();
        area.set_size_request(-1, height as i32);
        area.add_events(
            gtk::gdk::EventMask::POINTER_MOTION_MASK
                | gtk::gdk::EventMask::BUTTON_PRESS_MASK
                | gtk::gdk::EventMask::BUTTON_RELEASE_MASK
                | gtk::gdk::EventMask::LEAVE_NOTIFY_MASK
                | gtk::gdk::EventMask::SCROLL_MASK
                | gtk::gdk::EventMask::SMOOTH_SCROLL_MASK,
        );
        area.set_has_tooltip(true);
        area.connect_draw(move |area, context| {
            let now = super::now();
            let mut painter = Painter { area, context };
            super::with(|bars| match which {
                Which::Top => bars.top.paint(&mut painter, now),
                Which::Tabs => bars.tabs.paint(&mut painter, now),
            });
            gtk::glib::Propagation::Stop
        });
        area.connect_size_allocate(move |area, _| layout(area, which));
        let handle = app.clone();
        area.connect_motion_notify_event(move |area, event| {
            let (x, y) = event.position();
            super::pointer(&handle, which, Pointer::Move(x, y));
            set_cursor(area, which, x, y);
            gtk::glib::Propagation::Stop
        });
        let handle = app.clone();
        area.connect_button_press_event(move |_, event| {
            let (x, y) = event.position();
            if event.event_type() == gtk::gdk::EventType::ButtonPress {
                match event.button() {
                    1 => super::pointer(&handle, which, Pointer::Down(x, y)),
                    3 => super::pointer(&handle, which, Pointer::Menu(x, y)),
                    _ => {}
                }
            }
            gtk::glib::Propagation::Stop
        });
        let handle = app.clone();
        area.connect_button_release_event(move |_, event| {
            if event.button() == 1 {
                let (x, y) = event.position();
                super::pointer(&handle, which, Pointer::Up(x, y));
            }
            gtk::glib::Propagation::Stop
        });
        let handle = app.clone();
        area.connect_leave_notify_event(move |_, _| {
            super::pointer(&handle, which, Pointer::Leave);
            gtk::glib::Propagation::Proceed
        });
        let handle = app.clone();
        area.connect_grab_broken_event(move |_, _| {
            super::pointer(&handle, which, Pointer::Cancel);
            gtk::glib::Propagation::Proceed
        });
        let handle = app.clone();
        area.connect_scroll_event(move |_, event| {
            let shift = event.state().contains(gtk::gdk::ModifierType::SHIFT_MASK);
            let dx = match event.direction() {
                gtk::gdk::ScrollDirection::Left => -100.0,
                gtk::gdk::ScrollDirection::Right => 100.0,
                gtk::gdk::ScrollDirection::Up if shift => -100.0,
                gtk::gdk::ScrollDirection::Down if shift => 100.0,
                gtk::gdk::ScrollDirection::Smooth => {
                    let (dx, dy) = event.delta();
                    (if shift { dy } else { dx }) * 100.0
                }
                _ => 0.0,
            };
            if dx != 0.0 {
                super::pointer(&handle, which, Pointer::Scroll(dx));
            }
            gtk::glib::Propagation::Stop
        });
        area.connect_query_tooltip(move |_, x, y, _, tooltip| {
            let (x, y) = (f64::from(x), f64::from(y));
            let now = super::now();
            let text = super::with(|bars| match which {
                Which::Top => bars.top.tooltip_text(x, y),
                Which::Tabs => bars.tabs.tooltip_text(x, y, now),
            });
            tooltip.set_text(text.as_deref());
            text.is_some()
        });
        area
    }

    /// The bars' drawing areas: the top row's and the tab bar's.
    #[cfg(feature = "test-hooks")]
    pub fn areas() -> Option<(gtk::DrawingArea, gtk::DrawingArea)> {
        AREAS.with(|areas| areas.borrow().clone())
    }

    /// Lays the bars out at a bar's width, and records how far below the
    /// top of the top row the tab bar is.
    fn layout(area: &gtk::DrawingArea, which: Which) {
        if which == Which::Tabs {
            let below_top = AREAS.with(|areas| {
                let areas = areas.borrow();
                let (top, _) = areas.as_ref()?;
                area.translate_coordinates(top, 0, 0)
            });
            if let Some((_, y)) = below_top {
                super::set_tab_bar_top(f64::from(y));
            }
        }
        let width = f64::from(area.allocated_width());
        super::with(|bars| bars.layout(width, &PangoMeasure { area }));
    }

    /// The webview in a window's box.
    fn webview_in(vbox: &gtk::Box) -> Option<gtk::Widget> {
        vbox.children()
            .into_iter()
            .find(|child| child.is::<webkit2gtk::WebView>())
    }

    /// The webview of an attached document window.
    fn document_webview(window: &tauri::WebviewWindow) -> Option<gtk::Widget> {
        let document = window.gtk_window().ok()?;
        DOCUMENTS.with(|documents| {
            documents
                .borrow()
                .iter()
                .find(|(known, _)| *known == document)
                .map(|(_, webview)| webview.clone())
        })
    }

    /// Sets the pointer shape for where the pointer is over a bar.
    fn set_cursor(area: &gtk::DrawingArea, which: Which, x: f64, y: f64) {
        let now = super::now();
        let cursor = super::with(|bars| match which {
            Which::Top => bars.top.cursor(x, y),
            Which::Tabs => bars.tabs.cursor(x, y, now),
        });
        let name = match cursor {
            Cursor::Default => "default",
            Cursor::Pointer => "pointer",
            Cursor::NotAllowed => "not-allowed",
        };
        if let Some(window) = area.window() {
            let shape = gtk::gdk::Cursor::from_name(&window.display(), name);
            window.set_cursor(shape.as_ref());
        }
    }

    /// Gives a document the keyboard focus within the app: its webview, in
    /// the main window's page area, takes it.
    pub fn focus_document(window: &tauri::WebviewWindow) {
        if let Some(webview) = document_webview(window) {
            webview.grab_focus();
        }
    }

    /// The webview of an attached document window, and whether it is the
    /// document shown: on the screen, on top of the others in the page
    /// area.
    #[cfg(feature = "test-hooks")]
    pub fn document_place(window: &tauri::WebviewWindow) -> Option<(gtk::Widget, bool)> {
        let webview = document_webview(window)?;
        let on_top = SHOWN.with(|shown| shown.borrow().as_ref() == Some(&webview));
        let shown = on_top && webview.is_mapped();
        Some((webview, shown))
    }

    /// The attached documents' webviews that are in no widget: the ones
    /// that wait for the page area to have its size.
    fn waiting_documents() -> Vec<gtk::Widget> {
        DOCUMENTS.with(|documents| {
            documents
                .borrow()
                .iter()
                .map(|(_, webview)| webview.clone())
                .filter(|webview| webview.parent().is_none())
                .collect()
        })
    }

    /// Puts the waiting documents' webviews into the page area, under the
    /// webview that is shown there, once the page area has its place and
    /// size in the main window, where GTK gives each that area's place and
    /// size, the hidden ones too. A webview that is put on the screen
    /// without a size of its own gives its page the size of the first
    /// widget above it that has one. Before the page area has its size
    /// that is the whole main window, and the page is laid out and drawn
    /// for that size first.
    fn place_documents() {
        let Some(pages) = PAGES.with(|pages| pages.borrow().clone()) else {
            return;
        };
        if pages.allocated_width() <= 1 && pages.allocated_height() <= 1 {
            return;
        }
        let shown = SHOWN.with(|shown| shown.borrow().clone());
        for webview in waiting_documents() {
            pages.add_overlay(&webview);
            if shown.as_ref() == Some(&webview) {
                webview.show();
                webview.grab_focus();
            } else {
                pages.reorder_overlay(&webview, 0);
                webview.show();
            }
            webview.connect_draw(|webview, _| {
                if is_shown(webview) {
                    gtk::glib::Propagation::Proceed
                } else {
                    gtk::glib::Propagation::Stop
                }
            });
        }
        stack_documents();
    }

    /// Positions a document window's webview inside the main window: it
    /// leaves its own window for the page area between the bars, which
    /// `place_documents` puts it in. When the document window is destroyed
    /// its webview leaves the page area.
    pub fn attach(window: &tauri::WebviewWindow) {
        take_webview(window);
        place_documents();
    }

    /// Takes a document window's webview out of its own window, to wait for
    /// `place_documents` to put it in the page area, unless it was taken
    /// before.
    fn take_webview(window: &tauri::WebviewWindow) {
        if document_webview(window).is_some() || PAGES.with(|pages| pages.borrow().is_none()) {
            return;
        }
        let Ok(document) = window.gtk_window() else {
            return;
        };
        let Some(webview) = window.default_vbox().ok().and_then(|vbox| {
            let webview = webview_in(&vbox)?;
            vbox.remove(&webview);
            Some(webview)
        }) else {
            return;
        };
        let kept = webview.clone();
        document.connect_destroy(move |gone| {
            DOCUMENTS.with(|documents| documents.borrow_mut().retain(|(known, _)| known != gone));
            SHOWN.with(|shown| {
                let mut shown = shown.borrow_mut();
                if shown.as_ref() == Some(&kept) {
                    *shown = None;
                }
            });
            let holder = kept
                .parent()
                .and_then(|parent| parent.downcast::<gtk::Container>().ok());
            if let Some(holder) = holder {
                holder.remove(&kept);
            }
        });
        DOCUMENTS.with(|documents| documents.borrow_mut().push((document, webview)));
    }

    /// Shows a document: its webview goes on top of the others in the main
    /// window's page area, at once when it is there, and else when
    /// `place_documents` puts it there.
    pub fn show_document(window: &tauri::WebviewWindow) {
        take_webview(window);
        let Some(webview) = document_webview(window) else {
            return;
        };
        SHOWN.with(|shown| *shown.borrow_mut() = Some(webview));
        place_documents();
        stack_documents();
    }

    /// Has the page area show the webview of the document shown and none of
    /// the others, with every webview kept in the page area at its place
    /// and size, which lays nothing out, where moving a webview among the
    /// area's widgets, or hiding it, would have GTK lay the whole area out
    /// again. GTK draws the webviews in the order they were put into the
    /// page area, whichever is on top, so only the one shown is drawn: the
    /// drawing of every other one is stopped where `place_documents` puts
    /// it in. One that is not shown would otherwise be drawn over the one
    /// shown, and the web engine holds the app up for half a second at
    /// every drawing of a webview whose page has a new size to draw at and
    /// does not draw, as the page of a document that is not shown does not
    /// when its DevTools dock into it. The part of the page area each
    /// webview has to itself takes the pointer, so the shown one's part is
    /// on the screen, on top, and the others' parts are taken off it. Each
    /// time GTK lays the page area out it puts every part back on the
    /// screen, so this is done again after each layout.
    fn stack_documents() {
        let shown = SHOWN.with(|shown| shown.borrow().clone());
        let webviews: Vec<gtk::Widget> = DOCUMENTS.with(|documents| {
            documents
                .borrow()
                .iter()
                .map(|(_, webview)| webview.clone())
                .collect()
        });
        for webview in webviews {
            if webview.parent().is_none() {
                continue;
            }
            let Some(part) = webview.parent_window() else {
                continue;
            };
            if shown.as_ref() == Some(&webview) {
                part.show();
                webview.queue_draw();
            } else {
                part.hide();
            }
        }
    }

    /// Whether a webview is the one of the document shown.
    fn is_shown(webview: &gtk::Widget) -> bool {
        SHOWN.with(|shown| shown.borrow().as_ref() == Some(webview))
    }

    /// Packs the bars' drawing areas into the main window's box, the top
    /// row above the page area and the tab bar below it, and makes the page
    /// area: the main window's own webview, with room over it for the
    /// documents' webviews. The documents' webviews that wait for the page
    /// area's size are placed when it has been given one, after GTK is done
    /// giving the window's widgets theirs.
    pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
        let app = window.app_handle().clone();
        let vbox = window.default_vbox()?;
        let top = bar(&app, Which::Top, TOP_ROW_HEIGHT);
        let tabs = bar(&app, Which::Tabs, TAB_BAR_HEIGHT);
        vbox.pack_start(&top, false, false, 0);
        vbox.reorder_child(&top, 0);
        vbox.pack_end(&tabs, false, false, 0);
        top.show();
        tabs.show();
        if let Some(webview) = webview_in(&vbox) {
            let pages = gtk::Overlay::new();
            vbox.remove(&webview);
            pages.add(&webview);
            vbox.pack_start(&pages, true, true, 0);
            pages.connect_size_allocate(|_, _| {
                super::count_layout();
                stack_documents();
                if !waiting_documents().is_empty() {
                    gtk::glib::idle_add_local_once(place_documents);
                }
            });
            pages.show();
            PAGES.with(|kept| *kept.borrow_mut() = Some(pages));
        }
        AREAS.with(|areas| *areas.borrow_mut() = Some((top, tabs)));
        APP.with(|handle| *handle.borrow_mut() = Some(app));
        Ok(())
    }

    /// Lays the bars out and paints them again, and keeps their
    /// transitions moving while they change.
    pub fn redraw() {
        let Some((top, tabs)) = AREAS.with(|areas| areas.borrow().clone()) else {
            return;
        };
        layout(&tabs, Which::Tabs);
        top.queue_draw();
        tabs.queue_draw();
        let Some(app) = APP.with(|handle| handle.borrow().clone()) else {
            return;
        };
        if TICKING.with(|ticking| ticking.replace(true)) {
            return;
        }
        gtk::glib::timeout_add_local(std::time::Duration::from_millis(16), move || {
            let changing = super::tick(&app);
            top.queue_draw();
            tabs.queue_draw();
            if changing {
                gtk::glib::ControlFlow::Continue
            } else {
                TICKING.with(|ticking| ticking.set(false));
                gtk::glib::ControlFlow::Break
            }
        });
    }
}

/// The bars in an AppKit window: each bar is a view beside the webview in
/// the main window's content view, the top row above it and the tab bar
/// below it, kept there by their autoresizing masks, painted with AppKit,
/// with the system's own tooltips.
#[cfg(target_os = "macos")]
mod host {
    use super::{
        Align, Canvas, Color, Cursor, Font, Measure, Pointer, Rect, Segment, TAB_BAR_HEIGHT,
        TOP_ROW_HEIGHT, Which,
    };
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use std::cell::{Cell, RefCell};
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::{AppHandle, Manager};

    /// The autoresizing masks: a view as wide as its parent that keeps its
    /// height at the parent's lower or upper edge, or fills the parent
    /// between the views at those edges.
    const WIDTH_SIZABLE: usize = 2;
    const MIN_Y_MARGIN: usize = 8;
    const HEIGHT_SIZABLE: usize = 16;
    const MAX_Y_MARGIN: usize = 32;

    thread_local! {
        static VIEWS: RefCell<Option<(Retained<AnyObject>, Retained<AnyObject>)>> =
            const { RefCell::new(None) };
        /// The main window's webview, which the bars are laid out around.
        static PAGE: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
        static APP: RefCell<Option<AppHandle>> = const { RefCell::new(None) };
        /// The attached document windows.
        static DOCUMENTS: RefCell<Vec<Retained<AnyObject>>> = const { RefCell::new(Vec::new()) };
        /// Whether the main window has been laid out.
        static LAID_OUT: Cell<bool> = const { Cell::new(false) };
        /// Whether a document window is being put back over the area
        /// between the bars, which posts the notifications that ask for it.
        static HOLDING: Cell<bool> = const { Cell::new(false) };
    }

    /// The order a child window is kept in, above its parent.
    const ABOVE: isize = 1;

    /// Whether the bars' transitions are being moved on.
    static TICKING: AtomicBool = AtomicBool::new(false);

    /// The top row's view and the tab bar's.
    fn views() -> Option<(Retained<AnyObject>, Retained<AnyObject>)> {
        VIEWS.with(|views| views.borrow().clone())
    }

    /// Which bar a view is.
    fn which(view: &AnyObject) -> Option<Which> {
        let (top, tabs) = views()?;
        if std::ptr::eq(Retained::as_ptr(&top), view) {
            Some(Which::Top)
        } else if std::ptr::eq(Retained::as_ptr(&tabs), view) {
            Some(Which::Tabs)
        } else {
            None
        }
    }

    /// The class of the views the bars are drawn in: an NSView with its
    /// origin at the top left, that paints a bar and hands it the pointer.
    fn bar_class() -> &'static AnyClass {
        static CLASS: std::sync::OnceLock<&'static AnyClass> = std::sync::OnceLock::new();
        CLASS.get_or_init(|| {
            let mut builder = ClassBuilder::new(c"MarkdownEditorBarView", class!(NSView))
                .expect("a new view class");
            // Safe: each function has the signature of the selector it is
            // added under.
            unsafe {
                builder.add_method(sel!(isFlipped), yes as extern "C-unwind" fn(_, _) -> _);
                builder.add_method(
                    sel!(acceptsFirstMouse:),
                    yes_for_event as extern "C-unwind" fn(_, _, _) -> _,
                );
                builder.add_method(sel!(drawRect:), draw_rect as extern "C-unwind" fn(_, _, _));
                builder.add_method(
                    sel!(resizeWithOldSuperviewSize:),
                    superview_resized as extern "C-unwind" fn(_, _, _),
                );
                builder.add_method(
                    sel!(mouseDown:),
                    mouse_down as extern "C-unwind" fn(_, _, _),
                );
                builder.add_method(
                    sel!(mouseDragged:),
                    mouse_moved as extern "C-unwind" fn(_, _, _),
                );
                builder.add_method(
                    sel!(mouseMoved:),
                    mouse_moved as extern "C-unwind" fn(_, _, _),
                );
                builder.add_method(sel!(mouseUp:), mouse_up as extern "C-unwind" fn(_, _, _));
                builder.add_method(
                    sel!(mouseExited:),
                    mouse_exited as extern "C-unwind" fn(_, _, _),
                );
                builder.add_method(
                    sel!(rightMouseDown:),
                    right_mouse_down as extern "C-unwind" fn(_, _, _),
                );
                builder.add_method(
                    sel!(scrollWheel:),
                    scroll_wheel as extern "C-unwind" fn(_, _, _),
                );
            }
            builder.register()
        })
    }

    extern "C-unwind" fn yes(_view: &AnyObject, _selector: Sel) -> Bool {
        Bool::YES
    }

    extern "C-unwind" fn yes_for_event(
        _view: &AnyObject,
        _selector: Sel,
        _event: *mut AnyObject,
    ) -> Bool {
        Bool::YES
    }

    extern "C-unwind" fn draw_rect(view: &AnyObject, _selector: Sel, _dirty: NSRect) {
        let Some(bar) = which(view) else {
            return;
        };
        let now = super::now();
        super::with(|bars| match bar {
            Which::Top => bars.top.paint(&mut Painter, now),
            Which::Tabs => bars.tabs.paint(&mut Painter, now),
        });
    }

    /// Has a view take the frame its autoresizing mask gives it when the
    /// view it is in changes size, as an NSView does, and then lays the
    /// bars out and marks them to be drawn again.
    extern "C-unwind" fn superview_resized(view: &AnyObject, _selector: Sel, old: NSSize) {
        // Safe: NSView's own method, on the live view AppKit resizes.
        unsafe {
            let _: () = msg_send![super(view, class!(NSView)), resizeWithOldSuperviewSize: old];
        }
        layout();
        mark_views();
    }

    /// Where an event happened, in a view's own points from its top left.
    fn location(view: &AnyObject, event: *mut AnyObject) -> (f64, f64) {
        // Safe: AppKit passes a live event, whose point is converted into
        // the live view.
        unsafe {
            let in_window: NSPoint = msg_send![event, locationInWindow];
            let point: NSPoint =
                msg_send![view, convertPoint: in_window, fromView: std::ptr::null::<AnyObject>()];
            (point.x, point.y)
        }
    }

    /// Hands a view's bar what the pointer did.
    fn send(view: &AnyObject, event: Pointer) {
        let app = APP.with(|handle| handle.borrow().clone());
        if let (Some(app), Some(bar)) = (app, which(view)) {
            super::pointer(&app, bar, event);
        }
    }

    extern "C-unwind" fn mouse_down(view: &AnyObject, _selector: Sel, event: *mut AnyObject) {
        let (x, y) = location(view, event);
        send(view, Pointer::Down(x, y));
    }

    extern "C-unwind" fn mouse_moved(view: &AnyObject, _selector: Sel, event: *mut AnyObject) {
        let (x, y) = location(view, event);
        send(view, Pointer::Move(x, y));
        show_cursor_and_tooltip(view, x, y);
    }

    extern "C-unwind" fn mouse_up(view: &AnyObject, _selector: Sel, event: *mut AnyObject) {
        let (x, y) = location(view, event);
        send(view, Pointer::Up(x, y));
    }

    extern "C-unwind" fn mouse_exited(view: &AnyObject, _selector: Sel, _event: *mut AnyObject) {
        send(view, Pointer::Leave);
    }

    extern "C-unwind" fn right_mouse_down(view: &AnyObject, _selector: Sel, event: *mut AnyObject) {
        let (x, y) = location(view, event);
        send(view, Pointer::Menu(x, y));
    }

    extern "C-unwind" fn scroll_wheel(view: &AnyObject, _selector: Sel, event: *mut AnyObject) {
        // Safe: reads the live event's deltas.
        let (dx, dy): (f64, f64) = unsafe {
            (
                msg_send![event, scrollingDeltaX],
                msg_send![event, scrollingDeltaY],
            )
        };
        let sideways = if dx != 0.0 { -dx } else { -dy };
        if sideways != 0.0 {
            send(view, Pointer::Scroll(sideways));
        }
    }

    /// Sets the pointer shape and the view's tooltip for where the pointer
    /// is over a bar.
    fn show_cursor_and_tooltip(view: &AnyObject, x: f64, y: f64) {
        let Some(bar) = which(view) else {
            return;
        };
        let now = super::now();
        let (cursor, tooltip) = super::with(|bars| match bar {
            Which::Top => (bars.top.cursor(x, y), bars.top.tooltip_text(x, y)),
            Which::Tabs => (
                bars.tabs.cursor(x, y, now),
                bars.tabs.tooltip_text(x, y, now),
            ),
        });
        // Safe: shows one of the system's cursors, and sets the live
        // view's tooltip, on the main thread.
        unsafe {
            let shape: Retained<AnyObject> = match cursor {
                Cursor::Default => msg_send![class!(NSCursor), arrowCursor],
                Cursor::Pointer => msg_send![class!(NSCursor), pointingHandCursor],
                Cursor::NotAllowed => msg_send![class!(NSCursor), operationNotAllowedCursor],
            };
            let _: () = msg_send![&*shape, set];
            let text = tooltip.map(|text| NSString::from_str(&text));
            let _: () = msg_send![view, setToolTip: text.as_deref()];
        }
    }

    /// A color as an NSColor.
    fn ns_color(color: Color) -> Retained<AnyObject> {
        // Safe: makes an sRGB color.
        unsafe {
            msg_send![
                class!(NSColor),
                colorWithSRGBRed: color.r,
                green: color.g,
                blue: color.b,
                alpha: 1.0f64
            ]
        }
    }

    /// The attributes text in a font and a color is drawn with, on one
    /// line that is cut off with an ellipsis.
    fn attributes(font: Font, color: Color) -> Retained<AnyObject> {
        // Safe: builds a dictionary of AppKit's text attributes, each
        // under the name its key has.
        unsafe {
            let weight: f64 = if font.medium { 0.23 } else { 0.0 };
            let ns_font: Retained<AnyObject> =
                msg_send![class!(NSFont), systemFontOfSize: font.size, weight: weight];
            let style: Retained<AnyObject> = msg_send![class!(NSMutableParagraphStyle), new];
            let _: () = msg_send![&*style, setLineBreakMode: 4usize];
            let dictionary: Retained<AnyObject> = msg_send![class!(NSMutableDictionary), new];
            let color = ns_color(color);
            for (key, value) in [
                ("NSFont", &ns_font),
                ("NSColor", &color),
                ("NSParagraphStyle", &style),
            ] {
                let key = NSString::from_str(key);
                let _: () = msg_send![&*dictionary, setObject: &**value, forKey: &*key];
            }
            dictionary
        }
    }

    /// The size of a line of text in a font.
    fn text_size(text: &str, font: Font) -> NSSize {
        let string = NSString::from_str(text);
        let attributes = attributes(font, super::TEXT);
        // Safe: measures a string with live attributes.
        unsafe { msg_send![&*string, sizeWithAttributes: &*attributes] }
    }

    /// The height of a line of text in a font, in CSS pixels.
    #[cfg(feature = "test-hooks")]
    pub fn text_height(font: Font) -> f64 {
        Painter.text_height(font)
    }

    /// Paints into the view that is being drawn, with AppKit.
    struct Painter;

    impl Painter {
        fn path(path: &[Segment]) -> Retained<AnyObject> {
            // Safe: builds a path from points.
            unsafe {
                let bezier: Retained<AnyObject> = msg_send![class!(NSBezierPath), bezierPath];
                for segment in path {
                    match *segment {
                        Segment::MoveTo(x, y) => {
                            let _: () = msg_send![&*bezier, moveToPoint: NSPoint::new(x, y)];
                        }
                        Segment::LineTo(x, y) => {
                            let _: () = msg_send![&*bezier, lineToPoint: NSPoint::new(x, y)];
                        }
                        Segment::CubicTo(x1, y1, x2, y2, x3, y3) => {
                            let _: () = msg_send![
                                &*bezier,
                                curveToPoint: NSPoint::new(x3, y3),
                                controlPoint1: NSPoint::new(x1, y1),
                                controlPoint2: NSPoint::new(x2, y2)
                            ];
                        }
                        Segment::Close => {
                            let _: () = msg_send![&*bezier, closePath];
                        }
                    }
                }
                bezier
            }
        }
    }

    impl Measure for Painter {
        fn text_width(&self, text: &str, font: Font) -> f64 {
            text_size(text, font).width
        }

        #[cfg(feature = "test-hooks")]
        fn text_height(&self, font: Font) -> f64 {
            text_size("Ag", font).height
        }
    }

    impl Canvas for Painter {
        fn rect(&mut self, rect: Rect, color: Color) {
            let area = NSRect::new(
                NSPoint::new(rect.x, rect.y),
                NSSize::new(rect.width, rect.height),
            );
            // Safe: fills in the view that is being drawn.
            unsafe {
                let _: () = msg_send![&*ns_color(color), setFill];
                let _: () = msg_send![class!(NSBezierPath), fillRect: area];
            }
        }

        fn fill(&mut self, path: &[Segment], color: Color) {
            let bezier = Painter::path(path);
            // Safe: fills in the view that is being drawn.
            unsafe {
                let _: () = msg_send![&*ns_color(color), setFill];
                let _: () = msg_send![&*bezier, fill];
            }
        }

        fn stroke(&mut self, path: &[Segment], width: f64, color: Color) {
            let bezier = Painter::path(path);
            // Safe: strokes in the view that is being drawn, with round
            // caps and joins.
            unsafe {
                let _: () = msg_send![&*bezier, setLineWidth: width];
                let _: () = msg_send![&*bezier, setLineCapStyle: 1usize];
                let _: () = msg_send![&*bezier, setLineJoinStyle: 1usize];
                let _: () = msg_send![&*ns_color(color), setStroke];
                let _: () = msg_send![&*bezier, stroke];
            }
        }

        fn text(&mut self, text: &str, font: Font, rect: Rect, align: Align, color: Color) {
            if rect.width <= 0.0 {
                return;
            }
            let size = text_size(text, font);
            let width = size.width.min(rect.width);
            let x = match align {
                Align::Start => rect.x,
                Align::Center => rect.x + (rect.width - width) / 2.0,
            };
            let area = NSRect::new(
                NSPoint::new(x, rect.y + (rect.height - size.height) / 2.0),
                NSSize::new(width.ceil(), size.height),
            );
            let string = NSString::from_str(text);
            let attributes = attributes(font, color);
            // Safe: draws a string with live attributes in the view that
            // is being drawn.
            unsafe {
                let _: () = msg_send![&*string, drawInRect: area, withAttributes: &*attributes];
            }
        }
    }

    /// A view for a bar, with a frame, that hears the pointer move over
    /// its visible part.
    fn bar_view(frame: NSRect) -> Retained<AnyObject> {
        // Safe: makes a view of the bars' class and a tracking area that
        // the view owns.
        unsafe {
            let view: Allocated<AnyObject> = msg_send![bar_class(), alloc];
            let view: Retained<AnyObject> = msg_send![view, initWithFrame: frame];
            let area: Allocated<AnyObject> = msg_send![class!(NSTrackingArea), alloc];
            let area: Retained<AnyObject> = msg_send![
                area,
                initWithRect: NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0)),
                options: 0x01usize | 0x02 | 0x80 | 0x200,
                owner: &*view,
                userInfo: std::ptr::null::<AnyObject>()
            ];
            let _: () = msg_send![&*view, addTrackingArea: &*area];
            view
        }
    }

    /// How far below the top of the window's content the tab bar is, and
    /// the area between the top row and the tab bar on screen, while the
    /// bars are in a window.
    fn document_area() -> Option<(f64, Option<NSRect>)> {
        let (top, tabs) = views()?;
        // Safe: reads the frames of live views, on the main thread.
        unsafe {
            let top_frame: NSRect = msg_send![&*top, frame];
            let tabs_frame: NSRect = msg_send![&*tabs, frame];
            let parent: *mut AnyObject = msg_send![&*tabs, superview];
            let parent = parent.as_ref()?;
            let bounds: NSRect = msg_send![parent, bounds];
            let flipped: bool = msg_send![parent, isFlipped];
            let tab_bar_top = if flipped {
                tabs_frame.origin.y - top_frame.origin.y
            } else {
                top_frame.origin.y + top_frame.size.height
                    - (tabs_frame.origin.y + tabs_frame.size.height)
            };
            let (below, above) = if flipped {
                (
                    top_frame.origin.y + top_frame.size.height,
                    tabs_frame.origin.y,
                )
            } else {
                (
                    tabs_frame.origin.y + tabs_frame.size.height,
                    top_frame.origin.y,
                )
            };
            let area = NSRect::new(
                NSPoint::new(0.0, below),
                NSSize::new(bounds.size.width, (above - below).max(0.0)),
            );
            let in_window: NSRect =
                msg_send![parent, convertRect: area, toView: std::ptr::null::<AnyObject>()];
            let main: *mut AnyObject = msg_send![parent, window];
            let on_screen = main
                .as_ref()
                .map(|main| msg_send![main, convertRectToScreen: in_window]);
            Some((tab_bar_top, on_screen))
        }
    }

    /// Puts a document window over an area on screen, also while it is
    /// hidden, so that it has its size before it is shown.
    fn place(document: &AnyObject, on_screen: NSRect) {
        // Safe: sets the frame of a live window, on the main thread.
        unsafe {
            let _: () = msg_send![document, setFrame: on_screen, display: false];
        }
    }

    /// Forgets the document windows that are gone: those the app no longer
    /// has.
    fn forget_closed() {
        // Safe: reads the app's list of its live windows, on the main
        // thread.
        unsafe {
            let app: *const AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let windows: *const AnyObject = msg_send![app, windows];
            DOCUMENTS.with(|documents| {
                documents.borrow_mut().retain(|document| {
                    let live: bool = msg_send![windows, containsObject: &**document];
                    live
                });
            });
        }
    }

    /// `NSWindowCollectionBehaviorTransient`, `IgnoresCycle` and
    /// `FullScreenAuxiliary`: a window that Mission Control, Cmd-` and Spaces
    /// treat as part of another.
    const PART_OF_ANOTHER: usize = (1 << 3) | (1 << 6) | (1 << 8);

    /// Whether function keys are offered to the menu.
    static FUNCTION_KEYS_OFFERED: AtomicBool = AtomicBool::new(false);

    /// Offers a function key pressed with no modifier, F1 to F20, to the
    /// menu, as a person expects a menu item's key to do: AppKit offers
    /// keys to the menu first only with Command held, and a document's web
    /// view hands a function key it leaves alone back to its window, not to
    /// the menu, so Help > Debug's F12 did nothing. A key the menu has an
    /// item for goes no further; any other goes on as before. Done once.
    fn offer_function_keys_to_the_menu() {
        if FUNCTION_KEYS_OFFERED.swap(true, Ordering::SeqCst) {
            return;
        }
        let monitor = block2::RcBlock::new(|event: *mut AnyObject| -> *mut AnyObject {
            // Safe: the event is live while the monitor runs, on the main
            // thread, and so are the app and its menu.
            unsafe {
                let Some(seen) = event.as_ref() else {
                    return event;
                };
                let flags: usize = msg_send![seen, modifierFlags];
                let held = (1 << 17) | (1 << 18) | (1 << 19) | (1 << 20);
                if flags & held != 0 {
                    return event;
                }
                let characters: *const NSString = msg_send![seen, charactersIgnoringModifiers];
                let Some(first) = characters
                    .as_ref()
                    .and_then(|characters| characters.to_string().chars().next())
                else {
                    return event;
                };
                if !('\u{f704}'..='\u{f717}').contains(&first) {
                    return event;
                }
                let app: *const AnyObject = msg_send![class!(NSApplication), sharedApplication];
                let menu: *const AnyObject = msg_send![app, mainMenu];
                match menu.as_ref().and_then(|menu| item_for_key(menu, first)) {
                    Some((menu, index)) => {
                        let _: () = msg_send![menu, performActionForItemAtIndex: index];
                        std::ptr::null_mut()
                    }
                    None => event,
                }
            }
        });
        // Safe: installs a key-down monitor, on the main thread; AppKit
        // keeps the block for as long as it is installed.
        unsafe {
            let key_down: u64 = 1 << 10;
            let _: *const AnyObject = msg_send![
                class!(NSEvent),
                addLocalMonitorForEventsMatchingMask: key_down,
                handler: &*monitor
            ];
        }
    }

    /// The enabled menu item, in a menu or its submenus, whose key is a key
    /// with no modifier: the menu it is in and its index there.
    fn item_for_key(menu: &AnyObject, key: char) -> Option<(&AnyObject, isize)> {
        // Safe: reads the items of a live menu, on the main thread.
        unsafe {
            let count: isize = msg_send![menu, numberOfItems];
            for index in 0..count {
                let item: *const AnyObject = msg_send![menu, itemAtIndex: index];
                let Some(item) = item.as_ref() else {
                    continue;
                };
                let equivalent: *const NSString = msg_send![item, keyEquivalent];
                let mask: usize = msg_send![item, keyEquivalentModifierMask];
                let enabled: bool = msg_send![item, isEnabled];
                let matches = equivalent
                    .as_ref()
                    .is_some_and(|equivalent| equivalent.to_string().chars().eq([key]));
                if matches && mask == 0 && enabled {
                    return Some((menu, index));
                }
                let submenu: *const AnyObject = msg_send![item, submenu];
                if let Some(found) = submenu
                    .as_ref()
                    .and_then(|submenu| item_for_key(submenu, key))
                {
                    return Some(found);
                }
            }
        }
        None
    }

    /// Makes a document window part of the main window as the system sees
    /// it, as on Windows, where it is no window of its own: not in the
    /// Window menu, not a window of its own to Mission Control and window
    /// cycling, and no standard window to Accessibility.
    fn part_of_main_window(document: &AnyObject) {
        offer_function_keys_to_the_menu();
        // Safe: sets properties of a live window, on the main thread.
        unsafe {
            let _: () = msg_send![document, setExcludedFromWindowsMenu: true];
            let _: () = msg_send![document, setCollectionBehavior: PART_OF_ANOTHER];
            let subrole = NSString::from_str("AXUnknown");
            let _: () = msg_send![document, setAccessibilitySubrole: &*subrole];
        }
        // A click in a document window makes it the main window as well as
        // the key window; the main window is made the main window again,
        // and the document window keeps the keyboard, as on Windows, where
        // the main window stays in front while its document has the focus.
        let block = block2::RcBlock::new(|_notification: *mut AnyObject| {
            let Some((top, _)) = views() else {
                return;
            };
            // Safe: the top row's view is live, and so is its window, on the
            // main thread.
            unsafe {
                let main: *mut AnyObject = msg_send![&*top, window];
                if let Some(main) = main.as_ref() {
                    let _: () = msg_send![main, makeMainWindow];
                }
            }
        });
        // A document window that becomes the key window gives the keyboard
        // to its page's web view, so the document has the caret and the
        // keys; left to itself the window keeps the keyboard for itself.
        let focus_page = block2::RcBlock::new(|notification: *mut AnyObject| {
            // Safe: the notification names the live window that became key,
            // on the main thread.
            unsafe {
                let window: *const AnyObject = msg_send![notification, object];
                let Some(window) = window.as_ref() else {
                    return;
                };
                let content: *const AnyObject = msg_send![window, contentView];
                if let Some(page) = content.as_ref().and_then(|content| web_view_in(content)) {
                    let responder: *const AnyObject = msg_send![window, firstResponder];
                    if !std::ptr::eq(responder, page) {
                        let _: bool = msg_send![window, makeFirstResponder: page];
                    }
                }
            }
        });
        // Safe: observes notifications of a live window, delivered as they
        // are posted, on the main thread; the centre keeps the blocks for as
        // long as it observes.
        unsafe {
            let center: *const AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
            for (name, observer) in [
                ("NSWindowDidBecomeMainNotification", &block),
                ("NSWindowDidBecomeKeyNotification", &focus_page),
            ] {
                let name = NSString::from_str(name);
                let _: *const AnyObject = msg_send![
                    center,
                    addObserverForName: &*name,
                    object: document,
                    queue: std::ptr::null::<AnyObject>(),
                    usingBlock: &**observer
                ];
            }
        }
    }

    /// The web view in a view or among the views inside it, the page of a
    /// document window.
    fn web_view_in(view: &AnyObject) -> Option<&AnyObject> {
        // Safe: reads the class and subviews of live views, on the main
        // thread.
        unsafe {
            let web_view = class!(WKWebView);
            let is_web_view: bool = msg_send![view, isKindOfClass: web_view];
            if is_web_view {
                return Some(view);
            }
            let subviews: *const AnyObject = msg_send![view, subviews];
            let subviews = subviews.as_ref()?;
            let count: usize = msg_send![subviews, count];
            (0..count).find_map(|index| {
                let subview: *const AnyObject = msg_send![subviews, objectAtIndex: index];
                subview.as_ref().and_then(|subview| web_view_in(subview))
            })
        }
    }

    /// Keeps a document window over the area between the top row and the
    /// tab bar: whatever moves or sizes it, it is put back there.
    fn hold_in_area(document: &AnyObject) {
        let block = block2::RcBlock::new(|notification: *mut AnyObject| {
            if !LAID_OUT.with(Cell::get) || HOLDING.with(Cell::get) {
                return;
            }
            let Some((_, Some(area))) = document_area() else {
                return;
            };
            // Safe: the notification is live while its observer runs, and
            // names the live window that moved or changed size.
            unsafe {
                let window: *const AnyObject = msg_send![notification, object];
                let Some(window) = window.as_ref() else {
                    return;
                };
                let frame: NSRect = msg_send![window, frame];
                if frame != area {
                    HOLDING.with(|holding| holding.set(true));
                    place(window, area);
                    HOLDING.with(|holding| holding.set(false));
                }
            }
        });
        // Safe: observes notifications of a live window on the main queue;
        // the centre keeps the block for as long as it observes.
        unsafe {
            let center: *const AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
            let queue: *const AnyObject = msg_send![class!(NSOperationQueue), mainQueue];
            for name in [
                "NSWindowDidMoveNotification",
                "NSWindowDidResizeNotification",
            ] {
                let name = NSString::from_str(name);
                let _: *const AnyObject = msg_send![
                    center,
                    addObserverForName: &*name,
                    object: document,
                    queue: queue,
                    usingBlock: &*block
                ];
            }
        }
    }

    /// Lays the bars out at the top row's width, records how far below the
    /// top of the window's content the tab bar is, and puts the document
    /// windows, the hidden ones too, over the area between the top row and
    /// the tab bar, after forgetting those that are gone.
    fn layout() {
        if views().is_none() {
            return;
        }
        forget_closed();
        super::count_layout();
        LAID_OUT.with(|laid_out| laid_out.set(true));
        place_views();
        record_top_row_offset();
        if let Some((tab_bar_top, on_screen)) = document_area() {
            super::set_tab_bar_top(tab_bar_top);
            if let Some(on_screen) = on_screen {
                DOCUMENTS.with(|documents| {
                    for document in documents.borrow().iter() {
                        place(document, on_screen);
                    }
                });
            }
        }
        layout_bars();
    }

    /// The style mask bit of a window whose content view reaches under its
    /// title bar.
    const FULL_SIZE_CONTENT_VIEW: usize = 1 << 15;

    /// How far down from the top of a window's content view its title bar
    /// reaches, in points: the title bar's height when the content view
    /// reaches under it, and otherwise none.
    fn title_bar_inset(window: &AnyObject) -> f64 {
        // Safe: reads the style of a live window, and asks AppKit how large
        // a window of that style without a content view under its title bar
        // is for a content area.
        unsafe {
            let mask: usize = msg_send![window, styleMask];
            if mask & FULL_SIZE_CONTENT_VIEW == 0 {
                return 0.0;
            }
            let content = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(800.0, 600.0));
            let whole: NSRect = msg_send![
                class!(NSWindow),
                frameRectForContentRect: content,
                styleMask: mask & !FULL_SIZE_CONTENT_VIEW
            ];
            (whole.size.height - content.size.height).max(0.0)
        }
    }

    /// Puts the top row at the top of the part of the main window's
    /// content view its title bar does not cover, the tab bar at the bottom,
    /// and the webview between them.
    fn place_views() {
        let Some((top, tabs)) = views() else {
            return;
        };
        let page = PAGE.with(|page| page.borrow().clone());
        // Safe: reads and sets the frames of live views, on the main thread.
        unsafe {
            let parent: *const AnyObject = msg_send![&*top, superview];
            let Some(parent) = parent.as_ref() else {
                return;
            };
            let window: *const AnyObject = msg_send![parent, window];
            let inset = window.as_ref().map_or(0.0, title_bar_inset);
            super::set_title_bar_inset(inset);
            let bounds: NSRect = msg_send![parent, bounds];
            let flipped: bool = msg_send![parent, isFlipped];
            let (width, height) = (bounds.size.width, bounds.size.height);
            let frame = |from_top: f64, tall: f64| {
                let y = if flipped {
                    from_top
                } else {
                    height - from_top - tall
                };
                NSRect::new(NSPoint::new(0.0, y), NSSize::new(width, tall.max(0.0)))
            };
            let page_height = (height - inset - TOP_ROW_HEIGHT - TAB_BAR_HEIGHT).max(0.0);
            let _: () = msg_send![&*top, setFrame: frame(inset, TOP_ROW_HEIGHT)];
            let _: () = msg_send![
                &*tabs,
                setFrame: frame(height - TAB_BAR_HEIGHT, TAB_BAR_HEIGHT)
            ];
            if let Some(page) = page {
                let _: () = msg_send![&*page, setFrame: frame(inset + TOP_ROW_HEIGHT, page_height)];
            }
        }
    }

    /// Records how far the top of the top row is below the top of the main
    /// window's content area, the part its title bar does not cover.
    fn record_top_row_offset() {
        let Some((top, _)) = views() else {
            return;
        };
        // Safe: reads frames of a live view and of its live window, on the
        // main thread.
        unsafe {
            let window: *const AnyObject = msg_send![&*top, window];
            let Some(window) = window.as_ref() else {
                return;
            };
            let frame: NSRect = msg_send![window, frame];
            let mask: usize = msg_send![window, styleMask];
            let content: NSRect = msg_send![
                class!(NSWindow),
                contentRectForFrameRect: frame,
                styleMask: mask & !FULL_SIZE_CONTENT_VIEW
            ];
            let bounds: NSRect = msg_send![&*top, bounds];
            let in_window: NSRect =
                msg_send![&*top, convertRect: bounds, toView: std::ptr::null::<AnyObject>()];
            let on_screen: NSRect = msg_send![window, convertRectToScreen: in_window];
            let content_top = content.origin.y + content.size.height;
            let row_top = on_screen.origin.y + on_screen.size.height;
            super::set_top_row_offset(content_top - row_top);
        }
    }

    /// Lays the bars out at the top row's width.
    fn layout_bars() {
        let Some((top, _)) = views() else {
            return;
        };
        // Safe: reads the frame of a live view, on the main thread.
        let top_frame: NSRect = unsafe { msg_send![&*top, frame] };
        super::with(|bars| bars.layout(top_frame.size.width, &Painter));
    }

    /// Gives a document window, a child window of the main window, the
    /// keyboard focus within the app, without bringing it or the app to the
    /// front.
    pub fn focus_document(window: &tauri::WebviewWindow) {
        if let Ok(document) = window.ns_window() {
            // Safe: Tauri hands out the live NSWindow, used on the main
            // thread.
            unsafe {
                let _: () = msg_send![document.cast::<AnyObject>(), makeKeyWindow];
            }
        }
    }

    /// Keeps a document window over the area between the top row and the
    /// tab bar while it is visible: once it is visible it is made a child
    /// window of the main window, which AppKit moves along with the main
    /// window, and `layout` sizes it whenever the main window's content is
    /// resized. A child window is put on screen when it is added, so a
    /// hidden one is added when it is attached again after being shown.
    /// Only this window is put over that area; nothing else is laid out,
    /// unless no layout has been made yet.
    pub fn attach(window: &tauri::WebviewWindow) {
        let Ok(document) = window.ns_window() else {
            return;
        };
        let Some((top, _)) = views() else {
            return;
        };
        // Safe: Tauri hands out the live NSWindow, used on the main thread,
        // and the top row's view is live.
        unsafe {
            let Some(document) = Retained::retain(document as *mut AnyObject) else {
                return;
            };
            let main: *mut AnyObject = msg_send![&*top, window];
            let Some(main) = main.as_ref() else {
                return;
            };
            let parent: *mut AnyObject = msg_send![&*document, parentWindow];
            let visible: bool = msg_send![&*document, isVisible];
            if visible && !std::ptr::eq(parent, main) {
                let _: () = msg_send![main, addChildWindow: &*document, ordered: ABOVE];
            }
            if LAID_OUT.with(Cell::get) {
                if let Some((_, Some(on_screen))) = document_area() {
                    place(&document, on_screen);
                }
            }
            forget_closed();
            let known = DOCUMENTS.with(|documents| {
                documents
                    .borrow()
                    .iter()
                    .any(|known| std::ptr::eq(&**known, &*document))
            });
            if !known {
                part_of_main_window(&document);
                hold_in_area(&document);
                DOCUMENTS.with(|documents| documents.borrow_mut().push(document));
            }
        }
        if !LAID_OUT.with(Cell::get) {
            layout();
        }
    }

    /// Puts the bars' views in the main window's content view, the top row
    /// above the webview and the tab bar below it, with the webview fitted
    /// between them, all three kept so by their autoresizing masks.
    pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
        let app = window.app_handle().clone();
        let ns_window = window.ns_window()? as usize;
        window.with_webview(move |webview| {
            // Safe: Tauri hands out the live WKWebView and window, on the
            // main thread, where they are used.
            unsafe {
                let ns_window = ns_window as *mut AnyObject;
                let Some(page) = webview.inner().cast::<AnyObject>().as_ref() else {
                    return;
                };
                let content: *mut AnyObject = msg_send![ns_window, contentView];
                let parent: Retained<AnyObject> = if std::ptr::eq(content, page) {
                    let frame: NSRect = msg_send![page, frame];
                    let holder: Allocated<AnyObject> = msg_send![class!(NSView), alloc];
                    let holder: Retained<AnyObject> = msg_send![holder, initWithFrame: frame];
                    let _: () = msg_send![ns_window, setContentView: &*holder];
                    let _: () = msg_send![&*holder, addSubview: page];
                    holder
                } else {
                    let parent: *mut AnyObject = msg_send![page, superview];
                    let Some(parent) = Retained::retain(parent) else {
                        return;
                    };
                    parent
                };
                let bounds: NSRect = msg_send![&*parent, bounds];
                let flipped: bool = msg_send![&*parent, isFlipped];
                let (width, height) = (bounds.size.width, bounds.size.height);
                let page_height = (height - TOP_ROW_HEIGHT - TAB_BAR_HEIGHT).max(0.0);
                let frame = |from_top: f64, tall: f64| {
                    let y = if flipped {
                        from_top
                    } else {
                        height - from_top - tall
                    };
                    NSRect::new(NSPoint::new(0.0, y), NSSize::new(width, tall))
                };
                let (keeps_top, keeps_bottom) = if flipped {
                    (MAX_Y_MARGIN, MIN_Y_MARGIN)
                } else {
                    (MIN_Y_MARGIN, MAX_Y_MARGIN)
                };
                let _: () = msg_send![page, setFrame: frame(TOP_ROW_HEIGHT, page_height)];
                let _: () = msg_send![page, setAutoresizingMask: WIDTH_SIZABLE | HEIGHT_SIZABLE];
                let top = bar_view(frame(0.0, TOP_ROW_HEIGHT));
                let tabs = bar_view(frame(height - TAB_BAR_HEIGHT, TAB_BAR_HEIGHT));
                let _: () = msg_send![&*top, setAutoresizingMask: WIDTH_SIZABLE | keeps_top];
                let _: () = msg_send![&*tabs, setAutoresizingMask: WIDTH_SIZABLE | keeps_bottom];
                let _: () = msg_send![&*parent, addSubview: &*top];
                let _: () = msg_send![&*parent, addSubview: &*tabs];
                VIEWS.with(|views| *views.borrow_mut() = Some((top, tabs)));
                PAGE.with(|kept| {
                    *kept.borrow_mut() = Retained::retain(std::ptr::from_ref(page).cast_mut())
                });
            }
            APP.with(|handle| *handle.borrow_mut() = Some(app));
            layout();
        })
    }

    /// Marks both bars' views to be drawn again.
    fn mark_views() {
        if let Some((top, tabs)) = views() {
            // Safe: marks live views to be drawn, on the main thread.
            unsafe {
                let _: () = msg_send![&*top, setNeedsDisplay: true];
                let _: () = msg_send![&*tabs, setNeedsDisplay: true];
            }
        }
    }

    /// Lays the bars out and paints them again, and keeps their
    /// transitions moving while they change.
    pub fn redraw() {
        layout_bars();
        mark_views();
        let Some(app) = APP.with(|handle| handle.borrow().clone()) else {
            return;
        };
        if TICKING.swap(true, Ordering::SeqCst) {
            return;
        }
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(std::time::Duration::from_millis(16));
                let (sender, receiver) = std::sync::mpsc::channel();
                let handle = app.clone();
                let posted = app.run_on_main_thread(move || {
                    let changing = super::tick(&handle);
                    mark_views();
                    let _ = sender.send(changing);
                });
                if posted.is_err() || receiver.recv() != Ok(true) {
                    break;
                }
            }
            TICKING.store(false, Ordering::SeqCst);
        });
    }
}
