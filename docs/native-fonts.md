# Native local fonts

Native text and caption rendering uses Kavio font assets as an explicit local
input. Set `style.fontFamily`, `fontWeight`, and `fontStyle` on each text or
caption layer, then declare an exact matching local font asset for every
custom family.

```json
{
  "assets": {
    "brand-regular": {
      "type": "font",
      "family": "Brand Sans",
      "weight": 400,
      "style": "normal",
      "src": "/absolute/path/BrandSans-Regular.ttf"
    }
  }
}
```

The native compiler selects only an exact family, normalized weight, and style
match. It never searches system fonts or substitutes a nearby face. At render
time, Rust accepts local regular TTF, OTF, TTC, and OTC files only, limits one
font to 32 MiB and all selected fonts to 128 MiB, validates the SFNT data, and
verifies that shaping resolves to the declared bytes. Invalid, missing, or
mismatched fonts fail before frames are emitted.

Explicit local faces can use weights 100 through 900 in increments of 100,
including italics. Each selected file must contain the requested weight.
Native rendering checks the face metadata and the registered file bytes.
Variable-axis interpolation remains unsupported. The bundled choices retain
their previous 400 through 700 request range and face availability.

For example, set both the layer's `fontWeight` and the asset's `weight`
to 900 to select a local Black face. Describing the same 900 file as 800
fails before output. The SDK reports `ASSET_UNSUPPORTED` with the original
document layer's `style.fontFamily` path even when another layer is drawn first.

## Declared fallback chains

`fontFamily` also accepts the browser's comma-separated CSS family stack. Each
member is tried in order for a whole protected cluster. Kavio allows up to
16 faces and requires every custom member to have an exact declared local
asset at the layer's requested weight and style.

```json
{
  "fontFamily": "Brand Sans, Noto Serif"
}
```

Quote a family containing a comma, such as `"Acme, Inc.", Noto Serif`.
Kavio deliberately rejects CSS escapes, empty members, duplicate members, and
unregistered native families instead of asking the host operating system for a
font. `Inter`, `JetBrains Mono`, and `Noto Serif` are the only bundled native
faces available in a chain.

Native fallback keeps a base together with its recognized combining marks,
emoji modifiers and zero-width-joiner sequences. It chooses the first face
that covers all required characters in that group. For example, Inter can
paint `A` but lacks U+0305 in the bundled face. With the declared stack
`Inter, "Noto Serif"`, the complete overlined A uses Noto Serif. The next
independent character can return to Inter.

A missing character and a group with no common face are separate errors.
Both identify `layers.<index>.style.fontFamily` and the caption sample
when applicable. A group can fail even if each individual character exists
somewhere in the stack. Supply a face with coverage for the whole group.
The Rust renderer uses the existing locked `unicode-segmentation` crate for
extended grapheme boundaries during fallback, ellipsis and caption paint.
This keeps Indic conjuncts, spacing vowel signs, regional flag pairs and
joined emoji sequences together. A font still needs to cover the required
scalars. Segmentation alone cannot supply absent glyphs or color emoji.

Inter, JetBrains Mono, and Noto Serif remain bundled native choices when no
font asset is declared. A declared bundled-family asset must still exactly
match the layer's requested weight and style. Remote paths, undeclared system
fonts, and implicit style synthesis are unsupported.

## Glyph coverage diagnostics

Before Kavio creates a native surface, it verifies every visible Unicode scalar
in static text and every planned caption cue against the declared stack. It
does not scan system font folders or choose an implicit fallback face. If no
declared face can draw a scalar, rendering stops with a deterministic message
containing the layer (and caption sample, where applicable), plus the missing
code point such as `U+1F600`. Declare an exact local face that contains the
required glyph, then add its family to the layer's stack.

Newlines, bidi formatting controls, zero-width joiners, and Unicode variation
selectors are shaping controls rather than standalone outlines; Kavio skips
those controls while still validating every visible scalar in the sequence.

Coverage is cached by Unicode scalar for each layer during preflight. The SDK reports `ASSET_UNSUPPORTED` with a `layers.<index>.style.fontFamily` path and a recovery hint when a scalar is missing. This check detects absent characters. It cannot certify ligature formation, bidirectional layout or color emoji fidelity.

## Caption layout reuse

Each active caption layer retains up to 16 recently used shaped layouts
with up to 256 KiB of source strings in total. The limit covers UTF-8 keys,
not all heap storage for glyphs and lines. Layer typography and box dimensions
stay fixed for the lifetime of this cache. A hit bypasses fallback-run
construction and layout lookup in the font library. Paint applies current
highlight and visibility ranges to one temporary layout copy, leaving the
cached glyphs untouched. This also applies to animated text samples.

## Explicit line breaks

Native text, type-on samples and inline captions accept `style.wrap: false`.
Explicit newlines still start new lines. Each line uses the chosen alignment
inside the padded layer. Overfull lines fail rendering with a fit diagnostic.
The default continues to wrap at the box width. Zero `maxLines` means unlimited.
A positive `maxLines` limits the visible lines after wrapping. Native layout
uses an ellipsis when another line would be required. Browser and native
glyph metrics can differ, particularly near the last word.

Caption `maxCharsPerLine` caps the layout width in units of the primary font's
zero glyph. For plain and whole-line captions the shared evaluator first
breaks at word boundaries using the JavaScript string length and slices
explicit lines to `maxLines`. This early slice has no ellipsis. Timed words
keep their original text and UTF-8 highlight ranges and wrap by measured
width. A character limit does not split a long word into fixed-length chunks.

## Timed multilingual words

The browser and native compiler use the same [cue separators](schema.md#captions).
The native compiler counts the UTF-8 bytes of each separator before assigning
a highlight. This matters for Arabic commas, CJK punctuation and repeated
words separated by nonbreaking spaces. End frames are exclusive, so a gap
between two words leaves the cue visible without an active highlight.

In the local transcript editor, word records contain no explicit separators.
Generated cues omit spaces between neighboring Han and Japanese kana tokens
and beside attached CJK punctuation. Arabic commas, semicolons and question
marks attach to the preceding word. Korean words and mixed Latin and CJK
tokens keep their separating spaces. Use an authored inline cue for exact
editorial spacing.

## Paragraph direction

Text and caption layers can set `style.direction` to `"rtl"` or `"ltr"`.
Use `"align": "right"` separately for right-edge alignment. Direction
controls how runs, numbers and punctuation are ordered within a paragraph.
Leave the property out to keep the previous behavior. Native layout then
uses the first strong character and the browser inherits its CSS direction.

```json
{
  "fontFamily": "Local Hebrew",
  "fontSize": 44,
  "direction": "rtl",
  "align": "right"
}
```

Declare a local face with coverage for the entire script. Native fallback
rejects a face change between an emoji base and a skin-tone modifier.
This guard does not provide color emoji support. Exact shaping across
fonts, scripts, animated spans and wrapped lines still needs broader tests.
Older native executables reject the new field. Rebuild before exporting
an explicit direction.
