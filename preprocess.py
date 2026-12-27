"""
Load the County Health Rankings 2025 data, predict each county's life expectancy
from its socioeconomic conditions, and export the result to data.json.

Main idea:
  predicted life expectancy = what counties with similar socioeconomic
                              conditions live on average (linear regression)
  residual = actual - predicted
    > 0  the county lives longer than its socioeconomic conditions predict
    < 0  the county lives shorter than predicted

On the measures that may explain the residual (health behavior, clinical care,
environment, demographics) it also runs PCA for the biplot and k-means on the
exceptional counties (see analysis.py).

It also writes map.json, a light copy of the Census county boundaries for D3,
so the dashboard only needs files inside this folder.

Run from this folder:  python preprocess.py
The raw files in data/ are never modified.
"""

import json

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry.polygon import orient
from sklearn.linear_model import LinearRegression
from sklearn.model_selection import cross_val_score
from sklearn.preprocessing import StandardScaler

from analysis import find_elbow, run_kmeans, run_pca

DATA_PATH = "data/chr_analytic_data_2025.csv"
BOUNDARY_PATH = "data/cb_2023_us_county_20m.zip"
OUT_PATH = "data.json"
MAP_PATH = "map.json"

# Counties below this population have very wide life expectancy confidence
# intervals (median width ~6.5 years vs ~1 year for counties over 50k),
# so their residuals would mostly be noise.
MIN_POPULATION = 5000

# A county is "exceptional" when its residual is more than this many standard
# deviations away from 0 (~3 years). These are the counties k-means groups (Q3).
EXCEPTION_SD = 1.5

OUTCOME = "Life Expectancy"

# Socioeconomic measures used to predict life expectancy.
# Health behaviors, clinical care, environment and demographics are kept out
# on purpose: they are the factors we later use to explain the residuals.
SOCIOECONOMIC = [
    "Median Household Income",
    "Children in Poverty",
    "Unemployment",
    "Income Inequality",
    "Some College",
    "High School Completion",
    "Children in Single-Parent Households",
    "Food Insecurity",
    "Broadband Access",
    "Homeownership",
    "Severe Housing Problems",
]

# Measures shown in the bar chart and the parallel coordinates.
#   key   : short name used in data.json
#   scale : converts the CHR raw value to the unit shown on screen
#           (proportions -> %, physicians per person -> per 100k people)
#   bar   : True for the factors that may explain the residual (Q2). The two
#           socioeconomic measures appear only in the PCP, as context.
MEASURES = [
    # key        CHR column                            label                          unit           scale   theme             bar
    ("income",   "Median Household Income",            "Median household income",     "$",           1,      "Socioeconomic",  False),
    ("childpov", "Children in Poverty",                "Children in poverty",         "%",           100,    "Socioeconomic",  False),
    ("smoking",  "Adult Smoking",                      "Adult smoking",               "%",           100,    "Health behavior", True),
    ("obesity",  "Adult Obesity",                      "Adult obesity",               "%",           100,    "Health behavior", True),
    ("inactive", "Physical Inactivity",                "Physical inactivity",         "%",           100,    "Health behavior", True),
    ("drinking", "Excessive Drinking",                 "Excessive drinking",          "%",           100,    "Health behavior", True),
    ("sleep",    "Insufficient Sleep",                 "Insufficient sleep",          "%",           100,    "Health behavior", True),
    ("uninsured","Uninsured",                          "Uninsured",                   "%",           100,    "Clinical care",   True),
    ("pcp",      "Primary Care Physicians",            "Primary care physicians",     "per 100k",    100000, "Clinical care",   True),
    ("prevent",  "Preventable Hospital Stays",         "Preventable hospital stays",  "per 100k",    1,      "Clinical care",   True),
    ("flu",      "Flu Vaccinations",                   "Flu vaccinations",            "%",           100,    "Clinical care",   True),
    ("pm25",     "Air Pollution: Particulate Matter",  "Air pollution (PM2.5)",       "µg/m³",       1,      "Environment",     True),
    ("exercise", "Access to Exercise Opportunities",   "Access to exercise places",   "%",           100,    "Environment",     True),
    ("foodenv",  "Food Environment Index",             "Food environment index",      "0-10",        1,      "Environment",     True),
    ("age65",    "% 65 and Older",                     "Age 65 and older",            "%",           100,    "Demographic",     True),
    ("hispanic", "% Hispanic",                         "Hispanic",                    "%",           100,    "Demographic",     True),
    ("black",    "% Non-Hispanic Black",               "Non-Hispanic Black",          "%",           100,    "Demographic",     True),
    ("aian",     "% American Indian or Alaska Native", "American Indian / Alaska Native", "%",       100,    "Demographic",     True),
    ("rural",    "% Rural",                            "Rural population",            "%",           100,    "Demographic",     True),
]


def load_counties():
    # Row 0 of the CSV is a row of variable codes (v001_rawvalue, ...), not data.
    raw = pd.read_csv(DATA_PATH, skiprows=[1], dtype={"5-digit FIPS Code": str}, low_memory=False)
    fips = raw["5-digit FIPS Code"].str.zfill(5)

    # Drop the national/state summary rows (FIPS ending in 000).
    df = raw[~fips.str.endswith("000")].copy()
    df["fips"] = fips

    measure_cols = [m[1] for m in MEASURES if m[1] not in SOCIOECONOMIC]
    cols = [OUTCOME, "Population"] + SOCIOECONOMIC + measure_cols
    for c in cols:
        df[c] = pd.to_numeric(df[c + " raw value"], errors="coerce")

    df = df.rename(columns={"Name": "county", "State Abbreviation": "state"})
    return df[["fips", "state", "county"] + cols]


def clockwise(geom):
    # D3 treats polygons as spherical and expects clockwise outer rings;
    # counter-clockwise rings would be drawn as "the whole globe minus the county".
    if isinstance(geom, Polygon):
        return orient(geom, sign=-1.0)
    return MultiPolygon([orient(p, sign=-1.0) for p in geom.geoms])


def export_map():
    g = gpd.read_file(BOUNDARY_PATH)
    g = g[g["GEOID"].str[:2].astype(int) <= 56]          # 50 states + DC, no territories
    g["state"] = g["GEOID"].str[:2]
    states = g.dissolve(by="state").reset_index()[["state", "geometry"]]

    def to_features(frame, id_col):
        # ~500 m simplification and 4-decimal coordinates are invisible at
        # dashboard size and keep the file small.
        geoms = shapely.set_precision(frame.geometry.simplify(0.005).values, 0.0001)
        geoms = [clockwise(gm) for gm in geoms]
        fc = json.loads(gpd.GeoSeries(geoms).to_json(to_wgs84=False))
        for feat, fid in zip(fc["features"], frame[id_col]):
            feat["id"] = fid
            feat["properties"] = {}
        return fc

    with open(MAP_PATH, "w", encoding="utf-8") as f:
        json.dump({"counties": to_features(g, "GEOID"), "states": to_features(states, "state")},
                  f, separators=(",", ":"))
    print(f"wrote {MAP_PATH} ({len(g)} counties, {len(states)} states)")


def main():
    export_map()
    df = load_counties()
    n_all = len(df)

    # Rows without life expectancy (incl. the 8 empty legacy Connecticut
    # counties) cannot be modeled; very small counties are too noisy.
    df = df[df[OUTCOME].notna() & (df["Population"] >= MIN_POPULATION)].copy()

    # Missing predictor values are rare (<1% per measure): fill with the median.
    X = df[SOCIOECONOMIC].fillna(df[SOCIOECONOMIC].median())

    # z-scores, so measures in dollars, ratios and percentages are comparable.
    Z = StandardScaler().fit_transform(X)
    y = df[OUTCOME].to_numpy()

    model = LinearRegression().fit(Z, y)
    df["predicted"] = model.predict(Z)
    df["residual"] = df[OUTCOME] - df["predicted"]

    # Out-of-sample R^2 shows the model is not just memorizing the data.
    cv_r2 = cross_val_score(LinearRegression(), Z, y, cv=5, scoring="r2").mean()
    resid_sd = df["residual"].std()

    # Display values for the bar chart / PCP, in screen units. Missing values
    # (at most ~5% for physicians) are filled with the median like above.
    shown = pd.DataFrame({key: df[col] * scale for key, col, _, _, scale, _, _ in MEASURES}, index=df.index)
    shown = shown.fillna(shown.median())

    measures_meta = [
        {"key": key, "label": label, "unit": unit, "theme": theme, "bar": bar,
         # mean and sd over the modeled counties: the browser turns the mean of
         # a selection into a standardized difference (selection - all) / sd
         "mean": round(float(shown[key].mean()), 4), "sd": round(float(shown[key].std()), 4)}
        for key, _, label, unit, _, theme, bar in MEASURES
    ]

    # PCA on the explanatory measures (z-scores) of all modeled counties.
    bar_keys = [key for key, *_, bar in MEASURES if bar]
    Zm = StandardScaler().fit_transform(shown[bar_keys])
    pca = run_pca(Zm)

    # k-means on the exceptional counties, run separately for the counties
    # living longer than predicted and those living shorter. Clustering both
    # together put bright and dark spots with the same habits in one cluster;
    # split by direction, each cluster stands for one reason for beating OR
    # missing the prediction (Q3).
    cluster = [None] * len(df)
    kmeans_meta = {}
    directions = {
        "longer": (df["residual"] > EXCEPTION_SD * resid_sd).to_numpy(),
        "shorter": (df["residual"] < -EXCEPTION_SD * resid_sd).to_numpy(),
    }
    for direction, mask in directions.items():
        rows = np.where(mask)[0]
        km = run_kmeans(Zm[rows])
        k = find_elbow(list(km["mse"].values())) + 1     # +1: index -> k value
        labels = km["labels"][k]
        # renumber clusters by size (0 = largest) so ids and colors are stable
        order = np.argsort(-np.bincount(labels))
        rank = {old: new for new, old in enumerate(order)}
        for row, lab in zip(rows, labels):
            cluster[row] = f"{direction}-{rank[lab]}"
        kmeans_meta[direction] = {
            "k": k,
            "n": int(len(rows)),
            "mse": [round(float(v), 4) for v in km["mse"].values()],
            "sizes": [int(s) for s in np.bincount(labels)[order]],
        }

    counties = []
    for row, (i, r) in enumerate(df.iterrows()):
        counties.append({
            "fips": r.fips,
            "county": r.county,
            "state": r.state,
            "population": int(r.Population),
            "actual": round(float(r[OUTCOME]), 2),
            "predicted": round(float(r.predicted), 2),
            "residual": round(float(r.residual), 2),
            "m": {key: round(float(shown.at[i, key]), 3) for key in shown.columns},
            "pc": [round(float(v), 3) for v in pca["projections"][row, :2]],
            "cluster": cluster[row],        # e.g. "longer-0", None if not exceptional
        })

    out = {
        "meta": {
            "n_counties": len(counties),
            "r2_fit": round(model.score(Z, y), 3),
            "r2_cv": round(cv_r2, 3),
            "residual_sd": round(float(resid_sd), 3),
            "predictors": SOCIOECONOMIC,
            "measures": measures_meta,
            "exception_sd": EXCEPTION_SD,
            "pca": {
                "explained": [round(float(v), 4) for v in pca["explained"]],
                # scree elbow: number of PCs worth keeping (the biplot shows PC1/PC2)
                "elbow_d": find_elbow(pca["explained"]) + 1,
                "loadings": {key: [round(float(pca["loadings"][0, j]), 4), round(float(pca["loadings"][1, j]), 4)]
                             for j, key in enumerate(bar_keys)},
            },
            "kmeans": kmeans_meta,
        },
        "counties": counties,
    }
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(out, f)

    print(f"counties in file: {n_all}, modeled: {len(df)}")
    print(f"R^2 fit = {out['meta']['r2_fit']}, 5-fold CV R^2 = {out['meta']['r2_cv']}")
    print(f"residual sd = {resid_sd:.2f} years")
    print(f"residual > +1.5 sd: {(df.residual > 1.5 * resid_sd).sum()}, "
          f"< -1.5 sd: {(df.residual < -1.5 * resid_sd).sum()}")
    print(f"PCA explained variance PC1..PC4: {np.round(pca['explained'][:4], 3)}, "
          f"scree elbow at PC{find_elbow(pca['explained']) + 1}")
    for direction, km_meta in kmeans_meta.items():
        print(f"k-means, {direction} than predicted (n={km_meta['n']}): MSE {km_meta['mse']}")
        print(f"   elbow k = {km_meta['k']}, cluster sizes = {km_meta['sizes']}")
    print(f"wrote {OUT_PATH}")


if __name__ == "__main__":
    main()
