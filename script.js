// Life Expectancy Beyond Socioeconomic Status - dashboard
// data.json and map.json are produced by preprocess.py; this file only draws.

// ---------------------------------------------------------------------------
// Shared state: every view reads it, so a selection made in one view shows up
// in all of them (linked brushing).
// ---------------------------------------------------------------------------
const state = {
  selected: null,          // Set of FIPS codes, or null when nothing is selected
  activeCluster: null,     // cluster id when the selection came from the cluster legend
  mapMeasure: null,        // measure key coloring the map (picked in the bar chart), null = residual
};

let DATA, MAP, byFips, MEASURES, measureByKey;
let scatterBrush, scatterBrushG, scatterX, scatterY;
let biplotBrush, biplotBrushG;
let mapZoom;               // d3.zoom on the county map
let clusterInfo = new Map();   // cluster id -> {direction, size, description}
let pcpBrushes = [];       // [{key, brush, g, y}] one vertical brush per PCP axis
let pcpFilters = new Map(); // axis key -> [low, high] in data units
let silent = false;        // true while one view clears another view's brush

// Residual color: orange = shorter than predicted, gray = as predicted,
// blue = longer than predicted. Orange/blue stays readable for red-green color
// blindness, and the dark neutral lets "as predicted" counties sink into the
// dark background so the exceptions stand out.
const RESID_CLIP = 6;      // years; larger residuals get the end color
const residColor = d3.scaleDiverging()
  .domain([-RESID_CLIP, 0, RESID_CLIP])
  .interpolator(d3.piecewise(d3.interpolateRgb, ["#f0883e", "#555555", "#4ea3f2"]))
  .clamp(true);
const EXCLUDED_COLOR = "#303030";
const BLUE = "#4ea3f2", ORANGE = "#f0883e", SELECTED = "#e6e6e6";

// k-means clusters of the exceptional counties: cool colors for counties that
// live longer than predicted, warm colors for shorter - the same meaning as
// blue/orange in the residual color scale.
const CLUSTER_COLORS = {
  "longer-0": "#7cc4ff", "longer-1": "#3d7fe0", "longer-2": "#33c1b1",
  "shorter-0": "#e8c547", "shorter-1": "#f0883e", "shorter-2": "#e05252",
};
const NOT_EXCEPTIONAL_COLOR = "#6a6a6a";

// Short names used in the automatic cluster descriptions.
const SHORT_NAME = {
  smoking: "smoking", obesity: "obesity", inactive: "inactivity", drinking: "drinking",
  sleep: "short sleep", uninsured: "uninsured", pcp: "primary care", prevent: "prev. stays",
  flu: "flu shots", pm25: "PM2.5", exercise: "exercise access", foodenv: "food env.",
  age65: "age 65+", hispanic: "Hispanic", black: "Black", aian: "AIAN", rural: "rural",
};

const fmt1 = d3.format(".1f");
const fmtSigned = d3.format("+.1f");
const fmtInt = d3.format(",");

// PCP axes, grouped by theme (left to right) and ending with the outcome.
// Short labels keep the axes readable (two-word labels are split over two
// lines so they don't run into the next axis); hovering a label shows the
// full name and unit (details on demand). Every measure named in the cluster
// legend has an axis here, so a cluster's description can be checked county by
// county; the bar chart shows all 17 measures.
const PCP_AXES = [
  { key: "income",    label: "Income",        full: "Median household income ($)" },
  { key: "childpov",  label: ["Child", "poverty"], full: "Children in poverty (%)" },
  { key: "smoking",   label: "Smoking",       full: "Adult smoking (%)" },
  { key: "obesity",   label: "Obesity",       full: "Adult obesity (%)" },
  { key: "inactive",  label: "Inactive",      full: "Physical inactivity (%)" },
  { key: "sleep",     label: ["Short", "sleep"], full: "Insufficient sleep (%)" },
  { key: "uninsured", label: "Uninsured",     full: "Uninsured (%)" },
  { key: "pcp",       label: ["Prim.", "care"], full: "Primary care physicians (per 100,000 people)" },
  { key: "prevent",   label: ["Prev.", "stays"],  full: "Preventable hospital stays (per 100,000 Medicare enrollees)" },
  { key: "pm25",      label: "PM2.5",         full: "Air pollution, PM2.5 (µg/m³)" },
  { key: "exercise",  label: "Exercise",      full: "Access to exercise opportunities (%)" },
  { key: "age65",     label: "Age 65+",       full: "Population age 65 and older (%)" },
  { key: "hispanic",  label: "Hispanic",      full: "Hispanic population (%)" },
  { key: "black",     label: "Black",         full: "Non-Hispanic Black population (%)" },
  { key: "aian",      label: "AIAN",          full: "American Indian / Alaska Native population (%)" },
  { key: "actual",    label: ["Life", "exp."], full: "Life expectancy (years)", theme: "Outcome" },
  { key: "residual",  label: "Residual",      full: "Actual − predicted life expectancy (years)", theme: "Outcome" },
];

// Bar chart labels that are shorter than the full measure labels.
const BAR_LABEL = { aian: "AIAN population", exercise: "Access to exercise", hispanic: "Hispanic population",
                    black: "Black population", rural: "Rural population", age65: "Age 65 and older" };

// value of an axis / measure for one county
function valueOf(c, key) {
  return key === "actual" || key === "residual" ? c[key] : c.m[key];
}

// ---------------------------------------------------------------------------
// Tooltip (details on demand)
// ---------------------------------------------------------------------------
const tooltip = d3.select("#tooltip");

function placeTooltip(event, html) {
  tooltip.style("opacity", 1).html(html);
  const pad = 14;
  const box = tooltip.node().getBoundingClientRect();
  let left = event.clientX + pad;
  let top = event.clientY + pad;
  if (left + box.width > window.innerWidth) left = event.clientX - box.width - pad;
  if (top + box.height > window.innerHeight) top = event.clientY - box.height - pad;
  tooltip.style("left", `${left}px`).style("top", `${top}px`);
}

function showCountyTooltip(event, c) {
  const cl = c.cluster ? clusterInfo.get(c.cluster) : null;
  placeTooltip(event, `<b>${c.county}, ${c.state}</b><br>
    Actual: ${fmt1(c.actual)} yrs<br>
    Predicted: ${fmt1(c.predicted)} yrs<br>
    Residual: ${fmtSigned(c.residual)} yrs<br>
    Population: ${fmtInt(c.population)}` +
    (state.mapMeasure ? `<br>${measureByKey.get(state.mapMeasure).label}: ${fmt1(c.m[state.mapMeasure])} ${measureByKey.get(state.mapMeasure).unit}` : "") +
    (cl ? `<br>Cluster: ${cl.title}` : ""));
}

function hideTooltip() {
  tooltip.style("opacity", 0);
}

function chartSize(id) {
  const r = document.getElementById(id).getBoundingClientRect();
  return { width: r.width, height: r.height };
}

// ---------------------------------------------------------------------------
// Selection: one entry point for every view
// ---------------------------------------------------------------------------
function setSelection(fipsSet, source, clusterId = null) {
  state.selected = fipsSet;
  state.activeCluster = clusterId;
  // A new selection replaces the previous one, so clear the other brushes
  // without letting their handlers overwrite the selection again.
  silent = true;
  if (source !== "scatter" && scatterBrushG) scatterBrushG.call(scatterBrush.move, null);
  if (source !== "biplot" && biplotBrushG) biplotBrushG.call(biplotBrush.move, null);
  if (source !== "pcp") {
    pcpBrushes.forEach(b => b.g.call(b.brush.move, null));
    pcpFilters.clear();
  }
  silent = false;
  applySelection();
}

// ---------------------------------------------------------------------------
// Shared residual legend in the header: the map, the scatterplot and the
// parallel coordinates all use this color scale, so it is shown once.
// ---------------------------------------------------------------------------
function drawHeaderLegend() {
  const svg = d3.select("#residual-legend");
  svg.selectAll("*").remove();
  const barH = 8;
  const g = svg.append("g").attr("class", "legend").attr("transform", "translate(14,11)");

  const grad = svg.append("defs").append("linearGradient").attr("id", "resid-gradient");
  d3.range(0, 1.0001, 0.1).forEach(t => {
    grad.append("stop").attr("offset", `${t * 100}%`)
      .attr("stop-color", residColor(-RESID_CLIP + t * 2 * RESID_CLIP));
  });

  const title = g.append("text").attr("class", "legend-title").attr("y", 0)
    .text("Actual − predicted life expectancy (years)");
  // the color bar is as wide as its title, so title and bar read as one unit
  const barW = Math.max(170, Math.ceil(title.node().getComputedTextLength()));
  g.append("rect").attr("y", 4).attr("width", barW).attr("height", barH).attr("fill", "url(#resid-gradient)");
  const scale = d3.scaleLinear().domain([-RESID_CLIP, RESID_CLIP]).range([0, barW]);
  g.append("g").attr("class", "axis").attr("transform", `translate(0,${4 + barH})`)
    .call(d3.axisBottom(scale).tickValues([-6, -3, 0, 3, 6]).tickSize(3)
      .tickFormat(v => v === 0 ? "0" : `${v === -6 ? "≤ " : v === 6 ? "≥ " : ""}${v > 0 ? "+" : "−"}${Math.abs(v)}`));

  // Counties left out of the model (population < 5,000 or no life expectancy),
  // level with the color bar and set apart so it reads as a separate category
  const ex = g.append("g").attr("transform", `translate(${barW + 26},4)`);
  ex.append("rect").attr("width", 12).attr("height", barH).attr("fill", EXCLUDED_COLOR).attr("stroke", "#555").attr("stroke-width", 0.5);
  ex.append("text").attr("x", 17).attr("y", barH / 2).attr("dominant-baseline", "central")
    .text("Not modeled");   // the reason is in the map tooltip

  // fit the svg to its content so no empty space pushes the legend to the left
  const bb = g.node().getBBox();
  svg.attr("width", Math.ceil(14 + bb.x + bb.width + 2));
}

// ---------------------------------------------------------------------------
// County map: colored by residual, or by one measure picked in the bar chart
// ---------------------------------------------------------------------------
// Measure mode uses a single purple ramp, a hue not used for any data color
// (only for the active bar label that picked it), so it is never confused
// with the residual (blue/orange) or cluster colors.
const MEASURE_RAMP = d3.piecewise(d3.interpolateRgb, ["#3a3352", "#7d6bc4", "#e2d8ff"]);
let measureColor = null;

function countyFill(f) {
  const c = byFips.get(f.id);
  if (!c) return EXCLUDED_COLOR;
  return state.mapMeasure ? measureColor(c.m[state.mapMeasure]) : residColor(c.residual);
}

function drawMap() {
  const box = d3.select("#map");
  box.selectAll("*").remove();
  const { width, height } = chartSize("map");
  const legendH = 34;

  const svg = box.append("svg").attr("width", width).attr("height", height);

  // Albers USA moves Alaska and Hawaii into insets below the lower 48.
  const projection = d3.geoAlbersUsa()
    .fitExtent([[10, 2], [width - 10, height - legendH]], MAP.states);
  const path = d3.geoPath(projection);

  // Zoom and pan (wheel / drag); the map is clipped so it never covers the legend.
  const mapH = height - legendH;
  svg.append("clipPath").attr("id", "map-clip")
    .append("rect").attr("width", width).attr("height", mapH);
  const zoomG = svg.append("g").attr("clip-path", "url(#map-clip)").append("g");
  mapZoom = d3.zoom()
    .scaleExtent([1, 8])
    .extent([[0, 0], [width, mapH]])
    .translateExtent([[0, 0], [width, mapH]])
    .clickDistance(4)                      // a slightly shaky click still selects
    .on("zoom", event => zoomG.attr("transform", event.transform));
  svg.call(mapZoom)
    .on("dblclick.zoom", () => svg.transition().duration(400).call(mapZoom.transform, d3.zoomIdentity));

  zoomG.append("g")
    .selectAll("path")
    .data(MAP.counties.features)
    .join("path")
    .attr("class", f => byFips.has(f.id) ? "county modeled" : "county")
    .attr("d", path)
    .on("mousemove", (event, f) => {
      const c = byFips.get(f.id);
      if (c) showCountyTooltip(event, c);
      else placeTooltip(event, "<b>Not modeled</b><br>Population under 5,000 or no life expectancy data");
    })
    .on("mouseleave", hideTooltip)
    .on("click", (event, f) => {
      if (!byFips.has(f.id)) return;
      if (event.detail > 1) return;        // 2nd click of a double-click = zoom reset only
      // click = select this county (click it again to clear);
      // Shift+click = add it to / remove it from the current selection
      let next;
      if (event.shiftKey) {
        next = new Set(state.selected || []);
        if (next.has(f.id)) next.delete(f.id); else next.add(f.id);
      } else {
        const onlyThis = state.selected && state.selected.size === 1 && state.selected.has(f.id);
        next = onlyThis ? new Set() : new Set([f.id]);
      }
      setSelection(next.size ? next : null, "map");
    });

  zoomG.append("g")
    .selectAll("path")
    .data(MAP.states.features)
    .join("path")
    .attr("class", "state-border")
    .attr("d", path);

  svg.append("g").attr("class", "map-legend").attr("transform", `translate(${width / 2},${height - legendH + 8})`);
  updateMapColor();
}

function updateMapColor() {
  const key = state.mapMeasure;
  if (key) {
    // clip the color range to the 5th-95th percentile so a few extreme
    // counties do not wash out everyone else
    const vals = DATA.counties.map(c => c.m[key]).sort(d3.ascending);
    measureColor = d3.scaleSequential(MEASURE_RAMP)
      .domain([d3.quantileSorted(vals, 0.05), d3.quantileSorted(vals, 0.95)]).clamp(true);
  }
  d3.selectAll(".county").attr("fill", countyFill);

  const mm = key ? measureByKey.get(key) : null;
  d3.select("#map-panel h2").text(key
    ? `${mm.label} by County (${mm.unit})`
    : "Where Do Counties Beat or Miss Their Prediction?");

  const g = d3.select(".map-legend");
  g.selectAll("*").remove();
  if (!key) {
    // two separate hints, set apart by a wide gap and centered together
    const gap = 28;
    const t1 = g.append("text").attr("class", "map-hint").attr("y", 12)
      .text("Shift+click to select several counties");
    const w1 = t1.node().getComputedTextLength();
    const t2 = g.append("text").attr("class", "map-hint").attr("y", 12).attr("x", w1 + gap)
      .text("Double-click to reset zoom");
    const total = w1 + gap + t2.node().getComputedTextLength();
    t1.attr("x", -total / 2);
    t2.attr("x", -total / 2 + w1 + gap);
    return;
  }
  const barW = 180, barH = 8;
  const lg = g.append("g").attr("class", "legend");
  const grad = lg.append("defs").append("linearGradient").attr("id", "measure-gradient");
  d3.range(0, 1.0001, 0.1).forEach(t => grad.append("stop").attr("offset", `${t * 100}%`).attr("stop-color", MEASURE_RAMP(t)));
  lg.append("text").attr("class", "legend-title").attr("x", barW / 2).attr("y", 0)
    .attr("text-anchor", "middle").text(`${mm.label} (${mm.unit})`);   // centered over the bar
  lg.append("rect").attr("y", 4).attr("width", barW).attr("height", barH).attr("fill", "url(#measure-gradient)");
  // the color range is explained next to the bar (as "Not modeled" in the header legend)
  const note = lg.append("text").attr("x", barW + 14).attr("y", 4 + barH / 2).attr("dominant-baseline", "central")
    .text("5th–95th percentile");
  lg.attr("transform", `translate(${-(barW + 14 + note.node().getComputedTextLength()) / 2},0)`);   // center bar + note
  // Ticks: the two clipped ends (always shown, with ≤ / ≥ as in the header
  // legend) plus round values in between that do not crowd the ends.
  const [lo, hi] = measureColor.domain();
  const scale = d3.scaleLinear().domain([lo, hi]).range([0, barW]);
  const num = v => Math.abs(v) >= 1000 ? d3.format(".3~s")(v) : d3.format(".1~f")(v);
  const inner = scale.ticks(4).filter(v => scale(v) > 34 && scale(v) < barW - 34);
  // ≤ / ≥ only where values were actually clipped (e.g. rural tops out at 100%)
  const [min, max] = d3.extent(DATA.counties, c => c.m[key]);
  lg.append("g").attr("class", "axis").attr("transform", `translate(0,${4 + barH})`)
    .call(d3.axisBottom(scale).tickValues([lo, ...inner, hi]).tickSize(3)
      .tickFormat(v => v === lo && lo > min ? `≤ ${num(v)}` : v === hi && hi < max ? `≥ ${num(v)}` : num(v)));
}

function setMapMeasure(key) {
  state.mapMeasure = state.mapMeasure === key ? null : key;   // clicking the same bar again toggles off
  updateMapColor();
  d3.selectAll(".bar-label").classed("active", mm => mm.key === state.mapMeasure);
}

// ---------------------------------------------------------------------------
// Predicted vs. actual scatterplot with a brush
// ---------------------------------------------------------------------------
function drawScatter() {
  const box = d3.select("#scatter");
  box.selectAll("*").remove();
  const { width, height } = chartSize("scatter");
  const m = { top: 10, right: 16, bottom: 42, left: 50 };
  const w = width - m.left - m.right;
  const h = height - m.top - m.bottom;

  const svg = box.append("svg").attr("width", width).attr("height", height);
  const g = svg.append("g").attr("transform", `translate(${m.left},${m.top})`);
  const counties = DATA.counties;

  scatterX = d3.scaleLinear()
    .domain(d3.extent(counties, d => d.predicted)).nice()
    .range([0, w]);
  scatterY = d3.scaleLinear()
    .domain(d3.extent(counties, d => d.actual)).nice()
    .range([h, 0]);
  const x = scatterX, y = scatterY;

  g.append("g").attr("class", "axis").attr("transform", `translate(0,${h})`)
    .call(d3.axisBottom(x).ticks(6));
  g.append("g").attr("class", "axis").call(d3.axisLeft(y).ticks(6));

  g.append("text").attr("class", "axis-label")
    .attr("x", w / 2).attr("y", h + 35).attr("text-anchor", "middle")
    .text("Predicted life expectancy (years)");
  g.append("text").attr("class", "axis-label")
    .attr("transform", "rotate(-90)").attr("x", -h / 2).attr("y", -38).attr("text-anchor", "middle")
    .text("Actual life expectancy (years)");

  // Diagonal: points on it live exactly as long as predicted.
  const lo = Math.max(x.domain()[0], y.domain()[0]);
  const hi = Math.min(x.domain()[1], y.domain()[1]);
  g.append("line").attr("class", "diagonal")
    .attr("x1", x(lo)).attr("y1", y(lo)).attr("x2", x(hi)).attr("y2", y(hi));

  g.append("g")
    .selectAll("circle")
    .data(counties)
    .join("circle")
    .attr("class", "dot")
    .attr("cx", d => x(d.predicted))
    .attr("cy", d => y(d.actual))
    .attr("r", 2.2)
    .attr("fill", d => residColor(d.residual));

  // The brush overlay sits on top of the dots, so the tooltip is driven by a
  // Delaunay nearest-point search instead of per-dot mouse events.
  const delaunay = d3.Delaunay.from(counties, d => x(d.predicted), d => y(d.actual));

  scatterBrush = d3.brush()
    .extent([[0, 0], [w, h]])
    .on("brush end", event => {
      if (silent) return;
      if (!event.selection) {
        if (event.type === "end") setSelection(null, "scatter");
        return;
      }
      const [[x0, y0], [x1, y1]] = event.selection;
      setSelection(new Set(
        counties
          .filter(d => {
            const px = x(d.predicted), py = y(d.actual);
            return px >= x0 && px <= x1 && py >= y0 && py <= y1;
          })
          .map(d => d.fips)
      ), "scatter");
    });

  scatterBrushG = g.append("g").attr("class", "brush").call(scatterBrush);
  scatterBrushG.select(".overlay")
    .on("mousemove.tooltip", event => {
      const [mx, my] = d3.pointer(event);
      const d = counties[delaunay.find(mx, my)];
      if (Math.hypot(x(d.predicted) - mx, y(d.actual) - my) < 8) showCountyTooltip(event, d);
      else hideTooltip();
    })
    .on("mouseleave.tooltip", hideTooltip);

  // Diagonal label: drawn last so dots never cover it, placed just above the
  // line's upper end (an empty area) and turned to follow the line.
  const dx = x(hi) - x(lo), dy = y(hi) - y(lo), len = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx) * 180 / Math.PI;
  g.append("text").attr("class", "diagonal-label")
    .attr("transform", `translate(${x(hi) - 6 * dx / len},${y(hi) - 6 * dy / len}) rotate(${angle})`)
    .attr("y", -5).attr("text-anchor", "end")
    .text("y = x");
}

// ---------------------------------------------------------------------------
// Parallel coordinates: one line per county, axes grouped by theme
// ---------------------------------------------------------------------------
function drawPcp() {
  const box = d3.select("#pcp");
  box.selectAll("*").remove();
  const { width, height } = chartSize("pcp");
  const m = { top: 56, right: 26, bottom: 10, left: 34 };
  const w = width - m.left - m.right;
  const h = height - m.top - m.bottom;

  const svg = box.append("svg").attr("class", "pcp").attr("width", width).attr("height", height);
  const g = svg.append("g").attr("transform", `translate(${m.left},${m.top})`);
  const counties = DATA.counties;

  const x = d3.scalePoint().domain(PCP_AXES.map(a => a.key)).range([0, w]);
  const yScales = {};
  PCP_AXES.forEach(a => {
    yScales[a.key] = d3.scaleLinear()
      .domain(d3.extent(counties, c => valueOf(c, a.key))).nice()
      .range([h, 0]);
  });

  // Theme brackets above the axes show the semantic grouping.
  const themeOf = a => a.theme || measureByKey.get(a.key).theme;
  d3.groups(PCP_AXES, themeOf).forEach(([theme, axes]) => {
    const x0 = x(axes[0].key) - 10, x1 = x(axes[axes.length - 1].key) + 10;
    g.append("line").attr("class", "pcp-theme-line")
      .attr("x1", x0).attr("x2", x1).attr("y1", -38).attr("y2", -38);
    g.append("text").attr("class", "pcp-theme")
      .attr("x", (x0 + x1) / 2).attr("y", -42).text(theme);
  });

  // Lines: exceptions are drawn last so they stay on top of typical counties.
  const line = c => d3.line()(PCP_AXES.map(a => [x(a.key), yScales[a.key](valueOf(c, a.key))]));
  g.append("g")
    .selectAll("path")
    .data(counties.slice().sort((a, b) => Math.abs(a.residual) - Math.abs(b.residual)))
    .join("path")
    .attr("class", "pcp-line")
    .attr("d", line)
    .attr("stroke", c => residColor(c.residual));

  pcpBrushes = [];
  pcpFilters = new Map();
  const axisG = g.selectAll(".pcp-axis")
    .data(PCP_AXES)
    .join("g")
    .attr("class", "pcp-axis")
    .attr("transform", a => `translate(${x(a.key)},0)`);

  axisG.each(function (a) {
    const ag = d3.select(this);
    const yS = yScales[a.key];
    const fmt = a.key === "income" ? (v => `${v / 1000}k`) : null;
    ag.append("g").attr("class", "axis").call(d3.axisLeft(yS).ticks(5, fmt ? undefined : "~s").tickFormat(fmt || d3.format("~s")));

    // two-line labels use rows at y = -23 and -12; one-line labels sit
    // halfway between those rows so every label is vertically centered
    const lines = Array.isArray(a.label) ? a.label : [a.label];
    const label = ag.append("text").attr("class", "pcp-axis-label")
      .attr("y", lines.length === 2 ? -23 : -17.5)
      .on("mousemove", event => placeTooltip(event, a.full))
      .on("mouseleave", hideTooltip);
    lines.forEach((t, i) => label.append("tspan").attr("x", 0).attr("dy", i === 0 ? 0 : 11).text(t));

    // Axis brushing: counties must fall inside every brushed range.
    const brush = d3.brushY()
      .extent([[-9, 0], [9, h]])
      .on("brush end", event => {
        if (silent) return;
        if (event.selection) pcpFilters.set(a.key, event.selection.map(yS.invert).sort((p, q) => p - q));
        else pcpFilters.delete(a.key);
        if (pcpFilters.size === 0) {
          if (event.type === "end") setSelection(null, "pcp");
          return;
        }
        setSelection(new Set(
          counties
            .filter(c => [...pcpFilters].every(([k, [lo, hi]]) => {
              const v = valueOf(c, k);
              return v >= lo && v <= hi;
            }))
            .map(c => c.fips)
        ), "pcp");
      });
    const bg = ag.append("g").attr("class", "brush").call(brush);
    pcpBrushes.push({ key: a.key, brush, g: bg, y: yS });
  });
}

// ---------------------------------------------------------------------------
// PCA biplot: counties on PC1/PC2, exceptional counties colored by cluster,
// arrows = loadings of the measures
// ---------------------------------------------------------------------------

// Describe every cluster by the two measures where it differs most from all
// counties (mean z-score), so the legend always matches the data.
function buildClusterInfo() {
  const barMeasures = MEASURES.filter(mm => mm.bar);
  const groups = d3.group(DATA.counties.filter(c => c.cluster), c => c.cluster);
  Object.keys(CLUSTER_COLORS).forEach(id => {
    const members = groups.get(id) || [];
    const z = barMeasures.map(mm => ({ mm, z: (d3.mean(members, c => c.m[mm.key]) - mm.mean) / mm.sd }));
    z.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
    // Below ~0.75 SD no measure really stands out for the cluster.
    const description = Math.abs(z[0].z) < 0.75
      ? "no measure stands out"
      : z.slice(0, 2).map(d => `${d.z > 0 ? "↑" : "↓"} ${SHORT_NAME[d.mm.key]}`).join(", ");
    const direction = id.startsWith("longer") ? "Longer" : "Shorter";
    clusterInfo.set(id, {
      direction, size: members.length, description,
      title: `${direction} than predicted · ${description}`,
    });
  });
}

function drawBiplot() {
  const box = d3.select("#biplot");
  box.selectAll("*").remove();
  const { width, height } = chartSize("biplot");
  const legendW = 204;
  const m = { top: 8, right: legendW + 8, bottom: 40, left: 46 };
  const w = width - m.left - m.right;
  const h = height - m.top - m.bottom;

  const svg = box.append("svg").attr("width", width).attr("height", height);
  const g = svg.append("g").attr("transform", `translate(${m.left},${m.top})`);
  const counties = DATA.counties;
  const pca = DATA.meta.pca;

  // Equal units on both axes, so distances and arrow angles are not distorted.
  const xExt = d3.extent(counties, c => c.pc[0]);
  const yExt = d3.extent(counties, c => c.pc[1]);
  const unit = Math.min(w / (xExt[1] - xExt[0]), h / (yExt[1] - yExt[0])) * 0.95;
  const xMid = (xExt[0] + xExt[1]) / 2, yMid = (yExt[0] + yExt[1]) / 2;
  const x = d3.scaleLinear().domain([xMid - w / 2 / unit, xMid + w / 2 / unit]).range([0, w]);
  const y = d3.scaleLinear().domain([yMid - h / 2 / unit, yMid + h / 2 / unit]).range([h, 0]);

  g.append("g").attr("class", "axis").attr("transform", `translate(0,${h})`).call(d3.axisBottom(x).ticks(6));
  g.append("g").attr("class", "axis").call(d3.axisLeft(y).ticks(5));
  g.append("text").attr("class", "axis-label").attr("x", w / 2).attr("y", h + 33).attr("text-anchor", "middle")
    .text(`PC1 (${(pca.explained[0] * 100).toFixed(1)}%)`);   // share of variance, same form as PC2
  g.append("text").attr("class", "axis-label").attr("transform", "rotate(-90)")
    .attr("x", -h / 2).attr("y", -34).attr("text-anchor", "middle")
    .text(`PC2 (${(pca.explained[1] * 100).toFixed(1)}%)`);

  // Typical counties first (gray), exceptional counties on top in cluster colors.
  const ordered = counties.slice().sort((a, b) => (a.cluster ? 1 : 0) - (b.cluster ? 1 : 0));
  g.append("g")
    .selectAll("circle")
    .data(ordered)
    .join("circle")
    .attr("class", "bp-dot")
    .attr("cx", c => x(c.pc[0]))
    .attr("cy", c => y(c.pc[1]))
    .attr("r", c => c.cluster ? 2.8 : 1.6)
    .attr("fill", c => c.cluster ? CLUSTER_COLORS[c.cluster] : NOT_EXCEPTIONAL_COLOR);

  const delaunay = d3.Delaunay.from(counties, c => x(c.pc[0]), c => y(c.pc[1]));
  biplotBrush = d3.brush()
    .extent([[0, 0], [w, h]])
    .on("brush end", event => {
      if (silent) return;
      if (!event.selection) {
        if (event.type === "end") setSelection(null, "biplot");
        return;
      }
      const [[x0, y0], [x1, y1]] = event.selection;
      setSelection(new Set(counties
        .filter(c => {
          const px = x(c.pc[0]), py = y(c.pc[1]);
          return px >= x0 && px <= x1 && py >= y0 && py <= y1;
        })
        .map(c => c.fips)), "biplot");
    });
  biplotBrushG = g.append("g").attr("class", "brush").call(biplotBrush);
  biplotBrushG.select(".overlay")
    .on("mousemove.tooltip", event => {
      const [mx, my] = d3.pointer(event);
      const c = counties[delaunay.find(mx, my)];
      if (Math.hypot(x(c.pc[0]) - mx, y(c.pc[1]) - my) < 8) showCountyTooltip(event, c);
      else hideTooltip();
    })
    .on("mouseleave.tooltip", hideTooltip);

  // Loading arrows, scaled so the longest one reaches ~85% of the shorter
  // half-range of the points. Drawn above the brush so they can be hovered.
  const loads = Object.entries(pca.loadings).map(([key, [l1, l2]]) => ({ key, l1, l2, len: Math.hypot(l1, l2) }));
  const maxLen = d3.max(loads, d => d.len);
  const reach = Math.min(Math.abs(x.domain()[1] - xMid), Math.abs(y.domain()[1] - yMid)) * 0.85;
  const s = reach / maxLen;
  const labeled = new Set(loads.slice().sort((a, b) => b.len - a.len).slice(0, 8).map(d => d.key));

  svg.append("defs").append("marker").attr("id", "arrowhead")
    .attr("viewBox", "0 0 10 10").attr("refX", 9).attr("refY", 5)
    .attr("markerWidth", 5).attr("markerHeight", 5).attr("orient", "auto")
    .append("path").attr("d", "M0,0 L10,5 L0,10 z").attr("fill", "#d8d8d8");

  const arrows = g.append("g").selectAll("g").data(loads).join("g");
  const ax = d => x(d.l1 * s), ay = d => y(d.l2 * s);
  arrows.append("line").attr("class", "loading-arrow")
    .attr("x1", x(0)).attr("y1", y(0)).attr("x2", ax).attr("y2", ay)
    .attr("marker-end", "url(#arrowhead)");
  arrows.append("line").attr("class", "loading-hit")   // wider invisible line for hovering
    .attr("x1", x(0)).attr("y1", y(0)).attr("x2", ax).attr("y2", ay)
    .on("mousemove", (event, d) => placeTooltip(event,
      `<b>${measureByKey.get(d.key).label}</b><br>PC1 loading: ${d.l1.toFixed(2)}<br>PC2 loading: ${d.l2.toFixed(2)}`))
    .on("mouseleave", hideTooltip);
  arrows.filter(d => labeled.has(d.key)).append("text").attr("class", "loading-label")
    .attr("x", d => ax(d) + (d.l1 >= 0 ? 4 : -4))
    .attr("y", d => ay(d) + (d.l2 >= 0 ? -3 : 10))
    .attr("text-anchor", d => d.l1 >= 0 ? "start" : "end")
    .text(d => SHORT_NAME[d.key]);

  drawClusterLegend(svg, width - legendW, 18);
}

function drawClusterLegend(svg, x0, y0) {
  const g = svg.append("g").attr("class", "cluster-legend").attr("transform", `translate(${x0},${y0})`);
  const step = 18;
  let yy = 0;
  ["Longer", "Shorter"].forEach((direction, gi) => {
    g.append("text").attr("class", "group-title").attr("y", yy + 10).text(`${direction} than predicted`);
    yy += step;
    Object.keys(CLUSTER_COLORS)
      .filter(id => clusterInfo.get(id).direction === direction)
      .forEach(id => {
        const info = clusterInfo.get(id);
        const item = g.append("g").attr("class", "item").attr("data-id", id)
          .attr("transform", `translate(0,${yy})`)
          .on("click", () => {
            if (state.activeCluster === id) { setSelection(null, "legend"); return; }
            const members = new Set(DATA.counties.filter(c => c.cluster === id).map(c => c.fips));
            setSelection(members, "legend", id);
          });
        item.append("rect").attr("width", 10).attr("height", 10).attr("rx", 2).attr("fill", CLUSTER_COLORS[id]);
        item.append("text").attr("x", 15).attr("y", 9.5).text(`${info.description} (${info.size})`);
        yy += step;
      });
    yy += gi === 0 ? step : 6;   // a blank row between the Longer and Shorter groups
  });
  g.append("g").attr("transform", `translate(0,${yy})`).call(item => {
    item.append("circle").attr("cx", 5).attr("cy", 5).attr("r", 2.5).attr("fill", NOT_EXCEPTIONAL_COLOR);
    item.append("text").attr("x", 15).attr("y", 9.5).attr("fill", "#b8b8b8").attr("font-size", "11px")
      .text("Not exceptional");
  });
  // A 2D biplot only shows part of the variance; say how much, and
  // use the scree plot to gauge the biplot's accuracy.
  const pca = DATA.meta.pca;
  const shown = (pca.explained[0] + pca.explained[1]) * 100;
  const atElbow = d3.sum(pca.explained.slice(0, pca.elbow_d)) * 100;
  // below "Not exceptional", with the same gap as between the Longer and Shorter groups
  const noteY = yy + 2 * step + 10;
  [`PC1 + PC2 = ${shown.toFixed(1)}%`,
   `Scree elbow: PC${pca.elbow_d} (${atElbow.toFixed(1)}%)`]
    .forEach((t, i) => g.append("text").attr("class", "biplot-note")
      .attr("x", 8).attr("y", noteY + i * 12).text(t));
}

// ---------------------------------------------------------------------------
// Bar chart: standardized difference between a group and all counties
// ---------------------------------------------------------------------------
let barState = null;   // scales and groups of the bar chart, reused on updates

function groupMeans(list) {
  const means = {};
  MEASURES.filter(mm => mm.bar).forEach(mm => { means[mm.key] = d3.mean(list, c => c.m[mm.key]); });
  return means;
}

function drawBar() {
  const box = d3.select("#bar");
  box.selectAll("*").remove();
  const { width, height } = chartSize("bar");
  const m = { top: 24, right: 14, bottom: 34, left: 142 };
  const w = width - m.left - m.right;
  const h = height - m.top - m.bottom;

  const svg = box.append("svg").attr("width", width).attr("height", height);
  const g = svg.append("g").attr("transform", `translate(${m.left},${m.top})`);
  const barMeasures = MEASURES.filter(mm => mm.bar);

  const y = d3.scaleBand().domain(barMeasures.map(mm => mm.key)).range([0, h]).paddingInner(0.18);
  const x = d3.scaleLinear().range([0, w]);

  // thin separators between themes
  barMeasures.forEach((mm, i) => {
    if (i > 0 && barMeasures[i - 1].theme !== mm.theme) {
      const yy = y(mm.key) - y.step() * y.paddingInner() / 2;
      g.append("line").attr("class", "bar-sep").attr("x1", -m.left + 6).attr("x2", w).attr("y1", yy).attr("y2", yy);
    }
  });

  g.selectAll(".bar-label")
    .data(barMeasures)
    .join("text")
    .attr("class", "bar-label")
    .attr("x", -6)
    .attr("y", mm => y(mm.key) + y.bandwidth() / 2)
    .classed("active", mm => mm.key === state.mapMeasure)
    .text(mm => BAR_LABEL[mm.key] || mm.label)
    .on("click", (event, mm) => setMapMeasure(mm.key));

  // clicking a measure (label or bar) colors the map by that measure
  g.append("text").attr("class", "bar-hint").attr("text-anchor", "start")
    .attr("x", -m.left + 6).attr("y", h + 29).text("Click a bar to color the map");

  const xAxisG = g.append("g").attr("class", "axis").attr("transform", `translate(0,${h})`);
  g.append("text").attr("class", "axis-label")
    .attr("x", w / 2).attr("y", h + 29).attr("text-anchor", "middle")
    .text("Difference from all counties (SD)");   // SD = standard deviations
  const zero = g.append("line").attr("class", "bar-zero").attr("y1", -4).attr("y2", h);
  const barsG = g.append("g");
  const emptyText = g.append("text").attr("class", "bar-empty").attr("x", w / 2).attr("y", h / 2)
    .text("No counties in the selection");
  const legendG = svg.append("g").attr("class", "legend").attr("transform", `translate(${m.left},14)`);

  // Default groups: the exceptional counties, far from their prediction
  // (threshold set once in preprocess.py, EXCEPTION_SD).
  const cut = DATA.meta.exception_sd * DATA.meta.residual_sd;
  const longer = DATA.counties.filter(c => c.residual > cut);
  const shorter = DATA.counties.filter(c => c.residual < -cut);

  barState = { x, y, g, barsG, xAxisG, zero, legendG, emptyText, barMeasures, w,
               defaults: [
                 { name: "Longer than predicted", color: BLUE, means: groupMeans(longer) },
                 { name: "Shorter than predicted", color: ORANGE, means: groupMeans(shorter) },
               ] };
}

function updateBar() {
  const { x, y, barsG, xAxisG, zero, legendG, emptyText, barMeasures, defaults } = barState;
  const sel = state.selected;
  // an empty selection (e.g. a brush over an empty area) has no means to compare
  const groups = sel === null
    ? defaults
    : sel.size === 0
      ? []
      : [{ name: "Selected counties", color: SELECTED,
           means: groupMeans(DATA.counties.filter(c => sel.has(c.fips))) }];
  emptyText.style("display", groups.length ? "none" : null);

  // standardized difference per measure and group
  const rows = [];
  groups.forEach((grp, gi) => barMeasures.forEach(mm => {
    const mean = grp.means[mm.key];
    rows.push({ grp, gi, mm, mean, diff: mean === undefined ? 0 : (mean - mm.mean) / mm.sd });
  }));

  const maxAbs = Math.max(1, d3.max(rows, r => Math.abs(r.diff)) || 0);
  x.domain([-maxAbs, maxAbs]).nice();
  xAxisG.transition().duration(300)
    .call(d3.axisBottom(x).ticks(5).tickFormat(v => v === 0 ? "0" : d3.format("+~f")(v)));
  zero.attr("x1", x(0)).attr("x2", x(0));

  const inner = d3.scaleBand().domain(d3.range(groups.length)).range([0, y.bandwidth()]).padding(0.08);
  barsG.selectAll("rect")
    .data(rows, r => `${r.gi}-${r.mm.key}`)
    .join("rect")
    .attr("class", "bar")
    .attr("y", r => y(r.mm.key) + inner(r.gi))
    .attr("height", inner.bandwidth())
    .attr("fill", r => r.grp.color)
    .on("click", (event, r) => setMapMeasure(r.mm.key))
    .on("mousemove", (event, r) => placeTooltip(event, `<b>${r.mm.label}</b><br>
        ${r.grp.name}: ${fmt1(r.mean)} ${r.mm.unit}<br>
        All counties: ${fmt1(r.mm.mean)} ${r.mm.unit}<br>
        Difference: ${fmtSigned(r.diff)} SD<br><i>Click to color the map by this measure</i>`))
    .on("mouseleave", hideTooltip)
    .transition().duration(300)
    .attr("x", r => x(Math.min(0, r.diff)))
    .attr("width", r => Math.abs(x(r.diff) - x(0)));

  // legend (short names when the panel is too narrow for the full ones)
  const drawLegend = useShort => {
    legendG.selectAll("*").remove();
    let lx = 0;
    groups.forEach(grp => {
      const item = legendG.append("g").attr("transform", `translate(${lx},-8)`);
      item.append("rect").attr("width", 10).attr("height", 10).attr("fill", grp.color);
      const t = item.append("text").attr("x", 14).attr("y", 9)
        .text(useShort ? grp.name.replace(" than predicted", "") : grp.name);
      lx += 14 + t.node().getComputedTextLength() + 16;
    });
    return lx - 16;
  };
  if (drawLegend(false) > barState.w + 10) drawLegend(true);
}

// ---------------------------------------------------------------------------
// Highlight the selected counties in every view
// ---------------------------------------------------------------------------
function applySelection() {
  const sel = state.selected;
  const isSel = fips => sel !== null && sel.has(fips);

  d3.selectAll(".county")
    .classed("selected", f => isSel(f.id))
    .attr("fill-opacity", f => sel === null || isSel(f.id) ? 1 : 0.18);
  d3.selectAll(".county.selected").raise();   // white outline drawn on top

  d3.selectAll(".dot")
    .attr("opacity", d => sel === null ? 0.85 : isSel(d.fips) ? 1 : 0.12)
    .attr("r", d => isSel(d.fips) ? 3 : 2.2);

  d3.selectAll(".pcp-line")
    .attr("stroke-opacity", c => sel === null ? 0.22 : isSel(c.fips) ? 0.9 : 0.025)
    .attr("stroke-width", c => isSel(c.fips) ? 1.2 : 0.7);
  if (sel !== null) d3.selectAll(".pcp-line").filter(c => isSel(c.fips)).raise();

  d3.selectAll(".bp-dot")
    .attr("opacity", c => sel === null ? (c.cluster ? 0.95 : 0.35) : isSel(c.fips) ? 1 : 0.08)
    .attr("stroke", c => isSel(c.fips) && !c.cluster ? "#ffffff" : null)
    .attr("stroke-width", 0.6);
  if (sel !== null) d3.selectAll(".bp-dot").filter(c => isSel(c.fips)).raise();
  d3.selectAll(".cluster-legend .item")
    .classed("active", function () { return this.dataset.id === state.activeCluster; });

  updateBar();

  d3.select("#selection-info").text(sel === null ? "" : `${sel.size} counties selected`);
}

function drawAll() {
  state.selected = null;     // a redraw recreates the brushes, so start clean
  state.activeCluster = null;
  drawMap();
  drawPcp();
  drawScatter();
  drawBar();
  drawBiplot();
  applySelection();
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

Promise.all([d3.json("data.json"), d3.json("map.json")]).then(([data, map]) => {
  DATA = data;
  MAP = map;
  MEASURES = DATA.meta.measures;
  measureByKey = new Map(MEASURES.map(mm => [mm.key, mm]));
  byFips = new Map(DATA.counties.map(c => [c.fips, c]));
  buildClusterInfo();

  drawHeaderLegend();
  drawAll();

  d3.select("#reset").on("click", () => setSelection(null, "reset"));

  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawAll, 150);
  });
});
