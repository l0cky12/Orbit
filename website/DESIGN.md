---
name: Orbit Website
description: A dark, Inter-set page where Orbit's own Bots introduce their work inside the desktop app's chat.
colors:
  page: "#0e0e0e"
  surface: "#161616"
  chat-screen: "#121212"
  install-band: "#131313"
  panel: "#1f1f1f"
  bubble: "#242424"
  button: "#252525"
  button-hover: "#343434"
  terminal: "#0c0c0c"
  line: "#2b2b2b"
  line-strong: "#323232"
  screen-ring: "#393939"
  ink: "#f5f5f5"
  ink-hover: "#dedede"
  white: "#ffffff"
  chip-text: "#c6c6c6"
  soft: "#acacac"
  nav-grey: "#bcbcbc"
  focus-blue: "#92bdff"
  copied-green: "#50dd9b"
  juno-pink: "#ff3397"
  quill-violet: "#925cff"
  tally-blue: "#1d84ff"
  sprocket-orange: "#ff6712"
  marlow-green: "#14c16f"
  fern-teal: "#12b8a6"
  quill-bubble: "#7143cd"
  juno-bubble: "#c11e72"
  eye-black: "#101010"
typography:
  display:
    fontFamily: "Inter, Arial, Nimbus Sans, system-ui, sans-serif"
    fontSize: "5.5rem"
    fontWeight: 550
    lineHeight: 1.015
    letterSpacing: "-0.032em"
  headline:
    fontFamily: "Inter, Arial, Nimbus Sans, system-ui, sans-serif"
    fontSize: "3.5rem"
    fontWeight: 550
    lineHeight: 1.07
    letterSpacing: "-0.032em"
  title:
    fontFamily: "Inter, Arial, Nimbus Sans, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 550
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  lede:
    fontFamily: "Inter, Arial, Nimbus Sans, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "-0.012em"
  body:
    fontFamily: "Inter, Arial, Nimbus Sans, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "-0.012em"
  label:
    fontFamily: "Inter, Arial, Nimbus Sans, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 500
    lineHeight: 1.5
    letterSpacing: "-0.012em"
  wordmark:
    fontFamily: "Inter, Arial, Nimbus Sans, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 605
    lineHeight: 1.5
    letterSpacing: "-0.032em"
  code:
    fontFamily: "ui-monospace, DejaVu Sans Mono, monospace"
    fontSize: "0.8775rem"
    fontWeight: 400
    lineHeight: 2
    letterSpacing: "0em"
rounded:
  kbd: "5px"
  command: "18px"
  screen: "20px"
  bubble: "21px"
  card: "24px"
  pill: "80px"
spacing:
  xs: "8px"
  sm: "16px"
  md: "24px"
  lg: "48px"
  gutter: "clamp(16px, 5.4vw, 80px)"
  section: "clamp(80px, 10vw, 152px)"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.page}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "14px 24px"
    height: "52px"
  button-primary-hover:
    backgroundColor: "{colors.ink-hover}"
  choice-pill:
    backgroundColor: "{colors.page}"
    textColor: "{colors.soft}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "9px 16px"
    height: "48px"
  choice-pill-selected:
    backgroundColor: "{colors.button}"
    textColor: "{colors.ink}"
  button-quiet:
    backgroundColor: "{colors.button}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "8px 14px"
    height: "44px"
  chat-screen:
    backgroundColor: "{colors.chat-screen}"
    rounded: "{rounded.screen}"
  bubble:
    backgroundColor: "{colors.bubble}"
    textColor: "{colors.ink}"
    rounded: "{rounded.bubble}"
    padding: "10px 15px"
  bubble-ask-quill:
    backgroundColor: "{colors.quill-bubble}"
    textColor: "{colors.white}"
    rounded: "{rounded.bubble}"
    padding: "10px 15px"
  bubble-ask-juno:
    backgroundColor: "{colors.juno-bubble}"
    textColor: "{colors.white}"
    rounded: "{rounded.bubble}"
    padding: "10px 15px"
  approval-card:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "20px"
  model-chip:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.chip-text}"
    rounded: "{rounded.pill}"
    padding: "8px 14px"
  command-block:
    backgroundColor: "{colors.terminal}"
    textColor: "{colors.ink}"
    typography: "{typography.code}"
    rounded: "{rounded.command}"
  kbd:
    backgroundColor: "{colors.button}"
    textColor: "{colors.ink}"
    rounded: "{rounded.kbd}"
---

# Design System: Orbit Website

## Overview

**Creative North Star: "The Bots Introduce Themselves"**

The page is a dark room with Orbit's own Bots in it. The headline sits between six of them, a chat taken from the desktop app sits below, and the rest of the page is the same app language stretched into sections. Nothing on the page is illustrated except the Bots. Every other surface is a flat grey step on a near black canvas, set in white Inter with tight tracking. The look comes from the desktop window, so a visitor who later opens Orbit finds the same pills, bubbles and faces.

Color is rationed to the Bots. The six faces are the only saturated objects in the first viewport, and the same faces return as avatars in the job switcher, the speaker labels, the model list and the footer wordmark. Quiet pills, rounded message bubbles and a quick press on every control carry the interaction. Density is airy at the section level and tight inside the chat and cards.

The system was built in code against the desktop app's visual language. It is a single long page with one idea per section, and the section rhythm is set by one large gap token and one narrow content frame.

**Key Characteristics:**
- Near black canvas with stepped grey surfaces, no light mode
- White Inter at weights 400 to 650 with negative tracking on every size
- Bot faces as the only saturated color, each with a fixed hue
- Pill shaped actions and large rounded containers
- Depth by lightness steps, with one ring and ambient shadow reserved for the chat window
- Short eased motion that stops entirely when the visitor asks for less motion

## Colors

A charcoal canvas with neutral greys and no hue in the neutrals. All chroma belongs to the Bots.

### Primary
- **Ink White** (#f5f5f5) is the text color, the fill of the one primary pill, the wordmark and the playback button. It is the only bright action color.

### Secondary
Each Bot has one fixed hue taken from the desktop app's avatar set.
- **Juno Pink** (#ff3397) is Juno's face and the first example in the switcher.
- **Quill Violet** (#925cff) is Quill's face.
- **Tally Blue** (#1d84ff) is Tally's face.
- **Sprocket Orange** (#ff6712) is Sprocket's face.
- **Marlow Green** (#14c16f) is Marlow's face, used only in the hero constellation.
- **Fern Teal** (#12b8a6) is Fern's face, used only in the hero constellation.

### Tertiary
- **Quill Bubble** (#7143cd) and **Juno Bubble** (#c11e72) are deeper shades of a Bot's hue, used as the user's message bubble in that Bot's demo, with white text.
- **Copied Green** (#50dd9b) colors the check icon after a copy succeeds.
- **Focus Blue** (#92bdff) is the keyboard focus ring and nothing else.

### Neutral
- **Charcoal Canvas** (#0e0e0e) is the page background and the label color on the white pill.
- **Chat Window** (#121212) fills the framed conversation.
- **Surface Grey** (#161616) fills the title bar of the enlarged viewer.
- **Install Band** (#131313) sets the install section apart from the page with a hairline above and below.
- **Panel Grey** (#1f1f1f) fills the approval card, the receipt and the model chips.
- **Bubble Grey** (#242424) fills a Bot's message bubble.
- **Button Grey** (#252525) fills quiet buttons, the selected switcher pill and key caps. Hover moves to #343434.
- **Terminal Black** (#0c0c0c) is the command block, one step darker than the page so code reads as an inset.
- **Hairline** (#2b2b2b) divides the task list, the privacy columns and the viewer bar. **Strong Hairline** (#323232) outlines the command block.
- **Soft Grey** (#acacac) is the secondary text color for paragraphs, inactive tabs and captions. **Nav Grey** (#bcbcbc) is used for navigation links.

### Named Rules
**The Bots Own The Color Rule.** Outside a Bot face, a Bot's own message bubble or a state icon, nothing on the page is saturated. Do not tint buttons, links, borders or headings with a Bot hue.

**The Bot Tint Rule.** A user bubble inside a demo takes a deeper shade of the speaking Bot's hue and carries white text. Juno speaks in magenta and Quill in violet.

**The One White Pill Rule.** The solid Ink White pill marks the single next action in a view, which is Install in the hero and Allow in the approval card. Every other control is grey on grey or plain text.

## Typography

**Display Font:** Inter (with Arial, Nimbus Sans and system-ui as fallbacks)
**Body Font:** Inter
**Label/Mono Font:** ui-monospace (with DejaVu Sans Mono) for commands, paths and key caps only

**Character:** Inter is the desktop app's face, shipped here as one variable file covering weights 400 to 650. Large sizes feel compressed and confident because of negative tracking, and small sizes stay open and plain.

### Hierarchy
- **Display** (550, clamp(3.75rem, 5.8vw, 5.5rem), 1.015): the hero headline only, set on two lines. It drops to clamp(2.125rem, 10.8vw, 3.625rem) in the phone layout.
- **Headline** (550, clamp(2.125rem, 4vw, 3.5rem), 1.07): section titles. Centered for the model section, left aligned elsewhere on phones and in the work section.
- **Title** (550, 1.25rem, 1.3): task names in the accordion and the privacy column heads.
- **Lede** (400, clamp(1.0625rem, 1.38vw, 1.25rem), 1.45): the hero description in Soft Grey, capped at 26rem and balanced.
- **Body** (400, 1rem, 1.5 to 1.625): paragraphs in Soft Grey, kept short, with the install and privacy copy near 1.625.
- **Label** (500 to 570, 0.875rem to 1rem): buttons, switcher pills, navigation and chips.
- **Wordmark** (605, 1.5rem, -0.032em): the Orbit name beside the Pip face.
- **Code** (400, 0.78rem to 0.88rem, line height 1.85 to 2): install commands. Long lines wrap with a hanging indent and keep `&&` attached, and the copied text never changes.

### Named Rules
**The Tight Inter Rule.** Letter spacing is negative at every size, from -0.012em for body to -0.032em for display. Weight stays between 400 and 650 because the font file stops there.

**The Soft Paragraph Rule.** Paragraphs are Soft Grey and emphasis (`em`) lifts to Ink White without italics or bold.

## Layout

One centered column inside a narrow frame. Content is held to 64.5rem, the masthead is wider at 76rem, and both sit inside a side gutter of clamp(16px, 5.4vw, 5rem). Sections are separated by a single gap token, clamp(5rem, 10vw, 9.5rem), so the vertical rhythm never changes between sections.

The first viewport puts the wordmark left, three anchors in the middle and GitHub right. A centered headline, a short description and the Arch action follow, flanked by six Bots on thin orbit tracks. The sample chat starts directly under the action and is already visible on a 900px tall desktop screen. The work section is a two column split with the task list on the left and a single stage on the right, and the model section is a three column row with a two column privacy block below. The install section is a full width band with heading left and commands right.

Responsive behavior is driven by container queries on the body at 69rem, 61rem, 48rem, 40rem, 22.5rem and 19rem, with one height query at 49rem to tighten the hero on short laptops. At 48rem the split sections stack, the middle navigation links hide and the GitHub label becomes an icon. At 40rem the job switcher becomes four stacked icon-over-label tiles, then a two by two grid below 22.5rem. The hero keeps three Bots on phones and hides the long orbit tracks for a short compact pair. Touch targets stay at 44px or more at every size.

### Spacing rhythm
Small steps sit on an 8px base (8, 16, 24, 48). Section gaps and the side gutter are fluid tokens. Most inner paddings are rem fractions chosen by eye, for example 0.5rem to 1.25rem in cards and 1.375rem in the command block.

## Elevation & Depth

Depth is tonal. Surfaces step from #0e0e0e to #121212, #1f1f1f, #252525 and #343434, and a hairline marks edges where two close greys would blur. There are no shadows on buttons, cards or chips.

The one exception is the sample chat window, which carries a one pixel ring and a long, low ambient shadow so it reads as an app window resting on the page. The enlarged viewer uses a plain border and a heavy backdrop dim instead.

### Shadow Vocabulary
- **Window ring and rest** (`box-shadow: 0 0 0 1px #393939, 0 24px 70px rgb(0 0 0 / .28)`) belongs to the chat window only.

### Named Rules
**The Tonal Step Rule.** To raise something, make it one grey lighter and add a hairline. Do not add a shadow.

## Shapes

The form language is round. Actions are full pills (up to 80px radius), message bubbles are large soft rectangles (about 21px), cards and the approval request are 24px, and windows and code blocks sit between 18px and 20px. The only tight corners are key caps and the focus outline, both 5px. Bot faces are irregular blobs, polygons and stars in their own silhouettes, tilted by a few degrees where they float in the hero, and these silhouettes carry the playful side of the shape language. Straight hairlines divide lists and sections, and corners are never mixed within one component.

## Components

### Buttons
- **Shape.** Full pill (80px) for the primary and 48px for quiet buttons.
- **Primary.** Ink White fill, Charcoal Canvas label, 1rem at weight 570, 52px tall with 14px by 24px padding, an Arch logo before the label. Hover shifts the fill to #dedede.
- **Quiet.** Button Grey fill (#252525), Ink White label, 44px tall, hover to #343434. Used for Copy, Deny, Try again and the viewer controls. Deny uses the slightly lighter #323232.
- **Text action.** "See it in action" is plain Ink White text with an arrow that nudges 2px down on hover. External links nudge their arrow 1.5px up and right.
- **Press.** Every filled control scales to 0.97 on press over 120ms.
- **Focus.** A 2px Focus Blue outline offset 5px. Forced colors mode swaps to a dashed Highlight outline.

### Chips
- **Switcher pill.** Soft Grey label on the page color, with the Bot's face (26px) before it. The selected pill takes Button Grey and Ink White. Hover lifts the label to white and the face hops up 2px with a slight tilt.
- **Model chip.** Panel Grey pill with a provider mark (18px) and the model name in light grey.

### Cards / Containers
- **Chat window.** Chat Window fill, 20px radius, ring and ambient shadow from Elevation. It holds the sample conversation image, which swaps when a switcher pill is chosen.
- **Approval card.** Panel Grey, 24px radius, 20px padding. It holds a tool name, a question, the exact command in monospace, a details disclosure, an "Asks every time" rule and right aligned Deny and Allow pills.
- **Privacy columns.** No surface. A hairline above and two text columns.

### Message bubbles
Bot bubbles are Bubble Grey with Ink White text and a 21px radius, capped at 91% width. User bubbles are right aligned, fill with the Bot Tint shade and use white text. Event lines such as "Created routine" are centered text with a small icon and no bubble.

### Inputs / Fields
The page has no text fields. The nearest controls are the switcher, the accordion buttons and the details summaries, and all share the hover, press and focus rules above.

### Navigation
Wordmark left with the Pip face, middle links in Nav Grey at 0.91rem, and GitHub right with its mark. Links gain only a color change to white on hover. On narrow widths only the last link remains. The footer repeats the wordmark, lists resources and ends with a circular back to top button.

### Task list (accordion)
A stack of hairline separated rows. Each row has a small line icon, a 550 weight title and a chevron. The open row is Ink White with its paragraph visible, closed rows are Soft Grey. On wide screens one row is always open and its demo fills the stage beside it. On narrow screens each demo opens in place.

### Command block
Terminal Black, 18px radius, a Strong Hairline border and a bar with a Terminal label and a Copy button. The copy button swaps its icon for a Copied Green check and announces the result. The full command stays visible and selectable.

### Bot face
An inline SVG face with a flat color body, a faint top left sheen and two black eyes with white highlights. In the hero, eyes follow the pointer by up to 7px on fine pointers. When a switcher pill is chosen, its face and the matching hero face hop together.

## Do's and Don'ts

### Do
- **Do** keep the page on Charcoal Canvas (#0e0e0e) and step up through the existing greys for every new surface.
- **Do** keep saturated color on Bot faces and on that Bot's own user bubble.
- **Do** use one filled Ink White pill per view for the next action.
- **Do** set every size in Inter with negative letter spacing and weights from 400 to 650.
- **Do** use pill radii for actions, 24px for cards and 20px for windows.
- **Do** keep touch targets at 44px or more, and keep the full install commands visible and copyable.
- **Do** animate with the shared ease (cubic-bezier(.22, 1, .36, 1)) in 120ms to 220ms, and let reduced motion turn every transition and animation off.
- **Do** write demo copy as sample data and mark it plainly, for example "Example only. Nothing runs on this page."

### Don't
- **Don't** add a light surface, a gradient fill or a colored border to a container.
- **Don't** tint a button, link or heading with a Bot hue.
- **Don't** add drop shadows to cards, chips or buttons. Only the chat window carries one.
- **Don't** use a weight above 650 or switch to a display face other than Inter.
- **Don't** draw illustrations beyond the Bot faces and the thin orbit tracks.
- **Don't** let the cursor effect run when the visitor prefers less motion, or on touch devices.
