# Life Expectancy Beyond Socioeconomic Status

An interactive dashboard that shows which U.S. counties live longer or shorter than their socioeconomic conditions predict, and what sets those counties apart.

![Dashboard overview](docs/dashboard.png)

**[Open the live dashboard](https://oupsssc.github.io/life-expectancy-dashboard/)** | [Demo video](https://youtu.be/2g5Fp85yHqE)

## What it does

A linear regression predicts each county's life expectancy from 11 socioeconomic measures such as income, child poverty, and education. The difference between the actual and predicted value is the **residual**: blue counties live longer than predicted, orange counties live shorter.

Five linked views explore the residuals across 2,810 counties. Selecting counties in one view updates the others.

| View | What it shows |
|---|---|
| County map | Residual by county, or any measure picked in the bar chart |
| Parallel coordinates | Each county's profile across socioeconomic, health, environment, and demographic measures |
| Scatterplot | Predicted vs. actual life expectancy |
| Bar chart | How a selected group differs from all counties, in standard deviations |
| PCA biplot | Types of exceptional counties, grouped with k-means |

## Results

- The model explains about two thirds of the variation in life expectancy (R² = 0.68, or 0.65 with 5-fold cross-validation).
- 252 counties are more than 1.5 standard deviations (about 3 years) from their prediction: 135 live longer and 117 live shorter.
- Counties that live shorter than predicted have, on average, higher smoking, insufficient sleep, and preventable hospital stays than the average county.

These are county-level associations, not causes. Counties with fewer than 5,000 people are left out because their life expectancy estimates are too uncertain.

## Built with

- **Dashboard:** JavaScript, D3.js, HTML/CSS
- **Data processing and modeling:** Python, pandas, GeoPandas, scikit-learn

## Run it

The processed data is included, so the dashboard only needs a local web server:

```bash
python -m http.server 8000
```

Then open http://localhost:8000. It is designed for a desktop screen.

### Rebuild the data (optional)

1. Create a `data/` folder and put two files in it:
   - `chr_analytic_data_2025.csv`: 2025 CSV analytic data from [County Health Rankings & Roadmaps](https://www.countyhealthrankings.org/health-data/methodology-and-sources/data-documentation)
   - `cb_2023_us_county_20m.zip`: 2023 county boundaries (1:20,000,000) from the [U.S. Census Bureau](https://www2.census.gov/geo/tiger/GENZ2023/shp/cb_2023_us_county_20m.zip)
2. Run:

```bash
pip install -r requirements.txt
python preprocess.py
```

## Files

| File | Purpose |
|---|---|
| `index.html`, `style.css`, `script.js` | Dashboard |
| `preprocess.py` | Cleans the data, fits the model, writes `data.json` and `map.json` |
| `analysis.py` | PCA, k-means, and elbow detection |

## Data sources

County Health Rankings & Roadmaps (University of Wisconsin Population Health Institute), 2025, and U.S. Census Bureau cartographic boundary files, 2023.

Created by Bo Kim as a course project at Stony Brook University, Fall 2026.
