# Deep-Sky Catalogue

`catalog.json` lists the 566 NGC, IC and addendum objects of magnitude 10 or brighter in [OpenNGC](https://github.com/mattiaverga/OpenNGC) (Mattia Verga, CC BY-SA 4.0), brightest first. Entries that are single stars are left out.

| Field | Type | Content |
|---|---|---|
| `id` | string | Designation, e.g. `"NGC0224"` |
| `type` | string | OpenNGC type: `G` galaxy, `GCl` globular cluster, `OCl` open cluster, `PN` planetary nebula, `Neb` / `HII` / `SNR` / `RfN` nebulae, `Cl+N` cluster with nebula, `*Ass` association, `Nova`, `Other` |
| `ra` | number | Right ascension, hours (J2000) |
| `dec` | number | Declination, degrees (J2000) |
| `mag` | number | Apparent magnitude, V band |
| `mb` | 1? | Set when `mag` is in the B band, for want of a V value |
| `size` | number? | Major axis, arcminutes |
| `minAx` | number? | Minor axis, arcminutes |
| `pa` | number? | Position angle of the major axis, degrees from north through east, [0, 180) |
| `messier` | string? | Messier number, e.g. `"031"` |
| `common` | string? | Common names, comma-separated |
