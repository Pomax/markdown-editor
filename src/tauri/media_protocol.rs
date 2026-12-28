//! The `media` protocol, through which the page loads local image, audio
//! and video files, and the local scripts of a document, served over HTTP
//! on the loopback interface (see `serve_loopback`). A request's path is
//! `/` followed by the file's path, percent-encoded. Only files with an
//! image, audio or video extension, or `.js`, are served; every response
//! says what it holds and carries `X-Content-Type-Options: nosniff`, and
//! none but a script's carries a CORS header, so a page script cannot read
//! another file's bytes. A script's carries one because a module script
//! does not load without it. Byte-range requests are answered, so media
//! can seek.

/// The most bytes one response carries for a range with no end, so a
/// large video is read a part at a time.
pub const MAX_CHUNK: u64 = 4 * 1024 * 1024;

/// The `Content-Type` of each extension the protocol serves.
const TYPES: [(&str, &str); 24] = [
    ("png", "image/png"),
    ("apng", "image/apng"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("bmp", "image/bmp"),
    ("webp", "image/webp"),
    ("svg", "image/svg+xml"),
    ("ico", "image/x-icon"),
    ("avif", "image/avif"),
    ("mp3", "audio/mpeg"),
    ("wav", "audio/wav"),
    ("ogg", "audio/ogg"),
    ("oga", "audio/ogg"),
    ("opus", "audio/ogg"),
    ("m4a", "audio/mp4"),
    ("aac", "audio/aac"),
    ("flac", "audio/flac"),
    ("weba", "audio/webm"),
    ("mp4", "video/mp4"),
    ("m4v", "video/mp4"),
    ("webm", "video/webm"),
    ("ogv", "video/ogg"),
    ("mov", "video/quicktime"),
];

/// The `Content-Type` of a script, a file with the `js` extension.
const SCRIPT_TYPE: &str = "text/javascript";

/// The `Content-Type` of a response that holds no file.
const NO_FILE_TYPE: &str = "text/plain; charset=utf-8";

/// A response: its status, its headers and its body.
#[derive(Debug)]
pub struct Reply {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

/// The files the protocol reads, passed in so the tests touch no disk.
pub trait Files {
    /// The file's length, or none when there is no such file.
    fn len(&self, path: &str) -> Option<u64>;
    /// Up to `length` bytes of the file, from `start`.
    fn read(&self, path: &str, start: u64, length: u64) -> std::io::Result<Vec<u8>>;
}

/// The files on disk.
pub struct Disk;

impl Files for Disk {
    fn len(&self, path: &str) -> Option<u64> {
        std::fs::metadata(path)
            .ok()
            .filter(std::fs::Metadata::is_file)
            .map(|metadata| metadata.len())
    }

    fn read(&self, path: &str, start: u64, length: u64) -> std::io::Result<Vec<u8>> {
        use std::io::{Read, Seek, SeekFrom};
        let mut file = std::fs::File::open(path)?;
        file.seek(SeekFrom::Start(start))?;
        let mut body = Vec::new();
        file.take(length).read_to_end(&mut body)?;
        Ok(body)
    }
}

/// The `Content-Type` of a file the protocol serves, by its extension,
/// or none for any other file.
pub fn content_type(path: &str) -> Option<&'static str> {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let (_, extension) = name.rsplit_once('.')?;
    let extension = extension.to_ascii_lowercase();
    if extension == "js" {
        return Some(SCRIPT_TYPE);
    }
    TYPES
        .iter()
        .find(|(known, _)| *known == extension)
        .map(|(_, mime)| *mime)
}

/// The extensions the protocol serves for one kind of file, `video` or
/// `audio`, in the order of the type table.
pub fn file_extensions(kind: &str) -> Vec<&'static str> {
    TYPES
        .iter()
        .filter(|(_, mime)| mime.split('/').next() == Some(kind))
        .map(|(extension, _)| *extension)
        .collect()
}

/// The response to a request for a URL path, with the request's `Range`
/// header when it had one.
pub fn reply(url_path: &str, range: Option<&str>, files: &impl Files) -> Reply {
    let path = crate::image_path::percent_decode(url_path.strip_prefix('/').unwrap_or(url_path));
    let Some(mime) = content_type(&path) else {
        return no_file(403, Vec::new());
    };
    let Some(len) = files.len(&path) else {
        return no_file(404, Vec::new());
    };
    let Some(range) = range else {
        return match files.read(&path, 0, len) {
            Ok(body) => Reply {
                status: 200,
                headers: headers(
                    mime,
                    vec![
                        ("Content-Length", body.len().to_string()),
                        ("Accept-Ranges", "bytes".to_string()),
                    ],
                ),
                body,
            },
            Err(_) => no_file(404, Vec::new()),
        };
    };
    let Some((start, end)) = byte_range(range, len) else {
        return no_file(416, vec![("Content-Range", format!("bytes */{len}"))]);
    };
    match files.read(&path, start, end - start + 1) {
        Ok(body) => Reply {
            status: 206,
            headers: headers(
                mime,
                vec![
                    ("Content-Length", body.len().to_string()),
                    ("Content-Range", format!("bytes {start}-{end}/{len}")),
                    ("Accept-Ranges", "bytes".to_string()),
                ],
            ),
            body,
        },
        Err(_) => no_file(404, Vec::new()),
    }
}

/// The most bytes a request's head may have on the loopback server.
const MAX_REQUEST_HEAD: usize = 16 * 1024;

/// Serves the protocol over HTTP on the loopback interface, on a port the
/// system picks. A request's path is `/`, a random token, then the
/// protocol's own path, so only a page that is given the token can name a
/// file. Returns the origin the page loads files through: the server's
/// address followed by the token.
pub fn serve_loopback() -> std::io::Result<String> {
    let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
    let port = listener.local_addr()?.port();
    let token = random_token();
    let prefix = format!("/{token}");
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let prefix = prefix.clone();
            std::thread::spawn(move || answer_loopback(stream, &prefix));
        }
    });
    Ok(format!("http://127.0.0.1:{port}/{token}"))
}

/// A token of 32 hexadecimal digits, from the random keys of a new
/// `RandomState`.
fn random_token() -> String {
    use std::hash::BuildHasher;
    let state = std::collections::hash_map::RandomState::new();
    format!("{:016x}{:016x}", state.hash_one(0u8), state.hash_one(1u8))
}

/// Reads the head of one request from a loopback connection and writes
/// the response to it, from the files on disk.
fn answer_loopback(mut stream: std::net::TcpStream, prefix: &str) {
    use std::io::{Read, Write};
    let mut head = Vec::new();
    let mut buffer = [0u8; 4096];
    while !head.windows(4).any(|window| window == b"\r\n\r\n") {
        if head.len() > MAX_REQUEST_HEAD {
            return;
        }
        match stream.read(&mut buffer) {
            Ok(0) | Err(_) => return,
            Ok(read) => head.extend_from_slice(&buffer[..read]),
        }
    }
    let response = loopback_response(&String::from_utf8_lossy(&head), prefix, &Disk);
    let _ = stream.write_all(&response);
}

/// The HTTP response to a request head on the loopback server: the reply
/// for the path after the token prefix to a GET or HEAD, with no body for
/// a HEAD, a 404 for a path without the prefix, and a 405 for any other
/// method. The connection closes after it.
fn loopback_response(head: &str, prefix: &str, files: &impl Files) -> Vec<u8> {
    let mut lines = head.split("\r\n");
    let mut request = lines.next().unwrap_or_default().split(' ');
    let method = request.next().unwrap_or_default();
    let target = request.next().unwrap_or_default();
    let path = target.split(['?', '#']).next().unwrap_or_default();
    let range = lines.find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim()
            .eq_ignore_ascii_case("range")
            .then_some(value.trim())
    });
    let reply = match path.strip_prefix(prefix) {
        _ if method != "GET" && method != "HEAD" => no_file(405, Vec::new()),
        Some(rest) if rest.starts_with('/') => reply(rest, range, files),
        _ => no_file(404, Vec::new()),
    };
    let mut text = format!("HTTP/1.1 {} {}\r\n", reply.status, reason(reply.status));
    for (name, value) in &reply.headers {
        text.push_str(&format!("{name}: {value}\r\n"));
    }
    if !reply
        .headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("content-length"))
    {
        text.push_str(&format!("Content-Length: {}\r\n", reply.body.len()));
    }
    text.push_str("Connection: close\r\n\r\n");
    let mut bytes = text.into_bytes();
    if method != "HEAD" {
        bytes.extend_from_slice(&reply.body);
    }
    bytes
}

/// The reason phrase of a status the loopback server answers with.
fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        206 => "Partial Content",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        _ => "",
    }
}

/// A response that holds no file, with its status and any extra headers.
fn no_file(status: u16, extra: Vec<(&'static str, String)>) -> Reply {
    Reply {
        status,
        headers: headers(NO_FILE_TYPE, extra),
        body: Vec::new(),
    }
}

/// A response's headers: its `Content-Type`, the one that keeps a served
/// file from being taken for another type, for a script the one that lets
/// a page on another origin load it as a module, and any extra ones.
fn headers(content_type: &str, extra: Vec<(&'static str, String)>) -> Vec<(&'static str, String)> {
    let mut headers = vec![
        ("Content-Type", content_type.to_string()),
        ("X-Content-Type-Options", "nosniff".to_string()),
    ];
    if content_type == SCRIPT_TYPE {
        headers.push(("Access-Control-Allow-Origin", "*".to_string()));
    }
    headers.extend(extra);
    headers
}

/// The first and last byte a `Range` header asks for, cut to fit the file
/// and to at most one chunk when it gives no end, or none when it asks
/// for nothing the file holds. Only the first range of several is
/// answered.
fn byte_range(header: &str, len: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let (first, last) = spec.split(',').next()?.trim().split_once('-')?;
    if len == 0 {
        return None;
    }
    let (start, end) = if first.is_empty() {
        let suffix: u64 = last.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        (len.saturating_sub(suffix), len - 1)
    } else {
        let start: u64 = first.parse().ok()?;
        let end = if last.is_empty() {
            start.saturating_add(MAX_CHUNK - 1)
        } else {
            last.parse().ok()?
        };
        (start, end.min(len - 1))
    };
    (start <= end).then_some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// Files held in memory, by path.
    struct Memory(HashMap<String, Vec<u8>>);

    impl Files for Memory {
        fn len(&self, path: &str) -> Option<u64> {
            self.0.get(path).map(|bytes| bytes.len() as u64)
        }

        fn read(&self, path: &str, start: u64, length: u64) -> std::io::Result<Vec<u8>> {
            let bytes = self
                .0
                .get(path)
                .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::NotFound))?;
            let start = start as usize;
            let end = (start + length as usize).min(bytes.len());
            Ok(bytes[start..end].to_vec())
        }
    }

    /// An image, a video, a text file and an SVG with an upper-case
    /// extension.
    fn files() -> Memory {
        Memory(HashMap::from([
            (
                "C:\\images\\photo one.png".to_string(),
                b"0123456789".to_vec(),
            ),
            ("/notes/clip.mp4".to_string(), vec![7; 10]),
            ("C:\\notes\\readme.txt".to_string(), b"secret".to_vec()),
            ("C:\\images\\drawing.SVG".to_string(), b"<svg/>".to_vec()),
        ]))
    }

    /// The URL path of the image.
    const PHOTO: &str = "/C%3A%5Cimages%5Cphoto%20one.png";

    /// A header's value, by name in any case.
    fn header<'a>(reply: &'a Reply, name: &str) -> Option<&'a str> {
        reply
            .headers
            .iter()
            .find(|(header, _)| header.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    #[test]
    fn media_protocol_serves_an_image_by_its_percent_encoded_path() {
        let reply = reply(PHOTO, None, &files());
        assert_eq!(reply.status, 200);
        assert_eq!(header(&reply, "Content-Type"), Some("image/png"));
        assert_eq!(header(&reply, "Content-Length"), Some("10"));
        assert_eq!(header(&reply, "Accept-Ranges"), Some("bytes"));
        assert_eq!(reply.body, b"0123456789");
    }

    #[test]
    fn media_protocol_serves_a_posix_path_and_types_by_extension_in_any_case() {
        let video = reply("/%2Fnotes%2Fclip.mp4", None, &files());
        assert_eq!(video.status, 200);
        assert_eq!(header(&video, "Content-Type"), Some("video/mp4"));
        let svg = reply("/C%3A%5Cimages%5Cdrawing.SVG", None, &files());
        assert_eq!(header(&svg, "Content-Type"), Some("image/svg+xml"));
        assert_eq!(content_type("song.MP3"), Some("audio/mpeg"));
        assert_eq!(content_type("clip.webm"), Some("video/webm"));
        assert_eq!(content_type("photo.jpeg"), Some("image/jpeg"));
    }

    #[test]
    fn media_protocol_refuses_a_file_that_is_not_an_image_audio_or_video() {
        assert_eq!(content_type("readme.txt"), None);
        assert_eq!(content_type("page.html"), None);
        assert_eq!(content_type("no-extension"), None);
        let reply = reply("/C%3A%5Cnotes%5Creadme.txt", None, &files());
        assert_eq!(reply.status, 403);
        assert!(reply.body.is_empty());
    }

    #[test]
    fn media_protocol_serves_a_js_file_as_a_script_a_module_can_load() {
        let files = Memory(HashMap::from([(
            "/notes/element.js".to_string(),
            b"export {};".to_vec(),
        )]));
        let reply = reply("/%2Fnotes%2Felement.js", None, &files);
        assert_eq!(reply.status, 200);
        assert_eq!(header(&reply, "Content-Type"), Some("text/javascript"));
        assert_eq!(header(&reply, "Access-Control-Allow-Origin"), Some("*"));
        assert_eq!(reply.body, b"export {};");
        assert_eq!(content_type("element.mjs"), None);
    }

    #[test]
    fn media_protocol_answers_a_missing_file_with_404() {
        let reply = reply("/C%3A%5Cimages%5Cmissing.png", None, &files());
        assert_eq!(reply.status, 404);
        assert!(reply.body.is_empty());
    }

    #[test]
    fn media_protocol_answers_byte_ranges() {
        let middle = reply(PHOTO, Some("bytes=2-5"), &files());
        assert_eq!(middle.status, 206);
        assert_eq!(header(&middle, "Content-Range"), Some("bytes 2-5/10"));
        assert_eq!(header(&middle, "Content-Length"), Some("4"));
        assert_eq!(middle.body, b"2345");

        let open_ended = reply(PHOTO, Some("bytes=7-"), &files());
        assert_eq!(header(&open_ended, "Content-Range"), Some("bytes 7-9/10"));
        assert_eq!(open_ended.body, b"789");

        let suffix = reply(PHOTO, Some("bytes=-3"), &files());
        assert_eq!(header(&suffix, "Content-Range"), Some("bytes 7-9/10"));
        assert_eq!(suffix.body, b"789");

        let past_the_end = reply(PHOTO, Some("bytes=20-30"), &files());
        assert_eq!(past_the_end.status, 416);
        assert_eq!(header(&past_the_end, "Content-Range"), Some("bytes */10"));
        assert!(past_the_end.body.is_empty());
    }

    #[test]
    fn media_protocol_answers_a_range_with_no_end_with_at_most_one_chunk() {
        let size = MAX_CHUNK + 10;
        let files = Memory(HashMap::from([(
            "/videos/long.mp4".to_string(),
            vec![1; size as usize],
        )]));
        let reply = reply("/%2Fvideos%2Flong.mp4", Some("bytes=0-"), &files);
        assert_eq!(reply.status, 206);
        assert_eq!(
            header(&reply, "Content-Range"),
            Some(format!("bytes 0-{}/{size}", MAX_CHUNK - 1).as_str())
        );
        assert_eq!(reply.body.len() as u64, MAX_CHUNK);
    }

    #[test]
    fn media_protocol_sends_the_safety_headers_and_no_cors_header_on_every_response() {
        let files = files();
        let replies = [
            reply(PHOTO, None, &files),
            reply(PHOTO, Some("bytes=2-5"), &files),
            reply(PHOTO, Some("bytes=20-30"), &files),
            reply("/C%3A%5Cnotes%5Creadme.txt", None, &files),
            reply("/C%3A%5Cimages%5Cmissing.png", None, &files),
        ];
        for reply in &replies {
            assert!(header(reply, "Content-Type").is_some(), "{reply:?}");
            assert_eq!(header(reply, "X-Content-Type-Options"), Some("nosniff"));
            assert!(
                reply
                    .headers
                    .iter()
                    .all(|(name, _)| !name.to_ascii_lowercase().starts_with("access-control-")),
                "{reply:?}"
            );
        }
    }

    #[test]
    fn loopback_serves_a_file_only_under_the_token() {
        let files = files();
        let response = |head: &str| {
            String::from_utf8_lossy(&loopback_response(head, "/token", &files)).into_owned()
        };

        let served =
            response("GET /token/%2Fnotes%2Fclip.mp4 HTTP/1.1\r\nRange: bytes=2-5\r\n\r\n");
        assert!(
            served.starts_with("HTTP/1.1 206 Partial Content\r\n"),
            "{served}"
        );
        assert!(
            served.contains("\r\nContent-Range: bytes 2-5/10\r\n"),
            "{served}"
        );
        assert!(served.ends_with("\r\n\r\n\u{7}\u{7}\u{7}\u{7}"), "{served}");

        let head = response("HEAD /token/%2Fnotes%2Fclip.mp4 HTTP/1.1\r\n\r\n");
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n"), "{head}");
        assert!(head.contains("\r\nContent-Length: 10\r\n"), "{head}");
        assert!(head.ends_with("\r\n\r\n"), "{head}");

        for refused in [
            "GET /%2Fnotes%2Fclip.mp4 HTTP/1.1\r\n\r\n",
            "GET /tokens/%2Fnotes%2Fclip.mp4 HTTP/1.1\r\n\r\n",
            "GET /token HTTP/1.1\r\n\r\n",
        ] {
            assert!(
                response(refused).starts_with("HTTP/1.1 404 Not Found\r\n"),
                "{refused}"
            );
        }
        assert!(
            response("POST /token/%2Fnotes%2Fclip.mp4 HTTP/1.1\r\n\r\n")
                .starts_with("HTTP/1.1 405 Method Not Allowed\r\n")
        );
    }

    #[test]
    fn file_extensions_are_the_served_extensions_of_a_kind() {
        assert_eq!(
            file_extensions("video"),
            ["mp4", "m4v", "webm", "ogv", "mov"]
        );
        assert_eq!(
            file_extensions("audio"),
            [
                "mp3", "wav", "ogg", "oga", "opus", "m4a", "aac", "flac", "weba"
            ]
        );
        assert!(file_extensions("text").is_empty());
    }
}
