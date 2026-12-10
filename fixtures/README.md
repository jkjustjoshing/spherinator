# Fixtures

Real capture sessions live here, one directory per session (gitignored; they are private photos).

To add one: on the phone, finish a capture → **Export fixture** → save the zip, then:

```sh
unzip spherinator-YYYYMMDD-HHMMSS.zip -d fixtures/<name>
```

Layout (see `src/fixture/format.ts`):

```
fixtures/<name>/
  meta.json      schemaVersion, appVersion, camera intrinsics, grid, conventions
  poses.json     per-frame camera→world quaternion, raw euler, roll, speed
  frames/        full-res JPEGs, <targetId>.jpg
  previews/      1024px JPEGs
```

Wanted sessions: `indoor` (near objects, parallax-heavy), `outdoor` (far objects), `sloppy` (fast, imprecise capture).
