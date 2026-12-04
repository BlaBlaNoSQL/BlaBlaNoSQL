import { useEffect, useRef } from "react";
import { useLocation } from "react-router";

/**
 * After each navigation, moves the focus to the heading of the new screen, so that keyboard and
 * screen reader users land on it (docs/front/accessibilite.md, §3). When the page has just been
 * loaded, the focus is left at the top of the document.
 * @param {import("react").RefObject<HTMLElement | null>} screenRef Element that contains the screen
 */
export function useFocusOnNavigation(screenRef) {
    const { key } = useLocation();
    const shownKey = useRef(key);

    useEffect(() => {
        if (shownKey.current === key) return;
        shownKey.current = key;
        screenRef.current?.querySelector("h1")?.focus();
    }, [key, screenRef]);
}
