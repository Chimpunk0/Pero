#import "specs/mod.typ": mitex-scope
#let mitex-wasm = plugin("./mitex.wasm")

#let get-elem-text(it) = {
  {
    if type(it) == str {
      it
    } else if type(it) == content and it.has("text") {
      it.text
    } else {
      panic("Unsupported type: " + str(type(it)))
    }
  }
}

// Map Typst 0.12/0.13 symbol names emitted by mitex 0.2.6 to Typst 0.15 names.
#let _fix-typst-symbols(res) = {
  let out = res
  for (old, new) in (
    ("plus.circle.big", "plus.o.big"),
    ("times.circle.big", "times.o.big"),
    ("dot.circle.big", "dot.o.big"),
    ("plus.circle", "plus.o"),
    ("minus.circle", "minus.o"),
    ("dash.circle", "minus.o"),
    ("times.circle", "times.o"),
    ("dot.circle", "dot.o"),
    ("ast.circle", "ast.o"),
    ("angle.l", "chevron.l"),
    ("angle.r", "chevron.r"),
    ("arrow.l.dash", "arrow.l.dashed"),
    ("arrow.r.dash", "arrow.r.dashed"),
    ("bracket.l.double", "bracket.l.stroked"),
    ("bracket.r.double", "bracket.r.stroked"),
    ("circle.nested", "\"\\u{25CE}\""),
    ("ohm.inv", "Omega.inv"),
    ("planck.reduce", "planck"),
    ("diff", "partial"),
    ("sect", "inter"),
  ) {
    out = out.replace(regex("\\b" + old.replace(".", "\\.") + "\\b"), new)
  }
  out
}

#let mitex-convert(it, mode: "math", spec: bytes(())) = {
  if mode == "math" {
    _fix-typst-symbols(str(mitex-wasm.convert_math(bytes(get-elem-text(it)), spec)))
  } else {
    str(mitex-wasm.convert_text(bytes(get-elem-text(it)), spec))
  }
}

// Math Mode
#let mimath(it, block: true, ..args) = {
  let res = mitex-convert(mode: "math", it)
  let eval-res = eval("$" + res + "$", scope: mitex-scope)
  math.equation(block: block, eval-res, ..args)
}

// Text Mode
#let mitext(it) = {
  let res = mitex-convert(mode: "text", it)
  eval(res, mode: "markup", scope: mitex-scope)
}

#let mitex(it, mode: "math", ..args) = {
  if mode == "math" {
    mimath(it, ..args)
  } else {
    mitext(it, ..args)
  }
}

#let mi = mimath.with(block: false)
