//! Pictures compared: where a part of one picture is shown in another, and
//! how much of it is the same there. The runner compares what the app says
//! it draws with what the screen shows, so that nothing is taken for the
//! app's that the screen does not show as the app's.

use std::collections::HashMap;

use image::RgbaImage;

/// How far apart a colour channel of two pixels may be for the pixels to
/// count as the same.
const CHANNEL: i16 = 8;

/// The part of a part's pixels that has to be the same for the part to
/// count as shown at a place.
pub const SHOWN: f64 = 0.99;

/// How many of a part's pixels that are not of its most common colour a
/// place is tried by before the whole part is compared there. One in ten
/// of them may differ at a place that is compared.
const MARKS: usize = 200;

/// A rectangle of a picture, in its pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Part {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// Whether two pixels are the same colour, whatever their alpha.
fn same(one: &[u8], other: &[u8]) -> bool {
    one.iter()
        .zip(other)
        .take(3)
        .all(|(one, other)| (i16::from(*one) - i16::from(*other)).abs() <= CHANNEL)
}

/// Whether a rectangle as large as a part, with its top left corner at a
/// place, is wholly inside a picture.
fn fits(picture: &RgbaImage, part: Part, at: (i64, i64)) -> bool {
    at.0 >= 0
        && at.1 >= 0
        && at.0 + i64::from(part.width) <= i64::from(picture.width())
        && at.1 + i64::from(part.height) <= i64::from(picture.height())
}

/// How much of a part of the reference picture the screen picture shows
/// with the part's top left corner at a place: the fraction of the part's
/// pixels that are the same there, or zero when the part is empty or is
/// not wholly inside both pictures.
pub fn shown(screen: &RgbaImage, reference: &RgbaImage, part: Part, at: (i64, i64)) -> f64 {
    let inside = fits(reference, part, (i64::from(part.x), i64::from(part.y)));
    if part.width == 0 || part.height == 0 || !inside || !fits(screen, part, at) {
        return 0.0;
    }
    let (left, top) = (at.0 as u32, at.1 as u32);
    let mut equal = 0u64;
    for line in 0..part.height {
        let wanted = row(reference, part.x, part.y + line, part.width);
        let there = row(screen, left, top + line, part.width);
        equal += if wanted == there {
            u64::from(part.width)
        } else {
            let pixels = wanted.chunks_exact(4).zip(there.chunks_exact(4));
            pixels.filter(|(wanted, there)| same(wanted, there)).count() as u64
        };
    }
    equal as f64 / (f64::from(part.width) * f64::from(part.height))
}

/// The black pixels of a picture, which are the ones whose red, green and
/// blue are all nothing: how many there are, and how many of them lie in
/// the bands of `edge` pixels at its right, at its bottom and at its top.
pub fn black(picture: &RgbaImage, edge: u32) -> [u64; 4] {
    let (width, height) = (picture.width(), picture.height());
    let (mut count, mut at_right, mut at_bottom, mut at_top) = (0, 0, 0, 0);
    for y in 0..height {
        let pixels = row(picture, 0, y, width).chunks_exact(4);
        for (x, pixel) in pixels.enumerate() {
            if pixel[..3] != [0, 0, 0] {
                continue;
            }
            count += 1;
            if x as u32 + edge >= width {
                at_right += 1;
            }
            if y + edge >= height {
                at_bottom += 1;
            }
            if y < edge {
                at_top += 1;
            }
        }
    }
    [count, at_right, at_bottom, at_top]
}

/// The bytes of a row of a picture, from a column on, a number of pixels
/// long: four bytes to the pixel.
fn row(picture: &RgbaImage, x: u32, y: u32, width: u32) -> &[u8] {
    let start = (y as usize * picture.width() as usize + x as usize) * 4;
    &picture.as_raw()[start..start + width as usize * 4]
}

/// How much of a part of a picture of the screen is built of an earlier and
/// a later picture of the same screen: the fraction of the part's pixels
/// that are the same as in the earlier one or the same as in the later one,
/// or zero when the part is empty or is not wholly inside all three. What
/// is drawn at one place and then moved, resized or taken away is in
/// neither of the two.
pub fn built(first: &RgbaImage, frame: &RgbaImage, last: &RgbaImage, part: Part) -> f64 {
    let at = (i64::from(part.x), i64::from(part.y));
    let inside = [first, frame, last]
        .iter()
        .all(|picture| fits(picture, part, at));
    if part.width == 0 || part.height == 0 || !inside {
        return 0.0;
    }
    let mut of_either = 0u64;
    for line in part.y..part.y + part.height {
        let there = row(frame, part.x, line, part.width);
        let early = row(first, part.x, line, part.width);
        let late = row(last, part.x, line, part.width);
        of_either += if there == early || there == late {
            u64::from(part.width)
        } else {
            let pixels = there
                .chunks_exact(4)
                .zip(early.chunks_exact(4))
                .zip(late.chunks_exact(4));
            pixels
                .filter(|((there, early), late)| same(there, early) || same(there, late))
                .count() as u64
        };
    }
    of_either as f64 / (f64::from(part.width) * f64::from(part.height))
}

/// Whether the screen picture has the pixels a part of the reference
/// picture is told by, with the part's top left corner at a place: all but
/// one in ten of its marks.
fn tells(
    screen: &RgbaImage,
    reference: &RgbaImage,
    part: Part,
    marks: &[(u32, u32)],
    (left, top): (u32, u32),
) -> bool {
    let may_differ = marks.len() / 10;
    let mut off = 0;
    marks.iter().all(|&(column, row)| {
        let wanted = reference.get_pixel(part.x + column, part.y + row);
        let there = screen.get_pixel(left + column, top + row);
        if !same(&wanted.0, &there.0) {
            off += 1;
        }
        off <= may_differ
    })
}

/// How much of a part the screen picture shows at a place, as `shown` has
/// it, when the part's marks are there, and zero when they are not, or the
/// part has none: a part that is mostly of one colour is not taken to be
/// where the screen happens to have that colour.
pub fn told(
    screen: &RgbaImage,
    reference: &RgbaImage,
    part: Part,
    marks: &[(u32, u32)],
    at: (i64, i64),
) -> f64 {
    let inside = fits(reference, part, (i64::from(part.x), i64::from(part.y)));
    if marks.is_empty() || !inside || !fits(screen, part, at) {
        return 0.0;
    }
    if !tells(screen, reference, part, marks, (at.0 as u32, at.1 as u32)) {
        return 0.0;
    }
    shown(screen, reference, part, at)
}

/// The pixels a part is told by: some of those that are not of its most
/// common colour, evenly spread, each as its column and row in the part.
pub fn marks(reference: &RgbaImage, part: Part) -> Vec<(u32, u32)> {
    let mut counts: HashMap<[u8; 3], u32> = HashMap::new();
    for row in 0..part.height {
        for column in 0..part.width {
            let pixel = reference.get_pixel(part.x + column, part.y + row).0;
            *counts.entry([pixel[0], pixel[1], pixel[2]]).or_default() += 1;
        }
    }
    let Some(common) = counts
        .into_iter()
        .max_by_key(|(_, count)| *count)
        .map(|(colour, _)| colour)
    else {
        return Vec::new();
    };
    let mut others = Vec::new();
    for row in 0..part.height {
        for column in 0..part.width {
            let pixel = reference.get_pixel(part.x + column, part.y + row).0;
            if !same(&pixel, &common) {
                others.push((column, row));
            }
        }
    }
    let step = others.len().div_ceil(MARKS).max(1);
    others.into_iter().step_by(step).collect()
}

/// The places in the screen picture where a part of the reference picture
/// is shown, each with how much of the part is the same there, the best
/// first. A part of one colour is told by nothing, and is an error.
pub fn find(
    screen: &RgbaImage,
    reference: &RgbaImage,
    part: Part,
) -> Result<Vec<(u32, u32, f64)>, String> {
    if !fits(reference, part, (i64::from(part.x), i64::from(part.y))) {
        return Err("the part is not inside the picture it is a part of".to_string());
    }
    let marks = marks(reference, part);
    if marks.is_empty() {
        return Err("the part is of one colour, so nothing tells where it is".to_string());
    }
    let mut places = Vec::new();
    if part.width > screen.width() || part.height > screen.height() {
        return Ok(places);
    }
    for top in 0..=screen.height() - part.height {
        for left in 0..=screen.width() - part.width {
            if !tells(screen, reference, part, &marks, (left, top)) {
                continue;
            }
            let fraction = shown(screen, reference, part, (i64::from(left), i64::from(top)));
            if fraction >= SHOWN {
                places.push((left, top, fraction));
            }
        }
    }
    places.sort_by(|one, other| other.2.total_cmp(&one.2));
    Ok(places)
}

/// How many pixels of two parts of the screen, each given as its RGBA
/// bytes, are not the same colour, or, for parts of different sizes, how
/// many pixels the larger has.
pub fn changed(one: &[u8], other: &[u8]) -> u64 {
    if one.len() != other.len() {
        return (one.len().max(other.len()) / 4) as u64;
    }
    if one == other {
        return 0;
    }
    one.chunks_exact(4)
        .zip(other.chunks_exact(4))
        .filter(|(one, other)| !same(one, other))
        .count() as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn the_pixels_that_are_not_the_same_in_two_pictures_are_counted() {
        let white = RgbaImage::from_pixel(4, 3, Rgba([255, 255, 255, 255]));
        let mut marked = white.clone();
        marked.put_pixel(1, 1, Rgba([0, 0, 0, 255]));
        marked.put_pixel(2, 2, Rgba([250, 250, 250, 255]));
        assert_eq!(changed(white.as_raw(), white.as_raw()), 0);
        assert_eq!(changed(white.as_raw(), marked.as_raw()), 1);
        assert_eq!(changed(white.as_raw(), RgbaImage::new(5, 3).as_raw()), 15);
    }

    /// A grey screen with a patterned part of a reference picture put on it
    /// at a place.
    fn screen_with(reference: &RgbaImage, part: Part, at: (u32, u32)) -> RgbaImage {
        let mut screen = RgbaImage::from_pixel(60, 40, Rgba([120, 120, 120, 255]));
        for row in 0..part.height {
            for column in 0..part.width {
                let pixel = *reference.get_pixel(part.x + column, part.y + row);
                screen.put_pixel(at.0 + column, at.1 + row, pixel);
            }
        }
        screen
    }

    /// A white picture with a dark pattern in the rectangle of the part.
    fn reference() -> (RgbaImage, Part) {
        let part = Part {
            x: 5,
            y: 3,
            width: 12,
            height: 6,
        };
        let mut picture = RgbaImage::from_pixel(30, 20, Rgba([255, 255, 255, 255]));
        for (column, row) in [(0, 0), (3, 1), (4, 1), (7, 2), (8, 4), (11, 5), (2, 5)] {
            picture.put_pixel(part.x + column, part.y + row, Rgba([20, 40, 60, 255]));
        }
        (picture, part)
    }

    #[test]
    fn a_part_is_found_where_the_screen_shows_it_and_nowhere_else() {
        let (reference, part) = reference();
        let screen = screen_with(&reference, part, (23, 11));
        assert_eq!(find(&screen, &reference, part), Ok(vec![(23, 11, 1.0)]));
    }

    #[test]
    fn a_part_the_screen_does_not_show_is_found_nowhere() {
        let (reference, part) = reference();
        let screen = RgbaImage::from_pixel(60, 40, Rgba([255, 255, 255, 255]));
        assert_eq!(find(&screen, &reference, part), Ok(vec![]));
    }

    #[test]
    fn a_part_larger_than_the_screen_is_found_nowhere() {
        let (reference, part) = reference();
        let screen = RgbaImage::from_pixel(8, 4, Rgba([255, 255, 255, 255]));
        assert_eq!(find(&screen, &reference, part), Ok(vec![]));
    }

    #[test]
    fn a_part_of_one_colour_is_not_looked_for() {
        let (reference, _) = reference();
        let blank = Part {
            x: 20,
            y: 12,
            width: 6,
            height: 4,
        };
        let screen = RgbaImage::from_pixel(60, 40, Rgba([255, 255, 255, 255]));
        assert!(find(&screen, &reference, blank).is_err());
    }

    /// A grey picture with a white block of four by three pixels at a
    /// place.
    fn with_block(at: Option<(u32, u32)>) -> RgbaImage {
        let mut picture = RgbaImage::from_pixel(20, 10, Rgba([120, 120, 120, 255]));
        if let Some((left, top)) = at {
            for row in 0..3 {
                for column in 0..4 {
                    picture.put_pixel(left + column, top + row, Rgba([255, 255, 255, 255]));
                }
            }
        }
        picture
    }

    const WHOLE: Part = Part {
        x: 0,
        y: 0,
        width: 20,
        height: 10,
    };

    #[test]
    fn black_pixels_are_counted_in_all_and_in_the_bands_at_three_edges() {
        let mut picture = RgbaImage::from_pixel(20, 10, Rgba([250, 250, 250, 255]));
        for (x, y) in [(0, 0), (19, 0), (10, 5), (3, 9), (19, 9)] {
            picture.put_pixel(x, y, Rgba([0, 0, 0, 255]));
        }
        picture.put_pixel(5, 5, Rgba([0, 0, 1, 255]));
        assert_eq!(black(&picture, 2), [5, 2, 2, 2]);
    }

    #[test]
    fn a_part_of_mostly_one_colour_is_not_told_where_the_screen_has_only_that_colour() {
        let part = Part {
            x: 2,
            y: 2,
            width: 20,
            height: 10,
        };
        let mut reference = RgbaImage::from_pixel(30, 20, Rgba([255, 255, 255, 255]));
        reference.put_pixel(9, 6, Rgba([20, 40, 60, 255]));
        let marks = marks(&reference, part);
        let blank = RgbaImage::from_pixel(30, 20, Rgba([255, 255, 255, 255]));
        assert!(shown(&blank, &reference, part, (2, 2)) >= SHOWN);
        assert_eq!(told(&blank, &reference, part, &marks, (2, 2)), 0.0);
        assert_eq!(told(&reference, &reference, part, &marks, (2, 2)), 1.0);
    }

    #[test]
    fn a_picture_that_shows_the_first_or_the_last_everywhere_is_built_of_them() {
        let (empty, drawn) = (with_block(None), with_block(Some((8, 4))));
        assert_eq!(built(&empty, &empty, &drawn, WHOLE), 1.0);
        assert_eq!(built(&empty, &drawn, &drawn, WHOLE), 1.0);
    }

    #[test]
    fn what_is_drawn_somewhere_else_first_is_not_built_of_the_first_and_the_last() {
        let (empty, drawn) = (with_block(None), with_block(Some((8, 4))));
        let elsewhere = with_block(Some((2, 4)));
        assert_eq!(built(&empty, &elsewhere, &drawn, WHOLE), 188.0 / 200.0);
        let outside = Part { x: 15, ..WHOLE };
        assert_eq!(built(&empty, &elsewhere, &drawn, outside), 0.0);
    }

    #[test]
    fn how_much_of_a_part_is_shown_is_counted_at_the_place_asked_about() {
        let (reference, part) = reference();
        let screen = screen_with(&reference, part, (23, 11));
        assert_eq!(shown(&screen, &reference, part, (23, 11)), 1.0);
        assert!(shown(&screen, &reference, part, (24, 11)) < SHOWN);
        assert_eq!(shown(&screen, &reference, part, (55, 11)), 0.0);
        assert_eq!(shown(&screen, &reference, part, (-1, 11)), 0.0);
    }
}
