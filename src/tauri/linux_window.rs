//! What the main window's sizing needs on Linux and GTK does not give it.
//!
//! On a Wayland desktop GTK 3 is not told what part of the screen the
//! desktop leaves free of its own bars: it gives the whole monitor as the
//! work area. The desktop publishes that part on the X server it runs for
//! X11 programs, so it is read from there.
//!
//! And a window whose title bar GTK itself draws has that bar inside it,
//! which the sizes the window gives before it is shown do not count.

use gtk::prelude::*;
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{AtomEnum, ConnectionExt as _};

/// A rectangle: left, top, width and height.
type Area = (f64, f64, f64, f64);

/// The work area that is on a monitor, from the work areas a desktop
/// publishes, four numbers each: the first whose top left corner is inside
/// the monitor.
fn work_area_on(areas: &[u32], monitor: Area) -> Option<Area> {
    areas
        .chunks_exact(4)
        .map(|area| {
            (
                f64::from(area[0]),
                f64::from(area[1]),
                f64::from(area[2]),
                f64::from(area[3]),
            )
        })
        .find(|(x, y, _, _)| {
            *x >= monitor.0
                && *x < monitor.0 + monitor.2
                && *y >= monitor.1
                && *y < monitor.1 + monitor.3
        })
}

/// The part of the screen the desktop leaves free on the monitor the
/// window starts on, in physical pixels: left, top, width and height.
/// Nothing on X11, where GTK has it itself, and nothing when the desktop
/// runs no X server or publishes no work area there.
pub fn free_area(window: &tauri::WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    let gtk_window = window.gtk_window().ok()?;
    let display = gtk_window.display();
    if display.type_().name() != "GdkWaylandDisplay" {
        return None;
    }
    let monitors: Vec<gtk::gdk::Rectangle> = (0..display.n_monitors())
        .filter_map(|index| display.monitor(index))
        .map(|monitor| monitor.geometry())
        .collect();
    let monitor = display
        .primary_monitor()
        .map(|monitor| monitor.geometry())
        .or_else(|| monitors.first().copied())?;
    let desktop_width = monitors
        .iter()
        .map(|monitor| monitor.x() + monitor.width())
        .max()?;
    let (connection, screen) = x11rb::connect(None).ok()?;
    let root = connection.setup().roots.get(screen)?;
    let numbers = |name: &str| -> Option<Vec<u32>> {
        let atom = connection
            .intern_atom(false, name.as_bytes())
            .ok()?
            .reply()
            .ok()?
            .atom;
        let reply = connection
            .get_property(false, root.root, atom, AtomEnum::CARDINAL, 0, 1024)
            .ok()?
            .reply()
            .ok()?;
        Some(reply.value32()?.collect())
    };
    let desktop = numbers("_NET_CURRENT_DESKTOP")
        .and_then(|current| current.first().copied())
        .unwrap_or(0);
    let areas = numbers(&format!("_GTK_WORKAREAS_D{desktop}"))
        .filter(|areas| areas.len() >= 4)
        .or_else(|| numbers("_NET_WORKAREA"))?;
    // The X server's pixels to one of GTK's units, as the X server may be
    // scaled differently from the desktop's units.
    let per_unit = f64::from(root.width_in_pixels) / f64::from(desktop_width.max(1));
    let on_x = |value: i32| f64::from(value) * per_unit;
    let (x, y, width, height) = work_area_on(
        &areas,
        (
            on_x(monitor.x()),
            on_x(monitor.y()),
            on_x(monitor.width()),
            on_x(monitor.height()),
        ),
    )?;
    let physical = f64::from(gtk_window.scale_factor()) / per_unit;
    Some((
        (x * physical).round() as i32,
        (y * physical).round() as i32,
        (width * physical).round() as u32,
        (height * physical).round() as u32,
    ))
}

/// The height of the title bar GTK itself draws inside the window, in
/// physical pixels, or zero for a window whose frame the desktop draws.
pub fn title_bar_height(window: &tauri::WebviewWindow) -> u32 {
    let Ok(gtk_window) = window.gtk_window() else {
        return 0;
    };
    gtk_window.realize();
    let mut height = 0;
    gtk_window.forall(|child| {
        if child.is::<gtk::HeaderBar>() {
            height = child.preferred_height().1;
        }
    });
    (height * gtk_window.scale_factor()).max(0) as u32
}

/// The height of that title bar, for a thread that is not the main one,
/// where GTK must not be called: the main thread is asked for it.
#[cfg(feature = "test-hooks")]
pub fn title_bar_height_from_any_thread(window: &tauri::WebviewWindow) -> u32 {
    let (sender, receiver) = std::sync::mpsc::channel();
    let asked = window.clone();
    let sent = window.run_on_main_thread(move || {
        let _ = sender.send(title_bar_height(&asked));
    });
    if sent.is_err() {
        return 0;
    }
    receiver.recv().unwrap_or(0)
}

/// Where something is laid out on a window's surface, in GTK's units: left,
/// top, width and height.
type Place = (i32, i32, i32, i32);

/// The bounds of a window on its surface, from where its title bar and its
/// content are laid out there: from the title bar's top left corner, as
/// wide as the title bar, down to the bottom of the content.
fn frame_on_surface(bar: Place, content: Place) -> Place {
    (bar.0, bar.1, bar.2, content.1 + content.3 - bar.1)
}

/// The bounds of a window whose title bar GTK itself draws, in physical
/// pixels. GTK draws such a window's shadow on the window's own surface,
/// around the window, and GDK counts the whole surface as the window's
/// frame, so the bounds are taken from where the title bar and the content
/// are laid out on the surface. None for a window whose frame the desktop
/// draws, for one that is not laid out yet, and off the main thread, where
/// GTK must not be called.
pub fn drawn_frame<R: tauri::Runtime>(window: &tauri::Window<R>) -> Option<crate::ScreenRect> {
    if !gtk::is_initialized_main_thread() {
        return None;
    }
    let gtk_window = window.gtk_window().ok()?;
    let surface = gtk_window.window()?.frame_extents();
    let mut bar = None;
    gtk_window.forall(|child| {
        if child.is::<gtk::HeaderBar>() && child.is_visible() {
            bar = Some(child.allocation());
        }
    });
    let bar = bar?;
    let content = gtk_window.child()?.allocation();
    if bar.width() <= 1 || content.height() <= 1 {
        return None;
    }
    let (x, y, width, height) = frame_on_surface(
        (bar.x(), bar.y(), bar.width(), bar.height()),
        (content.x(), content.y(), content.width(), content.height()),
    );
    let scale = window.scale_factor().ok()?;
    let physical = |value: i32| (f64::from(value) * scale).round() as i32;
    Some(crate::ScreenRect {
        x: physical(surface.x() + x),
        y: physical(surface.y() + y),
        width: physical(width).max(0) as u32,
        height: physical(height).max(0) as u32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_window_takes_the_work_area_that_is_on_the_monitor() {
        let areas = [67, 32, 1853, 1048, 1920, 0, 2560, 1440];
        assert_eq!(
            work_area_on(&areas, (0.0, 0.0, 1920.0, 1080.0)),
            Some((67.0, 32.0, 1853.0, 1048.0))
        );
        assert_eq!(
            work_area_on(&areas, (1920.0, 0.0, 2560.0, 1440.0)),
            Some((1920.0, 0.0, 2560.0, 1440.0))
        );
    }

    #[test]
    fn linux_window_takes_no_work_area_when_none_is_on_the_monitor() {
        assert_eq!(
            work_area_on(&[67, 32, 1853, 1048], (1920.0, 0.0, 2560.0, 1440.0)),
            None
        );
        assert_eq!(
            work_area_on(&[67, 32, 1853], (0.0, 0.0, 1920.0, 1080.0)),
            None
        );
        assert_eq!(work_area_on(&[], (0.0, 0.0, 1920.0, 1080.0)), None);
    }

    #[test]
    fn linux_window_frame_leaves_out_the_shadow_around_a_window_gtk_draws() {
        assert_eq!(
            frame_on_surface((26, 23, 1216, 37), (26, 60, 1216, 987)),
            (26, 23, 1216, 1024)
        );
    }
}
