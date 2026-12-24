# Pomax's Markdown Editor

A GitHub-flavoured markdown editor proof of concept, built using the web stack and running in Tauri (a Rust alternative to Electron that uses the webview that your OS already comes with), built to make editing real world documents (e.g. not just tiny README.md files like this, but also 50k+ word documents like [https://pomax.github.io/are-we-flying](https://pomax.github.io/are-we-flying)) relatively painless.

![](./editor.png)

## Current version: v3.5.3

See the [release log](./RELEASE_LOG.md) for what's new in this version.

### Downloads

This editor is released as a single executable. The current download links are:

- For Windows: [Markdown-Editor.exe](https://github.com/Pomax/markdown-editor/releases/download/v3.5.3/Markdown-Editor.exe)
- For MacOS: [Markdown-Editor.dmg](https://github.com/Pomax/markdown-editor/releases/download/v3.5.3/Markdown-Editor.dmg) (in traditional Apple nonsense, you'll need to hit up settings -> privacy and security -> open anyway if MacOS lies and pretends the .dmb is damaged. Apple is just _really fucking bad_ at operating systems)
- For (Debian/Ubuntu) Linux: [Markdown-Editor.deb](https://github.com/Pomax/markdown-editor/releases/download/v3.5.3/Markdown-Editor.deb)

Previous versions can be found over on the [Releases](https://github.com/Pomax/markdown-editor/releases/latest) page.

Alternatively, of course, you can just clone the repo, install all the dependencies, and then run the start script from the `scripts` directory.

## So... what makes this better than others?

See the full [feature list](./docs/features.md) for all the details, but as a tl;dr: I needed a standalone, GitHub flavoured markdown editor that can open individual files, has both wysiwyg and plain source modes with seamless toggling between those, has *full* "arbitrary html in markdown" support, _including stylesheets_, and the ability to load 50,000+ word documents in a way that edits are (near) immediate instead of trying to update a single, giant, string. Which rules out literally every markdown editor out there. Think of your favourite markdown editor: it fails at least one of those criteria.

So this is that. It's a markdown editor that does what I need.

### Features

Again, see the full [feature list](./docs/features.md) for all the details, but a small sampling:

- WYSIWYG as well as source view edit modes.
- Full GFM support, including regular HTML because that's literally part of GFM.
  - That includes checkbox list support.
  - And the `<details>` element.
  - As well as `<audio>` and `<video>`.
- Custom CSS editing panel because `<style>` inside markdown is 100% valid.
- ToC based on your headings.
- Open as many files as you want.
- LaTeX math support (using LaTeX delimiters, not TeX delimiters).
- Mermaid diagram support, for code blocks with the `mermaid` language tag.
- Syntax highlighting in code.

### "Something's weird"

Please file an issue, and one of three things will happen:

1. Damn, yes, that bugs me too, I'm going to get that fixed as soon as I can.
1. That's not a thing I run into, but good point. Let me add it to the backlog and I'll get to it as part of backlog processing. No promise on when that'll be, though.
1. Unfortunately, that is not a thing I need or even want, so I'm closing this issue.

Examples of the first are things like "why isn't enter on an empty list element closing the list?". Indeed, that's super bad and it's a good thing that got fixed.

The second category are things like "I'd like to be able to customize the editor's built in styling". Definitely handy, but nowhere near as important as everything else that's already a bug or enhancement.

That third category may seem unfair because you may need or want these things, but if they conflict with what I need or want, they're simply not happening. For example, links inside headings are never happening even if _you_ have a legitimate use-case for that, because _my_ use-case is that headings always become links in web context. Nor will I be adding pre-allocating cosmetic styling via hotkeys: while in office applications you might hit "ctrl/cmd+I" or "ctrl/cmd+B" to start an italic or bold stretch, this is markdown: just write `_` or `**`, it's not any slower.

## Running from source

There are prebuilt executables for the typical platforms, but if you're on a different platform from those or you just want to run the project from source, compiled on your own machine, go for it.

### Prerequisites

What you'll need regardless of what platform you're on:

- Git, with the Unix tools installed if you're on Windows
- A currently supported version of Node.js (I recommend using [nvm](https://www.nvmnode.com/guide/download.html))
- [Rust](https://rust-lang.org/tools/install)

Build tools:

- On Windows, the [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) (with the "Desktop development with C++" workload installed) and for Windows 10, the [WebView2 runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) component, and [UPX](https://upx.github.io/) on your PATH, which the build uses to compress the .exe.
- on macOS, the Xcode command line tools (`xcode-select --install` if not already installed)
- on Linux, `sudo apt-get update && sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev xvfb openbox`.

### Installation

Clone the repo, then run:

```sh
npm install --ignore-scripts
npm run setup
```

The setup script installs the Playwright Firefox browser used for browser testing, so it's technically optional if all you want to do is compile the editor, but like... it'd make a lot more sense to run the tests before you run a build, right?

### Testing

You run the regular test suite using the `scripts\test.bat` or `./scripts/test.sh` scripts. Nice and simple. This will run linting, formatting, consistency testing, unit testing, the backend's Rust tests, integration testing, and browser testing.

To run only the backend's Rust tests, pass `rust` as the first argument, followed by any test name filters, e.g. `scripts\test.bat rust mermaid_bundle` or `./scripts/test.sh rust mermaid_bundle`.

To also run the "real app" user interaction tests, run `npm run test:real-input`. This will either hijack your real keyboard and mouse to drive the app, or it'll try to use virtual input devices and you're probably going to be told by your OS that you need to do one or more things to allow these tests to actually run correctly.

On Linux, those tests move and click the pointer with a virtual mouse tied to `/dev/uinput`, so your user account needs to be allowed to open that device. You can check whether it is with `test -w /dev/uinput && echo yes`. If that prints nothing, add the device to the `input` group and then add your user account to that group:

```sh
echo 'KERNEL=="uinput", SUBSYSTEM=="misc", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/70-uinput.rules
sudo udevadm control --reload-rules && sudo udevadm trigger /dev/uinput
sudo usermod -aG input "$USER"
```

Then log out and back in, as this changes user session properties.

### Building

For Windows users, run `scripts\build.bat`, for MacOS and Linux, run `./scripts/build.sh`

You generally don't want to run this until _after_ you've run the tests and confirmed everything works.

### Running the build

The build will have placed the application in the `dist` folder, inside the platform you're building for, so you can either run it from there, or you can run the convenience script. For Windows users, run `scripts\run.bat`, for MacOS and Linux, run `./scripts/run.sh`

And it should go without saying (but I'm saying it anyway) that you need to have run a build first if you're using the run script.

## License

I didn't write this code, and AI is just an autocomplete algoirhtm that looks at the previous _million_ rather than "several" words to come up with the statistically most likely next word, so there is nothing to copyright or license here. This project is Public Domain.
