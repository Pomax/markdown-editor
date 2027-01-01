# Feature list

- ToC
{:toc} 

## Maximum utility:

This editor (well, "proof of concept of an editor") was written to do what I (Pomax) need from an editor and really not much more. That means it's...

### Cross platform.

This editor has precompiled releases for Windows (.exe), MacOS (.dmg), and Debian-based Linux (.deb), and can be manually compiled from source on pretty much any other flavour of Linux. It's a markdown editor, being specific to a single OS would be really weird.

### Small

Remember when text editors were a few hundred KB, maybe a single digit number of MB for the really fancy ones? I miss those days.

- MarkdownPage2 takes up 60+ MB
- MarkText takes up 200+ MB
- Typora takes up 300+ MB
- Obsidian takes up 300+ MB
- Zettlr takes up 500+ MB
- Joplin can take up 800+ MB

Electron is one hell of a drug. It'd have been fine if it were a shared lib that was "install once, everything dynamically links to it", but it can't be that because V8 constantly changes, and no one bothered to write properly tooling against it to allow linking against a "minimum API version" so if you have electron v143, your electron v81 app goes "obviously I can use this". Nope: every electron app is basically an independent Chrome install. Fun times!

And look, no one who ever wanted to "just edit a markdown document" went "Sure they're big but it's an entire desktop publishing suite, which is exactly what I want to edit this near-plain-text document". So this editor is small. It takes up 4ish MB. And that's _still_ at least twice what I think an editor like this should be.

*(And yes, of course, if you're on Linux you may need to install the GTK Webview component which means the "total footprint" is more than a few MB, but that's at least a normal, shared library. Heck, more likely than not you already have it installed because other applications rely on it, too)*

### Standalone.

If you don't want to install hundreds of megabytes just to open a bloody text file, you _definitely_ don't want to have to install that editor _as admin/superuser_, and then trust that its auto-update task—which it also installed with admin/superuser rights—won't get abused at some point.

So we're keeping this simple: it's a boring old standalone application. Download the release (or compile it yourself), put it somewhere convenient (or shortcut/symlink to it), and then just... run that. The end.

*(Note that "standalone" does not mean "fully self-contained": running the app will create a data folder in "wherever your OS says app data should go" in order to house the `settings.db` file that it reads from and writes to for app and document settings)*

## Writing modes:

Some edits are best made in pure source. Some require sitting in front of a normal text editor for an hour or two. So you get both, and switching between the two is about as fast as typing the keyboard shortcut for it.

### WYSIWYG

The main writing mode for this editor, a what-you-see-is-what-you-get mode where markdown syntax gets turned into "normal" text as you write.

This mode can be switched away from by clicking the "source view" button, or by using `ctrl + /` or `command + /`, depending on your platform. And switching should preserve your cursor position.

#### "Not just text" triggers editing conveniences

Links, images, audio, and video all trigger edit dialogs simply by clicking on them.

If if you want to open a link specifically, simply control or command click: if it's a relative link, we jump to that section. If it's a relative document, it'll just open in the editor alongside your current document, and if it's a URL it'll open it in your browser.

#### You can customize your document style.

Your markdown document, if it's anything like mine, is probably going to end up being a webpage somewhere, so you probably want some sort of styling control, even if it's just to make sure images always have a subtle grey border, or a box shadow. Click "edit style" and off you go, you get a little syntax highlighted, auto-formatting style editor that will embed whatever you write (as well as whatever was already in your document) as a single `<style>` element below your document title.

#### You can just dump your doc to HTML.

Want to stick your document online with this editor's styling, plus whatever you added as custom style? Export to HTML and you get a single file that has the same file name as your `.md` file, but with an `.html` extension, with all of its CSS inside it. Done, copy that to whatever online spot you need and your audience can read it your writing without ever needing to allow JS on that page.

#### Progressive select-all

Your writing is not composed of "the entire document all at once", it consists of sections, and sections consist of paragraphs, lists, etc. You may want to "select all", but that means something different each time: just the entire paragraph? All text in just this section? The actual entire document? As such, select-all does not immediately select the entire document, it selects "the entire block the cursor is in, or its parent if already selected". So a cursor in a list item will first select the entire list item, then if pressed again, the entire list, then if pressed again, the entire section the list is in, then if pressed again, the entire document. Actually want to wipe the entire document? Just mash select-all a few times. For everything else, you get more control.

### Source view

The secondary editing mode for this editor, showing you the actual markdown text of your document, as editable plain text. Not much more to say really, it's plain text, sometimes that's just the best way to edit certain things.

This mode can be switched away from by clicking the "writing view" button, or by using `ctrl + /` or `command + /`, depending on your platform. And switching should preserve your cursor position.

## Quality of editing life

### Table of Content navigation.

You're writing a structured document, and it might be 50,000+ words long. You need a way to jump to your sections. The editor comes with an automatic ToC (with optional numbering) that highlights the section you're looking at in writing mode (and soon, but not yet, in source view, too).

Additionally, pretty much all in-document ToC syntax used by the various markdown solutions folks common use is supported: `[TOC]`, `[[_TOC_]]`, `* TOC` with `{:toc}` on the next line, and `({{ .TableOfContents }})` all work. You can disable this functionality, as well as how deep of a ToC this should generate, in the app settings for the table of contents.

### Resize your doc as needed

Not every documents wants to be equally wide, so just grab the sides of your document and instantly adjust the width it needs to be.

### There's a button bar.

There is an optional button bar for changing content identity (e.g. switching from paragraph to heading, switching between list types, etc), applying cosmetics (bold, strike-through, etc), as well as inserting non-text content (e.g. media types). All button functions have keyboard shortcuts for everyone's convenience.

The bar visibility and position can be changed in the application preferences; it can be placed along any edge, either floating or docked.

### "This file was changed"

You're working on a README, some other process updates that file, now what? The editor will let you know that something changed the file outside of what you were doing, and you can either ignore that entirely (but at least you know) or you can reload your document (and throw away whatever you were doing, such is life) so that it's synced with the file system again.

## GFM markdown support:

This editor has full [Github Flavored Markdown](https://github.github.com/gfm/) support, a markdown version intended for web publication. This means it's a mixed spec that allows [HTML in markdown, and markdown in HTML.](https://github.github.com/gfm/#html-blocks)

### Headings

Write your headings with however many`#` you want, and if that was the wrong level, just tab/shift-tab to indent more or less. No messing with button bars or source view required. Or use the hotkey for a specific level.

### Quotes are paragraphs

Want to quote someone? Just write their text, and tab. Congratulations, that entire paragraph is now a quote. Need nested quotes? More tabs! Need to restore a quote to a paragraph? Shift-tab, naturally.

### Codeblocks

Codeblocks that specify a language tag get rendered with syntax highlighting, using `highlight.js`.

```javascript
async function forExample(the) {
  const following = code();
  // should render with syntax highlighting
}
```

### Checkbox lists.

Because we all expect these to exist, this editor understands checkbox lists, including obviously letting you check and uncheck them by clicking the checkbox.

- [x] Like this.
- [x] And like this.
- [ ] And maybe like this?

## HTML is fine.

There are things markdown can't do, but that regular HTML _can_ do, and you may want to take advantage of that. For example:

### Yes, HTML entities work

Things like `&amp;` or `&rarr;` work just fine. They'll behave like real text in writing mode, and show as html entity codes in source view. Although it's not 1992 anymore, Unicode has been firmly established and everything supports it: just type `&` or `→`, they work just fine!

### Yes, `<details>` is supported.

The number of markdown editors that claim to support GFM and the don't even support the details element is too damn high, and also absolutely ridiculous.

<details>

<summary>The details element lets you fold "lots of stuff" behind a summary.</summary>

It's super useful, so obviously you get to use those.

</details>

### Go use `<audio>` and `<video>`!

Why should you not be able to embed audio or video elements in your document? It would be ridiculous if you couldn't include the media types required for your writing, right? So go right ahead and add those if you need them. There's even toolbar buttons for them.

### What about `<...>`?

If it's a regular HTML element, odds are "yeah that should work fine", the spec [has a list of elements that'll work](https://github.github.com/gfm/#html-blocks) and if they don't, that's a bug in the editor.

### What about scripts?

A document can load scripts with some retrictions:

1. You _must_ use `<script src="..." defer>` syntax. If you forget `defer`, that will explicitly get added when you save.
1. Only `.js` files are accepted. None of that `.mjs` nonsense.
1. Relative sources only. If you create a new document and add a script by absolute path, that will get converted to a relative path the moment you save your document.
1. No inline scripts allowed: write proper JS. The editor _will_ throw inline scripts away before the document gets rendered. Saving _will_ strip them out of your document. *You have been warned*.
1. Scripts are hoisted, so it doesn't matter where you declared them, they will end up in the `<head>` and saving your document will put all of them under your document title.

Scripts cane be globally allowed to disallowed, but because we both care, you get more control. By default all scripts will use whatever setting the global Script permission is set to (either allow-all or disallow all) but you get to assign permissions per script source, per document, using the"allow scripts" dialog.

This lets you assign five possible levels:

1. follow global settings (default)
1. never allow this script to run for this document (even if the global settings say to allow scripts)
1. don't allow this script this time (even if the global settings say to allow scripts)
1. allow this script this time (even if the global settings say not to allow scripts)
1. always allow this script to run for this document (even if the global settings say not to allow scripts)

The "t*his time*" for options 3 and 4 mean your setting lasts until you close the app. Options 1, 2, and 5 are persistent.

Note that disallowing a script that's already running will force the document to reload (with your edits in place) to ensure that there's a fresh context without that script having even loaded.

### What about custom elements?

[I kinda use those a lot](https://pomax.github.io/bezierinfo), so as long as you're using the correct syntax to load the JS necessary to set up your custom element, it should work fine. Just be aware that document render passes may "reset" your custom elements.

### You don't want HTML entities

Unicode exists, you should use it... is what I would say if keyboards actually made typing things easy. Instead, HTML entities exist and they're a heck of a lot easier to type, but once you finish typing them, they immediately get converted to their actual text form. Because you're writing text. That's the point.

## "I thought this was part of Markdown?"

Markdown, and especially Github flavored markdown, is pretty great, but it's also missing some super obvious things that the rest of the world went "okay but we need this" over, so this editor actually supports some extensions:

### You can use math.

The editor comes with KaTeX in order to let you write math, using LaTeX math block syntax, with `\[` to open a math block, and then `\]` to close it (each go on their own line):

```
\[
  \begin{array}{l}
  \int_{0}^{z}\sqrt{ \left (dx/dt \right )^2+\left (dy/dt \right )^2} dt \ \ \simeq \frac{z}{2} \cdot
  \left [
    C_1 \cdot f\left(\frac{z}{2} \cdot t_1 + \frac{z}{2}\right) + ... + C_n \cdot f\left(\frac{z}{2} \cdot t_n + \frac{z}{2}\right)
  \right ]
  \ \ = \frac{z}{2} \cdot \sum_{i=1}^{n}{C_i \cdot f\left(\frac{z}{2} \cdot t_i + \frac{z}{2}\right)}
  \end{array}
\]
```

Turns into:

\[
  \begin{array}{l}
  \int_{0}^{z}\sqrt{ \left (dx/dt \right )^2+\left (dy/dt \right )^2} dt \ \ \simeq \frac{z}{2} \cdot
  \left [
    C_1 \cdot f\left(\frac{z}{2} \cdot t_1 + \frac{z}{2}\right) + ... + C_n \cdot f\left(\frac{z}{2} \cdot t_n + \frac{z}{2}\right)
  \right ]
  \ \ = \frac{z}{2} \cdot \sum_{i=1}^{n}{C_i \cdot f\left(\frac{z}{2} \cdot t_i + \frac{z}{2}\right)}
  \end{array}
\]

You do not get inline math. There is no world in which it makes sense to mix real math into your regular text. "But what if I need to say something about a vector in..." then you use normal bold or italic, you already have those available. You do not need inline _math_, as in writing entire math statements inside regular text.

### You should be able to show charts.

I use flowcharts and UML a fair bit, so code blocks with the `mermaid` language tag show the diagram Mermaid draws of them, and their source when your cursor is in them. So this:

````
```mermaid
flowchart LR
    subgraph dev[Development]
        Code[Write code] --> PR[Open pull request]
    end

    subgraph ci[Continuous Integration]
        Build[Build] --> Test[Run tests]
        Test --> Gate{Tests pass?}
    end

    subgraph cd[Deployment]
        Stage[Deploy to staging] --> Approve[Manual approval]
        Approve --> Prod[Deploy to production]
    end

    PR --> Build
    Gate -->|Yes| Stage
    Gate -->|No| Code
```
````

Turns into:

```mermaid
flowchart LR
    subgraph dev[Development]
        Code[Write code] --> PR[Open pull request]
    end

    subgraph ci[Continuous Integration]
        Build[Build] --> Test[Run tests]
        Test --> Gate{Tests pass?}
    end

    subgraph cd[Deployment]
        Stage[Deploy to staging] --> Approve[Manual approval]
        Approve --> Prod[Deploy to production]
    end

    PR --> Build
    Gate -->|Yes| Stage
    Gate -->|No| Code
```

## Assorted utilities:

There are a few "things" that don't really fit a specific category...

### Image gathering.

You're working on a document, you've dragged a million images into it, and then you realize they're all from random folders on your computer and you don't want to have to move all of those and update the links becaue are you fricken kidding me I don't need another day job?

Click "gather images", and you're done, all images used in your document now live alongside your document in the same folder. Sure, you may still want to rename them but at least the most painful part's a one-click solution, and you renaming them is something you can do in the editor by just clicking an image and changing its filename. No need for "renaming in your file manager, then finding that entry in your document, then changing the string in source mode", just click, look at image, go "this should be called ...", as it should be.

### Heading restructuring.

Ever written a document with an h2 and then you accidentally put an h4 under that instead of h3? Aside from being a silly mistake, that also breaks a susprising number of things that try to show or convert markdown, so having a way to restructure your headings so that there's never a gap is pretty useful.

### Word counting.

There a little word count utility that shows you your document word count, as well as the word count if you ignore code blocks, because those two things are not the same kind of writing.

## Oh yeah, and you get dev tools.

Just to make it abundantly clear: this is a Rust wrapper around a WebView, so you get dev tools for free. You can inspect your document like any other markdown-in-html-context page: inspect the dom, mess with CSS, run JS on the console, confirm all your images work by checking the network tab, go wild. It's your document, you should be able to see and mess with everything.

## It's open Source

Yes, it's an AI generated code base, but if you need this thing to do something it can't, or you want to fix a problem and then submit that as a patch, you can. And you can just point any security AI at the source and see if it finds something that lets you decide whether it's an unsafe tool or not. No "the tool is free but the code is a secret", no "there's an issue tracker but no way to submit patches", no "we won't tell you who _actually_ owns this product but let's just say that having a way to deliver payloads onto your machine from servers located who-knows-where during an auto-update aligns with certain folks' very specific interests".

### It's also unlicensed

As mentioned in the readme: this is proof of concept, auto-generated code. No one wrote it, it was merely statistically assembled, and so no one owns it.
