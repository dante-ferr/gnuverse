# Mural (collaborative pixel art)

The mural is a second, much simpler game that runs next to Open Pipeline. It is
made for casual players on phones: pick a color, tap or drag over pixels, then
confirm to paint. It lives in its own site section at `/mural/` (lobby) and
`/mural/sala/?id=<uuid>` (room).

All numbers below live in [`game-server/config/mural.toml`](../../../game-server/config/mural.toml)
and reach the client on the rules payload (`rules.mural`). Do not hardcode them
in TypeScript.

## Rooms

- Any signed-in player can create a mural room. Creating is free.
- Mural rooms have their own limits (`max_rooms`, `max_rooms_per_creator`),
  separate from Open Pipeline rooms.
- Every room has one canvas of `canvas_size` × `canvas_size` pixels (1024 × 1024).
  A new canvas is blank (palette index 0, white).

## Palette

The palette is a fixed list of `palette` colors (32). A pixel stores a palette
index, never a free RGB value.

## Painting

1. The player selects a color and taps or drags on the canvas. This only
   **stages** pixels on the client; nothing is charged.
2. A confirmation button shows the staged pixel count and the total price.
3. While pixels are staged, the client asks `POST /api/murals/:id/quote` for the
   exact price (it reads only and charges nothing).
4. Confirming sends the staged pixels in one request
   (`POST /api/murals/:id/paint`, at most `max_pixels_per_paint`). The server
   prices every pixel, charges the wallet once, and paints all of them. If the
   wallet cannot pay the total, nothing is painted.

Price per pixel, in units. `pixels_per_coin` (4) units cost one coin; the total of
each confirmation rounds up to a whole coin, so a single pixel still costs 1 coin.

| Pixel before painting | Units |
| --- | --- |
| Blank (never painted) | `pixel_cost` (1) |
| Painted last by the same player | `pixel_cost` (1) |
| Painted last by another player | `overwrite_cost` (3) |

Painting a pixel with the color it already has is skipped and free. There is no
cooldown: coins are the only limit. The coins are the same account wallet as
Open Pipeline.

Tools (sidebar panel with the Open Pipeline structure-list styling, and the bottom bar on phones), with hotkeys: **Lápis** `D`
(stage pixels in the selected color; there is no eraser, paint with the background color instead), **Balde** `F` (flood-fill the contiguous region
under the cursor with the selected color, capped at `max_pixels_per_paint`) and **Mover** `M` (pan; holding `Shift` pans
temporarily without changing the tool).
**Desfazer** reverts the last stroke. While the pointer
is over the **Pintar** confirm button, staged pixel clusters get a moving dashed
outline (one outline per touching cluster, not per pixel).

On phones the room has Mover mode (drag pans, pinch zooms, tap shows
who painted a pixel); phones start in Mover.
On desktop, the mouse wheel zooms and the right or middle button pans in both
modes. **Desfazer** removes the last staged stroke and **Limpar** removes all.

## Shared room systems

Mural rooms reuse the Open Pipeline room systems:

- **Sidebar** with pages **Mural** (palette and confirmation), **Participantes**,
  and **Decisões**; chat in the collapsible left sidebar.
- **Contributions:** each confirmed paint counts as one contribution.
- **Suspensions and restores:** proposals, agreement, and the owner vs. majority
  settings work exactly as in [Checkpoints and room decisions](checkpoints.md).
  A suspended player cannot paint or chat.
- **Checkpoints:** `created` at room creation, `spend` each time
  `[checkpoints] spend_coins` (200, global in `game.config.toml`) coins have been spent in the room, and
  `pre-restore` before a restore. `[checkpoints] limit` spend checkpoints are kept.
  A restore replaces the canvas (colors and pixel authors) with the checkpoint
  copy, with no refund.
- **History:** every confirmed paint records a `mural-paint` event
  (`pixels`, `cost`, `overwritten`) through `HistoryService`.
- **Pixel blame:** hovering a pixel (or tapping it in Mover) shows who painted it last.

Not shared yet: the CMS chat moderation panel lists only Open Pipeline rooms.

## Storage and transport

- Room metadata (members, proposals, events, chat, checkpoint list) lives in
  the game state like Open Pipeline rooms, under `state.murals`.
- Canvas pixels and pixel authors are **not** in the JSON state. They live in
  the `game_blobs` table (keys `mural/<room>/canvas` and
  `mural/<room>/snapshot/<id>`), in SQLite or Postgres,
  stored deflate-compressed. Canvases are kept in RAM only while a room is in
  use and written back within about one second of a change.
- `GET /api/murals/:id/canvas` returns the full canvas as binary palette
  indices; `GET /api/murals/:id/thumbnail` returns a downscaled copy for lobby
  cards.
- `GET /api/murals/:id/events` is an SSE stream with `pixels` events (painted
  pixels and the canvas version), `reset` (after a restore: refetch the canvas),
  `change`, `chat`, and `presence`.
