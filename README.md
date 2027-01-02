# Horizontal Scroller Card

A generic Home Assistant Lovelace card that lays **any other cards** out in one horizontally scrolling row.

- Edge fades on the left, right or both sides, with the spacers built in (no gap card needed)
- Optional URL tracking: mark the card that matches the current page and start centered on it
- Scroll from anywhere, or only from the faded ends (so sliders inside the row keep their own drags)
- Height that fits the tallest item, or a fixed height
- Background on or off (off removes the border and shadow too)
- A visual editor that always shows the effective value, defaults included

Typical uses: a navigation sub-row, a strip of room cards, a row of control tiles that scrolls instead of wrapping.

> It is tested in Chromium against a stand-in for Home Assistant (see [Development](#development)) and is used throughout the author's dashboard on a wall tablet, in Safari on a Mac and in the iPhone Companion app.

## Install

Copy `lovelace-horizontal-scroller-card.js` to `config/www/` and add it as a JavaScript module resource (`/local/lovelace-horizontal-scroller-card.js`), or add this repository to HACS as a custom repository in the dashboard category.

## Configuration

```yaml
type: custom:horizontal-scroller-card
fade: both
fade_width: 48
cards:
  - type: button
    entity: light.kitchen
    scroller:
      width: 140
  - type: button
    entity: light.dining_room
    scroller:
      width: 140
```

### Options

| Option | Default | Description |
| --- | --- | --- |
| `cards` | (required) | The cards to show, in order. Each is a normal card config, optionally with a `scroller:` key (see below). |
| `track_url` | `false` | Match each card's `scroller.path` to the page address, mark the match as active, and react to navigation. |
| `start` | `left` | `left` or `center`. `center` scrolls the active card to the middle (needs `track_url`). Without tracking there is no active card, so the row starts at the left. |
| `fade` | `none` | `none`, `left`, `right` or `both`. The row fades out at those edges. |
| `fade_width` | `48` | Width of the fade in pixels. Also the width of the touch area when `gesture` is `edges`, `left` or `right`. |
| `fade_mode` | `items` | How the edge fade is drawn. `items` masks each card at the edges, so a card with a blurred background (`backdrop-filter`) still blurs what is behind the row. `viewport` masks the whole row with one gradient, which is simpler but makes every card inside lose its backdrop blur. |
| `keep_spacers` | `false` | Keep the spacing at the faded ends (and at the ends that are a touch area, see `gesture`) when everything fits and nothing scrolls, so a short row lines up with a long one. |
| `gesture` | `anywhere` | `anywhere` is plain native scrolling. `edges` only scrolls by dragging or tapping the ends (a tap scrolls about one page). `left` or `right` does the same from one end only; the other end is plain content. |
| `mouse_drag` | `true` | With `anywhere`: let a mouse drag scroll the row (touch always scrolls natively). A drag needs about 10 pixels of movement and does not trigger a click. |
| `snap` | `false` | Settle on a card after a scroll. |
| `item_fade` | `0` | Soften the edges of every card: the outer edge of each card fades into the background over this many pixels (a mask on the wrapper, so it works with any card). `0` turns it off. Text and icons within that distance of an edge fade too. |
| `gap` | `8` | Space between cards in pixels. |
| `height` | `auto` | `auto` fits the tallest card. Or a number of pixels, or any CSS length. |
| `background` | `true` | `false` removes the card background, border and shadow, so only the items show. |
| `item_style` | | CSS declarations applied to the wrapper around every card, for example `padding: 4px;`. |
| `active_item_style` | | CSS declarations applied to the wrapper around the active card. |

The fade and spacers switch off by themselves when everything fits and nothing scrolls. An end gets a spacer when it fades or when it is a touch area (`gesture: edges`, `left` or `right`), so `fade: none` with `gesture: edges` and `fade_width: 24` keeps the first card clear of the touch area.

### Cards that only show sometimes

A card in `cards` can have a `visibility` list, in the format Home Assistant uses on its own cards. Home Assistant does not apply it to cards a custom card builds, so the scroller does:

```yaml
cards:
  - type: custom:entity-control-card
    entity: media_player.tv
    name: TV remote
    visibility:
      - condition: screen
        media_query: "(max-width: 767px)"
```

- **Use `media_query` for screen conditions.** The scroller also accepts `min_width` and `max_width` here, but Home Assistant's own visibility editor (the one in the card's Scroller options) only knows `media_query` and shows `min_width` / `max_width` as an invalid configuration.
- **Conditions:** `screen` (`media_query`, or `min_width` / `max_width`), `state` (`state`, `state_not`), `numeric_state` (`above`, `below`), and `and` / `or` / `not`. A list means all of them must hold.
- **A hidden card** is taken out of the row completely: no gap, and the fades, spacers, the overflow check and the centering work as if it were not there. It is not even created while it is hidden, and it is removed again when it hides.
- **Live:** it follows the screen size and the entity state, so rotating a phone adds or removes the card.
- **`track_url`:** a hidden card is never the active one.
- **Editor:** the card's **Scroller options for this card** panel has Home Assistant's own visibility editor.

### Conditions

`conditions` changes options while a screen condition holds, for example no fades and no spacers on a phone:

```yaml
type: custom:horizontal-scroller-card
fade: both
fade_width: 100
keep_spacers: true
conditions:
  - condition: screen
    max_width: 767
    options:
      keep_spacers: false
      fade: none
```

- **Condition:** `condition: screen` with `min_width`, `max_width` (pixels or a CSS length) and/or `media_query`, as in Home Assistant's own visibility conditions. It follows the window live (resizing, rotating).
- **Options:** any option from the table above, plus `item_style` and `active_item_style`; not `cards`. A mistake (unknown option, bad value) is reported when the card loads.
- **Several conditions:** every one that holds is applied in order, later ones win. `null` brings an option back to its default.
- When the settings change the row is rebuilt, so it starts at its first or active card again. The editor's **Conditions** section edits them: screen width or media query, and the Behavior and Appearance options to change. Only the options you change are saved, and a condition keeps at least one. Other kinds of condition are kept but not editable there.

### Options for one card

Add a `scroller:` key to a card to set options for the row. The key is removed before the card is created, so the card never sees it.

| Option | Description |
| --- | --- |
| `path` | Used by `track_url`. A path starting with `/` is compared with the full page path, for example `/lovelace/kitchen`. A path without a leading slash is compared with the view part of the address, for example `kitchen`. The longest match wins. |
| `width` | Width of this card: a number of pixels or any CSS length. Without it the card takes its own width. |

### Behaviour notes

- **Sections view:** the card asks for full width and `rows: auto`. If you set `grid_options` yourself, use `rows: auto` for an `auto` height.
- **Cards inside with sliders:** use `gesture: edges` so a horizontal drag on a slider adjusts the slider and the row only scrolls from its ends. Any element can also opt out of mouse dragging with the attribute `data-scroller-no-drag`.
- **Active card style:** the wrapper around the active card only gets a class and `aria-current`. Style it with `active_item_style`. Outlines and shadows are clipped by the scroll area, so prefer a border or an inset shadow, for example `box-shadow: inset 0 0 0 2px white;`.
- **Visibility on inner cards:** the scroller applies a card's `visibility` itself (see above), because Home Assistant does not apply it to cards a custom card builds. A hidden card is left out of the row.

### Examples

A row of room links that follows the page and starts on the current room:

```yaml
type: custom:horizontal-scroller-card
track_url: true
start: center
fade: both
fade_width: 64
background: false
height: auto
active_item_style: "box-shadow: inset 0 -2px 0 white;"
cards:
  - type: custom:my-room-card
    room: kitchen
    scroller: { path: kitchen }
  - type: custom:my-room-card
    room: living_room
    scroller: { path: living-room }
```

A row of control tiles that scrolls from its ends, so sliders keep their drags:

```yaml
type: custom:horizontal-scroller-card
gesture: edges
fade: both
height: 100
cards:
  - { type: tile, entity: light.kitchen }
  - { type: tile, entity: light.dining_room }
```

## Editor

The visual editor wraps Home Assistant's form so the fields always show the value that is in effect, including defaults, and only saves the options you changed. Options that do not apply are hidden (for example the start position until URL tracking is on). The options are grouped under Behavior, Appearance and Style (`item_style` and `active_item_style`), with a Conditions section for the screen conditions. The cards work like the cards of a horizontal stack: one tab per card, each with its own visual editor (with a switch to code), plus buttons to move, copy, cut and delete, and a plus tab that opens the card picker. Under each card's own editor a separate panel, **Scroller options for this card**, holds its width, path and visibility. Width and path are saved under `scroller:` on that card and are never shown to the card's own editor; visibility is saved on the card. If Home Assistant's card editor is not available, the cards fall back to one YAML list.

## Development

There is no build step: the card is the single file `lovelace-horizontal-scroller-card.js`.

```sh
pip install playwright
playwright install chromium
python3 tests/run_tests.py
```

Set `CHROME_PATH` to use an installed Chrome or Chromium instead.

The tests open `tests/harness.html` in Chromium with simple stand-ins for `ha-card`, `ha-form` and the card helpers, and check the fades and spacers, URL tracking and centering, the edge and mouse gestures, heights, the background option, config validation and the editor.

## License

MIT
