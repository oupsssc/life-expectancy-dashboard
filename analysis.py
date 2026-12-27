"""
PCA, k-means and elbow detection used by preprocess.py.

Inputs are z-scored measures (rows = counties, columns = measures), so every
measure has the same weight regardless of its unit.

Biplot convention: arrow coordinates are the raw eigenvectors,
[PC1[measure], PC2[measure]].
"""

import numpy as np
from sklearn.cluster import KMeans
from sklearn.decomposition import PCA


def run_pca(Z):
    """Fit PCA with all components.

    Returns:
      explained   - share of the total variance captured by each PC (scree plot)
      loadings    - raw eigenvectors, shape (n_PCs, n_measures);
                    loadings[d, j] = weight of measure j on PC d+1
      projections - every county's coordinates on every PC, shape (n_rows, n_PCs)
    """
    pca = PCA()
    projections = pca.fit_transform(Z)
    return {
        "explained": pca.explained_variance_ratio_,
        "loadings": pca.components_,
        "projections": projections,
    }


def run_kmeans(Z, k_values=range(1, 11), random_state=42):
    """Fit k-means for each k. MSE = inertia / number of rows (sum of squared
    distances to the closest centroid, averaged over the points)."""
    mse, labels = {}, {}
    for k in k_values:
        km = KMeans(n_clusters=k, random_state=random_state, n_init=10)
        labels[k] = km.fit_predict(Z)
        mse[k] = km.inertia_ / len(Z)
    return {"mse": mse, "labels": labels}


def find_elbow(values):
    """Max-distance-to-chord elbow detection.

    Draw a straight line (chord) from the first to the last point of the curve;
    the elbow is the point furthest from that line, i.e. where the curve bends
    most away from a steady decline. Returns a 0-based index into `values`.
    """
    values = np.asarray(values, dtype=float)
    x = np.arange(len(values), dtype=float)
    chord_dx = x[-1] - x[0]
    chord_dy = values[-1] - values[0]
    # perpendicular distance of every point to the chord (2D cross product)
    distances = np.abs(chord_dx * (values - values[0]) - chord_dy * (x - x[0])) / np.hypot(chord_dx, chord_dy)
    return int(np.argmax(distances))
