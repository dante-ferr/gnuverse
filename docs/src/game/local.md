# Local game testing

```bash
make setup
make dev
```

Open `http://localhost:3000/jogo/`. Default API: `http://localhost:3002`. The CMS must be up so you can sign in before placing or removing belts. `CMS_CONTENT_MODE=demo` only affects the blog, not the game.

Separated:

```bash
npm run game:dev   # terminal 1 — one instance only (SQLite lock)
npm run dev        # terminal 2 (site)
```

Do not start a second `npm run game:dev` while one is running (SQLite: "Já existe uma instância do jogo usando este banco.").

## Play on a phone

Connect the phone and computer to the same network. Replace the example IP with the computer's local IPv4 address:

```bash
DEV_LAN_HOST=192.168.1.50 make dev
```

Open the printed `/jogo/` URL on the phone. The site, CMS and game ports must be reachable. Sign in, open a room and try these controls in portrait and landscape.

1. In **Mover**, drag with one finger. Pan with two fingers or pinch in any mode. A second finger cancels the pending edit.
2. Tap **Construir** to open the palette, then select a structure to return to the map. To rotate it, reopen **Construir**, tap **Girar**, and close the panel. Drag belts or tap the entrance and exit to place a tunnel.
3. In **Apagar**, drag over a structure you placed. In **Mover**, hold a structure to see its author or tap a neighboring chunk to see contribution controls.
4. Toggle **Chat** and **Painel**. The latter includes requirements, participants, decisions and help.

## Accounts

Use the panel account or register through the site auth pages (email, password, unique public nickname). Sign-in accepts email or nickname plus password. Sign-in and registration use dedicated pages — not inline forms in the lobby or room. Test with two sessions (private window) in the same room.

For local confirmation and password-recovery email, run `make mailpit` and open the URL it prints (`http://127.0.0.1:8025` by default; `8026` if that port is already taken).

## Variables

| Variable | Use |
| :--- | :--- |
| `GAME_PORT` / `GAME_HOST` | HTTP (default `3002` / `127.0.0.1`) |
| `GAME_DB_PATH` | SQLite (default `.content/game.sqlite`) |
| `GAME_ALLOWED_ORIGINS` | Browser origins |
| `GAME_CONFIG_PATH` | Optional path to the entry TOML (`game.config.toml`); siblings `pipeline.toml`, `pipeline-presentation.toml`, `mural.toml` and `elements.toml` load from the same directory |

While `npm run game:dev` is running, edits to `game.config.toml`, `pipeline.toml`, `pipeline-presentation.toml`, `mural.toml`, or `elements.toml` (or the directory of `GAME_CONFIG_PATH`) hot-reload gameplay and presentation numbers—colors, tick interval, and related knobs—without restarting the server. Invalid TOML or validation errors are logged and ignored until the file is fixed; connected clients receive an update when a reload succeeds. Existing rooms keep the grid size they were created with; changing `grid_width` or `grid_height` affects new rooms only.
| `NEXT_PUBLIC_GAME_API_URL` | URL baked into the client |

Include the site origin in `GAME_ALLOWED_ORIGINS`. On LAN: `GAME_HOST=0.0.0.0` and a reachable URL in `NEXT_PUBLIC_*`.

## Smoke checks

```bash
node --test tests/pipeline-tick.test.ts tests/pipeline-http.test.ts tests/game-config.test.ts
```

Manual: create or open a room at `/jogo/sala/?id=`, place belts while signed in, confirm packets move and the sidebar **Requisitos do núcleo** updates deliveries.

## Prototype limits

Single instance; `.writer-lock` beside the DB (do not delete while the server runs). Legacy rooms without `kind: "pipeline"` are hidden from the list. Do not treat this as a public-ready service.

## Resetting and seeding local data

- `make game-reset` wipes the local game database (`GAME_DB_PATH`): game profiles,
  Open Pipeline rooms, murals and canvases. It refuses while `make dev` holds the
  database lock.
- `make game-seed` creates demo murals painted by the CMS demo accounts through
  the real `/api/murals` API (`scripts/seed-game-demo.ts`). Run it after
  `make cms-seed`, with the game server stopped. It skips murals that exist.
- `make reset` does both resets and both seeds. Game profiles are keyed by CMS
  user id (`cms:<id>`), so reset the game database whenever the CMS database is
  reset.

### Config file ownership

| File | Owns |
|------|------|
| `game.config.toml` | Global rules shared by every game, as `[server]`, `[moderation]`, `[chat]`, `[wallet]`, `[rewards]`, `[checkpoints]` |
| `pipeline.toml` | Open Pipeline gameplay: tick, grid, belts and tunnels, `max_belts`, chunks, prices, refunds, cores |
| `pipeline-presentation.toml` | Open Pipeline client art: colors, camera, LOD, glyphs, gears, slot brackets |
| `elements.toml` | Element catalog, chapters, machines, starters |
| `mural.toml` | Mural canvas, prices, palette, room caps |

Packaged `pipeline*.toml` files are also the loader defaults, so a partial file (tests, `GAME_CONFIG_PATH` overrides) inherits the shipped values. A key lives in exactly one file; global keys such as `passive_cap` in a pipeline file are rejected.
