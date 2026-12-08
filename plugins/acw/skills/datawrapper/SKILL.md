---
name: datawrapper
description: How to write chart files for Datawrapper charts in an acw chart workspace (a folder with acw.json) (settings names, chart types, notes, maps, tables, tooltips) and what Datawrapper can't do. Use whenever creating or changing a chart file or a chart in Datawrapper.
---

# Datawrapper chart files

## Finding the right setting names

Datawrapper silently ignores wrong names, so never guess. Look names up with one command (fast, no approval needed; it searches setting names and the editor's labels):

```sh
acw settings d3-bars "value label"     # → visualize.value-label-format, show-value-labels, …
acw settings tables bar                # → per-column showAsBar etc.
acw basemaps massachusetts municipal   # → massachusets-municipalities, keys TOWN, TOWN_ID
```

Don't read the catalog files directly; they're large and slow to search.

Then `acw check` validates the whole file (wrong names come back with "did you mean").

Settings go in `settings` as nested objects: `{"visualize": {...}, "describe": {...}, "annotate": {...}, "axes": {...}, "data": {...}}`. `describe`: `intro` (description), `source-name`, `source-url`, `byline`. `annotate.notes`: text below the chart.

## Chart types (common)

`d3-lines`, `d3-area`, `column-chart`, `grouped-column-chart`, `stacked-column-chart`, `d3-bars` (+ `-stacked`, `-grouped`, `-split`, `-bullet`), `d3-dot-plot`, `d3-range-plot`, `d3-arrow-plot`, `d3-scatter-plot`, `d3-pies`, `d3-donuts`, `multiple-lines`, `multiple-columns`, `tables`, `d3-maps-choropleth`, `d3-maps-symbols`, `locator-map`. Waterfall and dual-axis need a Datawrapper Business plan.

## Things that trip people up (all checked live)

- **No axis titles** on line, area, column or bar charts (only scatter plots have them). Instead, best first: add the unit to the numbers (`data.column-format.<column>["number-append"]`, shows on the first tick); say it in the description; value labels; or, if the analyst insists, a note near the top of the value axis.
- **Notes** (`notes` in the chart file): `{x, y, text}` in data units. Year axes take the year (acw converts it to the date Datawrapper needs); date axes take a date; bar/column categories take the category's **index** (0 = first), not its name. Optional: `size`, `color`, `bold`, `align` (`tl`, `tr`, `bl`, `br`…), `dx`/`dy` (pixel nudge). Check the preview: notes collide with value labels and the chart edge.
- **Ranges** (`ranges`): `{axis: "x"|"y", from, to?}`: a band, or a line when `to` is left out.
- **Year axes**: line/area charts whose first column is years get "2015, 2016" labels automatically (`visualize["x-grid-format"]: "YYYY"`).
- **Tooltips and computed columns** use lowercase column variables: "Poverty rate (%)" → `poverty_rate`; `{{ FORMAT(poverty_rate, "0.0") }}`. Map tooltips also take `%REGION_NAME%`, `%REGION_VALUE%`. A capitalised name is stored but never shown.
- **Computed columns**: `describe["computed-columns"]: [{"name": "Total", "formula": "alpha + beta"}]` (lowercase names).
- **Grid lines**: `visualize["y-grid"]` / `["x-grid"]`: `"on"`, `"off"`, or `"ticks"`.
- **Colours**: `visualize["custom-colors"]: {"<series or category name>": "#hex"}`; one line: `visualize.lines.<column>.color`; `base-color` is a palette index or hex.
- **Scatter plots**: size by a column needs `visualize.size: "dynamic"` + `axes.size`; colour by a column needs `visualize["color-by-column"]: true` + `axes.color` + a colour per value in `visualize["color-category"].map`.
- **Tables**: per column under `visualize.columns.<column name>`: `showAsBar` (bars in cells; there is no `barChart`), `heatmap.enabled`, `format` (`"0,0"`, `"0.0"`), `width`, `style.bold`; rows under `visualize.rows["row-<n>"]`. `visualize.perPage`, `searchable`, `sortTable`.
- **Maps**: choropleth = `visualize.basemap` + `visualize["map-key-attr"]` + a key column matching the basemap's regions. Massachusetts cities and towns: basemap `massachusets-municipalities` (Datawrapper's spelling), key `TOWN`; counties: `massachusetts-counties`, key `NAME`. Others: `acw basemaps <place>` (acw's checks report rows matching no region). Colour scale: `visualize.colorscale` (`rangeMin`/`rangeMax`, `colors: [{color, position}]`, `mode: "discrete"`, `stops: "quantile"`, `stopCount`). Legend: `visualize.legends.color` (`title`, `titleEnabled`, `enabled`). Place labels: `visualize.labels: {enabled: true, type: "places", places: [{text, x: lon, y: lat, align: "tl", type: "point", visible: true}]}`. Map axes: `axes.keys` (the key column) and `axes.values` (the column that colours the regions; without it every region is grey). A key column of digit codes (FIPS, GEOIDs, ZIP codes) must be typed as text: `data["column-format"]["<col>"].type: "text"` (as numbers they match no region); `acw new` sets both. Matching problems are reported by acw's checks with the likely cause (codes that lost leading zeros, names with "County"/", State" added, capitalisation, rows repeated for one region, most regions empty); `acw basemaps <id> --key=<attr>` lists the values the data must match. Prefer matching on codes (FIPS, GEOID) over names. Fix mismatches in the analysis script, never by hand.
- **Symbol maps** (`d3-maps-symbols`: circles sized and/or coloured by a column, e.g. counts, where a choropleth would mislead): each row is placed by latitude and longitude columns (required; there is no region key), so the script must add them, e.g. each region's centre computed from its boundary file (area-weighted centre of its largest piece). `axes.lat`, `axes.lon`, `axes.area` (size) with `visualize.size: "dynamic"`, `axes.values` (colour), `axes.labels`; `visualize.legends.size.enabled: true` shows a size legend (the legend's title is the column name). Colour by a number needs `visualize.colorscale.colors` (symbol maps start with none: grey). `acw new` sets lat/lon/size/labels and the size legend; checks report missing, swapped or off-map coordinates. A count goes on a symbol map, a rate on a choropleth; both together: size = count, colour = rate. The basemap (built-in or `"basemap"` file) is drawn underneath.
- **Locator maps** (`locator-map`: places, areas and routes on a street/terrain map, e.g. "where are these districts"): the chart file's `data` is a GeoJSON file the script writes (or a CSV of points with latitude/longitude columns). Points become labelled markers (title from a `title`/`name` property), polygons shaded areas, lines lines; styles are GeoJSON simplestyle properties on each feature (`marker-color`, `fill`, `fill-opacity`, `stroke`, `stroke-width`), and `description` becomes a tooltip. Coordinates must be WGS84 degrees (`gdf.to_crs(4326)`). acw frames the view around the markers at every apply; set `visualize.view` in the chart file only to fix your own framing. Useful extras: `visualize.miniMap.enabled: true` (globe inset showing where the map is), `visualize.scale: true` (scale bar). A label on an area: add a point at its centre with the title (and the area's `title` empty). Choropleth/symbol maps are for values by region; a locator map shows where things are. `acw pull` of a locator map saves its markers as `data/clean/<name>.markers.json`, which acw also reads.
- **Your own boundaries** (school districts, wards, service areas: anything Datawrapper has no basemap for): get them in the analysis script (e.g. Census TIGERweb as GeoJSON in longitude/latitude; prefer cartographic, shoreline-clipped boundaries in the same vintage as the data) into `data/geo/`, run `acw boundaries data/geo/<file>` to see which property works as the key, then `acw new … --boundaries=data/geo/<file> --key=<property>` or add `"basemap": { "file": "data/geo/<file>", "key": "<property>" }` to the chart file (optional `"maxKB"`: size target, default 400). **Projection:** leave `"projection"` out and acw picks an equal-area one for the area (choropleths compare areas): Azimuthal Equal Area for a state, region or city; `geoAlbersUsa` for the 50 states (Alaska and Hawaii as insets); `geoAlbersUsaTerritories` when Puerto Rico or other territories are in the file (plain Albers USA drops them); `geoNaturalEarth1` for continents and the world. Others: `geoConicConformal`, `geoConicEquidistant`, `geoMercator` (stretches high latitudes; only to match web maps). acw warns about poor choices.. acw checks the file (projected coordinates are refused with how to fix them), shares borders between neighbours, simplifies to the size target without losing a region, uploads it only when it changed, and checks every data row against it. Shapefiles: convert to GeoJSON in WGS 84 first (geopandas `to_crs(4326)`). Make sure the regions cover what the reader expects (e.g. Massachusetts needs unified + elementary school districts; unified alone leaves holes).
- **Number formats** follow numeral.js: `"0,0"`, `"0.0"`, `"0.0%"` (values as fractions), `"$0,0"`.

## What Datawrapper can't do per chart

Fonts (they come from the team's theme), axis titles (see above), and anything only the editor's drag-and-drop does (then give the editor link from `acw apply`).
