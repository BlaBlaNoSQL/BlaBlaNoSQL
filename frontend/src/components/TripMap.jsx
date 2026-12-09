import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";
import styles from "./TripMap.module.css";

/**
 * Map tiles of OpenStreetMap: free, without a key, for a light use (https://operations.osmfoundation.org/policies/tiles/).
 * Their licence asks for the credit shown in the corner of the map.
 */
const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const CREDIT = '© <a href="https://www.openstreetmap.org/copyright">les contributeurs d’OpenStreetMap</a>';
/** Middle of France, when there is nothing to show yet. */
const DEFAULT_VIEW = { center: [46.6, 2.4], zoom: 5 };
const FRAMING = { padding: [48, 48], maxZoom: 13, animate: false };

/**
 * @typedef {{ lat: number, lon: number }} Point
 */

/** @param {Point} point @returns {[number, number]} */
const toLatLng = ({ lat, lon }) => [lat, lon];

/**
 * Map of a trip (mock-up 04) on OpenStreetMap: the road travelled (full line), what is left to the arrival (dotted),
 * the departure (empty circle), the arrival (full circle) and the position shown (dot with a halo). It moves with the
 * arrow keys and zooms with its "+" and "−" buttons. Its summary is given by `label`; the same information is written
 * next to it on the screen.
 * @param {object} props
 * @param {string} props.label What the map shows, read by screen readers
 * @param {{ city: string, point: Point | null }} props.origin
 * @param {{ city: string, point: Point | null }} props.destination
 * @param {Point[]} props.travelled Positions so far, oldest first
 * @param {Point | null} props.marker Position shown: the last one, or the one chosen in the replay
 */
export function TripMap({ label, origin, destination, travelled, marker }) {
    const containerRef = useRef(null);
    /**
     * The map, and its framing on the whole trip: `bounds` once known; `hasMoved` once the person moved or zoomed it.
     * @type {import("react").RefObject<{ map: L.Map, layers: L.LayerGroup, frame: () => void,
     *   bounds: L.LatLngBounds | null, hasMoved: boolean } | null>}
     */
    const mapRef = useRef(null);

    // The map is made once; its layers are drawn again below at each change
    useEffect(() => {
        const isCalm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const map = L.map(containerRef.current, {
            zoomControl: false,
            // The wheel scrolls the page, not the map: zoom with the buttons, a double click or two fingers
            scrollWheelZoom: false,
            zoomAnimation: !isCalm,
            fadeAnimation: !isCalm,
            markerZoomAnimation: !isCalm,
        });
        L.control.zoom({ position: "topright", zoomInTitle: "Zoomer", zoomOutTitle: "Dézoomer" }).addTo(map);
        map.attributionControl.setPrefix(false);
        L.tileLayer(TILES, { maxZoom: 19, attribution: CREDIT }).addTo(map);

        let isFraming = false;
        const state = {
            map,
            layers: L.layerGroup().addTo(map),
            bounds: null,
            hasMoved: false,
            frame: () => {
                if (!state.bounds) return;
                isFraming = true;
                map.fitBounds(state.bounds, FRAMING);
                isFraming = false;
            },
        };
        map.on("movestart zoomstart", () => {
            if (!isFraming) state.hasMoved = true;
        });
        // Rotated phone, resized window: the map takes its new size, and is framed again unless the person moved it
        const resize = new ResizeObserver(() => {
            map.invalidateSize({ animate: false });
            if (!state.hasMoved) state.frame();
        });
        resize.observe(containerRef.current);
        mapRef.current = state;
        return () => {
            resize.disconnect();
            map.remove();
            mapRef.current = null;
        };
    }, []);

    useEffect(() => {
        const current = mapRef.current;
        if (!current) return;
        const { map, layers } = current;
        layers.clearLayers();

        const road = travelled.map(toLatLng);
        const start = road.at(-1) ?? (origin.point ? toLatLng(origin.point) : null);
        const end = destination.point ? toLatLng(destination.point) : null;
        const still = { interactive: false };

        if (start && end) L.polyline([start, end], { ...still, className: styles.remaining }).addTo(layers);
        if (road.length > 1) {
            L.polyline(road, { ...still, className: styles.roadOutline }).addTo(layers);
            L.polyline(road, { ...still, className: styles.road }).addTo(layers);
        }
        for (const [place, className] of [
            [origin, styles.departure],
            [destination, styles.arrival],
        ]) {
            if (!place.point) continue;
            // A text node, never a string: Leaflet writes a string with innerHTML, and the city is typed by a driver
            const name = document.createElement("span");
            name.textContent = place.city;
            L.circleMarker(toLatLng(place.point), { ...still, radius: 8, className })
                .bindTooltip(name, {
                    permanent: true,
                    direction: "bottom",
                    offset: [0, 8],
                    className: styles.placeName,
                })
                .addTo(layers);
        }
        if (marker) {
            L.circleMarker(toLatLng(marker), { ...still, radius: 16, className: styles.markerHalo }).addTo(layers);
            L.circleMarker(toLatLng(marker), { ...still, radius: 8, className: styles.markerDot }).addTo(layers);
        }

        // Framed once, on the whole trip: afterwards the person moves the map as they wish
        if (current.bounds) return;
        const all = [origin.point, destination.point, ...travelled].filter(Boolean).map(toLatLng);
        if (all.length > 0) {
            current.bounds = L.latLngBounds(all);
            current.frame();
        } else {
            map.setView(DEFAULT_VIEW.center, DEFAULT_VIEW.zoom, { animate: false });
        }
    }, [origin, destination, travelled, marker]);

    return (
        <div className={styles.map}>
            <div ref={containerRef} className={styles.leaflet} role="region" aria-label={label} />
        </div>
    );
}
