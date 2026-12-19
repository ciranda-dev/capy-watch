# Capy on the Apple Watch: the design

The watch app is Capy, not a watch app with Capy's name on it: the same tokens, type, mark, icons,
buttons and words as the desktop (`capy/renderer/css/tokens.css`, `css/buttons.css`, `js/ui/`)
and the phone (`capy-mobile/src/theme`, `src/ui`). This file says where each piece comes from,
how it is read on a screen a third as wide as a sidebar, and what was decided. Every colour here
is one of the desktop's; none was invented.

Source of truth in the app: `app/Watch/Design/Theme.swift` (tokens, fonts, type scale),
`Design/Icons.swift`, `Design/CapyMark.swift`, `Design/Flags.swift`, `Design/SVGPath.swift`;
the components in `app/Watch/Components/`; the screens in `app/Watch/Screens/`; the plain values
they take in `app/Watch/Models.swift`; the words in `app/Watch/Localizable.xcstrings`.

## Tokens (Theme.swift `Palette`)

The CSS names, value for value, as the phone's `tokens.ts` copies them. Dark is the default and
the only scheme a watch shows (watchOS has no light appearance and the screen is black, so the
dark theme's `--bg #0a0912` reads as the watch's own black with a violet cast); the light palette
is carried so a token never has to be made up later, and nothing in the app picks it.

| Token (CSS)                                                   | Watch                                                                      | Used for                                                                                            |
| ------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `--bg`, `--panel`, `--sidebar`                                | `bg`, `panel`, `sidebar`                                                   | every screen's background; `panel` the draft's field                                                |
| `--surface`, `--surface-raised`, `--surface-2`                | `surface`, `surfaceRaised`, `surface2`                                     | cards and rows; someone's bubble (raised); a pressed row, a muted avatar, an attachment's icon box  |
| `--surface-selected`                                          | `surfaceSelected`                                                          | kept for a selected row (no screen selects yet)                                                     |
| `--border`, `--border-strong`, `--border-muted`               | `border`, `borderStrong`, `borderMuted`                                    | hairlines; the muted badge; the dashed outline of a deleted or locked message                       |
| `--text` … `--text-4`                                         | `text`, `text2`, `text3`, `text4`                                          | the four greys, as on the desktop: words, then quieter words, then previews, then meta              |
| `--accent` family                                             | `accent`, `accentHover`, `accentLight`, `accentStrong`, `accentDeep`, `accentInk`, `accentSoft`, `accentBorder`, `onAccent` | your bubble (light → accent), the primary button, NEW MESSAGES, the unread time, the code's border |
| `--link`, `--link-on-accent`                                  | `link`, `linkOnAccent`                                                     | kept for links (the watch opens none; a link stays plain text)                                     |
| `--success*`, `--warning*`, `--danger*`                       | `success…`, `warning…`, `danger…`                                          | the link's Accepted card, the wrong-code and reach notes, Not sent, the remove confirm              |
| `--look-0` … `--look-4`, `--look-text-*`, `--avatar-ink`      | `looks[]`, `lookText[]`, `avatarInk`                                       | avatars (lilac, mint, honey, sky, rose) and a name in a room in its look                            |
| `--code-bg`, `--code-line`, `--code-mine-*`                   | `codeBg`, `codeLine`, `codeMineBg`, `codeMineLine`                         | inline code and blocks, on someone's bubble and on yours                                            |
| `--btn-2-*`, `--btn-quiet-*`, `--btn-danger-*`, `--btn-primary-*-off/-active` | `btn2…`, `btnQuiet…`, `btnDanger…`, `btnPrimary…`          | the button variants, pressed and off                                                                |
| `--chip-*`, `--switch-*`                                      | `chipBg`, `chipLine`, `chipInk`, `switchOff`, `switchOn`                   | chips; a switch (none yet)                                                                          |

Accents 0–4 (`Accent.lavender, .mint, .honey, .sky, .rose`) are the desktop's `data-accent`
values; the tones the desktop mixes (`color-mix(in oklab, …)`: `accentSoft` 16 %, `accentBorder`
38 %, `surfaceSelected` 15 %, the primary's off fill 22 % on the surface) are mixed in Oklab in
`Tokens.mix`, the same arithmetic as the phone's `tokens.ts`. The app runs on lavender; the
others exist so the account's pick can apply the day it reaches the watch, and the previews show
one (`Components · mint`). `AccentColor` in the asset catalog is lavender too, so the system's own
tint (the navigation title, the crown's scroll indicator) is Capy's.

Radii (`Theme.Radius`): the desktop's `--radius-sm 8`, `--radius 12`, `--radius-lg 16`, pill;
a bubble 18 with its tail corner 6 (`chat.css .bubble`), a room row 14, a button 10 (`--ctl-radius-md`), 8 small.

## Type

Figtree sets the UI and JetBrains Mono the codes, tags and keys, as `--font-sans` and
`--font-mono` do. The desktop ships variable woff2 files, which watchOS can't load, so the watch
bundles the static TTFs of the same families (`Design/Fonts/`: Figtree 400, 500, 600, 700, 800;
JetBrains Mono 500, 600; Noto Sans Arabic 400, 600, 700), the files the phone bundles from
`@expo-google-fonts`, registered in `Watch/Info.plist` under `UIAppFonts`. All three are under
the SIL Open Font License 1.1, which allows bundling them in an app (the fonts aren't sold by
themselves and keep their names); their licence texts travel in the bundle next to them
(`Figtree-OFL.txt`, `JetBrainsMono-OFL.txt`, `NotoSansArabic-OFL.txt`) and Settings → About says so.

Figtree has no Arabic letters. The desktop gets them from Noto Sans Arabic glyph by glyph with
`@font-face unicode-range`; the watch does the same through the font's cascade list
(`UIFontDescriptorCascadeListAttribute`), so an Arabic word in a Latin sentence, or an Arabic UI,
is drawn in Noto Sans Arabic at the matching weight, and never in the system's Arabic. Every
font goes through `UIFontMetrics`, so Dynamic Type scales it (checked at the default and at XXL).

The scale (`Type`), the desktop's sizes read on a screen a third as wide: a title 17/700, a
heading 15/600, body 15, a room row's name 14/600 and its line 12, meta 11 (the time under a
bubble, `.bubble__time`), a day pill 12/600 (`.day`), a badge 12/700 (`.badge`), a button 15/600
(`--ctl-weight` 600 and the md size), the link's code 20 mono semibold, the brand name 22/800
(`.ob__name`). The row sizes are one step under the desktop's (15 → 14, 13 → 12) because a 40 mm
watch is 162 points wide: at the desktop's sizes a name of two words was cut on every row.

## The mark, the icons, the flags

They are the desktop's own SVG shapes, not redrawings: `Design/SVGPath.swift` reads SVG path data
(M L H V C S Q T A Z, absolute and relative, arcs turned into cubic curves) into a SwiftUI `Path`,
and the three files hold the data as it is in the desktop's sources.

- `CapyMark`: `brand/capy-logo-gradient.svg` and `capy-logo-brown.svg`, shape by shape on their
  400 × 400 board (the gradient `#E9D5FF → #C084FC → #7C3AED`, the ink `#17111F`). `CapyOverPuddle`
  is the mark over a soft accent glow, the desktop's empty room (`.empty-room__mark`) and the
  splash's puddle, with no animation on a watch.
- `CapyIcon`: `renderer/js/ui/icons.js`, a 24-grid, 1.8 stroke, round caps and joins, in the
  current colour. Three the desktop doesn't have are drawn in the same hand: `watch` (a case with
  its crown and band), `image` (a frame, a sun and a hill) and `offline` (the Wi‑Fi arcs crossed).
  Icons that point somewhere (`chevronRight`, `reply`) mirror in an Arabic layout, as `css/rtl.css`
  turns them.
- `Flag`: `views/settings/flags.js`, the four languages' own art on a 48 board clipped to a
  circle; the Arabic one is the Arab League's and says what it stands for, in English, as the desktop's.

## Components

- `CapyButton` (`buttons.css`): secondary by default; `.primary` (the flat accent with dark ink, one
  per screen), `.quiet` (Cancel, Not now: text-2 ink, a fill only while pressed), `.danger` (a tonal
  red block, never solid), `.join` (solid green, a call's only). Pressed is a fill, never a fade;
  off recolours, never fades; busy hides the label under a ring so the width never changes. 40 high
  on a watch (the desktop's md), 32 small. `CapyIconButton` is `.btn--icon` (Discard beside Send).
- `CapyAvatar` (`ui/avatar.js`): the letter in Figtree 700 on the look's colour, or the checked
  photo; a muted room's is dimmed (`.avatar--dark`). The look is given, never worked out on the
  watch: a room's comes from its invite so it is the same on every device.
- `CapyBubble` (`.bubble`, `.bubble--mine`): someone's on the raised surface with a hairline, yours
  the gradient from accent-light to the accent in on-accent ink, 18 radius with the tail corner at
  the sender's edge on the last of a group. Under it the meta: the time, then on yours Sent (one
  check) or Seen (two, in the accent), Sending… with a ring, or Not sent · Retry in the danger
  colour. Code as `code.css`: inline as a chip in JetBrains Mono on the code surface, a
  block as a band with its language on its head row, every space kept, left to right in an Arabic
  window too, scrolling sideways. A video, file or video message is an
  `AttachmentCard`: its kind, name or length, and "Opens on your phone or computer". A voice message
  and photos open on the watch on a tap (`VoiceBubble`, `PhotoBubble`); one with
  no core of its own is still an `AttachmentCard`.
- `CapyChip`, `CapyBadge` (`.badge`: 18 high, 12/700, the accent; muted in the border's grey),
  `DayPill` (`.day`), `NewMessagesLine` (`.new-divider`: the words in the accent, spaced, a hairline
  of the strong accent either side).
- `CapyCard`, `CapyRow`, `SectionHead`: the sidebar's quiet cards and Settings' rows, on the surface
  with a hairline; toned ones (success, warning, danger) in the state's soft fill and border.

## Screens, desktop → watch

| Desktop                                                 | Watch                                                                                                                                                                 |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First run's first screen, "Link to my account"          | `LinkScreen`: the capybara over its puddle, "Capy" 22/800, one primary. The code `4821 · QK7M3X` in mono on the surface with the accent border, the minutes left, "Waiting for your other device", the path on the other device. One screen for every state of the link (`LinkState`), so nothing jumps between them. |
| The sidebar's room list (`.room-row`)                    | `RoomsScreen` / `RoomRowView`: avatar 30, name, last line (words, a code chip, or the kind with its icon, who wrote it first), time as messaging apps say it (`When.short`: now, 23:14, Yesterday, Tue, Oct 3, 10/3/25), the pin, the muted bell, the badge. Pinned first and the rest by activity is the caller's order. The gear is Capy's round icon button, not the system's capsule. |
| A room's messages (`.messages`)                         | `RoomScreen`: day pills, the author's avatar, name in its look and `#tag` in mono over each run, bubbles, the NEW MESSAGES line; opens at its newest message or at that line. |
| The composer                                            | A `TextFieldLink` labelled Reply with the reply icon: the watch's own input (dictation, scribble, emoji). What comes back is the draft in the panel's field with the accent border, then Discard · Send. The notification's Reply action uses the same three words through the String Catalog. |
| Notifications                                           | `NotificationScreen` in a `WKNotificationScene` for `room_message`: the mark and "Capy", the room's name, the text in someone's bubble, or "New messages" with a lock while the key isn't here. Grouping is the pusher's `thread-id` = the room's id. |
| Settings → Appearance's language cards, Privacy, Devices, About | `SettingsScreen`: Language (Match my watch, then the four with their flags, each in its own words), a Privacy card that says what really happens, "Remove this watch from my account" as a danger row whose confirm says it erases what the watch kept and nothing elsewhere, About with the version, Ciranda and the fonts' licence. |
| A voice message, the composer's mic (`views/chat/voice.js`) | `VoiceBubble` (Download with the size, a ring with the percent, play and pause, the 48 bars with the played part in the accent, the time), the mic beside Reply, `VoiceRecordScreen` (a red dot, "Recording", the time, the live bars, "0:10 left" from 50 s, Stop; then the review: play, bars, Discard and Send), its refusals in the desktop's words. Screenshots `voice-*.png`. |
| A photo (`views/chat/files.js`)                          | `PhotoBubble` (the box's 256 px WebP preview at the photo's aspect, through libwebp) and `PhotoScreen` (Download with the size, the ring, the picture fitted, a double tap for 2×). |
| Empty room, the reach card (`views/chat/reach.js`)       | `StateCard` (no rooms, no network, the gateway not answering, not linked) and `ReachNote` over the room list, each one plain sentence; no toasts anywhere.                   |

## Decisions

- **The screens know no network.** They take `RoomRow`, `MessageRow`, `LinkState`, `Connection`
  and closures; `AppModel` holds them and `RootView` picks the screen. `Client.swift` fills the
  model in from the worklet and the screens don't change.
- **No sample data ships.** The previews and the gallery that the screenshots come from live in
  `Watch/Preview/Samples.swift` under `#if DEBUG`; a Release build has none of it. A DEBUG launch
  with `-gallery <name>` draws one screen with those values (`-AppleLanguages (ar)` for Arabic,
  `-anchor bottom` for the end of a screen, `-dimmed 1` for the Always-On state) and skips the
  notification prompt, nothing more.
- **Always-On shows no words.** Message bodies, the notification's text and the room list's last
  lines are `privacySensitive()`, so with the wrist down the system redacts them (bars where the
  words were); the rooms' names and avatars stay. `TimelineView` slows its own tick there.
- **Dark only on the watch**, by the platform; light is carried, not shown.
- **One accent in use** (lavender) until the account's choice reaches the watch; the four others
  are already in `Theme`.
- **Words say what happens.** "Remove and erase" erases this watch's copy; nothing says "deleted
  from the network". "Opens on your phone or computer" instead of a broken thumbnail. The link's
  first screen says nothing of the account comes before Accept on a device that has it.
- **Arabic mirrors by layout direction**, as the desktop's logical properties do: the code and
  code blocks are pinned left to right; the time and the badge move to the start.

## Sizes checked

The screenshots in `docs/screenshots/` are from the watchOS 26.2 simulators: 46 mm for every
screen (English, with Arabic, Portuguese, the Always-On state and the XXL type size), and the room
list, the link, a room (English and Arabic) and Settings on the 40, 41, 42, 44, 45 and 49 mm.
`xcrun simctl push` shows nothing on a simulator whose authorization sheet was never answered
(no `simctl` tap), so the notification scene is checked through its gallery screen.
