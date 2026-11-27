# Signal K SeaPeople

`signalk-sea-people` is a planned TypeScript plugin that turns passages recorded by Signal K into individual trips in your SeaPeople logbook. This repository currently contains the project brief and development setup. The plugin is not yet installable.

## Planned tracking modes

| Mode                | When a trip starts and ends                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic (default) | Start on confirmed sailing or motoring. Keep one trip when switching between them. Save after the boat stays anchored or moored for the configured period. |
| Continuous          | Keep a single track open across passages until you finish it.                                                                                              |
| Manual              | Start tracking explicitly, then choose whether to save or discard the trip.                                                                                |

The planned default is to save trips privately so you can add notes or photos before sharing. Live location visibility will follow your existing SeaPeople setting unless explicitly configured.

## Offline recording

Signal K will record passages on board, preserving their boundaries and original GPS timestamps. The main open question is whether SeaPeople accepts positions recorded before a remote session started. Replaying trips completed entirely offline depends on verifying that behavior.

## Development

With Node.js 22 or newer and npm installed, run:

```sh
npm ci
npm run check
```

The check validates repository formatting. See the [implementation brief](IMPLEMENTATION_BRIEF.md) for the proposed defaults, API references and unresolved questions, and [AGENTS.md](AGENTS.md) for contribution guidelines.
