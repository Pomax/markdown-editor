//! A mouse the kernel makes for the runner: an input device made through
//! `/dev/uinput`, which the desktop takes up as it takes up a mouse that is
//! plugged in. It says where the pointer is on the desktop, as a tablet or
//! a virtual machine's mouse does, so the pointer goes to a point and not a
//! distance from where it was, and it has the left, the middle and the
//! right button.
//!
//! The user at the screen has to be allowed to open `/dev/uinput`: the
//! device belongs to the `input` group, and the user is in it.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::os::fd::AsRawFd;

/// The kernel's event types and codes the mouse uses.
const EV_SYN: u16 = 0x00;
const EV_KEY: u16 = 0x01;
const EV_ABS: u16 = 0x03;
const SYN_REPORT: u16 = 0;
const ABS_X: u16 = 0x00;
const ABS_Y: u16 = 0x01;
const BTN_LEFT: u16 = 0x110;
const BTN_RIGHT: u16 = 0x111;
const BTN_MIDDLE: u16 = 0x112;

/// The kernel's property of a device that needs a pointer on the screen to
/// show where it is, as a mouse does and a touchscreen does not.
const INPUT_PROP_POINTER: u16 = 0x00;

/// The bus a device that is no hardware says it is on.
const BUS_VIRTUAL: u16 = 0x06;

/// The largest value of each axis: the desktop is this many steps wide and
/// high for the mouse, whatever its size, far more than it has pixels.
const AXIS_MAX: i32 = 0xffff;

/// The request number of a uinput call that takes nothing.
const fn request(number: u8) -> libc::c_ulong {
    ((b'U' as libc::c_ulong) << 8) | number as libc::c_ulong
}

/// The request number of a uinput call that hands the kernel a value of a
/// size.
const fn request_with(number: u8, size: usize) -> libc::c_ulong {
    (1 << 30) | ((size as libc::c_ulong) << 16) | request(number)
}

const UI_DEV_CREATE: libc::c_ulong = request(1);
const UI_DEV_DESTROY: libc::c_ulong = request(2);
const UI_DEV_SETUP: libc::c_ulong = request_with(3, size_of::<Setup>());
const UI_ABS_SETUP: libc::c_ulong = request_with(4, size_of::<AxisSetup>());
const UI_SET_EVBIT: libc::c_ulong = request_with(100, size_of::<libc::c_int>());
const UI_SET_KEYBIT: libc::c_ulong = request_with(101, size_of::<libc::c_int>());
const UI_SET_ABSBIT: libc::c_ulong = request_with(103, size_of::<libc::c_int>());
const UI_SET_PROPBIT: libc::c_ulong = request_with(110, size_of::<libc::c_int>());

/// The kernel's `input_id`. The kernel is what reads it, and the four
/// structures after it.
#[allow(dead_code)]
#[repr(C)]
struct Id {
    bus: u16,
    vendor: u16,
    product: u16,
    version: u16,
}

/// The kernel's `uinput_setup`.
#[allow(dead_code)]
#[repr(C)]
struct Setup {
    id: Id,
    name: [u8; 80],
    effects: u32,
}

/// The kernel's `input_absinfo`.
#[allow(dead_code)]
#[repr(C)]
struct Axis {
    value: i32,
    minimum: i32,
    maximum: i32,
    fuzz: i32,
    flat: i32,
    resolution: i32,
}

/// The kernel's `uinput_abs_setup`.
#[allow(dead_code)]
#[repr(C)]
struct AxisSetup {
    code: u16,
    axis: Axis,
}

/// The kernel's `input_event`.
#[allow(dead_code)]
#[repr(C)]
struct Event {
    time: libc::timeval,
    kind: u16,
    code: u16,
    value: i32,
}

/// The value an axis takes for a place along the desktop's width or
/// height: the middle of that unit of the desktop, in the axis's steps, and
/// never the axis's last step, which is kept for `Mouse::to` to come from.
/// The desktop spreads an axis over all of itself, from its left or top
/// edge, which is where its units count from.
pub fn axis_value(place: f64, length: f64) -> i32 {
    let steps = f64::from(AXIS_MAX + 1);
    let value = ((place.floor() + 0.5) / length.max(1.0) * steps).floor();
    (value as i32).clamp(0, AXIS_MAX - 1)
}

/// The places a mouse is at on its way from one place to another, as a
/// hand moves it: along the straight line between them, in a number of
/// steps that take the same time each, short ones at first, longer ones in
/// the middle and short ones again at the end. The last one is the place
/// it goes to.
pub fn way(from: (f64, f64), to: (f64, f64), steps: u32) -> impl Iterator<Item = (f64, f64)> {
    let steps = steps.max(1);
    (1..=steps).map(move |step| {
        let part = f64::from(step) / f64::from(steps);
        let along = part * part * part * (part * (part * 6.0 - 15.0) + 10.0);
        (
            from.0 + (to.0 - from.0) * along,
            from.1 + (to.1 - from.1) * along,
        )
    })
}

pub struct Mouse {
    device: File,
}

impl Mouse {
    /// Makes the mouse. The desktop takes it up a moment later, and what
    /// the mouse says before then is lost.
    pub fn new() -> Result<Mouse, String> {
        let device = OpenOptions::new()
            .write(true)
            .open("/dev/uinput")
            .map_err(|error| {
                format!(
                    "no mouse can be made, as /dev/uinput does not open: {error}. The user at \
                     the screen has to be in the group the device belongs to, since before \
                     logging in"
                )
            })?;
        let mouse = Mouse { device };
        mouse.set(UI_SET_PROPBIT, INPUT_PROP_POINTER)?;
        mouse.set(UI_SET_EVBIT, EV_KEY)?;
        mouse.set(UI_SET_EVBIT, EV_ABS)?;
        for button in [BTN_LEFT, BTN_RIGHT, BTN_MIDDLE] {
            mouse.set(UI_SET_KEYBIT, button)?;
        }
        for code in [ABS_X, ABS_Y] {
            mouse.set(UI_SET_ABSBIT, code)?;
            let axis = Axis {
                value: 0,
                minimum: 0,
                maximum: AXIS_MAX,
                fuzz: 0,
                flat: 0,
                resolution: 0,
            };
            mouse.hand(UI_ABS_SETUP, &AxisSetup { code, axis })?;
        }
        let mut name = [0; 80];
        let called = b"Markdown Editor test mouse";
        name[..called.len()].copy_from_slice(called);
        let id = Id {
            bus: BUS_VIRTUAL,
            vendor: 1,
            product: 1,
            version: 1,
        };
        mouse.hand(
            UI_DEV_SETUP,
            &Setup {
                id,
                name,
                effects: 0,
            },
        )?;
        mouse.call(UI_DEV_CREATE, 0)?;
        Ok(mouse)
    }

    /// Makes one uinput call with a number.
    fn call(&self, request: libc::c_ulong, value: libc::c_ulong) -> Result<(), String> {
        // Safe: the request takes a number, or nothing.
        let answer = unsafe { libc::ioctl(self.device.as_raw_fd(), request, value) };
        if answer < 0 {
            return Err(format!(
                "setting up the mouse: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    /// Tells the kernel a kind of event, a button or an axis the mouse has.
    fn set(&self, request: libc::c_ulong, code: u16) -> Result<(), String> {
        self.call(request, libc::c_ulong::from(code))
    }

    /// Hands the kernel a value a uinput call takes.
    fn hand<T>(&self, request: libc::c_ulong, value: &T) -> Result<(), String> {
        // Safe: the request reads a value of this type, which lives until
        // the call returns.
        let answer = unsafe { libc::ioctl(self.device.as_raw_fd(), request, value as *const T) };
        if answer < 0 {
            return Err(format!(
                "setting up the mouse: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    /// Has the mouse say events, and that they are one report.
    fn say(&mut self, events: &[(u16, u16, i32)]) -> Result<(), String> {
        let report = [(EV_SYN, SYN_REPORT, 0)];
        for (kind, code, value) in events.iter().chain(&report) {
            let event = Event {
                time: libc::timeval {
                    tv_sec: 0,
                    tv_usec: 0,
                },
                kind: *kind,
                code: *code,
                value: *value,
            };
            // Safe: an event is plain numbers, read as the bytes the kernel
            // takes it as.
            let bytes = unsafe {
                std::slice::from_raw_parts((&raw const event).cast::<u8>(), size_of::<Event>())
            };
            self.device
                .write_all(bytes)
                .map_err(|error| format!("the mouse does not take an event: {error}"))?;
        }
        Ok(())
    }

    /// Puts the pointer at a place of the desktop, given with the
    /// desktop's width and height, all in the desktop's units. The kernel
    /// passes on only a place that differs from the last one, so the
    /// pointer comes there from one step of the axes further on, which is
    /// within the same unit of the desktop: a place that is said again is
    /// passed on again.
    pub fn to(&mut self, (x, y): (f64, f64), (width, height): (f64, f64)) -> Result<(), String> {
        let (x, y) = (axis_value(x, width), axis_value(y, height));
        self.say(&[(EV_ABS, ABS_X, x + 1), (EV_ABS, ABS_Y, y + 1)])?;
        self.say(&[(EV_ABS, ABS_X, x), (EV_ABS, ABS_Y, y)])
    }

    /// Presses or releases a button, by its X button number: 1 is the left
    /// button, 2 the middle one and 3 the right one.
    pub fn button(&mut self, number: u8, pressed: bool) -> Result<(), String> {
        let button = match number {
            1 => BTN_LEFT,
            2 => BTN_MIDDLE,
            3 => BTN_RIGHT,
            _ => return Err(format!("no button {number}")),
        };
        self.say(&[(EV_KEY, button, i32::from(pressed))])
    }
}

impl Drop for Mouse {
    fn drop(&mut self) {
        let _ = self.call(UI_DEV_DESTROY, 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The unit of a desktop's length that an axis value is in, as the
    /// desktop works it out: the value's part of the axis, of the length.
    fn unit(value: i32, length: f64) -> f64 {
        (f64::from(value) / f64::from(AXIS_MAX + 1) * length).floor()
    }

    #[test]
    fn an_axis_value_and_the_step_after_it_are_in_the_unit_of_the_desktop_asked_for() {
        for (place, length) in [
            (0.0, 1920.0),
            (1099.0, 1920.0),
            (1919.0, 1920.0),
            (295.4, 1080.0),
            (2500.0, 3840.0),
        ] {
            let value = axis_value(place, length);
            assert_eq!(unit(value, length), place.floor());
            assert_eq!(unit(value + 1, length), place.floor());
        }
    }

    #[test]
    fn a_place_off_the_desktop_is_the_nearest_step_of_the_axis() {
        assert_eq!(axis_value(-40.0, 1920.0), 0);
        assert_eq!(axis_value(5000.0, 1920.0), AXIS_MAX - 1);
    }

    #[test]
    fn the_way_to_a_place_ends_there_and_has_no_jump_in_it() {
        let (from, to) = ((100.0, 900.0), (1099.0, 295.0));
        let length = f64::hypot(to.0 - from.0, to.1 - from.1);
        let places: Vec<(f64, f64)> = way(from, to, 50).collect();
        assert_eq!(places.len(), 50);
        assert_eq!(places.last(), Some(&to));
        let mut before = from;
        for place in places {
            let step = f64::hypot(place.0 - before.0, place.1 - before.1);
            assert!(
                step <= length * 2.0 / 50.0,
                "a step of {step} on a way of {length}"
            );
            before = place;
        }
    }

    #[test]
    fn the_kernels_structures_have_the_sizes_the_kernel_has_them_at() {
        assert_eq!(size_of::<Setup>(), 92);
        assert_eq!(size_of::<AxisSetup>(), 28);
        assert_eq!(size_of::<Event>(), size_of::<libc::timeval>() + 8);
    }
}
