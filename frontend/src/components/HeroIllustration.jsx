import background from "../assets/illustrations/hero-map/background.svg";
import grid from "../assets/illustrations/hero-map/grid.svg";
import hillLeft from "../assets/illustrations/hero-map/hill-left.svg";
import hillRight from "../assets/illustrations/hero-map/hill-right.svg";
import pinArrival from "../assets/illustrations/hero-map/pin-arrival.svg";
import pinDeparture from "../assets/illustrations/hero-map/pin-departure.svg";
import pinDot from "../assets/illustrations/hero-map/pin-dot.svg";
import position from "../assets/illustrations/hero-map/position.svg";
import routeDashes from "../assets/illustrations/hero-map/route-dashes.svg";
import routeTravelled from "../assets/illustrations/hero-map/route-travelled.svg";
import route from "../assets/illustrations/hero-map/route.svg";
import styles from "./HeroIllustration.module.css";

/**
 * Layers of the map, bottom to top, placed as in the Figma mock-up (560 × 420 frame).
 * `inset` positions the shape in the frame; `bleed` lets a stroke spill out of the shape's box.
 */
const LAYERS = [
    { src: background, inset: "0" },
    { src: hillRight, inset: "71.43% 0 0 67.86%" },
    { src: hillLeft, inset: "71.07% 78.57% 0 0" },
    { src: grid, inset: "0" },
    { src: route, inset: "16.67% 10.71% 14.29% 10.71%", bleed: "-5.86% -3.86%" },
    { src: routeDashes, inset: "16.67% 10.71% 14.29% 10.71%", bleed: "-0.2% -0.19% -0.33% 0" },
    { src: routeTravelled, inset: "52.38% 53.57% 14.29% 10.71%", bleed: "-2.14% -1.5%" },
    { src: position, inset: "49.05% 51.07% 44.29% 43.93%", bleed: "-8.93%" },
    { src: pinDeparture, inset: "70.48% 85.36% 14.76% 6.79%" },
    { src: pinDot, inset: "73.81% 87.86% 22.38% 9.29%" },
    { src: pinArrival, inset: "1.9% 6.79% 83.33% 85.36%" },
    { src: pinDot, inset: "5.24% 9.29% 90.95% 87.86%" },
];

/** Decorative map of a trip in progress. It carries no information: hidden from assistive technologies. */
export function HeroIllustration() {
    return (
        <div className={styles.illustration} aria-hidden="true">
            <div className={styles.map}>
                {LAYERS.map(({ src, inset, bleed = "0" }, index) => (
                    <span key={index} className={styles.layer} style={{ inset }}>
                        <span className={styles.layer} style={{ inset: bleed }}>
                            <img src={src} alt="" className={styles.shape} />
                        </span>
                    </span>
                ))}
            </div>
            <div className={styles.badge}>
                <span className={styles.avatar}>TR</span>
                <span className={styles.badgeText}>
                    <span className={styles.badgeName}>Thomas R. · en route</span>
                    <span className={styles.badgeDetail}>Arrivée estimée 10:55</span>
                </span>
            </div>
        </div>
    );
}
