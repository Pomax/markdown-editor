//! The keys of a US keyboard on macOS, for the macOS test input: the app's
//! own (`mac_input.rs`) and the macOS runner's (`bin/mac-runner.rs`). A key
//! combination is written as Playwright writes it: `Meta+Shift+Z`, `End`,
//! `F10`.

use objc2_app_kit::NSEventModifierFlags;

/// Each key of a US keyboard that types a character: the character, the
/// character it types with Shift, and its virtual key code.
const TYPING_KEYS: &[(char, char, u16)] = &[
    ('a', 'A', 0),
    ('s', 'S', 1),
    ('d', 'D', 2),
    ('f', 'F', 3),
    ('h', 'H', 4),
    ('g', 'G', 5),
    ('z', 'Z', 6),
    ('x', 'X', 7),
    ('c', 'C', 8),
    ('v', 'V', 9),
    ('b', 'B', 11),
    ('q', 'Q', 12),
    ('w', 'W', 13),
    ('e', 'E', 14),
    ('r', 'R', 15),
    ('y', 'Y', 16),
    ('t', 'T', 17),
    ('1', '!', 18),
    ('2', '@', 19),
    ('3', '#', 20),
    ('4', '$', 21),
    ('6', '^', 22),
    ('5', '%', 23),
    ('=', '+', 24),
    ('9', '(', 25),
    ('7', '&', 26),
    ('-', '_', 27),
    ('8', '*', 28),
    ('0', ')', 29),
    (']', '}', 30),
    ('o', 'O', 31),
    ('u', 'U', 32),
    ('[', '{', 33),
    ('i', 'I', 34),
    ('p', 'P', 35),
    ('l', 'L', 37),
    ('j', 'J', 38),
    ('\'', '"', 39),
    ('k', 'K', 40),
    (';', ':', 41),
    ('\\', '|', 42),
    (',', '<', 43),
    ('/', '?', 44),
    ('n', 'N', 45),
    ('m', 'M', 46),
    ('.', '>', 47),
    (' ', ' ', 49),
    ('`', '~', 50),
];

/// A modifier key.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Modifier {
    Control,
    Shift,
    Option,
    Command,
}

impl Modifier {
    /// The modifier a Playwright key name means.
    pub fn named(name: &str) -> Option<Modifier> {
        match name.to_ascii_lowercase().as_str() {
            "control" | "ctrl" => Some(Modifier::Control),
            "shift" => Some(Modifier::Shift),
            "alt" => Some(Modifier::Option),
            "meta" | "controlormeta" => Some(Modifier::Command),
            _ => None,
        }
    }

    /// The modifier's virtual key code.
    pub fn code(self) -> u16 {
        match self {
            Modifier::Command => 55,
            Modifier::Shift => 56,
            Modifier::Option => 58,
            Modifier::Control => 59,
        }
    }

    /// The modifier's flag on an event.
    pub fn flag(self) -> NSEventModifierFlags {
        match self {
            Modifier::Command => NSEventModifierFlags::Command,
            Modifier::Shift => NSEventModifierFlags::Shift,
            Modifier::Option => NSEventModifierFlags::Option,
            Modifier::Control => NSEventModifierFlags::Control,
        }
    }
}

/// A key that is not a modifier.
#[derive(Debug, PartialEq)]
pub struct Key {
    pub code: u16,
    pub plain: String,
    pub shifted: String,
    pub needs_shift: bool,
    pub function: bool,
}

impl Key {
    /// A key whose character does not change with Shift.
    fn fixed(code: u16, character: char, function: bool) -> Key {
        Key {
            code,
            plain: character.to_string(),
            shifted: character.to_string(),
            needs_shift: false,
            function,
        }
    }

    /// The key that types a character, with Shift when the character needs
    /// it; a character no key types is sent as text.
    pub fn typing(character: char) -> Key {
        match character {
            '\n' => return Key::fixed(36, '\r', false),
            '\t' => return Key::fixed(48, '\t', false),
            _ => {}
        }
        for (plain, shifted, code) in TYPING_KEYS {
            if character == *plain || character == *shifted {
                return Key {
                    code: *code,
                    plain: plain.to_string(),
                    shifted: shifted.to_string(),
                    needs_shift: character == *shifted && plain != shifted,
                    function: false,
                };
            }
        }
        Key::fixed(0, character, false)
    }

    /// The key a Playwright key name means. A single letter names its key
    /// whatever its case, so Shift is held only when the combination names
    /// it; any other character is typed as it is written.
    pub fn named(name: &str) -> Option<Key> {
        let mut characters = name.chars();
        if let (Some(single), None) = (characters.next(), characters.next()) {
            let mut key = Key::typing(single);
            key.needs_shift = key.needs_shift && !single.is_ascii_alphabetic();
            return Some(key);
        }
        if let Some(number) = name.strip_prefix('F').and_then(|n| n.parse::<u32>().ok()) {
            const CODES: [u16; 12] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111];
            let code = *CODES.get(usize::try_from(number).ok()?.checked_sub(1)?)?;
            let character = char::from_u32(0xf703 + number)?;
            return Some(Key::fixed(code, character, true));
        }
        let typed = match name {
            "Comma" => Some(','),
            "Minus" => Some('-'),
            "Period" => Some('.'),
            "Equal" => Some('='),
            "Slash" => Some('/'),
            "Semicolon" => Some(';'),
            "Backquote" => Some('`'),
            "BracketLeft" => Some('['),
            "BracketRight" => Some(']'),
            "Backslash" => Some('\\'),
            "Quote" => Some('\''),
            "Space" => Some(' '),
            _ => None,
        };
        if let Some(character) = typed {
            return Some(Key::typing(character));
        }
        Some(match name {
            "Backspace" => Key::fixed(51, '\u{7f}', false),
            "Tab" => Key::fixed(48, '\t', false),
            "Enter" => Key::fixed(36, '\r', false),
            "Escape" => Key::fixed(53, '\u{1b}', false),
            "Insert" => Key::fixed(114, '\u{f727}', true),
            "Delete" => Key::fixed(117, '\u{f728}', true),
            "Home" => Key::fixed(115, '\u{f729}', true),
            "End" => Key::fixed(119, '\u{f72b}', true),
            "PageUp" => Key::fixed(116, '\u{f72c}', true),
            "PageDown" => Key::fixed(121, '\u{f72d}', true),
            "ArrowUp" => Key::fixed(126, '\u{f700}', true),
            "ArrowDown" => Key::fixed(125, '\u{f701}', true),
            "ArrowLeft" => Key::fixed(123, '\u{f702}', true),
            "ArrowRight" => Key::fixed(124, '\u{f703}', true),
            _ => return None,
        })
    }
}

/// A combination written as `Modifier+...+Key`: the modifiers to hold, and
/// the key to press, which a modifier on its own (`Alt`) does not have.
pub fn parse_combo(combo: &str) -> Result<(Vec<Modifier>, Option<Key>), String> {
    let parts: Vec<&str> = combo.split('+').collect();
    let (last, held) = parts
        .split_last()
        .ok_or_else(|| format!("no key in {combo:?}"))?;
    let mut modifiers = held
        .iter()
        .map(|name| Modifier::named(name).ok_or_else(|| format!("unknown modifier {name:?}")))
        .collect::<Result<Vec<Modifier>, String>>()?;
    if let Some(modifier) = Modifier::named(last) {
        modifiers.push(modifier);
        return Ok((modifiers, None));
    }
    let key = Key::named(last).ok_or_else(|| format!("unknown key {last:?} in {combo:?}"))?;
    Ok((modifiers, Some(key)))
}
