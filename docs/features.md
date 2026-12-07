# Feature list

<style>
h1,h2,h3,h4,h5,h6 {
  position: relative;
  width: fit-content;
}

h1:before, h2:before, h3:before, h4:before, h5:before, h6:before {
  font-size: 80%;
  color: #dde;
  white-space: nowrap;
  position: absolute;
  top: 15%;
  right: calc(100% + 0.5em);
}

h1 {
  counter-reset: h2;
}

h2:before {
  content: "§" counter(h2);
  counter-increment: h2;
}

h2 {
  counter-reset: h3;
}

h3:before {
  content: "§" counter(h2) "." counter(h3);
  counter-increment: h3;
}

h3 {
  counter-reset: h4;
}

h4:before {
  content: "§" counter(h2) "." counter(h3) "." counter(h4);
  counter-increment: h4;
}

h4 {
  counter-reset: h5;
}

h5:before {
  content: "§" counter(h2) "." counter(h3) "." counter(h4) "." counter(h5);
  counter-increment: h5;
}

h5 {
  counter-reset: h6;
}

h6:before {
  content: "§" counter(h2) "." counter(h3) "." counter(h4) "." counter(h5) "." counter(h6);
  counter-increment: h6;
}
</style>

## Maximum utility:

This editor (well, "proof of concept of an editor") was written to do what I (Pomax) need from an editor and really not much more. That means it's...

### Cross platform.

This editor has precompiled releases for Windows (.exe), MacOS (.dmg), and Debian-based Linux (.deb), and can be manually compiled from source on pretty much any other flavour of Linux. It's a markdown editor, being specific to a single OS would be complete nonsense.

### Small.

Remember when text editors were a few hundred KB, maybe a single digit number of MB for the really fancy ones?

- MarkdownPage2 takes up 60+ MB
- MarkText takes up 200+ MB
- Typora takes up 300+ MB
- Obsidian takes up 300+ MB
- Zettlr takes up 500+ MB
- Joplin can take up 800+ MB

Electron is one hell of a drug. It'd have been fine if it were a shared lib that was "install once, everything dynamically links to it", but it can't be that because V8 constantly changes, and no one bothered to write properly tooling against it to allow linking against a "minimum API version" so if you have electron v143, your electron v81 app goes "obviously I can use this". Nope: every electron app is basically an independent Chrome install. Fun times!

And look, no one who ever wanted to "just edit a markdown document" went "Sure they're big but it's an entire desktop publishing suite, which is exactly what I want to edit this near-plain-text document". So this editor is small. It takes up 4ish MB. And that's _still_ at least twice what I think an editor like this should be.

And yes, if you're on Linux you may need to install the GTK Webview component, but more likely than not that's already installed because something else already needed it.

### Standalone.

If you don't want to install hundreds of megabytes just to open a bloody text file, you _definitely_ don't want to have to *install* that editor, which needs full admin/superuser rights, and then trust that its auto-update task, which it also installed with admin/superuser rights, won't get abused at some point.

So we're keeping this simple: it's a boring old standalone application: download the release (or compile it yourself), put it somewhere convenient, and then just... run it. The end.

## Writing modes:

Some edits are best made in pure source. Some require sitting in front of a normal text editor for an hour or two. So you get both, and switching between the two is about as fast as typing the keyboard shortcut for it.

### WYSIWYG

The main writing mode for this editor, a what-you-see-is-what-you-get mode where markdown syntax gets turned into "normal" text as you write.

This mode can be switched away from by clicking the "source view" button, or by using `ctrl + /` or `command + /`, depending on your platform. And switching should preserve your cursor position. 

#### There's a button bar.

There is an optional button bar for changing content identity (e.g. switching from paragraph to heading, switching between list types, etc), applying cosmetics (bold, strike-through, etc), as well as inserting non-text content (e.g. media types). All button functions have keyboard shortcuts for everyone's convenience.

The bar visibility and position can be changed in the application preferences; it can be placed along any edge, either floating or docked.

#### You can customize your document style.

Your markdown document, if it's anything like mine, is probably going to end up being a webpage somewhere, so you probably want some sort of styling control, even if it's just to make sure images always have a subtle grey border, or a box shadow. Click "edit style" and off you go, you get a little syntax highlighted, auto-formatting style editor that will embed whatever you write (as well as whatever was already in your document) as a single `<style>` element below your document title. 

#### You can just dump your doc to HTML.

Want to stick your document online with this editor's styling, plus whatever you added as custom style? Export to HTML and you get a file that has the same file name as your `.md` file, but with an `.html` extension, as well as a `.css` file that it links to. Done, copy those to whatever online spot you need and your audience can read it your writing without ever needing to allow JS on that page.

#### Progressive select-all

Your wriing is not compod of "the entire document all at once", it consists of sections, and sections consist of paragraphs, lists, etc. You may want to "select all" but that means something different each time: just the entire paragraph? All text in just this section? The actual entire document? As such, select-all does not immediately select the entire document, it selects "the entire block the cursor is in, or its parent if already selected". So a cursor in a list item will first select the entire list item, then if pressed again, the entire list, then if pressed again, the entire section the list is in, then if pressed again, the entire document. Actually want to wipe the entire document? Just mash select-all a few times. For everything else, you get more control.

### Source view

The secondary editing mode for this editor, showing you the actual markdown text of your document, as editable plain text. Not much more to say, it's a source editor. 

This mode can be switched away from by clicking the "writing view" button, or by using `ctrl + /` or `command + /`, depending on your platform. And switching should preserve your cursor position. 

## Table of Content navigation.

You're writing a structured document, and it might be 50,000+ words long. You need a way to jump to your sections. This always works in writing mode, and should soon (but not yet) work in source view, too.

## GFM markdown support:

This editor has full [Github Flavored Markdown](https://github.github.com/gfm/) support, a markdown version intended for web publication. This means it's a mixed spec that allows [HTML in markdown, and markdown in HTML.](https://github.github.com/gfm/#html-blocks)

### Codeblocks

Codeblocks with a language tag get rendered with syntax highlighting, using `highlight.js`.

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

### No really, HTML is fine.

There are things markdown can't do, but that HTML details, _can_ do, and you may want to take advantage of that.

#### `<details>`

<details>

<summary>The details element lets you fold "lots of stuff" behind a summary.</summary>

It's super useful, so you can use those.

</details>

#### `<audio>` and `<video>`

Why should you not be able to embed audio or video elements in your document? Would be ridiculous if you couldn't, right? So go right ahead and add those if you need them. There's even toolbar buttons for them.

#### What about `<...>`?

If it's a regular HTML element, odds are "yeah that should work fine", the spec [has a list of elements that'll work](https://github.github.com/gfm/#html-blocks) and if they don't, that's a bug in the editor. 

#### What about custom elements?

Still working on it. I need them myself, because [I kinda use them a lot](https://pomax.github.io/bezierinfo), so I don't expect those to stay missing for very long.

### Additional markdown support:

Markdown's great, but it's also missing some super obvious things that the rest of the world wrote solutions for, so we're borrowing two of those.

#### You can use math.

The editor comes with KaTeX in order to let you write math, using LaTeX math block syntax, with `\[` to open a math block, and then `\]` to close it (each go on their own line):

\[
\textit{You should try it!} \rarr \Sigma^n_{i=0} \frac{i!}{(i+\frac{1}{2})!}
\]

#### You should be able to show charts.

I use flowcharts and UML a fair bit, so code blocks with the `mermaid` language tag show the diagram Mermaid draws of them, and their source when your cursor is in them.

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

### Word counter.

There a little word count utility that shows you your document word count, as well as the word count if you ignore code blocks, because those two things are not the same kind of writing.

### Heading restructuring.

Ever written a document with an h2 and then you accidentally put h4 inside of that instead of h3? This utility fixes that. Any gaps between a heading and its parent heading gets bumped to the correct nesting.

### Image gathering.

You're working on a document, you've dragged a million images into it, and then you realize they're all from random folders on your computer and you don't want to have to move all of those and update the links are you fricken kidding me?

Click "gather images", done, all images in your document now live alongside your document in the same folder. Sure, you may still want to rename them (_I see you there, {6B28BC06-7CD7-47C3-8B33-A7104248550D}.png_) but at least the most painful part's a one-click solution.

## Oh yeah, you get dev tools.

Just to make it abundantly clear: this is a Rust wrapper around a WebView, so you get dev tools for free. You can inspect your document like any other markdown-in-html-context page: inspect the dom, mess with CSS, run JS on the console, confirm all your images work by checking the network tab, go wild. It's your document, you should be able to see and mess with everything.