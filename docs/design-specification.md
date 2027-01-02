# Design specification

> **Legacy Grok Bot–derived spec, retired for the redesign.**
> The token values in this document were measured from Grok Bot reference captures.
> It is kept as a historical record of the old look. Do not use it as the target for new UI work.
> The current app is recorded in `design/before/`. The screenshot checker now compares against Skydocked's own baselines in `design/baselines/`.

This document lists the measurements behind the interface and says where each one comes from.
The values live in `prototype/styles/tokens.css`, and the React app has the same file in `app/src/styles/`.
`docs/reference-map.md` lists the captures named here.

## Units and scale

All values are CSS pixels unless the text says "physical".

| Capture group | Window | Scale | Conversion |
| --- | --- | --- | --- |
| `win-*`, `pc14-*`, `pc-*` | 1920×1140 physical, cropped by 1 pixel on each side | 1.25 | CSS = (pixel + 1) ÷ 1.25 |
| `Y552`, `Y594`, `Y626`, `Y890`, `Y1170` | 1920×1080 physical, video frames | 1.2 | CSS = pixel ÷ 1.2 |
| `k*` | 2560×1440, zoomed crops | Unknown | Proportions only |

Each value has one of these sources:

- **Measured**: read from pixel edges or flat colour areas in a capture.
- **Fitted**: several candidates were rendered and compared with the capture, and the closest one was kept.
- **Chosen**: the captures do not show it, so it was picked by eye.

## Layouts

The Windows captures and the full-window video frame `Y890` disagree in a few places.
The Windows captures show the newer version, so they set the defaults.
The `wide` layout holds the `Y890` values and exists for comparison.

| Token | Default | Wide | Source |
| --- | --- | --- | --- |
| `--details-width` | 300px | 320px | Measured, `win-activity` and `Y890` |
| `--chat-column` | 768px | 960px | Measured, `win-activity` and `Y890` |
| `--identity-height` | 38px | 40px | Measured, `win-activity` and `Y890` |
| `--section-gap` | 23px | 19.5px | Measured, `win-activity` and `Y890` |

`--caption-reserve` is 0px.
The comparison scenes set it to 139px, because the Windows captures have caption buttons that Hyprland windows do not have.

## Panes and header

| Token | Value | Source |
| --- | --- | --- |
| `--sidebar-width` | 228px | Chosen |
| `--sidebar-width-compact` | 68px | Chosen |
| `--divider-width` | 1px | Measured, `win-activity` |
| `--header-height` | 60px | Measured, `win-activity` |
| `--header-inset` | 12px | Measured, `win-activity` |
| `--control-size` | 36px | Measured, `win-activity` |
| `--control-gap` | 10px | Measured, `win-activity` |
| `--identity-avatar` | 22px | Measured, `win-activity` |
| `--share-width` | 72px | Measured, `win-activity` |

The center pane takes the width that the side panes leave.
In a 1536px window the center pane is 1008px wide, and the chat column inside it is 768px.

## Left pane

| Token | Value | Source |
| --- | --- | --- |
| `--primary-avatar` | 56px | Measured, `win-activity` and `Y890` |
| `--primary-top` | 78px | Measured, `Y890` |
| `--roster-top` | 180px | Measured, `Y890` |
| `--row-height` | 42px | Chosen |
| `--row-gap` | 4px | Measured, `Y890` |
| `--row-avatar` | 35px | Measured, `Y890` |
| `--row-radius` | 12px | Fitted, `Y890` |
| `--footer-inset` | 16px | Measured, `win-activity` |

The sidebar is an original design, so its sizes are chosen and not measured.
It has one line for each Bot and room. The open conversation sits in a notch that opens into the chat.
A user can drag the edge of the sidebar between 200px and 460px.
The collapsed sidebar keeps every Bot in the same column and hides the words.

A Bot in the sidebar moves only when it works, asks the user, has an unread reply or has an unsent draft.
Each of the first three also has a word or a mark. A draft is also named in the tooltip and in the accessible name.
With reduced motion, no Bot moves.

## Messages

| Token | Value | Source |
| --- | --- | --- |
| `--bubble-max` | 560px | Measured, `win-activity` |
| `--bubble-radius` | 18px | Fitted, `Y890` |
| `--bubble-pad-x` | 12px | Measured, `Y890` |
| `--bubble-pad-y` | 7px | Measured, `Y890` |
| `--card-radius` | 24px | Fitted, `Y552` |
| `--card-pad-x` | 16px | Measured, `Y552` |
| `--option-height` | 39px | Measured, `Y890` and `Y552` |
| `--option-gap` | 2px | Measured, `Y890` and `Y552` |
| `--chip-size` | 24px | Measured, `Y890` and `Y552` |
| `--chip-radius` | 7px | Fitted, `Y552` |

A single-line bubble is 36px tall.
Consecutive text bubbles from one sender sit 4px to 5px apart.
The center of a time label is 26px above the bubble that follows it.

## Composer

| Token | Value | Source |
| --- | --- | --- |
| `--composer-height` | 45px | Measured, `win-activity` and `Y890` |
| `--composer-bottom` | 16px | Measured, `win-activity` and `Y890` |
| `--composer-inset` | 8px | Measured, `win-activity` |
| `--composer-button` | 28px | Measured, `win-activity` |

The composer has the same width as the chat column.

## Right pane

| Token | Value | Source |
| --- | --- | --- |
| `--details-avatar` | 60px | Measured, `win-activity` |
| `--details-avatar-top` | 70px | Measured, `win-activity` |
| `--details-card-radius` | 12px | Fitted, `win-activity` |
| `--action-height` | 46px | Measured, `win-activity` |
| `--computer-height` | 62px | Measured, `win-activity` |
| `--setting-height` | 40px | Measured, `win-activity` |
| `--thumb-width` | 64px | Measured, `win-activity` |
| `--thumb-height` | 40px | Measured, `win-activity` |
| `--tab-height` | 26px | Measured, `win-activity` |
| `--search-height` | 36px | Measured, `pc14-library-dark` |
| `--filter-height` | 28px | Measured, `pc14-library-dark` |
| `--library-row` | 60px | Measured, `pc14-library-dark` |

## Menus and dialogs

| Token | Value | Source |
| --- | --- | --- |
| `--menu-row` | 34px | Measured, `pc14-roster-dark` |
| `--menu-radius` | 14px | Fitted, `pc14-composer-dark` |
| `--dialog-radius` | 20px | Fitted, `pc14-settings-dark` |
| `--dialog-create-width` | 443px | Measured, `pc14-create-dark` |
| `--palette-width` | 556px | Measured, `win-palette` |
| `--palette-row` | 50px | Measured, `win-palette` |

The settings dialog is 900×700, and its page list is 215px wide.
The shortcuts dialog is 900×560.

## Type

The interface uses Inter, a variable font under the SIL Open Font License 1.1.
The font file and its license are in `prototype/assets/fonts/`.

| Role | Size and line | Tracking | Used for |
| --- | --- | --- | --- |
| Chat | 15px / 22px | -0.004em | Messages, question titles |
| UI | 14px / 20px | -0.005em | Bot names, options, menu rows, composer |
| Label | 13px / 19.5px | 0.004em | Cards, tabs, previews, the Share button |
| Small | 12px / 16px | -0.012em | Time labels, the label under a pinned Bot |
| Title | 18px / 24px | -0.025em | The Bot name in the right pane, dialog titles |

Sizes and tracking are fitted.
Weights are 400, 500, and 600.
Labels, rows, and menu items use 400.

Dark text in the Windows captures carries about 1.27 times as much ink as ours.
Light text carries the same amount.
Windows draws light text on dark heavier than Chromium on Linux does, so the weight stays at 400 in both themes.

Icons are original line drawings on a 24-unit grid.
They render at 18px with a stroke width of 2 units.

## Theme colours

| Token | Dark | Light | Source |
| --- | --- | --- | --- |
| `--bg-sidebar` in the sidebar | `#23221f` | `#eae8e3` | Chosen |
| `--bg-chat` | `#141413` | `#fbfbf9` | Chosen |
| `--bg-sidebar` elsewhere | `#0e0e0e` | `#f5f5f5` | Measured |
| `--bg-center` | `#121212` | `#fcfcfc` | Measured |
| `--bg-details` | `#121212` | `#fcfcfc` | Measured |
| `--divider` | `#1b1b1b` | `#ececec` | Dark measured, light chosen |
| `--divider-details` | `#1f1f1f` | `#eaeaea` | Measured |
| `--card` | `#1f1f1f` | `#ffffff` | Measured |
| `--card-border` | `#2b2b2b` | `#ededed` | Measured |
| `--bubble` | `#1b1b1b` | `#efefef` | Measured |
| `--row-selected` | `#1b1b1b` | `#e4e4e4` | Fitted |
| `--row-hover` | `#151515` | `#ececec` | Chosen |
| `--identity-border` | `#313131` | `#ebebeb` | Dark measured, light chosen |
| `--composer` | `#1f1f1f` | `#ffffff` | Measured |
| `--composer-border` | `#353535` | `#e3e3e3` | Measured |
| `--composer-button-fill` | `#282828` | `#ededed` | Measured |
| `--field` | `#161616` | `#ffffff` | Measured |
| `--field-border` | `#424242` | `#d6d6d6` | Measured |
| `--search-border` | `#2e2e2e` | `#e6e6e6` | Measured |
| `--menu` | `#1f1f1f` | `#ffffff` | Measured |
| `--menu-border` | `#393939` | `#e8e8e8` | Dark measured, light chosen |
| `--menu-hover` | `#303030` | `#f1f1f1` | Chosen |
| `--dialog` | `#121212` | `#fcfcfc` | Measured |
| `--text` | `#f5f5f5` | `#1c1c1c` | Measured |
| `--text-soft` | `#acacac` | `#646464` | Fitted |
| `--text-faint` | `#8c8c8c` | `#6f6f6f` | Fitted |
| `--text-placeholder` | `#707070` | `#8a8a8a` | Fitted |
| `--accent` | `#458dfa` | `#1a7bf0` | Dark measured, light chosen |
| `--accent-fill` | `#116dd2` | `#116dd2` | Measured |
| `--danger` | `#ff5c5c` | `#d92d2d` | Chosen |

Every hover colour and every shadow is chosen, because no capture shows one clearly enough to measure.

## Bot colours

Each colour has two values.
The tone paints the avatar.
The darker fill paints the message bubbles and the voice button, so that white text stays readable on them.

| Colour | Tone | Fill |
| --- | --- | --- |
| Brown | `#a36d3a` | `#87582c` |
| Red | `#f9323f` | `#c9232f` |
| Orange | `#ff6712` | `#cf520b` |
| Amber | `#fa9716` | `#b06405` |
| Green | `#14c16f` | `#0d944c` |
| Teal | `#12b8a6` | `#0b8478` |
| Blue | `#1d84ff` | `#0f60cc` |
| Purple | `#925cff` | `#7343cf` |
| Pink | `#ff3397` | `#c91f72` |
| Grey | `#777777` | `#5c5c5c` |

The eleventh colour is white.
A white Bot turns black in the light theme, as it does in the captures.

## Avatars

Every avatar is an SVG that `prototype/scripts/avatar.js` generates.
No artwork is copied from the reference.
A silhouette is one function that gives a radius for each angle.
There are 13 silhouettes: pebble, clover, trefoil, petal, ripple, tile, gem, drop, bean, crest, nova, drift, and kite.

| State | Motion | Cycle |
| --- | --- | --- |
| Idle | Blinks and glances around. Large avatars also float. | 5.2s to 8.6s, different for each Bot |
| Thinking | The body folds into three pulsing dots. | 420ms fold, then 1.15s |
| Working | The silhouette turns while the eyes scan. | 5s turn, 1.7s scan |
| Speaking | The body squashes unevenly. | 1.3s |
| Sleeping | The lids close, the body breathes, and letters drift up. | 4.4s breath, 3.6s letters |

On hover, the eyes grow by 14 percent.
Large avatars also follow the pointer with their eyes.
All avatar motion stops when the system asks for reduced motion.

## Motion

| Token | Value | Used for |
| --- | --- | --- |
| `--time-press` | 120ms | Buttons on press |
| `--time-hover` | 140ms | Hover colours |
| `--time-menu` | 150ms | Menus and popovers |
| `--time-message` | 280ms | New messages |
| `--time-pane` | 320ms | Side panes opening and closing |
| `--ease-out` | `cubic-bezier(0.22, 1, 0.36, 1)` | Entrances |
| `--ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | Movement on screen |

These values are chosen after watching sampled frames of the reference videos.
The order of events comes from the videos, and the exact timing does not.

## Window widths

| Width | Layout |
| --- | --- |
| 1100px and wider | Three panes |
| 900px to 1099px | The right pane becomes a drawer over the chat |
| 620px to 899px | The left pane also becomes the 68px rail |
| Below 620px | One pane, with both side panes as drawers |

The captures show the three-pane layout and the rail.
The breakpoints and the drawers are chosen.

## Known differences from the reference

- Avatars, icons, pictures, names, and conversations are original.
- The Manage page is a dialog here. In the reference it fills the center pane.
- The shortcuts dialog lists only the keys that work in this prototype. The reference lists more.
- The Connect apps dialog has a search field above the connectors, the Google services, and the connectors to add. The reference has categories.
- The settings pages hold fewer options than the reference.
- The update button is a different drawing.
- The Windows caption buttons are absent.

## Not measured

- Hover colours, shadows, and exact font weights
- Animation timing and easing
- The left divider in the light theme
- Anything under a blurred or redacted area
