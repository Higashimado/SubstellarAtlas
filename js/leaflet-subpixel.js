/**
 * leaflet-subpixel.js — sub-pixel positioning for Leaflet markers and vector layers.
 *
 * Patches Leaflet 1.9.4 prototypes: stock code rounds every projected point to an integer,
 * so animated elements step 1px independently. Patch only the four methods below, never
 * Map.latLngToLayerPoint (image overlays, getBoundsZoom and tile bounds need the rounding).
 * Must load AFTER leaflet.js and BEFORE any layer module creates instances.
 */

(function () {
  if (typeof L === 'undefined') return;

  // Fractional layer point; getPixelOrigin() is an integer offset shared by all elements.
  function layerPointNR(map, latlng) {
    return map.project(latlng).subtract(map.getPixelOrigin());
  }

  // L.Marker.prototype.update without `.round()`. _setPos is inlined so the zIndex stays an
  // integer; a fractional zIndex is invalid CSS. Marker zoom animation keeps stock rounding.
  if (L.Marker) {
    L.Marker.prototype.update = function () {
      if (this._icon && this._map) {
        var pos = layerPointNR(this._map, this._latlng);
        L.DomUtil.setPosition(this._icon, pos);
        if (this._shadow) {
          L.DomUtil.setPosition(this._shadow, pos);
        }
        this._zIndex = Math.round(pos.y) + this.options.zIndexOffset;
        this._resetZIndex();
      }
      return this;
    };
  }

  // L.Polyline.prototype._projectLatlngs with latLngToLayerPoint swapped for layerPointNR.
  // Polygon inherits it.
  if (L.Polyline) {
    L.Polyline.prototype._projectLatlngs = function (latlngs, result, projectedBounds) {
      var flat = latlngs[0] instanceof L.LatLng,
        len = latlngs.length,
        i,
        ring;
      if (flat) {
        ring = [];
        for (i = 0; i < len; i++) {
          ring[i] = layerPointNR(this._map, latlngs[i]);
          projectedBounds.extend(ring[i]);
        }
        result.push(ring);
      } else {
        for (i = 0; i < len; i++) {
          this._projectLatlngs(latlngs[i], result, projectedBounds);
        }
      }
    };
  }

  // Pixel-radius dots only; L.Circle overrides _project and is already sub-pixel.
  if (L.CircleMarker) {
    L.CircleMarker.prototype._project = function () {
      this._point = layerPointNR(this._map, this._latlng);
      this._updateBounds();
    };
  }

  if (L.Tooltip) {
    L.Tooltip.prototype._updatePosition = function () {
      var pos = layerPointNR(this._map, this._latlng);
      this._setPosition(pos);
    };
  }
})();
