// Built-in document templates and helpers for Pero's Typst PDF export.
#import "@preview/mitex:0.2.6": mi, mimath

#let pero-styles = (
  academic: (
    font: ("New Computer Modern", "Linux Libertine", "Georgia", "Times New Roman"),
    heading-font: ("New Computer Modern", "Linux Libertine", "Georgia"),
    mono-font: ("New Computer Modern Mono", "JetBrains Mono", "Menlo", "Consolas", "DejaVu Sans Mono"),
    size: 10.5pt,
    accent: rgb("#1f2937"),
    heading-color: rgb("#111827"),
    muted: rgb("#4b5563"),
    code-bg: rgb("#f6f7f9"),
    code-border: rgb("#e2e5ea"),
    justify: true,
  ),
  report: (
    font: ("New Computer Modern", "Georgia", "Liberation Serif"),
    heading-font: ("Inter", "SF Pro Display", "Helvetica Neue", "Segoe UI", "DejaVu Sans", "New Computer Modern Sans"),
    mono-font: ("JetBrains Mono", "SF Mono", "Menlo", "Consolas", "DejaVu Sans Mono"),
    size: 10.5pt,
    accent: rgb("#1d4ed8"),
    heading-color: rgb("#0f172a"),
    muted: rgb("#475569"),
    code-bg: rgb("#f8fafc"),
    code-border: rgb("#dbe2ea"),
    justify: false,
  ),
  clean: (
    font: ("Inter", "SF Pro Text", "Helvetica Neue", "Segoe UI", "DejaVu Sans", "New Computer Modern Sans"),
    heading-font: ("Inter", "SF Pro Display", "Helvetica Neue", "Segoe UI", "DejaVu Sans", "New Computer Modern Sans"),
    mono-font: ("JetBrains Mono", "SF Mono", "Menlo", "Consolas", "DejaVu Sans Mono"),
    size: 10pt,
    accent: rgb("#374151"),
    heading-color: rgb("#111827"),
    muted: rgb("#6b7280"),
    code-bg: rgb("#f5f5f5"),
    code-border: rgb("#e5e5e5"),
    justify: false,
  ),
)

#let pero-margins = (
  narrow: (x: 1.7cm, y: 1.8cm),
  normal: (x: 2.4cm, y: 2.4cm),
  wide: (x: 3.1cm, y: 2.8cm),
)

#let pero-spacings = (
  compact: (
    leading: 0.62em,
    par-spacing: 0.85em,
    list-spacing: 0.45em,
    block-gap: 0.8em,
    h1-above: 1.45em,
    h1-below: 0.65em,
    h2-above: 1.25em,
    h2-below: 0.55em,
    h3-above: 1.05em,
    h3-below: 0.45em,
  ),
  normal: (
    leading: 0.75em,
    par-spacing: 1.1em,
    list-spacing: 0.6em,
    block-gap: 1.05em,
    h1-above: 1.85em,
    h1-below: 0.8em,
    h2-above: 1.55em,
    h2-below: 0.65em,
    h3-above: 1.25em,
    h3-below: 0.52em,
  ),
  relaxed: (
    leading: 0.92em,
    par-spacing: 1.35em,
    list-spacing: 0.8em,
    block-gap: 1.25em,
    h1-above: 2.2em,
    h1-below: 0.95em,
    h2-above: 1.85em,
    h2-below: 0.8em,
    h3-above: 1.45em,
    h3-below: 0.65em,
  ),
)

#let pero-callout-palette(kind) = {
  let k = lower(kind)
  if k in ("tip", "hint", "important") {
    (accent: rgb("#0d9488"), bg: rgb("#f0fdfa"))
  } else if k in ("success", "check", "done") {
    (accent: rgb("#16a34a"), bg: rgb("#f0fdf4"))
  } else if k in ("warning", "caution", "attention") {
    (accent: rgb("#d97706"), bg: rgb("#fffbeb"))
  } else if k in ("danger", "error", "failure", "fail", "missing", "bug") {
    (accent: rgb("#dc2626"), bg: rgb("#fef2f2"))
  } else if k in ("example",) {
    (accent: rgb("#7c3aed"), bg: rgb("#f5f3ff"))
  } else if k in ("quote", "cite") {
    (accent: rgb("#64748b"), bg: rgb("#f8fafc"))
  } else {
    (accent: rgb("#2563eb"), bg: rgb("#eff6ff"))
  }
}

#let pero-callout(kind, title, body) = {
  let colors = pero-callout-palette(kind)
  block(
    width: 100%,
    inset: (x: 11pt, y: 9pt),
    radius: (right: 3pt),
    fill: colors.bg,
    stroke: (left: 2.5pt + colors.accent),
    above: 0.9em,
    below: 0.9em,
    breakable: true,
  )[
    #if title != "" and title != [] [
      #text(weight: "semibold", fill: colors.accent)[#title]
      #v(0.25em, weak: true)
    ]
    #body
  ]
}

#let pero-quote(body) = {
  block(
    width: 100%,
    inset: (left: 12pt, right: 8pt, y: 6pt),
    stroke: (left: 2pt + rgb("#cbd5e1")),
    above: 1.0em,
    below: 1.0em,
    breakable: true,
  )[
    #set text(fill: rgb("#374151"))
    #body
  ]
}

#let pero-code(code, lang: none) = {
  block(
    width: 100%,
    inset: (x: 10pt, y: 8pt),
    radius: 3pt,
    fill: rgb("#f6f7f9"),
    stroke: 0.5pt + rgb("#e2e5ea"),
    above: 0.8em,
    below: 0.8em,
    breakable: true,
  )[
    #set text(size: 8.6pt)
    #set par(leading: 0.55em, justify: false)
    #raw(code, block: true, lang: lang)
  ]
}

#let pero-inline-code(code) = {
  box(
    inset: (x: 3pt, y: 0.5pt),
    outset: (y: 1.5pt),
    radius: 2pt,
    fill: rgb("#f1f3f5"),
  )[
    #set text(size: 0.88em)
    #raw(code, block: false)
  ]
}

#let pero-highlight(body) = {
  highlight(fill: rgb("#fef08a"), radius: 2pt, extent: 1pt)[#body]
}

#let pero-checkbox(checked) = {
  if checked {
    box(
      width: 0.85em,
      height: 0.85em,
      baseline: 0.12em,
      radius: 1.5pt,
      fill: rgb("#1f2937"),
      stroke: 0.7pt + rgb("#1f2937"),
    )[
      #align(center + horizon)[
        #text(size: 0.65em, fill: white, weight: "bold")[✓]
      ]
    ]
  } else {
    box(
      width: 0.85em,
      height: 0.85em,
      baseline: 0.12em,
      radius: 1.5pt,
      stroke: 0.75pt + rgb("#6b7280"),
    )
  }
  h(0.45em)
}

#let pero-figure(img, max-width: auto, alt: "") = {
  let sized = if max-width != auto {
    layout(bounds => {
      if max-width > bounds.width {
        scale(bounds.width / max-width * 100%, reflow: true, img)
      } else {
        img
      }
    })
  } else {
    img
  }
  block(
    width: 100%,
    above: 0.9em,
    below: 0.9em,
    breakable: false,
  )[
    #align(center)[#sized]
    #if alt != "" [
      #v(0.3em, weak: true)
      #align(center)[#text(size: 8.8pt, fill: rgb("#6b7280"), style: "italic")[#alt]]
    ]
  ]
}

#let pero-placeholder(label) = {
  block(
    width: 100%,
    inset: (x: 10pt, y: 8pt),
    radius: 3pt,
    fill: rgb("#f8fafc"),
    stroke: (paint: rgb("#cbd5e1"), thickness: 0.75pt, dash: "dashed"),
    above: 0.7em,
    below: 0.7em,
  )[
    #text(size: 9pt, fill: rgb("#64748b"))[#label]
  ]
}

#let pero-hr() = {
  v(0.6em, weak: true)
  line(length: 100%, stroke: 0.5pt + rgb("#d1d5db"))
  v(0.6em, weak: true)
}

#let pero-mi(src) = mi(src)
#let pero-mimath(src) = mimath(src)

#let pero-doc(
  style: "academic",
  paper: "a4",
  font-size: auto,
  margins: "normal",
  spacing: "normal",
  title: "",
  subtitle: "",
  author: "",
  date: "",
  lang: "",
  region: "",
  toc: false,
  numbering: false,
  cover: false,
  body,
) = {
  let theme = pero-styles.at(style, default: pero-styles.academic)
  let base-size = if font-size == auto { theme.size } else { font-size }
  let page-margin = pero-margins.at(margins, default: pero-margins.normal)
  let sp = pero-spacings.at(spacing, default: pero-spacings.normal)
  let page-paper = if paper == "us-letter" { "us-letter" } else { "a4" }

  set document(
    title: if title != "" { title } else { none },
    author: if author != "" { (author,) } else { () },
  )

  set text(
    font: theme.font,
    size: base-size,
    fill: rgb("#18181b"),
    lang: if lang != "" { lang } else { "en" },
    region: if region != "" { region } else { none },
  )

  set par(
    leading: sp.leading,
    spacing: sp.par-spacing,
    justify: theme.justify,
  )

  show raw: set text(font: theme.mono-font)

  set page(
    paper: page-paper,
    margin: page-margin,
    fill: white,
    header: context {
      if counter(page).get().first() > 1 and title != "" and style != "clean" {
        set text(size: 8.5pt, fill: theme.muted)
        grid(
          columns: (1fr, auto),
          align: (left, right),
          [#title],
          [#if author != "" { author }],
        )
        v(2pt)
        line(length: 100%, stroke: 0.4pt + rgb("#e5e7eb"))
      }
    },
    footer: context {
      if not cover or counter(page).get().first() > 1 {
        set text(size: 9pt, fill: theme.muted)
        align(center)[#counter(page).display("1")]
      }
    },
  )

  set heading(
    numbering: if numbering { "1.1" } else { none },
  )

  // Override Typst's built-in heading scales directly instead of wrapping `#it`,
  // so heading sizes stay proportional and custom `.typ` templates can override them cleanly.
  show heading: set text(
    font: theme.heading-font,
    fill: theme.heading-color,
    weight: "semibold",
  )
  show heading: set par(justify: false, leading: 0.55em)
  show heading.where(level: 1): set text(size: base-size * 1.42)
  show heading.where(level: 1): set block(above: sp.h1-above, below: sp.h1-below, sticky: true)
  show heading.where(level: 2): set text(size: base-size * 1.22)
  show heading.where(level: 2): set block(above: sp.h2-above, below: sp.h2-below, sticky: true)
  show heading.where(level: 3): set text(size: base-size * 1.08)
  show heading.where(level: 3): set block(above: sp.h3-above, below: sp.h3-below, sticky: true)
  show heading.where(level: 4): set text(size: base-size)
  show heading.where(level: 4): set block(above: sp.h3-above, below: sp.h3-below, sticky: true)
  show heading.where(level: 5): set text(size: base-size * 0.95)
  show heading.where(level: 5): set block(above: sp.h3-above, below: sp.h3-below, sticky: true)
  show heading.where(level: 6): set text(size: base-size * 0.92, fill: theme.muted)
  show heading.where(level: 6): set block(above: sp.h3-above, below: sp.h3-below, sticky: true)

  show link: set text(fill: rgb("#1d4ed8"))

  set table(
    inset: (x: 7pt, y: 5pt),
    stroke: (x, y) => (
      bottom: if y == 0 { 0.9pt + rgb("#374151") } else { 0.4pt + rgb("#e5e7eb") },
      top: if y == 0 { 0.9pt + rgb("#374151") } else { none },
    ),
    fill: (_, y) => if y == 0 { rgb("#f8fafc") } else { none },
  )

  set list(indent: 1.1em, body-indent: 0.55em, spacing: sp.list-spacing)
  set enum(indent: 1.1em, body-indent: 0.55em, spacing: sp.list-spacing)
  show list: set block(above: sp.block-gap * 0.75, below: sp.block-gap * 0.85)
  show enum: set block(above: sp.block-gap * 0.75, below: sp.block-gap * 0.85)

  let has-meta = title != "" or subtitle != "" or author != "" or date != ""

  if cover and has-meta {
    page(header: none, footer: none)[
      #v(1fr)
      #align(if style == "report" { left } else { center })[
        #if style == "report" {
          rect(width: 48pt, height: 3pt, fill: theme.accent, radius: 1pt)
          v(1.2em)
        }
        #if title != "" [
          #text(font: theme.heading-font, size: 24pt, weight: "bold", fill: theme.heading-color)[#title]
          #v(0.5em)
        ]
        #if subtitle != "" [
          #text(size: 13pt, fill: theme.muted)[#subtitle]
          #v(1.2em)
        ]
        #if author != "" [
          #text(size: 11.5pt, fill: rgb("#1f2937"))[#author]
          #v(0.35em)
        ]
        #if date != "" [
          #text(size: 10pt, fill: theme.muted)[#date]
        ]
      ]
      #v(2fr)
    ]
    counter(page).update(1)
  } else if has-meta {
    block(width: 100%, below: 1.4em)[
      #align(if style == "academic" { center } else { left })[
        #if title != "" [
          #text(font: theme.heading-font, size: 20pt, weight: "bold", fill: theme.heading-color)[#title]
          #v(0.3em, weak: true)
        ]
        #if subtitle != "" [
          #text(size: 11.5pt, fill: theme.muted)[#subtitle]
          #v(0.35em, weak: true)
        ]
        #let meta-line = (author, date).filter(s => s != "").join("  ·  ")
        #if meta-line != "" [
          #text(size: 9.8pt, fill: theme.muted)[#meta-line]
        ]
      ]
      #if style == "report" {
        v(0.6em)
        line(length: 100%, stroke: 1pt + theme.accent)
      }
    ]
  }

  if toc {
    block(below: 1.4em)[
      #outline(title: "Contents", indent: 1.2em)
    ]
  }

  body
}
