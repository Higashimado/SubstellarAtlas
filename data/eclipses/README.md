# Eclipse Dataset Structure

Covers 2000-01-01 to 2099-12-31. The contact curves of all 226 solar events are computed
from Astronomy Engine positions, except for four events that use NASA Besselian polynomials.

```
data/eclipses/
├── solar.json        master index — 226 solar events (Total / Annular / Hybrid / Partial)
├── lunar.json        228 lunar events (Total / Partial / Penumbral)
├── bessel-poly.json  NASA Besselian polynomials for those four events
└── events/
    └── <date>.json   contact curves of one solar event: limits, magnitude contours,
                       rise/set loops, P1–P4 points
```

---

## solar.json — `Array<SolarEvent>`

```typescript
SolarEvent = {
  date:        "YYYY-MM-DD",
  kind:        "Total" | "Annular" | "Hybrid" | "Partial",
  nonCentral?: true,               // total or annular although the shadow axis misses the Earth
  peak: {
    time:      ISO_UTC,            // moment of greatest eclipse
    lat:       number,             // sub-shadow point latitude
    lng:       number,             // sub-shadow point longitude
    gamma:     number              // signed, north positive
  },
  p1:          ISO_UTC,            // penumbra first touches the Earth
  p2, p3:      ISO_UTC | null,     // second and third contacts at the greatest point (central only)
  p4:          ISO_UTC,            // penumbra last touches the Earth
  centralDurationSec: number | null, // p3 − p2
  magnitude:   number,
  obscuration: number,             // 0..1
  saros:       number | null,
  _curves_url: string              // "events/<date>.json"
}
```

## lunar.json — `Array<LunarEvent>`

```typescript
LunarEvent = {
  date:        "YYYY-MM-DD",
  kind:        "Total" | "Partial" | "Penumbral",
  times: {
    p1:        ISO_UTC,            // penumbra first contact
    u1:        ISO_UTC | null,     // umbra first contact (null for Penumbral)
    u2:        ISO_UTC | null,     // totality begins (null for non-Total)
    peak:      ISO_UTC,
    u3:        ISO_UTC | null,     // totality ends
    u4:        ISO_UTC | null,     // umbra last contact
    p4:        ISO_UTC             // penumbra last contact
  },
  magnitude:   number,
  obscuration: number,
  saros:       number | null
}
```
